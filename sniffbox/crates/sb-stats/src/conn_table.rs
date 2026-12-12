// Copyright (c) 2026, https://blog.03k.org. All rights reserved.

use crate::types::{ConnId, ConnRecord, now_epoch_ms};
use crossbeam_utils::CachePadded;
use dashmap::DashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

pub struct ConnIdGen {
    base: u64,
    next: CachePadded<AtomicU64>,
}

const CONN_ID_SEQ_BITS: u32 = 40;
const CONN_ID_SEQ_MASK: u64 = (1 << CONN_ID_SEQ_BITS) - 1;

impl ConnIdGen {
    pub fn new() -> Self {
        Self::with_seed(boot_seed24())
    }

    pub fn with_seed(seed24: u32) -> Self {
        Self {
            base: u64::from(seed24 & 0x00FF_FFFF) << CONN_ID_SEQ_BITS,
            next: CachePadded::new(AtomicU64::new(1)),
        }
    }

    pub fn next_id(&self) -> ConnId {
        let seq = self.next.fetch_add(1, Ordering::Relaxed) & CONN_ID_SEQ_MASK;
        ConnId(self.base | seq)
    }
}

fn boot_seed24() -> u32 {
    use std::io::Read;
    let mut b = [0u8; 3];
    if std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut b))
        .is_ok()
    {
        return u32::from(b[0]) << 16 | u32::from(b[1]) << 8 | u32::from(b[2]);
    }
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u32)
        .unwrap_or(0)
        & 0x00FF_FFFF
}

impl Default for ConnIdGen {
    fn default() -> Self {
        Self::new()
    }
}

type DeviceLookup = Box<dyn Fn(std::net::IpAddr) -> Option<u32> + Send + Sync>;

pub struct ConnTable {
    device_lookup: std::sync::OnceLock<DeviceLookup>,
    inner: DashMap<ConnId, Arc<ConnRecord>>,
    started: Instant,

    started_epoch_ms: u64,
}

impl ConnTable {
    pub fn new() -> Self {
        Self {
            device_lookup: Default::default(),
            inner: DashMap::new(),
            started: Instant::now(),
            started_epoch_ms: now_epoch_ms(),
        }
    }

    pub fn now_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }

    pub fn started_epoch_ms(&self) -> u64 {
        self.started_epoch_ms
    }

    pub fn clear(&self) {
        self.inner.clear();
    }

    pub fn len(&self) -> usize {
        self.inner.len()
    }

    pub fn is_empty(&self) -> bool {
        self.inner.is_empty()
    }

    pub fn set_device_lookup(&self, lookup: impl Fn(std::net::IpAddr) -> Option<u32> + Send + Sync + 'static) {
        let _ = self.device_lookup.set(Box::new(lookup));
    }

    pub fn insert(&self, rec: Arc<ConnRecord>) -> ConnId {
        rec.device_id.get_or_init(|| self.device_lookup.get().and_then(|lookup| lookup(rec.src.0)));
        let id = rec.id;
        rec.last_seen_ms.store(self.now_ms(), Ordering::Relaxed);
        self.inner.insert(id, rec);
        id
    }

    pub fn get(&self, id: ConnId) -> Option<Arc<ConnRecord>> {
        self.inner.get(&id).map(|e| Arc::clone(e.value()))
    }

    pub fn touch(&self, id: ConnId) {
        if let Some(r) = self.inner.get(&id) {
            r.last_seen_ms.store(self.now_ms(), Ordering::Relaxed);
        }
    }

    pub fn remove(&self, id: ConnId) -> Option<Arc<ConnRecord>> {
        self.inner.remove(&id).map(|(_, v)| v)
    }

    pub fn close(&self, id: ConnId) {
        if let Some(r) = self.inner.get(&id) {
            r.closed_ms.store(self.now_ms().max(1), Ordering::Relaxed);
            r.last_seen_ms.store(self.now_ms(), Ordering::Relaxed);
        }
    }

    pub fn snapshot(&self) -> Vec<Arc<ConnRecord>> {
        self.inner.iter().map(|e| Arc::clone(e.value())).collect()
    }

    pub fn sweep_stale(&self, stale_after: Duration) -> usize {
        self.sweep_with_close_grace(stale_after, Duration::from_secs(5))
    }

    /// Return retired records too so the caller can settle their final bytes.
    pub fn snapshot_and_reap(&self) -> Vec<Arc<ConnRecord>> {
        let mut records = Vec::new();
        self.inner.retain(|_, rec| {
            let orphan = Arc::strong_count(rec) == 1;
            let closed = rec.closed_ms.load(Ordering::Relaxed) != 0;
            if orphan && !closed {
                rec.closed_ms.store(self.now_ms().max(1), Ordering::Relaxed);
            }
            records.push(Arc::clone(rec));
            !orphan && !closed
        });
        records
    }

    pub fn remove_closed(&self) {
        self.inner
            .retain(|_, rec| rec.closed_ms.load(Ordering::Relaxed) == 0);
    }

    pub fn sweep_with_close_grace(&self, stale_after: Duration, closed_grace: Duration) -> usize {
        let now = self.now_ms();
        let stale_h = stale_after.as_millis() as u64;
        let close_h = closed_grace.as_millis() as u64;
        let dead: Vec<ConnId> = self
            .inner
            .iter()
            .filter(|e| {
                let r = e.value();
                let closed = r.closed_ms.load(Ordering::Relaxed);
                if closed != 0 {
                    now.saturating_sub(closed) >= close_h
                } else {
                    now.saturating_sub(r.last_seen_ms.load(Ordering::Relaxed)) > stale_h
                }
            })
            .map(|e| *e.key())
            .collect();
        for id in &dead {
            self.inner.remove(id);
        }
        dead.len()
    }
}

impl Default for ConnTable {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::SniffedProto;

    fn rec(id: u64) -> Arc<ConnRecord> {
        Arc::new(ConnRecord::new(
            ConnId(id),
            ("10.0.0.1".parse().unwrap(), 1000),
            ("1.2.3.4".parse().unwrap(), 443),
            SniffedProto::Tls,
            Some("example.com".into()),
        ))
    }

    #[test]
    fn device_is_captured_at_insertion_once() {
        let table = ConnTable::new();
        let owner = Arc::new(AtomicU64::new(5));
        let current = owner.clone();
        table.set_device_lookup(move |_| Some(current.load(Ordering::Relaxed) as u32));
        let first = rec(1);
        let second = rec(2);
        table.insert(first.clone());
        owner.store(7, Ordering::Relaxed);
        table.insert(second.clone());
        assert_eq!(first.device_id.get(), Some(&Some(5)));
        assert_eq!(second.device_id.get(), Some(&Some(7)));
    }

    #[test]
    fn id_gen_seq_is_monotonic_within_boot() {
        let g = ConnIdGen::with_seed(0);
        assert_eq!(g.next_id(), ConnId(1));
        assert_eq!(g.next_id(), ConnId(2));
        assert_eq!(g.next_id(), ConnId(3));
    }

    #[test]
    fn distinct_boot_seeds_produce_disjoint_ids() {
        let g1 = ConnIdGen::with_seed(1);
        let g2 = ConnIdGen::with_seed(2);
        let a = g1.next_id().0;
        let b = g2.next_id().0;
        assert_ne!(a, b);
        assert_eq!(a >> 40, 1);
        assert_eq!(b >> 40, 2);
        assert_eq!(a & ((1 << 40) - 1), 1);
        assert_eq!(b & ((1 << 40) - 1), 1);
    }

    #[tokio::test]
    async fn insert_snapshot_remove() {
        let t = ConnTable::new();
        t.insert(rec(1));
        t.insert(rec(2));
        assert_eq!(t.len(), 2);
        let snap = t.snapshot();
        assert_eq!(snap.len(), 2);
        assert!(t.remove(ConnId(1)).is_some());
        assert_eq!(t.len(), 1);
    }

    #[tokio::test]
    async fn sweep_removes_stale() {
        let t = ConnTable::new();
        t.insert(rec(1));
        tokio::time::sleep(Duration::from_millis(30)).await;

        t.insert(rec(2));
        let removed = t.sweep_stale(Duration::from_millis(20));
        assert_eq!(removed, 1);
        assert!(t.get(ConnId(1)).is_none());
        assert!(t.get(ConnId(2)).is_some());
    }

    #[tokio::test]
    async fn active_record_survives_long_grace_sweep() {
        let t = ConnTable::new();
        t.insert(rec(1));

        tokio::time::sleep(Duration::from_millis(100)).await;
        let removed = t.sweep_with_close_grace(Duration::from_secs(86_400), Duration::from_secs(5));
        assert_eq!(removed, 0, "active record incorrectly swept");
        assert!(t.get(ConnId(1)).is_some());
    }

    #[test]
    fn snapshot_and_reap_keeps_owned_connections_and_returns_retired_records() {
        let t = ConnTable::new();
        t.insert(rec(1));
        let live = rec(2);
        t.insert(Arc::clone(&live));
        t.insert(rec(3));
        t.close(ConnId(1));

        let records = t.snapshot_and_reap();
        assert_eq!(records.len(), 3);
        assert_eq!(t.len(), 1);
        assert!(t.get(live.id).is_some());
        assert!(t.get(ConnId(1)).is_none());
        assert!(t.get(ConnId(3)).is_none());
    }

    #[tokio::test]
    async fn touch_refreshes_last_seen() {
        let t = ConnTable::new();
        let r = rec(1);
        t.insert(Arc::clone(&r));
        tokio::time::sleep(Duration::from_millis(20)).await;
        let t1 = r.last_seen_ms.load(Ordering::Relaxed);
        t.touch(ConnId(1));
        let t2 = r.last_seen_ms.load(Ordering::Relaxed);
        assert!(t2 > t1);
    }
}
