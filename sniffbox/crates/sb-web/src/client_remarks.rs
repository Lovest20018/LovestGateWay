// Copyright (c) 2026, https://blog.03k.org. All rights reserved.

use crate::client_neighbors::{ClientNeighbors, MacBinding, NeighborSuggestion};
use arc_swap::ArcSwap;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::{self, Write};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub(crate) const PATH: &str = "/sniffbox/client-remarks";
pub(crate) const MAX_BODY: usize = 64 * 1024;
const MAX_ADDRESSES: usize = 1000;
const VERSION: u64 = 2;

type Remarks = BTreeMap<String, String>;
type Devices = BTreeMap<u32, DeviceRemark>;

pub struct ClientRemarksStore {
    path: Option<PathBuf>,
    write_blocked: bool,
    writes: Mutex<()>,
    state: ArcSwap<State>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct DeviceRemark {
    remark: String,
    ips: BTreeSet<String>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    macs: BTreeSet<MacBinding>,
}

impl DeviceRemark {
    fn has_identity(&self) -> bool {
        !self.ips.is_empty() || !self.macs.is_empty()
    }
}

pub(crate) enum MacEdit<'a> {
    Confirm {
        ip: &'a str,
        binding: MacBinding,
        neighbors: Option<&'a ClientNeighbors>,
    },
    Remove(MacBinding),
}

#[derive(Serialize)]
pub(crate) struct NeighborPreview {
    #[serde(flatten)]
    neighbor: NeighborSuggestion,
    device_id: Option<u32>,
    conflict: bool,
}

#[derive(Clone, Default)]
struct State {
    last_id: u32,
    devices: Devices,
    // Runtime observations never become configured IPs. Only explicit changes reach disk.
    observations: BTreeMap<String, MacBinding>,
    live: BTreeMap<String, u32>,
    conflicts: BTreeMap<String, u32>,
    effective: HashMap<IpAddr, u32>,
}

#[derive(Serialize)]
pub(crate) struct DeviceSnapshot {
    devices: Devices,
    remarks: Remarks,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    live: BTreeMap<String, u32>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    conflicts: BTreeMap<String, u32>,
}

#[derive(Serialize)]
pub(crate) struct UpdatedDevice {
    device_id: u32,
    #[serde(flatten)]
    snapshot: DeviceSnapshot,
}

#[derive(Serialize)]
pub(crate) struct UpdatedRemark {
    pub ip: String,
    pub remark: String,
    pub remarks: Remarks,
}

#[derive(Debug)]
pub(crate) enum UpdateError {
    Invalid(&'static str),
    Persist(io::Error),
}

pub fn state_path() -> PathBuf {
    if let Some(path) = std::env::var_os("SNIFFBOX_CLIENT_REMARKS").filter(|path| !path.is_empty())
    {
        return path.into();
    }
    if std::env::var("PPGW_DEBIAN").as_deref() == Ok("1") {
        return "/var/lib/paopaogw/client-remarks.json".into();
    }
    let config = Path::new("/etc/config/clash");
    if config.is_dir() {
        config.join("client-remarks.json")
    } else {
        "/tmp/sniffbox.client-remarks.json".into()
    }
}

pub fn normalize_ip(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let ip: IpAddr = match raw.strip_prefix('[').and_then(|ip| ip.strip_suffix(']')) {
        Some(v6) => IpAddr::V6(v6.parse().ok()?),
        None => raw.parse().ok()?,
    };
    Some(match ip {
        IpAddr::V6(v6) => v6
            .to_ipv4_mapped()
            .map_or_else(|| v6.to_string(), |v4| v4.to_string()),
        IpAddr::V4(v4) => v4.to_string(),
    })
}

pub fn normalize_remark(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    if raw.chars().any(char::is_control) || trimmed.chars().count() > 64 {
        return Err("INVALID_REMARK");
    }
    Ok(trimmed.to_owned())
}

impl ClientRemarksStore {
    pub fn load(path: PathBuf) -> Self {
        let loaded = match fs::read(&path) {
            Ok(raw) => serde_json::from_slice(&raw)
                .map_err(io::Error::from)
                .and_then(load_state),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(State::default()),
            Err(error) => Err(error),
        };
        let write_blocked = loaded.is_err();
        if let Err(error) = &loaded {
            tracing::warn!(%error, "device remarks could not be read; writes disabled");
        }
        let mut state = loaded.unwrap_or_default();
        state.resolve();
        Self {
            path: Some(path),
            write_blocked,
            writes: Mutex::new(()),
            state: ArcSwap::from_pointee(state),
        }
    }

    pub fn in_memory() -> Self {
        Self {
            path: None,
            write_blocked: false,
            writes: Mutex::new(()),
            state: ArcSwap::from_pointee(State::default()),
        }
    }

    pub fn device_id(&self, address: IpAddr) -> Option<u32> {
        self.state.load().effective.get(&address.to_canonical()).copied()
    }

    pub(crate) fn observe(&self, observations: BTreeMap<String, MacBinding>) {
        let _write = self.writes.lock().unwrap();
        let state = self.state.load_full();
        if observations == state.observations {
            return;
        }
        let mut next = (*state).clone();
        next.observations = observations;
        next.resolve();
        self.state.store(Arc::new(next));
    }

    pub(crate) fn snapshot(&self) -> Remarks {
        self.state.load().remarks()
    }

    pub(crate) fn device_snapshot(&self) -> DeviceSnapshot {
        self.state.load().snapshot()
    }

    pub(crate) fn neighbor_preview(
        &self,
        ip: &str,
        neighbors: &ClientNeighbors,
    ) -> Option<NeighborPreview> {
        let address = ip.parse().ok()?;
        let neighbor = neighbors.suggestion(address)?;
        let state = self.state.load();
        let device_id = state.mac_owner(&neighbor.binding);
        let conflict = state.owner(ip).is_some_and(|id| {
            device_id.is_some_and(|owner| owner != id)
                || state.devices[&id].macs.iter().any(|mac| {
                    mac.interface == neighbor.binding.interface
                        && !state.devices[&id].macs.contains(&neighbor.binding)
                })
        });
        Some(NeighborPreview {
            neighbor,
            device_id,
            conflict,
        })
    }

    pub(crate) fn update(&self, ip: &str, remark: &str) -> Result<UpdatedRemark, UpdateError> {
        let ip = normalize_ip(ip).ok_or(UpdateError::Invalid("INVALID_IP"))?;
        let remark = normalize_remark(remark).map_err(UpdateError::Invalid)?;
        let _write = self.writes.lock().unwrap();
        let mut next = self.state.load_full().as_ref().clone();
        // Updates from an IP-only client apply to that address alone.
        if let Some(owner) = next.owner(&ip) {
            let device = next.devices.get_mut(&owner).unwrap();
            if !remark.is_empty() && device.ips.len() == 1 && device.macs.is_empty() {
                device.remark.clone_from(&remark);
            } else if remark != device.remark {
                device.ips.remove(&ip);
                if !device.has_identity() {
                    next.devices.remove(&owner);
                }
            }
        }
        if !remark.is_empty() && next.owner(&ip).is_none() {
            let id = next.allocate_id()?;
            next.devices.insert(
                id,
                DeviceRemark {
                    remark: remark.clone(),
                    ips: BTreeSet::from([ip.clone()]),
                    macs: BTreeSet::new(),
                },
            );
        }
        next.resolve();
        let remarks = next.remarks();
        self.commit(next)?;
        Ok(UpdatedRemark {
            ip,
            remark,
            remarks,
        })
    }

    pub(crate) fn update_device(
        &self,
        device_id: Option<u32>,
        addresses: Vec<String>,
        remark: &str,
        transfer_from: &BTreeMap<String, u32>,
        mac_edit: Option<MacEdit<'_>>,
    ) -> Result<UpdatedDevice, UpdateError> {
        let remark = normalize_remark(remark).map_err(UpdateError::Invalid)?;
        let ips = addresses
            .iter()
            .map(|ip| normalize_ip(ip).ok_or(UpdateError::Invalid("INVALID_IP")))
            .collect::<Result<BTreeSet<_>, _>>()?;
        let mut transfers = BTreeMap::new();
        for (ip, &owner) in transfer_from {
            let ip = normalize_ip(ip).ok_or(UpdateError::Invalid("INVALID_IP"))?;
            if transfers
                .insert(ip, owner)
                .is_some_and(|previous| previous != owner)
            {
                return Err(UpdateError::Invalid("BAD_REQUEST"));
            }
        }
        let _write = self.writes.lock().unwrap();
        let mut next = self.state.load_full().as_ref().clone();
        if let Some(id) = device_id
            && !next.devices.contains_key(&id)
        {
            return Err(UpdateError::Invalid("DEVICE_NOT_FOUND"));
        }
        let id = if remark.is_empty() {
            let id = device_id.ok_or(UpdateError::Invalid("INVALID_REMARK"))?;
            if !ips.is_empty() || !transfers.is_empty() || mac_edit.is_some() {
                return Err(UpdateError::Invalid("BAD_REQUEST"));
            }
            next.devices.remove(&id);
            id
        } else {
            let mut macs =
                device_id.map_or_else(BTreeSet::new, |id| next.devices[&id].macs.clone());
            match mac_edit {
                Some(MacEdit::Confirm {
                    ip,
                    binding,
                    neighbors,
                }) => {
                    let ip = normalize_ip(ip).ok_or(UpdateError::Invalid("INVALID_IP"))?;
                    let binding = binding
                        .canonical()
                        .ok_or(UpdateError::Invalid("INVALID_MAC"))?;
                    let address = ip.parse().map_err(|_| UpdateError::Invalid("INVALID_IP"))?;
                    let observed = neighbors.and_then(|neighbors| neighbors.suggestion(address));
                    if !observed.is_some_and(|entry| entry.confirmable && entry.binding == binding)
                    {
                        return Err(UpdateError::Invalid("NEIGHBOR_CHANGED"));
                    }
                    if next
                        .mac_owner(&binding)
                        .is_some_and(|owner| Some(owner) != device_id)
                    {
                        return Err(UpdateError::Invalid("MAC_ALREADY_ASSIGNED"));
                    }
                    if let Some(owner) = next.owner(&ip)
                        && Some(owner) != device_id
                        && (!ips.contains(&ip) || transfers.get(&ip) != Some(&owner))
                    {
                        return Err(UpdateError::Invalid("IP_ALREADY_ASSIGNED"));
                    }
                    macs.insert(binding);
                }
                Some(MacEdit::Remove(binding)) => {
                    let binding = binding
                        .canonical()
                        .ok_or(UpdateError::Invalid("INVALID_MAC"))?;
                    if !macs.remove(&binding) {
                        return Err(UpdateError::Invalid("MAC_BINDING_CHANGED"));
                    }
                }
                None => {}
            }
            let device = DeviceRemark { remark, ips, macs };
            if !device.has_identity() {
                return Err(UpdateError::Invalid("DEVICE_IP_REQUIRED"));
            }
            let id = match device_id {
                Some(id) => id,
                None => next.allocate_id()?,
            };
            for ip in &device.ips {
                // Never accept a manual transfer that would immediately be hidden by
                // a different confirmed identity. Unrelated edits remain possible.
                if next.owner(ip) != Some(id)
                    && let Some(binding) = next.observations.get(ip)
                    && !device.macs.contains(binding)
                    && (next.mac_owner(binding).is_some()
                        || device.macs.iter().any(|mac| mac.interface == binding.interface))
                {
                    return Err(UpdateError::Invalid("IP_MAC_CONFLICT"));
                }
                if let Some(owner) = next.owner(ip)
                    && owner != id
                {
                    if transfers.get(ip) != Some(&owner) {
                        return Err(UpdateError::Invalid("IP_ALREADY_ASSIGNED"));
                    }
                    next.devices.get_mut(&owner).unwrap().ips.remove(ip);
                }
            }
            next.devices.retain(|_, device| device.has_identity());
            next.devices.insert(id, device);
            id
        };
        next.resolve();
        let snapshot = next.snapshot();
        self.commit(next)?;
        Ok(UpdatedDevice {
            device_id: id,
            snapshot,
        })
    }

    fn commit(&self, next: State) -> Result<(), UpdateError> {
        let devices = next.devices.values();
        if devices
            .clone()
            .map(|device| device.ips.len())
            .sum::<usize>()
            > MAX_ADDRESSES
        {
            return Err(UpdateError::Invalid("REMARK_LIMIT_EXCEEDED"));
        }
        if devices.map(|device| device.macs.len()).sum::<usize>() > MAX_ADDRESSES {
            return Err(UpdateError::Invalid("MAC_LIMIT_EXCEEDED"));
        }
        if self.write_blocked {
            return Err(UpdateError::Invalid("REMARKS_STORAGE_UNREADABLE"));
        }
        if let Some(path) = &self.path {
            persist(path, &next).map_err(UpdateError::Persist)?;
        }
        self.state.store(Arc::new(next));
        Ok(())
    }
}

impl State {
    fn owner(&self, ip: &str) -> Option<u32> {
        self.devices
            .iter()
            .find_map(|(id, device)| device.ips.contains(ip).then_some(*id))
    }

    fn mac_owner(&self, mac: &MacBinding) -> Option<u32> {
        self.devices
            .iter()
            .find_map(|(id, device)| device.macs.contains(mac).then_some(*id))
    }

    fn allocate_id(&mut self) -> Result<u32, UpdateError> {
        self.last_id = self
            .last_id
            .checked_add(1)
            .ok_or(UpdateError::Invalid("REMARK_LIMIT_EXCEEDED"))?;
        Ok(self.last_id)
    }

    fn resolve(&mut self) {
        let mut known = BTreeMap::new();
        let mut saved = BTreeMap::new();
        for (&id, device) in &self.devices {
            for binding in &device.macs {
                known.insert(binding, id);
            }
            for ip in &device.ips {
                saved.insert(ip.as_str(), id);
            }
        }
        self.live.clear();
        self.effective.clear();
        // Once a lease is contradicted, an aging neighbor must not revive the old label.
        self.conflicts.retain(|ip, id| saved.get(ip.as_str()) == Some(id));
        for (ip, binding) in &self.observations {
            let matched = known.get(binding).copied();
            if let Some(&id) = saved.get(ip.as_str()) {
                let device = &self.devices[&id];
                let same_lan = device.macs.iter().any(|b| b.interface == binding.interface);
                if matched.is_some_and(|owner| owner != id) || same_lan && matched != Some(id) {
                    self.conflicts.insert(ip.clone(), id);
                } else if matched == Some(id) {
                    self.conflicts.remove(ip);
                }
            }
            if let Some(id) = matched {
                self.live.insert(ip.clone(), id);
            }
        }
        for (ip, id) in saved {
            if !self.conflicts.contains_key(ip) {
                self.effective.insert(ip.parse().expect("normalized IP"), id);
            }
        }
        for (ip, &id) in &self.live {
            self.effective.insert(ip.parse().expect("neighbor IP"), id);
        }
    }

    fn remarks(&self) -> Remarks {
        self.effective.iter()
            .map(|(ip, id)| (ip.to_string(), self.devices[id].remark.clone()))
            .collect()
    }

    fn snapshot(&self) -> DeviceSnapshot {
        DeviceSnapshot {
            devices: self.devices.clone(),
            live: self.live.clone(),
            conflicts: self.conflicts.clone(),
            remarks: self.remarks(),
        }
    }
}

fn load_state(document: serde_json::Value) -> io::Result<State> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "invalid device remark data");
    let root = document.as_object().ok_or_else(invalid)?;
    let version = root
        .get("version")
        .map(|value| value.as_u64().ok_or_else(invalid))
        .transpose()?;
    match version {
        None | Some(1) => {
            if version == Some(1)
                && !root
                    .get("remarks")
                    .is_some_and(serde_json::Value::is_object)
            {
                return Err(invalid());
            }
            let devices: Devices = load_remarks(&document)
                .into_iter()
                .enumerate()
                .map(|(index, (ip, remark))| {
                    (
                        index as u32 + 1,
                        DeviceRemark {
                            remark,
                            ips: BTreeSet::from([ip]),
                            macs: BTreeSet::new(),
                        },
                    )
                })
                .collect();
            return Ok(State {
                last_id: devices.len() as u32,
                devices,
                ..State::default()
            });
        }
        Some(VERSION) => {}
        Some(_) => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unsupported device remark version",
            ));
        }
    }
    let mut devices = Devices::new();
    let mut claimed_ips = BTreeSet::new();
    let mut claimed_macs = BTreeSet::new();
    for (key, row) in root
        .get("devices")
        .and_then(serde_json::Value::as_object)
        .ok_or_else(invalid)?
    {
        let id = key
            .parse::<u32>()
            .ok()
            .filter(|id| *id != 0 && key == &id.to_string())
            .ok_or_else(invalid)?;
        let remark = row
            .get("remark")
            .and_then(serde_json::Value::as_str)
            .and_then(|raw| normalize_remark(raw).ok())
            .filter(|value| !value.is_empty())
            .ok_or_else(invalid)?;
        let ips = row
            .get("ips")
            .and_then(serde_json::Value::as_array)
            .ok_or_else(invalid)?
            .iter()
            .map(|raw| raw.as_str().and_then(normalize_ip).ok_or_else(invalid))
            .collect::<io::Result<BTreeSet<_>>>()?;
        let mut macs = BTreeSet::new();
        if let Some(items) = row.get("macs") {
            for raw in items.as_array().ok_or_else(invalid)? {
                let binding: MacBinding =
                    serde_json::from_value(raw.clone()).map_err(io::Error::from)?;
                macs.insert(binding.canonical().ok_or_else(invalid)?);
            }
        }
        let device = DeviceRemark { remark, ips, macs };
        if !device.has_identity()
            || device.ips.iter().any(|ip| !claimed_ips.insert(ip.clone()))
            || device
                .macs
                .iter()
                .any(|mac| !claimed_macs.insert(mac.clone()))
            || claimed_ips.len() > MAX_ADDRESSES
            || claimed_macs.len() > MAX_ADDRESSES
        {
            return Err(invalid());
        }
        devices.insert(id, device);
    }
    let last_id = root
        .get("last_id")
        .map(|value| {
            value
                .as_u64()
                .and_then(|id| u32::try_from(id).ok())
                .ok_or_else(invalid)
        })
        .transpose()?
        .unwrap_or(0)
        .max(devices.last_key_value().map_or(0, |(id, _)| *id));
    Ok(State { last_id, devices, ..State::default() })
}

fn load_remarks(document: &serde_json::Value) -> Remarks {
    let values = if document.get("version").and_then(serde_json::Value::as_u64) == Some(1) {
        document
            .get("remarks")
            .and_then(serde_json::Value::as_object)
    } else {
        document.as_object()
    };
    let mut remarks = Remarks::new();
    if let Some(values) = values {
        for (ip, remark) in values {
            if let (Some(ip), Some(remark)) = (normalize_ip(ip), remark.as_str())
                && let Ok(remark) = normalize_remark(remark)
                && !remark.is_empty()
                && (remarks.len() < MAX_ADDRESSES || remarks.contains_key(&ip))
            {
                remarks.insert(ip, remark);
            }
        }
    }
    remarks
}

fn persist(path: &Path, state: &State) -> io::Result<()> {
    #[derive(Serialize)]
    struct StateFile<'a> {
        version: u64,
        last_id: u32,
        devices: &'a Devices,
    }

    let parent = path
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(parent)?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(
        temporary.as_file_mut(),
        &StateFile {
            version: VERSION,
            last_id: state.last_id,
            devices: &state.devices,
        },
    )?;
    temporary.as_file_mut().flush()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o640))?;
    }
    temporary.as_file().sync_all()?;
    temporary.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_normalizes_ip_and_remark() {
        for (input, expected) in [
            (" 192.168.1.10 ", "192.168.1.10"),
            (" [2001:0DB8:0:0:0:0:0:1] ", "2001:db8::1"),
            ("::ffff:192.168.1.10", "192.168.1.10"),
            ("[::FFFF:c0a8:010a]", "192.168.1.10"),
        ] {
            assert_eq!(normalize_ip(input).as_deref(), Some(expected));
        }
        for input in [
            "",
            "localhost",
            "192.168.01.10",
            "[192.168.1.10]",
            "192.168.1.10:443",
            "fe80::1%eth0",
            "[::1",
        ] {
            assert_eq!(normalize_ip(input), None, "{input}");
        }
        assert_eq!(normalize_remark(" 客厅电视　").unwrap(), "客厅电视");
        assert_eq!(normalize_remark("  ").unwrap(), "");
        assert_eq!(
            normalize_remark(&"🛋".repeat(64)).unwrap().chars().count(),
            64
        );
        for input in ["a\u{0085}b".to_owned(), "a\n".to_owned(), "客".repeat(65)] {
            assert_eq!(normalize_remark(&input), Err("INVALID_REMARK"));
        }
    }

    #[test]
    fn allows_updates_and_deletes_at_capacity() {
        let store = ClientRemarksStore::in_memory();
        for index in 0..MAX_ADDRESSES {
            store
                .update(&format!("2001:db8::{index:x}"), "test")
                .unwrap();
        }
        assert!(matches!(
            store.update("192.168.1.10", "new"),
            Err(UpdateError::Invalid("REMARK_LIMIT_EXCEEDED"))
        ));
        assert_eq!(
            store
                .update("[2001:DB8::1]", "existing")
                .unwrap()
                .remarks
                .len(),
            MAX_ADDRESSES
        );
        assert_eq!(
            store.update("192.168.1.10", "").unwrap().remarks.len(),
            MAX_ADDRESSES
        );
        store.update("2001:db8::1", "").unwrap();
        assert_eq!(
            store.update("192.168.1.10", "new").unwrap().remarks.len(),
            MAX_ADDRESSES
        );
    }

    #[test]
    fn writes_atomically_and_loads_valid_legacy_entries() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state/client-remarks.json");
        let store = ClientRemarksStore::load(path.clone());
        assert!(store.snapshot().is_empty());
        store.update("2001:db8::1", "office").unwrap();
        let mut old_file = fs::File::open(&path).unwrap();
        store.update("::ffff:192.168.1.10", "客厅电视").unwrap();
        let mut old_state = String::new();
        std::io::Read::read_to_string(&mut old_file, &mut old_state).unwrap();
        assert_eq!(
            old_state,
            r#"{"version":2,"last_id":1,"devices":{"1":{"remark":"office","ips":["2001:db8::1"]}}}"#
        );
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            r#"{"version":2,"last_id":2,"devices":{"1":{"remark":"office","ips":["2001:db8::1"]},"2":{"remark":"客厅电视","ips":["192.168.1.10"]}}}"#
        );
        assert_eq!(
            ClientRemarksStore::load(path.clone()).snapshot(),
            store.snapshot()
        );
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o640
            );
        }
        fs::write(&path, r#"{" [::FFFF:C0A8:10A] ":"  TV  ","192.168.1.11":42,"192.168.1.12":"\u0000","not-ip":"bad"}"#).unwrap();
        assert_eq!(
            ClientRemarksStore::load(path.clone()).snapshot(),
            BTreeMap::from([("192.168.1.10".into(), "TV".into())])
        );
        fs::write(&path, "not JSON").unwrap();
        assert!(ClientRemarksStore::load(path).snapshot().is_empty());
    }

    #[test]
    fn protects_corrupt_or_future_documents_from_overwrite() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("client-remarks.json");
        for raw in [
            "not JSON",
            r#"{"version":3,"devices":{"1":{"ips":["192.0.2.10"],"remark":"saved"}}}"#,
            r#"{"version":2,"devices":null}"#,
        ] {
            fs::write(&path, raw).unwrap();
            let store = ClientRemarksStore::load(path.clone());
            assert!(matches!(
                store.update("192.0.2.10", "replacement"),
                Err(UpdateError::Invalid("REMARKS_STORAGE_UNREADABLE"))
            ));
            assert_eq!(fs::read_to_string(&path).unwrap(), raw);
        }
    }

    #[test]
    fn confirms_mac_without_saving_the_observed_ip_and_preserves_manual_records() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("client-remarks.json");
        let store = ClientRemarksStore::load(path.clone());
        store.update("192.0.2.10", "Manual").unwrap();
        let ip = "2001:db8::123";
        let neighbors = ClientNeighbors::fixture(ip.parse().unwrap(), [2, 0, 0, 0, 0, 1], 2);
        let binding = MacBinding {
            interface: "lan0".into(),
            mac: "02:00:00:00:00:01".into(),
        };
        let saved = store
            .update_device(
                None,
                vec![],
                "Mac only",
                &BTreeMap::new(),
                Some(MacEdit::Confirm {
                    ip,
                    binding: binding.clone(),
                    neighbors: Some(&neighbors),
                }),
            )
            .unwrap();
        assert_eq!(
            saved.snapshot.remarks,
            BTreeMap::from([("192.0.2.10".into(), "Manual".into())])
        );
        let disk: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(disk["version"], 2);
        assert_eq!(
            disk["devices"]["1"],
            serde_json::json!({"ips": ["192.0.2.10"], "remark": "Manual"})
        );
        let reloaded = ClientRemarksStore::load(path);
        assert_eq!(
            reloaded.device_snapshot().devices[&saved.device_id].macs,
            BTreeSet::from([binding.clone()])
        );
        assert!(matches!(
            reloaded.update_device(
                Some(1),
                vec!["192.0.2.10".into()],
                "Manual",
                &BTreeMap::new(),
                Some(MacEdit::Confirm {
                    ip,
                    binding: binding.clone(),
                    neighbors: Some(&neighbors)
                })
            ),
            Err(UpdateError::Invalid("MAC_ALREADY_ASSIGNED"))
        ));
        assert!(matches!(
            reloaded.update_device(
                Some(saved.device_id),
                vec![],
                "Mac only",
                &BTreeMap::new(),
                Some(MacEdit::Remove(binding.clone()))
            ),
            Err(UpdateError::Invalid("DEVICE_IP_REQUIRED"))
        ));
        reloaded
            .update_device(Some(saved.device_id), vec![], "", &BTreeMap::new(), None)
            .unwrap();
        assert_eq!(reloaded.device_snapshot().devices.len(), 1);
    }

    #[test]
    fn confirmed_devices_follow_fresh_leases_without_persisting_them() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("devices.json");
        let store = ClientRemarksStore::load(path.clone());
        let ip = "192.0.2.19";
        let next = "2001:db8::42";
        let binding = MacBinding { interface: "lan0".into(), mac: "02:00:00:00:00:01".into() };
        let other = MacBinding { interface: "lan0".into(), mac: "02:00:00:00:00:02".into() };
        let source = ClientNeighbors::fixture(ip.parse().unwrap(), [2, 0, 0, 0, 0, 1], 2);
        let saved = store.update_device(None, vec![ip.into()], "Phone", &BTreeMap::new(),
            Some(MacEdit::Confirm { ip, binding: binding.clone(), neighbors: Some(&source) })).unwrap();
        let id = saved.device_id;
        assert_eq!(saved.snapshot.remarks[ip], "Phone");
        let raw = fs::read(&path).unwrap();
        store.observe(BTreeMap::from([(ip.into(), other.clone()), (next.into(), binding.clone())]));
        let view = store.device_snapshot();
        assert_eq!(view.live[next], id);
        assert!(matches!(
            store.update_device(None, vec![next.into()], "Wrong", &BTreeMap::new(), None),
            Err(UpdateError::Invalid("IP_MAC_CONFLICT"))
        ));
        assert_eq!(view.conflicts[ip], id);
        assert!(!view.remarks.contains_key(ip));
        assert_eq!(store.device_id(next.parse().unwrap()), Some(id));
        assert_eq!(store.device_id(ip.parse().unwrap()), None);
        assert_eq!(fs::read(&path).unwrap(), raw);
        store.observe(BTreeMap::new());
        assert!(store.snapshot().is_empty());
        store.observe(BTreeMap::from([(ip.into(), binding.clone())]));
        assert_eq!(store.snapshot()[ip], "Phone");
        let tablet = ClientNeighbors::fixture(next.parse().unwrap(), [2, 0, 0, 0, 0, 2], 2);
        let second = store.update_device(None, vec![next.into()], "Tablet", &BTreeMap::new(),
            Some(MacEdit::Confirm { ip: next, binding: other.clone(), neighbors: Some(&tablet) })).unwrap();
        store.observe(BTreeMap::from([(ip.into(), other), (next.into(), binding)]));
        assert_eq!(store.snapshot()[ip], "Tablet");
        assert_eq!(store.snapshot()[next], "Phone");
        assert_eq!(store.device_id("::ffff:192.0.2.19".parse().unwrap()), Some(second.device_id));
        assert_eq!(store.device_snapshot().devices[&id].ips, BTreeSet::from([ip.into()]));
        assert_eq!(ClientRemarksStore::load(path).snapshot()[ip], "Phone");
    }

    #[test]
    fn persistence_failure_keeps_previous_state() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("client-remarks.json");
        let store = ClientRemarksStore::load(path.clone());
        store.update("192.168.1.10", "saved").unwrap();
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(matches!(
            store.update("192.168.1.10", "changed"),
            Err(UpdateError::Persist(_))
        ));
        assert_eq!(
            store.snapshot().get("192.168.1.10").map(String::as_str),
            Some("saved")
        );
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn transfer_addresses_use_canonical_ips_and_agree_on_the_owner() {
        let store = ClientRemarksStore::in_memory();
        store.update("192.168.1.10", "IPv4").unwrap();
        store.update("2001:db8::2", "IPv6").unwrap();
        let before = store.device_snapshot();
        let addresses = vec!["192.168.1.10".into(), "2001:db8::2".into()];
        assert!(matches!(
            store.update_device(
                None,
                addresses.clone(),
                "TV",
                &BTreeMap::from([("not-an-ip".into(), 2)]),
                None,
            ),
            Err(UpdateError::Invalid("INVALID_IP"))
        ));
        assert!(matches!(
            store.update_device(
                None,
                addresses.clone(),
                "TV",
                &BTreeMap::from([
                    ("192.168.1.10".into(), 1),
                    ("::ffff:192.168.1.10".into(), 2)
                ]),
                None,
            ),
            Err(UpdateError::Invalid("BAD_REQUEST"))
        ));
        assert_eq!(store.device_snapshot().devices, before.devices);

        let moved = store
            .update_device(
                None,
                addresses,
                "TV",
                &BTreeMap::from([
                    ("192.168.1.10".into(), 1),
                    ("::ffff:192.168.1.10".into(), 1),
                    ("[2001:DB8::2]".into(), 2),
                ]),
                None,
            )
            .unwrap();
        assert_eq!(moved.device_id, 3);
        assert_eq!(moved.snapshot.devices.len(), 1);
        assert_eq!(moved.snapshot.devices[&3].ips.len(), 2);
        assert_eq!(moved.snapshot.remarks["192.168.1.10"], "TV");
        assert_eq!(moved.snapshot.remarks["2001:db8::2"], "TV");
    }

    #[test]
    fn migrates_distinct_legacy_ips_then_persists_a_confirmed_device_transfer() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("client-remarks.json");
        fs::write(
            &path,
            r#"{"version":1,"remarks":{"192.168.1.10":"TV","[2001:DB8::2]":"TV"}}"#,
        )
        .unwrap();
        let store = ClientRemarksStore::load(path.clone());
        assert_eq!(
            store.device_snapshot().devices.len(),
            2,
            "matching labels cannot identify a device"
        );
        let ips = vec![
            "2001:DB8::2".to_string(),
            "::ffff:192.168.1.10".to_string(),
            "192.168.1.10".to_string(),
        ];
        assert!(matches!(
            store.update_device(Some(1), ips.clone(), "Living room", &BTreeMap::new(), None),
            Err(UpdateError::Invalid("IP_ALREADY_ASSIGNED"))
        ));
        assert!(matches!(
            store.update_device(
                Some(1),
                ips.clone(),
                "Living room",
                &BTreeMap::from([("2001:db8::2".into(), 3)]),
                None,
            ),
            Err(UpdateError::Invalid("IP_ALREADY_ASSIGNED"))
        ));
        let update = store
            .update_device(
                Some(1),
                ips,
                "Living room",
                &BTreeMap::from([("2001:db8::2".into(), 2)]),
                None,
            )
            .unwrap();
        assert_eq!(update.device_id, 1);
        assert_eq!(update.snapshot.devices.len(), 1);
        assert_eq!(
            update.snapshot.devices[&1].ips,
            BTreeSet::from(["192.168.1.10".into(), "2001:db8::2".into()])
        );
        assert_eq!(
            ClientRemarksStore::load(path.clone())
                .device_snapshot()
                .devices,
            update.snapshot.devices
        );
        store.update("2001:DB8::2", "IP-only new label").unwrap();
        assert_eq!(store.snapshot()["192.168.1.10"], "Living room");
        assert_eq!(store.snapshot()["2001:db8::2"], "IP-only new label");
        store
            .update_device(Some(1), vec![], "", &BTreeMap::new(), None)
            .unwrap();
        assert_eq!(
            ClientRemarksStore::load(path)
                .device_snapshot()
                .devices
                .keys()
                .copied()
                .collect::<Vec<_>>(),
            [3]
        );
    }
}
