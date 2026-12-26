// Copyright (c) 2026, https://blog.03k.org. All rights reserved.

use crate::types::{ConnRecord, RecordKind, Transport, now_epoch_ms};
use arc_swap::ArcSwap;
use serde::ser::{Serialize, SerializeMap, Serializer};
use std::collections::{BTreeSet, HashMap};
use std::net::IpAddr;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::time::Duration;

#[derive(Clone, PartialEq, Eq, Hash)]
struct AggKey {
    client: IpAddr,
    device_id: Option<u32>,
    transport: Transport,
    domain: String,
}

impl AggKey {
    fn of(rec: &ConnRecord) -> Self {
        Self {
            client: rec.src.0,
            device_id: rec.device_id(),
            transport: rec.transport,
            domain: rec.display_domain(),
        }
    }
}

#[derive(Clone)]
struct AggRow {
    first_ms: u64,
    last_ms: u64,
    up: u64,
    down: u64,
    conns: u64,
    dports: BTreeSet<u16>,
    sniffs: BTreeSet<&'static str>,
    inbounds: BTreeSet<&'static str>,

    head: Option<String>,
}

impl AggRow {
    fn new(now: u64) -> Self {
        Self {
            first_ms: now,
            last_ms: now,
            up: 0,
            down: 0,
            conns: 0,
            dports: BTreeSet::new(),
            sniffs: BTreeSet::new(),
            inbounds: BTreeSet::new(),
            head: None,
        }
    }
}

#[derive(Default)]
struct AggRows {
    values: HashMap<AggKey, AggRow>,
    revision: u64,
}

pub struct AggTable {
    rows: Mutex<AggRows>,
    window: Duration,
    json: ArcSwap<String>,
}

impl AggTable {
    pub fn new(window: Duration) -> Self {
        Self {
            rows: Mutex::new(AggRows::default()),
            window,
            json: ArcSwap::from_pointee("[]".to_string()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, AggRows> {
        self.rows.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Returns whether this delta was the first counted for this connection.
    pub fn fold(&self, rec: &ConnRecord, fu: u64, fd: u64) -> bool {
        if fu == 0 && fd == 0 {
            return false;
        }
        let now = now_epoch_ms();
        let key = AggKey::of(rec);
        let first = !rec.agg_counted.swap(true, Ordering::Relaxed);
        let sniff = rec.proto.as_str();
        let inbound = if rec.kind == RecordKind::Internal {
            "internal"
        } else {
            rec.inbound.as_str()
        };

        let head = rec.head_hex();
        let mut rows = self.lock();
        let row = rows.values.entry(key).or_insert_with(|| AggRow::new(now));
        row.up += fu;
        row.down += fd;
        row.last_ms = now;
        if first {
            row.conns += 1;
        }
        row.dports.insert(rec.dst.1);
        row.sniffs.insert(sniff);
        row.inbounds.insert(inbound);
        if let Some(head) = head {
            let previous = row.head.replace(head);
            drop(rows);
            drop(previous);
        }
        first
    }

    pub fn rebuild(&self, max_rows: usize) {
        let (revision, snapshot) = self.snapshot_rows(max_rows);
        self.publish(revision, Arc::new(serialize(&snapshot)));
    }

    fn snapshot_rows(&self, max_rows: usize) -> (u64, HashMap<AggKey, AggRow>) {
        let mut rows = self.lock();
        prune_rows(&mut rows.values, self.window, max_rows);
        rows.revision += 1;
        (rows.revision, rows.values.clone())
    }

    fn publish(&self, revision: u64, snapshot: Arc<String>) {
        let rows = self.lock();
        if rows.revision != revision {
            return;
        }
        let previous = self.json.swap(snapshot);
        drop(rows);
        drop(previous);
    }

    pub fn prune(&self, max_rows: usize) {
        let mut rows = self.lock();
        prune_rows(&mut rows.values, self.window, max_rows);
    }

    /// A manager request only needs totals for the current reporting window.
    pub fn device_activity(&self) -> HashMap<u32, (u64, u64)> {
        let mut totals = HashMap::<u32, (u64, u64)>::new();
        let now = now_epoch_ms();
        let window = self.window.as_millis() as u64;
        for (key, row) in &self.lock().values {
            if let Some(id) = key.device_id
                && now.saturating_sub(row.last_ms) < window
            {
                let summary = totals.entry(id).or_default();
                summary.0 = summary.0.saturating_add(row.up).saturating_add(row.down);
                summary.1 = summary.1.max(row.last_ms);
            }
        }
        totals
    }

    pub fn snapshot_json(&self) -> Arc<String> {
        self.json.load_full()
    }

    pub fn clear(&self) {
        let mut rows = self.lock();
        rows.revision += 1;
        let removed = std::mem::take(&mut rows.values);
        let previous = self.json.swap(Arc::new("[]".to_string()));
        drop(rows);
        drop(removed);
        drop(previous);
    }

    pub fn len(&self) -> usize {
        self.lock().values.len()
    }

    pub fn is_empty(&self) -> bool {
        self.lock().values.is_empty()
    }

    #[cfg(test)]
    fn age_rows_ms(&self, ms: u64) {
        for r in self.lock().values.values_mut() {
            r.last_ms = r.last_ms.saturating_sub(ms);
        }
    }
}

fn prune_rows(rows: &mut HashMap<AggKey, AggRow>, window: Duration, max_rows: usize) {
    let now = now_epoch_ms();
    let window_ms = window.as_millis() as u64;
    rows.retain(|_, r| now.saturating_sub(r.last_ms) < window_ms);
    if rows.len() > max_rows {
        let removed: Vec<AggKey> = {
            let mut by_recency: Vec<_> = rows.iter().map(|(key, row)| (key, row.last_ms)).collect();
            by_recency.select_nth_unstable_by_key(max_rows, |entry| std::cmp::Reverse(entry.1));
            by_recency[max_rows..]
                .iter()
                .map(|&(key, _)| key.clone())
                .collect()
        };
        for key in removed {
            rows.remove(&key);
        }
    }
}

fn serialize(rows: &HashMap<AggKey, AggRow>) -> String {
    let mut items: Vec<RowOut<'_>> = rows.iter().map(|(k, r)| RowOut { k, r }).collect();
    items.sort_unstable_by_key(|x| std::cmp::Reverse(x.r.last_ms));
    serde_json::to_string(&items).unwrap_or_else(|_| "[]".into())
}

struct RowOut<'a> {
    k: &'a AggKey,
    r: &'a AggRow,
}

impl Serialize for RowOut<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let (k, r) = (self.k, self.r);
        let mut m = s.serialize_map(Some(13))?;
        m.serialize_entry("client", &DisplayStr(&k.client))?;
        m.serialize_entry("client_device_id", &k.device_id)?;
        m.serialize_entry("conns", &r.conns)?;
        m.serialize_entry("domain", &k.domain)?;
        m.serialize_entry("down", &r.down)?;
        m.serialize_entry("dport", &r.dports)?;
        m.serialize_entry("head", &r.head)?;
        m.serialize_entry("inbound", &r.inbounds)?;
        m.serialize_entry("last_seen", &r.last_ms)?;
        m.serialize_entry("sniff", &SniffOut(&r.sniffs))?;
        m.serialize_entry("transport", k.transport.as_str())?;
        m.serialize_entry("ts", &r.first_ms)?;
        m.serialize_entry("up", &r.up)?;
        m.end()
    }
}

struct DisplayStr<'a, T: std::fmt::Display>(&'a T);

impl<T: std::fmt::Display> Serialize for DisplayStr<'_, T> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self.0)
    }
}

struct SniffOut<'a>(&'a BTreeSet<&'static str>);

impl Serialize for SniffOut<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let concrete = self.0.iter().any(|v| !v.is_empty());
        s.collect_seq(self.0.iter().filter(|v| !concrete || !v.is_empty()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{ConnId, InboundKind, SniffedProto};
    use std::sync::Arc;

    fn rec(client: &str, dport: u16, domain: Option<&str>) -> Arc<ConnRecord> {
        Arc::new(
            ConnRecord::new(
                ConnId(1),
                (client.parse().unwrap(), 1234),
                ("1.2.3.4".parse().unwrap(), dport),
                SniffedProto::Tls,
                domain.map(str::to_string),
            )
            .with_inbound(InboundKind::TProxy, Transport::Tcp),
        )
    }

    fn parse(t: &AggTable) -> Vec<serde_json::Value> {
        serde_json::from_str(&t.snapshot_json()).unwrap()
    }

    #[test]
    fn reused_address_does_not_reassign_old_bytes() {
        let table = AggTable::new(Duration::from_secs(60));
        let first = rec("192.0.2.1", 443, Some("fixture.test"));
        let second = rec("192.0.2.1", 443, Some("fixture.test"));
        first.device_id.set(Some(1)).unwrap();
        second.device_id.set(Some(2)).unwrap();
        table.fold(&first, 10, 0);
        table.fold(&second, 20, 0);
        table.fold(&first, 5, 0);
        table.rebuild(10);
        let rows = parse(&table);
        assert_eq!(rows.len(), 2);
        assert_eq!(table.device_activity()[&1].0, 15);
        assert_eq!(table.device_activity()[&2].0, 20);
        for (id, up) in [(1, 15), (2, 20)] {
            let row = rows.iter().find(|r| r["client_device_id"] == id).unwrap();
            assert_eq!(row["up"], up);
            assert_eq!(row["conns"], 1);
        }
    }

    #[test]
    fn an_older_rebuild_cannot_replace_a_newer_snapshot_or_undo_clear() {
        let table = AggTable::new(Duration::from_secs(60));
        let record = rec("192.0.2.1", 443, Some("fixture.test"));
        table.fold(&record, 1, 0);
        let (revision, snapshot) = table.snapshot_rows(10);
        table.fold(&record, 2, 0);
        table.rebuild(10);
        table.publish(revision, Arc::new(serialize(&snapshot)));
        assert_eq!(parse(&table)[0]["up"], 3);

        let (revision, snapshot) = table.snapshot_rows(10);
        table.clear();
        table.publish(revision, Arc::new(serialize(&snapshot)));
        assert!(parse(&table).is_empty());
    }

    fn serialize_via_value(rows: &HashMap<AggKey, AggRow>) -> String {
        let mut items: Vec<(&AggKey, &AggRow)> = rows.iter().collect();
        items.sort_unstable_by_key(|x| std::cmp::Reverse(x.1.last_ms));
        let arr: Vec<serde_json::Value> = items.iter().map(|(k, r)| row_json(k, r)).collect();
        serde_json::to_string(&arr).unwrap_or_else(|_| "[]".into())
    }

    fn row_json(k: &AggKey, r: &AggRow) -> serde_json::Value {
        let mut sniff: Vec<&&str> = r.sniffs.iter().filter(|s| !s.is_empty()).collect();
        if sniff.is_empty() {
            sniff = r.sniffs.iter().collect();
        }
        serde_json::json!({
            "client": k.client.to_string(),
            "client_device_id": k.device_id,
            "transport": k.transport.as_str(),
            "dport": r.dports.iter().collect::<Vec<_>>(),
            "domain": k.domain,
            "ts": r.first_ms,
            "last_seen": r.last_ms,
            "conns": r.conns,
            "up": r.up,
            "down": r.down,
            "sniff": sniff,
            "inbound": r.inbounds.iter().collect::<Vec<_>>(),
            "head": r.head,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn row(
        last_ms: u64,
        up: u64,
        down: u64,
        conns: u64,
        dports: &[u16],
        sniffs: &[&'static str],
        inbounds: &[&'static str],
        head: Option<&str>,
    ) -> AggRow {
        AggRow {
            first_ms: last_ms.saturating_sub(1_000),
            last_ms,
            up,
            down,
            conns,
            dports: dports.iter().copied().collect(),
            sniffs: sniffs.iter().copied().collect(),
            inbounds: inbounds.iter().copied().collect(),
            head: head.map(str::to_string),
        }
    }

    fn key(client: &str, transport: Transport, domain: &str) -> AggKey {
        AggKey {
            client: client.parse().unwrap(),
            device_id: None,
            transport,
            domain: domain.to_string(),
        }
    }

    #[test]
    fn typed_serialize_is_byte_identical_to_value_reference() {
        let mut rows = HashMap::new();
        rows.insert(
            key("10.0.0.1", Transport::Tcp, "example.com"),
            row(
                1_700_000_000_500,
                1500,
                90_000,
                3,
                &[80, 443],
                &["tls"],
                &["tproxy"],
                None,
            ),
        );
        rows.insert(
            key("fd00::1", Transport::Udp, "we\"ird\\name\u{1}\t.例子.test"),
            row(
                1_700_000_000_400,
                1,
                2,
                1,
                &[443],
                &["", "quic"],
                &["socks5", "tproxy"],
                Some("c0ffee00"),
            ),
        );
        rows.insert(
            key("192.168.1.9", Transport::Udp, "1.2.3.4"),
            row(
                1_700_000_000_300,
                0,
                u64::MAX,
                u64::MAX,
                &[53, 3478, 65535],
                &[""],
                &["internal"],
                Some(""),
            ),
        );
        rows.insert(
            key("::ffff:10.1.2.3", Transport::Tcp, ""),
            row(1_700_000_000_200, 7, 0, 0, &[], &[], &[], None),
        );
        rows.insert(
            key("2001:db8::abcd", Transport::Tcp, "a.b"),
            row(
                1_700_000_000_100,
                42,
                42,
                2,
                &[8443],
                &["http", "RealIP", "tls"],
                &["http"],
                Some("16030100"),
            ),
        );

        let typed = serialize(&rows);
        assert_eq!(
            typed,
            serialize_via_value(&rows),
            "typed serializer drifted from the Value reference"
        );

        let arr: Vec<serde_json::Value> = serde_json::from_str(&typed).unwrap();
        assert_eq!(arr.len(), 5);
        assert_eq!(arr[0]["domain"], "example.com");
        assert_eq!(arr[4]["domain"], "a.b");

        let empty = HashMap::new();
        assert_eq!(serialize(&empty), serialize_via_value(&empty));
        assert_eq!(serialize(&empty), "[]");
    }

    #[test]
    fn folds_same_triple_into_one_row() {
        let t = AggTable::new(Duration::from_secs(3600));
        let a = rec("10.0.0.1", 443, Some("ex.com"));
        let b = rec("10.0.0.1", 80, Some("ex.com"));
        a.add_up(100);
        a.add_down(200);
        b.add_up(50);
        t.fold(&a, 100, 200);
        t.fold(&b, 50, 0);
        t.rebuild(5000);
        let arr = parse(&t);
        assert_eq!(arr.len(), 1, "same (client,transport,domain) merges");
        assert_eq!(arr[0]["up"], 150);
        assert_eq!(arr[0]["down"], 200);
        assert_eq!(arr[0]["conns"], 2);
        assert_eq!(arr[0]["domain"], "ex.com");
        assert_eq!(arr[0]["transport"], "tcp");

        let dports = arr[0]["dport"].as_array().unwrap();
        assert_eq!(dports.len(), 2);
        assert_eq!(dports[0], 80);
        assert_eq!(dports[1], 443);
        assert_eq!(arr[0]["sniff"][0], "tls");
        assert_eq!(arr[0]["inbound"][0], "tproxy");
        assert!(
            arr[0].get("chains").is_none(),
            "proxy chain removed from aggregate record"
        );
    }

    #[test]
    fn different_client_domain_or_transport_splits_rows() {
        let t = AggTable::new(Duration::from_secs(3600));
        let a = rec("10.0.0.1", 443, Some("ex.com"));
        let b = rec("10.0.0.1", 443, Some("other.com"));
        let c = rec("10.0.0.2", 443, Some("ex.com"));
        let mut d = ConnRecord::new(
            ConnId(9),
            ("10.0.0.1".parse().unwrap(), 1234),
            ("1.2.3.4".parse().unwrap(), 443),
            SniffedProto::Quic,
            Some("ex.com".into()),
        );
        d.transport = Transport::Udp;
        let d = Arc::new(d);
        t.fold(&a, 10, 0);
        t.fold(&b, 10, 0);
        t.fold(&c, 10, 0);
        t.fold(&d, 10, 0);
        t.rebuild(5000);
        assert_eq!(parse(&t).len(), 4);
    }

    #[test]
    fn pure_ip_domain_falls_back_to_dst_ip() {
        let t = AggTable::new(Duration::from_secs(3600));
        let a = rec("10.0.0.1", 443, None);
        t.fold(&a, 10, 0);
        t.rebuild(5000);
        assert_eq!(parse(&t)[0]["domain"], "1.2.3.4");
    }

    #[test]
    fn zero_delta_fold_is_noop() {
        let t = AggTable::new(Duration::from_secs(3600));
        let a = rec("10.0.0.1", 443, Some("ex.com"));
        t.fold(&a, 0, 0);
        t.rebuild(5000);
        assert!(parse(&t).is_empty(), "no delta, no row");
    }

    #[test]
    fn rolling_window_expires_idle_rows() {

        let t = AggTable::new(Duration::from_millis(100));
        let a = rec("10.0.0.1", 443, Some("ex.com"));
        t.fold(&a, 10, 0);
        t.age_rows_ms(5000);
        t.rebuild(5000);
        assert!(parse(&t).is_empty());
        assert_eq!(t.len(), 0);
    }

    #[test]
    fn prune_expires_rows_without_reserializing() {
        let t = AggTable::new(Duration::from_millis(100));
        let a = rec("10.0.0.1", 443, Some("ex.com"));
        t.fold(&a, 10, 0);
        t.rebuild(5000);
        assert_eq!(parse(&t).len(), 1);
        t.age_rows_ms(5000);
        t.prune(5000);
        assert_eq!(t.len(), 0, "prune should evict expired rows");
        assert_eq!(
            parse(&t).len(),
            1,
            "prune does not rebuild JSON (old snapshot kept, refreshed only on rebuild)"
        );
        t.rebuild(5000);
        assert!(parse(&t).is_empty());
    }

    #[test]
    fn max_rows_caps_by_recency() {
        let t = AggTable::new(Duration::from_secs(3600));
        let now = now_epoch_ms();
        for i in 0..5u64 {
            let dom = format!("ex{i}.com");
            let r = rec("10.0.0.1", 443, Some(dom.as_str()));
            t.fold(&r, 10, 0);
            t.lock().values.get_mut(&AggKey::of(&r)).unwrap().last_ms = now.saturating_sub(5 - i);
        }
        t.rebuild(5);
        assert_eq!(parse(&t).len(), 5);
        t.rebuild(3);
        let snapshot = parse(&t);
        assert_eq!(snapshot.len(), 3);
        assert_eq!(snapshot[0]["domain"], "ex4.com");
        assert_eq!(snapshot[1]["domain"], "ex3.com");
        assert_eq!(snapshot[2]["domain"], "ex2.com");
        t.rebuild(0);
        assert!(t.is_empty());
        assert!(parse(&t).is_empty());
    }

    #[test]
    fn head_hex_exported_and_overwritten_by_newer() {
        let t = AggTable::new(Duration::from_secs(3600));
        let a = Arc::new(ConnRecord::new(
            ConnId(1),
            ("10.0.0.1".parse().unwrap(), 1),
            ("1.2.3.4".parse().unwrap(), 443),
            SniffedProto::RealIp,
            None,
        ));
        a.set_head(&[0xaa, 0xbb]);
        t.fold(&a, 10, 0);
        let b = Arc::new(ConnRecord::new(
            ConnId(2),
            ("10.0.0.1".parse().unwrap(), 2),
            ("1.2.3.4".parse().unwrap(), 443),
            SniffedProto::RealIp,
            None,
        ));
        t.fold(&b, 10, 0);
        t.rebuild(5000);
        assert_eq!(parse(&t)[0]["head"], "aabb");
        b.set_head(&[0xcc, 0xdd]);
        t.fold(&b, 10, 0);
        t.rebuild(5000);
        let arr = parse(&t);
        assert_eq!(arr[0]["sniff"][0], "RealIP");
        assert_eq!(arr[0]["head"], "ccdd");
    }

    #[test]
    fn empty_sniff_dropped_when_concrete_value_present() {
        let t = AggTable::new(Duration::from_secs(3600));

        let unk = Arc::new(ConnRecord::new(
            ConnId(1),
            ("10.0.0.1".parse().unwrap(), 1),
            ("1.2.3.4".parse().unwrap(), 443),
            SniffedProto::Unknown,
            Some("ex.com".into()),
        ));
        let tls = Arc::new(ConnRecord::new(
            ConnId(2),
            ("10.0.0.1".parse().unwrap(), 2),
            ("1.2.3.4".parse().unwrap(), 443),
            SniffedProto::Tls,
            Some("ex.com".into()),
        ));
        t.fold(&unk, 10, 0);
        t.fold(&tls, 10, 0);
        t.rebuild(5000);
        let arr = parse(&t);
        let sniff = arr[0]["sniff"].as_array().unwrap();
        assert_eq!(sniff.len(), 1, "empty value replaced by concrete value");
        assert_eq!(sniff[0], "tls");
    }

    #[test]
    fn only_empty_sniff_kept_as_empty() {
        let t = AggTable::new(Duration::from_secs(3600));
        let unk = Arc::new(ConnRecord::new(
            ConnId(1),
            ("10.0.0.1".parse().unwrap(), 1),
            ("1.2.3.4".parse().unwrap(), 443),
            SniffedProto::Unknown,
            None,
        ));
        t.fold(&unk, 10, 0);
        t.rebuild(5000);
        let arr = parse(&t);
        assert_eq!(arr[0]["sniff"][0], "");
    }

    #[test]
    fn clear_empties() {
        let t = AggTable::new(Duration::from_secs(3600));
        let a = rec("10.0.0.1", 443, Some("ex.com"));
        t.fold(&a, 10, 0);
        t.clear();
        assert!(parse(&t).is_empty());
        assert_eq!(*t.snapshot_json(), "[]");
    }
}
