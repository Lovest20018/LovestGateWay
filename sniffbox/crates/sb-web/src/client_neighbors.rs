// Copyright (c) 2026, https://blog.03k.org. All rights reserved.

use arc_swap::ArcSwapOption;
use ipnet::IpNet;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::watch;

const REFRESH: Duration = Duration::from_secs(15);
const RESAMPLE: Duration = Duration::from_secs(2);
const MAX_SNAPSHOT_AGE: Duration = Duration::from_secs(20);
const CONFIRM_AGE: Duration = Duration::from_secs(60);
const SUGGEST_AGE: Duration = Duration::from_secs(300);
const MAX_NEIGHBORS: usize = 4096;
const MAX_ROUTES: usize = 8192;

type Mac = [u8; 6];

#[derive(Clone, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MacBinding {
    pub interface: String,
    pub mac: String,
}

impl MacBinding {
    pub(crate) fn canonical(self) -> Option<Self> {
        let mut bytes = [0; 6];
        let mut parts = self.mac.split(':');
        for byte in &mut bytes {
            let part = parts.next()?;
            if part.len() != 2 || !part.bytes().all(|b| b.is_ascii_hexdigit()) {
                return None;
            }
            *byte = u8::from_str_radix(part, 16).ok()?;
        }
        if parts.next().is_some() || !valid_mac(bytes) || !valid_interface(&self.interface) {
            return None;
        }
        Some(Self {
            mac: format_mac(bytes),
            interface: self.interface,
        })
    }
}

pub struct ClientNeighbors {
    interface: String,
    snapshot: ArcSwapOption<Snapshot>,
}

#[derive(Serialize)]
pub(crate) struct NeighborSuggestion {
    pub binding: MacBinding,
    pub confirmable: bool,
    pub locally_administered: bool,
}

struct Snapshot {
    observed: Instant,
    entries: HashMap<IpAddr, Neighbor>,
}

#[derive(Clone, Copy)]
struct Neighbor {
    interface: u32,
    mac: Mac,
    state: u16,
    flags: u8,
    confirmed: Option<Duration>,
}

impl ClientNeighbors {
    /// Observe the selected Debian LAN without probing clients or changing the network.
    pub fn start(
        interface: String,
        shutdown: watch::Receiver<bool>,
        remarks: Arc<crate::client_remarks::ClientRemarksStore>,
    ) -> Option<Arc<Self>> {
        if !valid_interface(&interface) {
            return None;
        }
        let source = Arc::new(Self {
            interface,
            snapshot: ArcSwapOption::empty(),
        });
        let reader = Arc::clone(&source);
        tokio::task::spawn_blocking(move || reader.run(shutdown, &remarks));
        Some(source)
    }

    pub(crate) fn suggestion(&self, address: IpAddr) -> Option<NeighborSuggestion> {
        let snapshot = self.snapshot.load_full()?;
        let elapsed = snapshot.observed.elapsed();
        if elapsed > MAX_SNAPSHOT_AGE {
            return None;
        }
        let entry = snapshot.entries.get(&address)?;
        let (suggest, confirmable) = entry.freshness(elapsed);
        suggest.then(|| NeighborSuggestion {
            binding: MacBinding {
                interface: self.interface.clone(),
                mac: format_mac(entry.mac),
            },
            confirmable,
            locally_administered: entry.mac[0] & 2 != 0,
        })
    }

    fn run(&self, shutdown: watch::Receiver<bool>, remarks: &crate::client_remarks::ClientRemarksStore) {
        const GROUPS: u32 = 1 | 4 | 0x40 | 0x400;
        let mut events = RouteSocket::open(GROUPS).ok();
        let mut last = None::<Instant>;
        let mut dirty = true;
        let mut healthy = true;
        let mut buffer = vec![0; 65536];
        while !*shutdown.borrow() && shutdown.has_changed().is_ok() {
            let elapsed = last.map_or(REFRESH, |last| last.elapsed());
            if elapsed >= REFRESH || (dirty && elapsed >= RESAMPLE) {
                let observed = Instant::now();
                match read_neighbors(&self.interface, &mut buffer) {
                    Ok(entries) => {
                        let elapsed = observed.elapsed();
                        let confirmed = entries.iter()
                            .filter(|(_, entry)| elapsed <= MAX_SNAPSHOT_AGE && entry.freshness(elapsed).1)
                            .map(|(ip, entry)| (ip.to_string(), MacBinding {
                                interface: self.interface.clone(),
                                mac: format_mac(entry.mac),
                            }))
                            .collect();
                        self.snapshot
                            .store(Some(Arc::new(Snapshot { observed, entries })));
                        remarks.observe(confirmed);
                        healthy = true;
                    }
                    Err(error) => {
                        self.snapshot.store(None);
                        remarks.observe(Default::default());
                        if healthy {
                            tracing::warn!(interface = %self.interface, %error, "client neighbor observation unavailable");
                        }
                        healthy = false;
                    }
                }
                last = Some(observed);
                dirty = false;
            }
            if let Some(socket) = &events {
                match socket.ready(Duration::from_secs(1)) {
                    Ok(false) => {}
                    Ok(true) => {
                        dirty = true;
                        // Events are hints. Refresh all related tables together and bound each drain.
                        for _ in 0..16 {
                            if socket.receive(&mut buffer, libc::MSG_DONTWAIT).is_err() {
                                break;
                            }
                        }
                        if let Some(last) = last {
                            let delay = RESAMPLE
                                .saturating_sub(last.elapsed())
                                .min(Duration::from_millis(250));
                            std::thread::sleep(delay);
                        }
                    }
                    Err(_) => events = None,
                }
            } else {
                std::thread::sleep(Duration::from_secs(1));
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn fixture(address: IpAddr, mac: Mac, state: u16) -> Arc<Self> {
        Arc::new(Self {
            interface: "lan0".into(),
            snapshot: ArcSwapOption::from_pointee(Snapshot {
                observed: Instant::now(),
                entries: HashMap::from([(
                    address,
                    Neighbor {
                        interface: 2,
                        mac,
                        state,
                        flags: 0,
                        confirmed: Some(Duration::ZERO),
                    },
                )]),
            }),
        })
    }
}

fn valid_interface(interface: &str) -> bool {
    !interface.is_empty()
        && interface.len() < libc::IFNAMSIZ
        && interface
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}

fn valid_mac(mac: Mac) -> bool {
    mac != [0; 6] && mac[0] & 1 == 0
}

fn format_mac(mac: Mac) -> String {
    format!(
        "{:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x}",
        mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]
    )
}

const REACHABLE: u16 = 0x02;
const STALE: u16 = 0x04;
const DELAY: u16 = 0x08;
const ROUTER_OR_PROXY: u8 = 0x80 | 0x08;

impl Neighbor {
    fn freshness(self, elapsed: Duration) -> (bool, bool) {
        let Some(confirmed) = self.confirmed.map(|age| age.saturating_add(elapsed)) else {
            return (false, false);
        };
        let confirmable = matches!(self.state, REACHABLE | DELAY) && confirmed <= CONFIRM_AGE;
        (
            confirmable || self.state == STALE && confirmed <= SUGGEST_AGE,
            confirmable,
        )
    }
}

struct Route {
    prefix: IpNet,
    interface: Option<u32>,
    direct: bool,
}

fn direct_on_interface(ip: IpAddr, interface: u32, routes: &[Route]) -> bool {
    let mut matching = routes.iter().filter(|route| route.prefix.contains(&ip));
    let best_direct = matching
        .clone()
        .filter(|route| route.direct && route.interface == Some(interface))
        .map(|route| route.prefix.prefix_len())
        .max();
    best_direct.is_some_and(|length| {
        !matching.any(|route| {
            (route.direct && route.interface != Some(interface))
                || (!route.direct && route.prefix.prefix_len() >= length)
        })
    })
}

fn usable_address(ip: IpAddr) -> bool {
    if ip.is_loopback() || ip.is_multicast() || ip.is_unspecified() {
        return false;
    }
    match ip {
        IpAddr::V4(ip) => !ip.is_link_local() && !ip.is_broadcast(),
        IpAddr::V6(ip) => !ip.is_unicast_link_local() && ip.to_ipv4_mapped().is_none(),
    }
}

fn select_entries(
    interface: u32,
    routes: &[Route],
    gateway_addresses: &HashSet<IpAddr>,
    mut blocked: HashSet<Mac>,
    observed: Vec<(IpAddr, Neighbor)>,
) -> HashMap<IpAddr, Neighbor> {
    for (ip, entry) in &observed {
        if entry.flags & ROUTER_OR_PROXY != 0 || gateway_addresses.contains(ip) {
            blocked.insert(entry.mac);
        }
    }
    let mut eligible = HashMap::new();
    let mut active_ipv4 = HashMap::<Mac, IpAddr>::new();
    let mut conflicting = HashSet::new();
    for (ip, entry) in observed {
        if entry.interface != interface
            || !valid_mac(entry.mac)
            || blocked.contains(&entry.mac)
            || !usable_address(ip)
            || !entry.freshness(Duration::ZERO).0
            || !direct_on_interface(ip, interface, routes)
        {
            continue;
        }
        if ip.is_ipv4()
            && entry.freshness(Duration::ZERO).1
            && active_ipv4
                .insert(entry.mac, ip)
                .is_some_and(|previous| previous != ip)
        {
            conflicting.insert(entry.mac);
        }
        if let Some(previous) = eligible.insert(ip, entry)
            && previous.mac != entry.mac
        {
            conflicting.extend([entry.mac, previous.mac]);
        }
    }
    eligible.retain(|_, entry| !conflicting.contains(&entry.mac));
    eligible
}

fn read_neighbors(interface: &str, buffer: &mut [u8]) -> io::Result<HashMap<IpAddr, Neighbor>> {
    let socket = RouteSocket::open(0)?;
    let mut active_ifindex = None;
    let mut local_macs = HashSet::new();
    socket.dump(18, 16, 16, buffer, |message| {
        let attrs = attributes::<4>(tail(message, 16)?)?;
        if attrs[3] == Some(interface.as_bytes())
            || attrs[3].and_then(|name| name.strip_suffix(&[0])) == Some(interface.as_bytes())
        {
            active_ifindex = Some(u32_at(message, 4)?);
        }
        if let Some(mac) = attrs[1].and_then(|mac| Mac::try_from(mac).ok()) {
            local_macs.insert(mac);
        }
        Ok(())
    })?;
    let interface_index = active_ifindex.ok_or_else(|| invalid("LAN interface is missing"))?;
    let mut routes = Vec::new();
    let mut gateways = HashSet::new();
    socket.dump(26, 24, 12, buffer, |message| {
        read_route(message, &mut routes, &mut gateways)?;
        if routes.len() + gateways.len() > MAX_ROUTES {
            return Err(invalid("too many routes to verify the LAN"));
        }
        Ok(())
    })?;
    let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    if hz <= 0 {
        return Err(invalid("cannot read kernel clock tick rate"));
    }
    let mut observed = Vec::new();
    socket.dump(30, 28, 12, buffer, |message| {
        let attr = attributes::<4>(tail(message, 12)?)?;
        let (Some(ip), Some(mac)) = (
            address(message[0], attr[1]),
            attr[2].and_then(|mac| Mac::try_from(mac).ok()),
        ) else {
            return Ok(());
        };
        let ifindex = u32_at(message, 4)?;
        let flags = message[10];
        if ifindex != interface_index && flags & ROUTER_OR_PROXY == 0 && !gateways.contains(&ip) {
            return Ok(());
        }
        if observed.len() >= MAX_NEIGHBORS {
            return Err(invalid("too many neighbors to verify the LAN"));
        }
        let confirmed = attr[3]
            .and_then(|info| u32_at(info, 0).ok())
            .map(|ticks| Duration::from_millis(u64::from(ticks) * 1000 / hz as u64));
        let state = u16::from_ne_bytes([message[8], message[9]]);
        observed.push((
            ip,
            Neighbor {
                interface: ifindex,
                mac,
                state,
                flags,
                confirmed,
            },
        ));
        Ok(())
    })?;
    Ok(select_entries(
        interface_index,
        &routes,
        &gateways,
        local_macs,
        observed,
    ))
}

fn read_route(
    message: &[u8],
    routes: &mut Vec<Route>,
    gateways: &mut HashSet<IpAddr>,
) -> io::Result<()> {
    let attrs = attributes::<19>(tail(message, 12)?)?;
    let family = message[0];
    let gateway = address(family, attrs[5]).or_else(|| via(attrs[18]));
    gateways.extend(gateway);
    if let Some(mut hops) = attrs[9] {
        while !hops.is_empty() {
            let (hop, remaining) = frame(hops, 8, u16_at(hops, 0)? as usize)?;
            let hop_attrs = attributes::<19>(&hop[8..])?;
            gateways.extend(address(family, hop_attrs[5]).or_else(|| via(hop_attrs[18])));
            hops = remaining;
        }
    }
    // Locally connected networks are represented by unicast routes in the main table.
    let table = attrs[15].map_or(Ok(u32::from(message[4])), |value| u32_at(value, 0))?;
    if table == 254
        && message[7] == 1
        && let Some(destination) = address(family, attrs[1])
        && let Ok(prefix) = IpNet::new(destination, message[1])
        && prefix.prefix_len() != 0
    {
        let interface = attrs[4].map(|data| u32_at(data, 0)).transpose()?;
        let direct =
            attrs[5].is_none() && attrs[9].is_none() && attrs[18].is_none() && interface.is_some();
        routes.push(Route {
            prefix,
            interface,
            direct,
        });
    }
    Ok(())
}

fn address(family: u8, data: Option<&[u8]>) -> Option<IpAddr> {
    let data = data?;
    match i32::from(family) {
        libc::AF_INET => Some(Ipv4Addr::from(<[u8; 4]>::try_from(data).ok()?).into()),
        libc::AF_INET6 => Some(Ipv6Addr::from(<[u8; 16]>::try_from(data).ok()?).into()),
        _ => None,
    }
}

fn via(data: Option<&[u8]>) -> Option<IpAddr> {
    let data = data?;
    address(u8::try_from(u16_at(data, 0).ok()?).ok()?, data.get(2..))
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn tail(data: &[u8], offset: usize) -> io::Result<&[u8]> {
    data.get(offset..)
        .ok_or_else(|| invalid("truncated route netlink message"))
}

fn u16_at(data: &[u8], offset: usize) -> io::Result<u16> {
    data.get(offset..offset + 2)
        .and_then(|value| value.try_into().ok())
        .map(u16::from_ne_bytes)
        .ok_or_else(|| invalid("truncated route netlink field"))
}

fn u32_at(data: &[u8], offset: usize) -> io::Result<u32> {
    data.get(offset..offset + 4)
        .and_then(|value| value.try_into().ok())
        .map(u32::from_ne_bytes)
        .ok_or_else(|| invalid("truncated route netlink field"))
}

fn frame(data: &[u8], header: usize, len: usize) -> io::Result<(&[u8], &[u8])> {
    if len < header || len > data.len() {
        return Err(invalid("invalid route netlink frame size"));
    }
    let aligned = (len + 3) & !3;
    let remaining = if len == data.len() {
        &[]
    } else {
        tail(data, aligned)?
    };
    Ok((&data[..len], remaining))
}

fn attributes<const N: usize>(mut data: &[u8]) -> io::Result<[Option<&[u8]>; N]> {
    let mut result = [None; N];
    while !data.is_empty() {
        let (attribute, remaining) = frame(data, 4, u16_at(data, 0)? as usize)?;
        let kind = usize::from(u16_at(attribute, 2)? & 0x3fff);
        if let Some(value) = result.get_mut(kind) {
            *value = Some(&attribute[4..]);
        }
        data = remaining;
    }
    Ok(result)
}

struct RouteSocket(OwnedFd);

impl RouteSocket {
    fn open(groups: u32) -> io::Result<Self> {
        let raw = unsafe {
            libc::socket(
                libc::AF_NETLINK,
                libc::SOCK_RAW | libc::SOCK_CLOEXEC | libc::SOCK_NONBLOCK,
                libc::NETLINK_ROUTE,
            )
        };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        let socket = Self(unsafe { OwnedFd::from_raw_fd(raw) });
        let mut local = kernel_address();
        local.nl_groups = groups;
        let code = unsafe {
            libc::bind(
                raw,
                (&raw const local).cast(),
                size_of::<libc::sockaddr_nl>() as libc::socklen_t,
            )
        };
        if code < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(socket)
        }
    }

    fn ready(&self, timeout: Duration) -> io::Result<bool> {
        let mut poll = libc::pollfd {
            fd: self.0.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        let result = unsafe {
            libc::poll(
                &mut poll,
                1,
                timeout.as_millis().min(i32::MAX as u128) as i32,
            )
        };
        if result < 0 {
            return Err(io::Error::last_os_error());
        }
        if poll.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL) != 0 {
            return Err(invalid("route netlink socket became unavailable"));
        }
        Ok(poll.revents & libc::POLLIN != 0)
    }

    fn receive(&self, buffer: &mut [u8], flags: i32) -> io::Result<usize> {
        let mut from = kernel_address();
        let mut addr_len = size_of::<libc::sockaddr_nl>() as libc::socklen_t;
        let result = unsafe {
            libc::recvfrom(
                self.0.as_raw_fd(),
                buffer.as_mut_ptr().cast(),
                buffer.len(),
                flags | libc::MSG_TRUNC,
                (&raw mut from).cast(),
                &mut addr_len,
            )
        };
        if result < 0 {
            return Err(io::Error::last_os_error());
        }
        if from.nl_pid != 0
            || from.nl_family != libc::AF_NETLINK as u16
            || result as usize > buffer.len()
        {
            return Err(invalid("invalid or truncated kernel netlink datagram"));
        }
        Ok(result as usize)
    }

    fn dump(
        &self,
        request: u16,
        response: u16,
        payload_len: usize,
        buffer: &mut [u8],
        mut handle: impl FnMut(&[u8]) -> io::Result<()>,
    ) -> io::Result<()> {
        let mut header = [0u8; 32];
        let len = 16 + payload_len;
        let sequence = u32::from(request);
        header[..4].copy_from_slice(&(len as u32).to_ne_bytes());
        header[4..6].copy_from_slice(&request.to_ne_bytes());
        header[6..8].copy_from_slice(&0x301u16.to_ne_bytes()); // REQUEST | ROOT | MATCH
        header[8..12].copy_from_slice(&sequence.to_ne_bytes());
        let kernel = kernel_address();
        let sent = unsafe {
            libc::sendto(
                self.0.as_raw_fd(),
                header.as_ptr().cast(),
                len,
                0,
                (&raw const kernel).cast(),
                size_of::<libc::sockaddr_nl>() as libc::socklen_t,
            )
        };
        if sent < 0 {
            return Err(io::Error::last_os_error());
        }
        let deadline = Instant::now() + Duration::from_secs(1);
        while let Some(remaining) = deadline.checked_duration_since(Instant::now()) {
            if !self.ready(remaining)? {
                break;
            }
            let len = self.receive(buffer, 0)?;
            let mut data = &buffer[..len];
            while !data.is_empty() {
                let (message, remaining) = frame(data, 16, u32_at(data, 0)? as usize)?;
                data = remaining;
                if u32_at(message, 8)? != sequence {
                    continue;
                }
                if u16_at(message, 6)? & 0x10 != 0 {
                    // DUMP_INTR
                    return Err(invalid("route netlink dump was interrupted"));
                }
                let payload = &message[16..];
                match u16_at(message, 4)? {
                    kind if kind == response => handle(payload)?,
                    3 if payload.is_empty() || u32_at(payload, 0)? == 0 => return Ok(()), // DONE
                    2 | 3 | 4 => return Err(invalid("kernel rejected or lost route netlink data")),
                    _ => {}
                }
            }
        }
        Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "route netlink dump timed out",
        ))
    }
}

fn kernel_address() -> libc::sockaddr_nl {
    let mut address: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
    address.nl_family = libc::AF_NETLINK as u16;
    address
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neighbor_selection_excludes_routes_proxy_macs_overlap_and_shared_ipv4() {
        let routes = [
            Route {
                prefix: "192.0.2.0/24".parse().unwrap(),
                interface: Some(2),
                direct: true,
            },
            Route {
                prefix: "2001:db8:1::/64".parse().unwrap(),
                interface: Some(2),
                direct: true,
            },
            Route {
                prefix: "192.0.2.15/32".parse().unwrap(),
                interface: Some(2),
                direct: false,
            },
            Route {
                prefix: "192.0.2.128/25".parse().unwrap(),
                interface: Some(3),
                direct: true,
            },
        ];
        let address = |ip: &str| ip.parse::<IpAddr>().unwrap();
        let entry = |ip, last, flags| {
            (
                address(ip),
                Neighbor {
                    interface: 2,
                    mac: [2, 0, 0, 0, 0, last],
                    flags,
                    state: REACHABLE,
                    confirmed: Some(Duration::ZERO),
                },
            )
        };
        let values = vec![
            entry("192.0.2.2", 2, 0),
            entry("2001:db8:1::2", 2, 0),
            entry("192.0.2.15", 3, 0),
            entry("192.0.2.150", 4, 0),
            entry("192.0.2.1", 5, 0),
            entry("2001:db8:1::5", 5, 0),
            entry("fe80::6", 6, ROUTER_OR_PROXY),
            entry("2001:db8:1::6", 6, 0),
            entry("192.0.2.7", 7, 0),
            entry("192.0.2.8", 7, 0),
            entry("2001:db8:1::7", 7, 0),
            entry("192.0.2.9", 9, 0),
            entry("192.0.2.9", 10, 0),
        ];
        let picked = select_entries(
            2,
            &routes,
            &HashSet::from([address("192.0.2.1")]),
            HashSet::new(),
            values,
        );
        assert_eq!(picked.len(), 2);
        assert_eq!(
            picked[&address("192.0.2.2")].mac,
            picked[&address("2001:db8:1::2")].mac
        );
    }

    #[test]
    fn stale_entries_can_be_suggested_but_cannot_be_confirmed() {
        let mut entry = Neighbor {
            interface: 2,
            mac: [2, 0, 0, 0, 0, 2],
            flags: 0,
            state: REACHABLE,
            confirmed: Some(Duration::from_secs(59)),
        };
        assert_eq!(entry.freshness(Duration::ZERO), (true, true));
        assert_eq!(entry.freshness(Duration::from_secs(2)), (false, false));
        entry.state = STALE;
        assert_eq!(entry.freshness(Duration::from_secs(2)), (true, false));
        assert_eq!(entry.freshness(Duration::from_secs(250)), (false, false));
        entry.confirmed = None;
        assert_eq!(entry.freshness(Duration::ZERO), (false, false));
    }

    #[test]
    fn truncated_netlink_frames_fail_without_reusing_timing() {
        assert!(attributes::<4>(&[4, 0, 1]).is_err());
        assert!(frame(&[0; 12], 16, 12).is_err());
        assert!(attributes::<4>(&[255, 0, 1, 0]).is_err());
    }
}
