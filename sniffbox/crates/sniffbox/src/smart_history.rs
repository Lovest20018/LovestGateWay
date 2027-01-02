// Copyright (c) 2026, https://blog.03k.org. All rights reserved.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

pub const HISTORY_EPOCH: i64 = 1_735_689_600; // 2025-01-01T00:00:00Z
pub const HOUR_SPAN: i64 = 3600;
pub const RETENTION_SECS: i64 = 7 * 24 * HOUR_SPAN;
pub const HALF_LIFE_SECS: f64 = 12.0 * HOUR_SPAN as f64;
pub const FLUSH_INTERVAL_SECS: i64 = 15 * 60;
pub const FLUSH_LIMIT: usize = 256;
pub const PENDING_LIMIT: usize = 4096;
pub const HOLD_BACK_SECS: i64 = 15;
pub const CLUSTER_GAP_SECS: i64 = 10;
pub const CLUSTER_HOLD_LIMIT: i64 = 120;
pub const OUTAGE_MIN_NODES: usize = 5;
pub const GRACE_SECS: i64 = 15;
pub const DEDUP_WINDOW: i64 = 60;
pub const QUICK_WINDOW: i64 = 5;
pub const MIN_SCORE_TESTS: usize = 3;
pub const SHRINK_TESTS: f64 = 3.0;
pub const SHRINK_PRIOR: f64 = 60.0;
pub const SPIKE_RATIO: u32 = 2;
pub const SPIKE_MARGIN_MS: u32 = 100;
pub const SWING_FLOOR_MS: f64 = 150.0;
pub const SPIKE_SCALE: f64 = 0.2;
pub const RANK_OFFSET_MS: f64 = 100.0;
pub const PENALTY_WEIGHT: f64 = 0.2;
pub const AVAILABILITY_POWER: f64 = 2.0;
pub const FLAKY_MIN_FAILURES: usize = 2;
pub const FLAKY_PERCENT: usize = 3;

const SCHEMA_VERSION: u32 = 1;
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_ENTRIES: usize = 4096;
const MAX_BUCKET_MS: u32 = 0x1fff; // 8191 ms
const MAX_BUCKET_COUNT: usize = 0x3f; // 63

pub fn state_path() -> PathBuf {
    std::env::var_os("SNIFFBOX_SMART_HISTORY")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/tmp/sniffbox.smarthistory.json"))
}

pub fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SmartSensitivity {
    Lazy,
    #[default]
    Balanced,
    Active,
}

impl SmartSensitivity {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "lazy" => Self::Lazy,
            "active" => Self::Active,
            _ => Self::Balanced,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lazy => "lazy",
            Self::Balanced => "balanced",
            Self::Active => "active",
        }
    }

    pub fn tolerance(self) -> f64 {
        match self {
            Self::Lazy => 1.25,
            Self::Balanced => 1.15,
            Self::Active => 1.05,
        }
    }

    pub fn ratio(self) -> f64 {
        match self {
            Self::Lazy | Self::Balanced => 2.0,
            Self::Active => 1.6,
        }
    }

    pub fn margin(self) -> u32 {
        match self {
            Self::Lazy | Self::Balanced => 100,
            Self::Active => 60,
        }
    }

    pub fn entry(self) -> bool {
        match self {
            Self::Lazy | Self::Balanced => true,
            Self::Active => false,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SmartScope {
    #[default]
    Global,
    PerSub,
    SingleSub,
}

impl SmartScope {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "per_sub" => Self::PerSub,
            "single_sub" => Self::SingleSub,
            _ => Self::Global,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Global => "global",
            Self::PerSub => "per_sub",
            Self::SingleSub => "single_sub",
        }
    }
}

/// Resolve the subscription prefix for a node name (`{Sub}_...`), preferring the
/// longest matching configured subscription name so names containing `_` stay unambiguous.
pub fn subscription_of<'a>(node: &'a str, known_subs: &'a [String]) -> Option<&'a str> {
    if !known_subs.is_empty() {
        let mut best: Option<&'a str> = None;
        for sub in known_subs {
            if sub.is_empty() {
                continue;
            }
            if node.len() > sub.len()
                && node.starts_with(sub.as_str())
                && node.as_bytes()[sub.len()] == b'_'
                && best.is_none_or(|b| sub.len() > b.len())
            {
                best = Some(sub.as_str());
            }
        }
        return best;
    }
    let idx = node.find('_')?;
    (idx > 0 && idx + 1 < node.len()).then_some(&node[..idx])
}

/// Bit-packed hourly summary aligned with Bettbox's compact bucket layout:
/// `[hour:19][reserved:1][total:6][ok:6][spikes:6][median:13][p90:13]`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct HourBucket(pub u64);

impl HourBucket {
    pub fn new(hour: i64, total: usize, ok: usize, spikes: usize, median: u32, p90: u32) -> Self {
        let h = hour.clamp(0, (1 << 19) - 1) as u64;
        let t = total.min(MAX_BUCKET_COUNT) as u64;
        let o = ok.min(total).min(MAX_BUCKET_COUNT) as u64;
        let s = spikes.min(ok).min(MAX_BUCKET_COUNT) as u64;
        let m = median.min(MAX_BUCKET_MS) as u64;
        let p = p90.min(MAX_BUCKET_MS) as u64;
        Self((h << 45) | (t << 38) | (o << 32) | (s << 26) | (m << 13) | p)
    }

    pub fn hour(self) -> i64 {
        (self.0 >> 45) as i64
    }

    pub fn total(self) -> usize {
        ((self.0 >> 38) & 0x3f) as usize
    }

    pub fn ok(self) -> usize {
        ((self.0 >> 32) & 0x3f) as usize
    }

    pub fn spikes(self) -> usize {
        ((self.0 >> 26) & 0x3f) as usize
    }

    pub fn median(self) -> u32 {
        ((self.0 >> 13) & 0x1fff) as u32
    }

    pub fn p90(self) -> u32 {
        (self.0 & 0x1fff) as u32
    }

    pub fn start_sec(self) -> i64 {
        hour_start(self.hour())
    }
}

/// Bit-packed raw sample within the current/uncompacted hour:
/// `[sec:32][delay_ms:16]` (`delay_ms == 0` means timeout/failure).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RawSample(pub u64);

impl RawSample {
    pub fn new(sec: i64, delay_ms: u32) -> Self {
        let s = sec.clamp(0, u32::MAX as i64) as u64;
        let d = delay_ms.min(0x7fff) as u64;
        Self((s << 16) | d)
    }

    pub fn sec(self) -> i64 {
        (self.0 >> 16) as i64
    }

    pub fn delay(self) -> u32 {
        (self.0 & 0x7fff) as u32
    }
}

#[derive(Debug, Clone)]
pub struct PendingSample {
    pub url: String,
    pub node: String,
    pub proxy_type: String,
    pub sec: i64,
    pub delay: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DelayStats {
    pub samples: usize,
    pub tests: usize,
    pub availability: f64,
    pub median: u32,
    pub p90: u32,
    pub swing: Option<u32>,
    pub spike_rate: Option<f64>,
    pub stability: Option<u32>,
    pub cost: f64,
    pub flaky: bool,
}

impl Default for DelayStats {
    fn default() -> Self {
        Self {
            samples: 0,
            tests: 0,
            availability: 0.0,
            median: 0,
            p90: 0,
            swing: None,
            spike_rate: None,
            stability: None,
            cost: f64::INFINITY,
            flaky: false,
        }
    }
}

pub fn hour_of(sec: i64) -> i64 {
    if sec < HISTORY_EPOCH {
        return -1;
    }
    (sec - HISTORY_EPOCH) / HOUR_SPAN
}

pub fn hour_start(hour: i64) -> i64 {
    HISTORY_EPOCH + hour * HOUR_SPAN
}

pub fn spike_limit(median: u32) -> u32 {
    median
        .saturating_mul(SPIKE_RATIO)
        .max(median.saturating_add(SPIKE_MARGIN_MS))
}

fn top_count(ok: usize) -> usize {
    ok - (9 * ok + 9) / 10 + 1
}

fn sort_pending(samples: &mut [PendingSample]) {
    samples.sort_by(|a, b| {
        a.sec
            .cmp(&b.sec)
            .then_with(|| a.url.cmp(&b.url))
            .then_with(|| a.node.cmp(&b.node))
            .then_with(|| a.proxy_type.cmp(&b.proxy_type))
    });
}

/// Filter local/upstream outages using Bettbox's gap-chaining cluster rule:
/// samples are stably sorted by timestamp first, adjacent samples with
/// `gap <= CLUSTER_GAP_SECS` form one cluster, and a cluster is dropped ONLY when
/// EVERY sample in the cluster failed (`delay == 0`) AND at least
/// `OUTAGE_MIN_NODES` distinct nodes were present in the cluster.
pub fn filter_outages(samples: &[PendingSample]) -> Vec<PendingSample> {
    if samples.is_empty() {
        return Vec::new();
    }
    let mut ordered = samples.to_vec();
    sort_pending(&mut ordered);
    let mut out = Vec::with_capacity(ordered.len());
    let mut start = 0;
    for i in 1..=ordered.len() {
        if i < ordered.len()
            && ordered[i].sec.saturating_sub(ordered[i - 1].sec) <= CLUSTER_GAP_SECS
        {
            continue;
        }
        let cluster = &ordered[start..i];
        start = i;
        if !is_outage_cluster(cluster) {
            out.extend_from_slice(cluster);
        }
    }
    out
}

pub fn is_outage_cluster(cluster: &[PendingSample]) -> bool {
    if cluster.len() < OUTAGE_MIN_NODES {
        return false;
    }
    let mut names = HashSet::with_capacity(cluster.len());
    for s in cluster {
        if s.delay != 0 {
            return false;
        }
        names.insert(s.node.as_str());
    }
    names.len() >= OUTAGE_MIN_NODES
}

pub fn summarize_hour(hour: i64, raws: &[RawSample]) -> HourBucket {
    let mut delays: Vec<u32> = raws.iter().map(|r| r.delay()).filter(|&d| d > 0).collect();
    let (mut median, mut p90, mut spikes) = (0u32, 0u32, 0usize);
    if !delays.is_empty() {
        delays.sort_unstable();
        let n = delays.len();
        median = delays[(n - 1) / 2];
        p90 = delays[n - top_count(n)];
        if n >= 3 {
            let limit = spike_limit(median);
            spikes = delays.iter().filter(|&&d| d > limit).count();
        }
    }
    HourBucket::new(hour, raws.len(), delays.len(), spikes, median, p90)
}

fn summarize_raws(raws: &[RawSample]) -> Vec<HourBucket> {
    let mut groups: HashMap<i64, Vec<RawSample>> = HashMap::new();
    let mut order: Vec<i64> = Vec::new();
    for &raw in raws {
        let h = hour_of(raw.sec());
        if h < 0 {
            continue;
        }
        groups
            .entry(h)
            .or_insert_with(|| {
                order.push(h);
                Vec::new()
            })
            .push(raw);
    }
    order
        .into_iter()
        .map(|h| summarize_hour(h, &groups[&h]))
        .collect()
}

fn append_raws(
    buckets: &[HourBucket],
    mut raws: Vec<RawSample>,
    samples: &[PendingSample],
    now: i64,
) -> Vec<RawSample> {
    raws.sort_by_key(|r| r.sec());
    let mut ordered_samples = samples.to_vec();
    sort_pending(&mut ordered_samples);
    let expire = now - RETENTION_SECS;
    let mut summarized = -1i64;
    let mut tests = 0usize;
    for b in buckets {
        summarized = summarized.max(b.hour());
        if b.start_sec() + HOUR_SPAN > expire {
            tests += b.total();
        }
    }
    for r in &raws {
        if r.sec() > expire {
            tests += 1;
        }
    }
    for s in &ordered_samples {
        let raw = RawSample::new(s.sec, s.delay);
        if hour_of(raw.sec()) <= summarized {
            continue;
        }
        let window = if tests < MIN_SCORE_TESTS {
            QUICK_WINDOW
        } else {
            DEDUP_WINDOW
        };
        let duplicate = raws
            .last()
            .is_some_and(|prev| raw.sec().saturating_sub(prev.sec()) < window);
        if !duplicate {
            raws.push(raw);
            tests += 1;
        }
    }
    raws
}

fn compact_entry(
    mut buckets: Vec<HourBucket>,
    mut raws: Vec<RawSample>,
    now: i64,
) -> (Vec<HourBucket>, Vec<RawSample>) {
    raws.sort_by_key(|r| r.sec());
    let ready = hour_of(now - CLUSTER_HOLD_LIMIT);
    let split = raws.partition_point(|r| hour_of(r.sec()) < ready);
    if split > 0 {
        let mut compacted = summarize_raws(&raws[..split]);
        buckets.append(&mut compacted);
        raws.drain(..split);
    }
    buckets.sort_by_key(|b| b.hour());
    let expire = now - RETENTION_SECS;
    buckets.retain(|b| b.start_sec() + HOUR_SPAN > expire);
    raws.retain(|r| r.sec() > expire);
    (buckets, raws)
}

fn clamp_unit(v: f64) -> f64 {
    v.clamp(0.0, 1.0)
}

fn weighted_quantile(sorted: &[(u32, f64)], total: f64, q: f64) -> u32 {
    let target = total * q;
    let mut acc = 0.0;
    for &(delay, w) in sorted {
        acc += w;
        if acc >= target {
            return delay;
        }
    }
    sorted.last().map(|&(d, _)| d).unwrap_or(0)
}

fn shrink_score(score: f64, tests: usize) -> u32 {
    let t = tests as f64;
    ((score * t + SHRINK_PRIOR * SHRINK_TESTS) / (t + SHRINK_TESTS))
        .round()
        .clamp(0.0, 100.0) as u32
}

pub fn rank_cost(stability: Option<u32>, median: u32) -> f64 {
    let Some(score) = stability else {
        return f64::INFINITY;
    };
    if score == 0 || median == 0 {
        return f64::INFINITY;
    }
    let s = score as f64 / 100.0;
    (median as f64 + RANK_OFFSET_MS) / (s * s)
}

pub fn compute_stats(buckets: &[HourBucket], now: i64) -> DelayStats {
    let mut stats = DelayStats::default();
    if buckets.is_empty() {
        return stats;
    }
    let mut weights = Vec::with_capacity(buckets.len());
    let mut points: Vec<(u32, f64)> = Vec::with_capacity(buckets.len() * 2);
    let mut ok_weight = 0.0;
    let mut total_weight = 0.0;

    for &b in buckets {
        let age = ((now - b.start_sec() - HOUR_SPAN / 2).max(0)) as f64;
        let w = 0.5_f64.powf(age / HALF_LIFE_SECS);
        weights.push(w);
        stats.tests += b.total();
        ok_weight += w * b.ok() as f64;
        total_weight += w * b.total() as f64;
        let ok = b.ok();
        if ok > 0 {
            let top = top_count(ok);
            if ok > top {
                points.push((b.median(), w * (ok - top) as f64));
            }
            points.push((b.p90(), w * top as f64));
        }
    }
    stats.samples = buckets.len();
    stats.flaky = is_flaky_buckets(buckets, now);
    if total_weight > 0.0 {
        stats.availability = ok_weight / total_weight;
    }

    points.sort_by_key(|&(delay, _)| delay);
    let point_weight: f64 = points.iter().map(|&(_, w)| w).sum();
    if !points.is_empty() && point_weight > 0.0 {
        stats.median = weighted_quantile(&points, point_weight, 0.5);
        stats.p90 = weighted_quantile(&points, point_weight, 0.9);
    }

    if stats.tests < MIN_SCORE_TESTS {
        return stats;
    }
    if points.is_empty() || point_weight <= 0.0 {
        stats.stability = Some(shrink_score(0.0, stats.tests));
        stats.cost = f64::INFINITY;
        return stats;
    }

    let swing = stats.p90.saturating_sub(stats.median);
    stats.swing = Some(swing);

    let limit = spike_limit(stats.median);
    let mut spike_weight = 0.0;
    let mut alive_weight = 0.0;
    for (i, &b) in buckets.iter().enumerate() {
        let ok = b.ok();
        let spikes = if b.median() > limit {
            ok
        } else if ok >= 3 {
            b.spikes()
        } else if b.p90() > limit {
            1
        } else {
            0
        };
        spike_weight += weights[i] * spikes as f64;
        alive_weight += weights[i] * ok as f64;
    }
    let spike_rate = if alive_weight > 0.0 {
        spike_weight / alive_weight
    } else {
        0.0
    };
    stats.spike_rate = Some(spike_rate);

    let median_f = stats.median as f64;
    let penalty = clamp_unit(swing as f64 / median_f.max(SWING_FLOOR_MS))
        + clamp_unit(spike_rate / SPIKE_SCALE);
    let raw_score =
        100.0 * stats.availability.powf(AVAILABILITY_POWER) * (1.0 - PENALTY_WEIGHT * penalty);
    let stability = shrink_score(raw_score, stats.tests);
    stats.stability = Some(stability);
    stats.cost = rank_cost(Some(stability), stats.median);
    stats
}

/// Whether the combined current and previous natural-hour buckets show
/// at least `FLAKY_MIN_FAILURES` failures and at least `FLAKY_PERCENT`% failure rate.
pub fn is_flaky_buckets(buckets: &[HourBucket], now: i64) -> bool {
    let cur_hour = hour_of(now);
    if cur_hour < 0 {
        return false;
    }
    let min_hour = cur_hour - 1;
    let (mut tests, mut failures) = (0usize, 0usize);
    for &b in buckets {
        let h = b.hour();
        if h >= min_hour && h <= cur_hour {
            tests = tests.saturating_add(b.total());
            failures = failures.saturating_add(b.total().saturating_sub(b.ok()));
        }
    }
    failures >= FLAKY_MIN_FAILURES
        && tests > 0
        && failures.saturating_mul(100) >= tests.saturating_mul(FLAKY_PERCENT)
}

/// Whether long-term statistics have enough valid history to serve as a per-node baseline.
pub fn has_reliable_history(stats: &DelayStats) -> bool {
    stats.tests >= MIN_SCORE_TESTS
        && stats.stability.is_some()
        && stats.cost.is_finite()
        && stats.median > 0
        && stats.swing.is_some()
}

/// Per-node slow threshold: `median + max(level.margin() / 2, 2 * swing)`.
pub fn smart_slow_limit(stats: &DelayStats, level: SmartSensitivity) -> Option<u32> {
    if !has_reliable_history(stats) {
        return None;
    }
    let swing = stats.swing?;
    Some(
        stats
            .median
            .saturating_add((level.margin() / 2).max(swing.saturating_mul(2))),
    )
}

/// Whether a landing node (not a nested group) with reliable history and at least 2 recent
/// probes is slow relative to its own historical median and swing, reusing asymmetric hysteresis.
pub fn smart_is_slow(
    stats: &DelayStats,
    recent: &[Option<u32>],
    level: SmartSensitivity,
    kept: bool,
    is_group: bool,
) -> bool {
    if is_group || recent.len() <= 1 {
        return false;
    }
    let Some(limit) = smart_slow_limit(stats, level) else {
        return false;
    };
    smart_over_limit(recent, limit, kept, level.entry())
}

/// P25-based dynamic upper gate limit for a set of fresh positive latencies.
pub fn smart_gate_limit(fresh_delays: &[u32], level: SmartSensitivity) -> u32 {
    if fresh_delays.is_empty() {
        return u32::MAX;
    }
    let mut sorted = fresh_delays.to_vec();
    sorted.sort_unstable();
    let base = sorted[sorted.len() / 4];
    let by_ratio = (base as f64 * level.ratio()).floor() as u32;
    let by_margin = base.saturating_add(level.margin());
    by_ratio.max(by_margin)
}

/// Asymmetric hysteresis gate:
/// - `kept` (current node): evicted only when the last 2 samples both failed or exceeded `limit`.
/// - candidate: rejected if the latest sample failed or exceeded `limit`, OR (when `entry` is
///   enabled) if the 2nd-to-last sample was a positive delay exceeding `limit`.
pub fn smart_over_limit(recent: &[Option<u32>], limit: u32, kept: bool, entry: bool) -> bool {
    let n = recent.len();
    if n == 0 {
        return false;
    }
    let over = |idx: usize| recent[idx].is_none_or(|d| d == 0 || d > limit);
    if kept {
        return over(n - 1) && (n == 1 || over(n - 2));
    }
    over(n - 1) || (entry && n > 1 && recent[n - 2].is_some_and(|d| d > 0 && d > limit))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct StoredEntry {
    #[serde(default)]
    buckets: Vec<HourBucket>,
    #[serde(default)]
    raws: Vec<RawSample>,
}

impl StoredEntry {
    fn newest_sec(&self) -> i64 {
        let b = self
            .buckets
            .iter()
            .map(|b| b.start_sec() + HOUR_SPAN)
            .max()
            .unwrap_or(0);
        let r = self.raws.iter().map(|r| r.sec()).max().unwrap_or(0);
        b.max(r)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DiskHistory {
    version: u32,
    #[serde(default)]
    entries: HashMap<String, StoredEntry>,
}

struct HistoryInner {
    entries: HashMap<String, StoredEntry>,
    pending: Vec<PendingSample>,
    grace_until: i64,
    last_flush: i64,
    dirty: bool,
}

pub struct SmartHistory {
    inner: Mutex<HistoryInner>,
    flush_lock: Mutex<()>,
    path: PathBuf,
}

fn entry_key(url: &str, node: &str, proxy_type: &str) -> String {
    format!("{url}\x1f{node}\x1f{proxy_type}")
}

impl SmartHistory {
    pub fn load(path: PathBuf) -> Arc<Self> {
        let now = now_unix_secs();
        let entries = load_disk(&path, now).unwrap_or_default();
        Arc::new(Self {
            inner: Mutex::new(HistoryInner {
                entries,
                pending: Vec::new(),
                grace_until: now + GRACE_SECS,
                last_flush: now,
                dirty: false,
            }),
            flush_lock: Mutex::new(()),
            path,
        })
    }

    pub fn in_memory() -> Arc<Self> {
        let now = now_unix_secs();
        Arc::new(Self {
            inner: Mutex::new(HistoryInner {
                entries: HashMap::new(),
                pending: Vec::new(),
                grace_until: 0,
                last_flush: now,
                dirty: false,
            }),
            flush_lock: Mutex::new(()),
            path: PathBuf::new(),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HistoryInner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn mark_grace(&self, now_sec: i64) {
        let mut g = self.lock();
        g.grace_until = g.grace_until.max(now_sec + GRACE_SECS);
    }

    pub fn record(
        &self,
        url: &str,
        node: &str,
        proxy_type: &str,
        delay: Option<u32>,
        now_sec: i64,
    ) {
        if now_sec < HISTORY_EPOCH {
            return;
        }
        let delay_val = delay.unwrap_or(0);
        let should_flush = {
            let mut g = self.lock();
            if delay_val == 0 && now_sec < g.grace_until {
                return;
            }
            if g.pending.len() >= PENDING_LIMIT {
                return;
            }
            g.pending.push(PendingSample {
                url: url.to_string(),
                node: node.to_string(),
                proxy_type: proxy_type.to_string(),
                sec: now_sec,
                delay: delay_val,
            });
            g.pending.len() >= FLUSH_LIMIT
                || now_sec.saturating_sub(g.last_flush) >= FLUSH_INTERVAL_SECS
        };
        if should_flush {
            self.flush(false, now_sec);
        }
    }

    pub fn flush(&self, force: bool, now_sec: i64) {
        // Serialize disk persistence across concurrent runners and shutdown flushes
        // while keeping lock order strictly `flush_lock -> inner`.
        let _flush_guard = self.flush_lock.lock().unwrap_or_else(|e| e.into_inner());
        let snapshot = {
            let mut g = self.lock();
            let mut samples = std::mem::take(&mut g.pending);
            sort_pending(&mut samples);
            let mut keep = Vec::new();
            if !force {
                let cut = now_sec - HOLD_BACK_SECS;
                let mut split = samples.len();
                while split > 0 && samples[split - 1].sec > cut {
                    split -= 1;
                }
                let hold = now_sec - CLUSTER_HOLD_LIMIT;
                while split > 0
                    && split < samples.len()
                    && samples[split].sec.saturating_sub(samples[split - 1].sec) <= CLUSTER_GAP_SECS
                    && samples[split - 1].sec > hold
                {
                    split -= 1;
                }
                keep = samples.split_off(split);
            }
            g.pending = keep;

            let filtered = filter_outages(&samples);
            if !filtered.is_empty() {
                let mut grouped: HashMap<String, Vec<PendingSample>> = HashMap::new();
                for s in filtered {
                    grouped
                        .entry(entry_key(&s.url, &s.node, &s.proxy_type))
                        .or_default()
                        .push(s);
                }
                for (key, items) in grouped {
                    let entry = g.entries.entry(key).or_default();
                    let raws = append_raws(
                        &entry.buckets,
                        std::mem::take(&mut entry.raws),
                        &items,
                        now_sec,
                    );
                    let (buckets, raws) =
                        compact_entry(std::mem::take(&mut entry.buckets), raws, now_sec);
                    entry.buckets = buckets;
                    entry.raws = raws;
                }
                g.dirty = true;
            }

            let expire = now_sec - RETENTION_SECS;
            let before_len = g.entries.len();
            g.entries.retain(|_, e| e.newest_sec() > expire);
            if g.entries.len() > MAX_ENTRIES {
                let mut order: Vec<(String, i64)> = g
                    .entries
                    .iter()
                    .map(|(k, v)| (k.clone(), v.newest_sec()))
                    .collect();
                order.sort_by_key(|item| item.1);
                let drop_n = g.entries.len() - MAX_ENTRIES;
                for (k, _) in order.into_iter().take(drop_n) {
                    g.entries.remove(&k);
                }
            }
            if g.entries.len() != before_len {
                g.dirty = true;
            }
            g.last_flush = now_sec;

            if g.dirty && !self.path.as_os_str().is_empty() {
                g.dirty = false;
                Some(DiskHistory {
                    version: SCHEMA_VERSION,
                    entries: g.entries.clone(),
                })
            } else {
                None
            }
        };

        if let Some(disk) = snapshot
            && let Err(e) = save_disk(&self.path, &disk)
        {
            tracing::debug!(
                "smart history persist failed ({}): {e}",
                self.path.display()
            );
            self.lock().dirty = true;
        }
    }

    pub fn stats_for(&self, url: &str, node: &str, proxy_type: &str, now_sec: i64) -> DelayStats {
        let map = self.stats_batch(url, &[(node, proxy_type)], now_sec);
        map.get(node).copied().unwrap_or_default()
    }

    pub fn stats_batch(
        &self,
        url: &str,
        members: &[(&str, &str)],
        now_sec: i64,
    ) -> HashMap<String, DelayStats> {
        let mut out = HashMap::with_capacity(members.len());
        if members.is_empty() {
            return out;
        }
        let (stored_map, pending_by_key) = {
            let g = self.lock();
            let filtered = filter_outages(&g.pending);
            let mut wanted_keys: HashSet<String> = HashSet::with_capacity(members.len());
            let mut stored_map: HashMap<String, StoredEntry> =
                HashMap::with_capacity(members.len());
            for &(node, proxy_type) in members {
                let k = entry_key(url, node, proxy_type);
                if wanted_keys.insert(k.clone())
                    && let Some(entry) = g.entries.get(&k)
                {
                    stored_map.insert(k, entry.clone());
                }
            }
            let mut pending_by_key: HashMap<String, Vec<PendingSample>> = HashMap::new();
            for s in filtered {
                if s.url != url {
                    continue;
                }
                let k = entry_key(&s.url, &s.node, &s.proxy_type);
                if wanted_keys.contains(&k) {
                    pending_by_key.entry(k).or_default().push(s);
                }
            }
            (stored_map, pending_by_key)
        };
        let expire = now_sec - RETENTION_SECS;
        for &(node, proxy_type) in members {
            let k = entry_key(url, node, proxy_type);
            let stored = stored_map.get(&k).cloned().unwrap_or_default();
            let pending = pending_by_key.get(&k).map(Vec::as_slice).unwrap_or(&[]);
            let raws = append_raws(&stored.buckets, stored.raws, pending, now_sec);
            let mut buckets: Vec<HourBucket> = stored
                .buckets
                .into_iter()
                .filter(|b| b.start_sec() + HOUR_SPAN > expire)
                .collect();
            let active_raws: Vec<RawSample> =
                raws.into_iter().filter(|r| r.sec() > expire).collect();
            buckets.extend(summarize_raws(&active_raws));
            buckets.sort_by_key(|b| b.hour());
            out.insert(node.to_string(), compute_stats(&buckets, now_sec));
        }
        out
    }

    pub fn flush_if_due(&self, now_sec: i64) {
        let due = {
            let g = self.lock();
            (!g.pending.is_empty() || g.dirty)
                && now_sec.saturating_sub(g.last_flush) >= FLUSH_INTERVAL_SECS
        };
        if due {
            self.flush(false, now_sec);
        }
    }
}

fn load_disk(path: &Path, now_sec: i64) -> Option<HashMap<String, StoredEntry>> {
    if path.as_os_str().is_empty() {
        return None;
    }
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    let raw = std::fs::read_to_string(path).ok()?;
    let mut disk: DiskHistory = serde_json::from_str(&raw).ok()?;
    if disk.version != SCHEMA_VERSION {
        return None;
    }
    let expire = now_sec - RETENTION_SECS;
    for entry in disk.entries.values_mut() {
        entry.buckets.retain(|b| b.start_sec() + HOUR_SPAN > expire);
        entry.raws.retain(|r| r.sec() > expire);
    }
    disk.entries.retain(|_, e| e.newest_sec() > expire);
    Some(disk.entries)
}

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn save_disk(path: &Path, disk: &DiskHistory) -> std::io::Result<()> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }
    let data = serde_json::to_vec(disk).map_err(std::io::Error::other)?;
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let base = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("smart-history.json");
    let tmp = path.with_file_name(format!("{base}.tmp.{}.{seq}", std::process::id()));
    if let Err(e) = std::fs::write(&tmp, &data) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o640));
    }
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending(node: &str, sec: i64, delay: u32) -> PendingSample {
        PendingSample {
            url: "http://t/".into(),
            node: node.into(),
            proxy_type: "Trojan".into(),
            sec,
            delay,
        }
    }

    #[test]
    fn hour_bucket_bitpack_roundtrip() {
        let b = HourBucket::new(12345, 50, 48, 3, 120, 260);
        assert_eq!(b.hour(), 12345);
        assert_eq!(b.total(), 50);
        assert_eq!(b.ok(), 48);
        assert_eq!(b.spikes(), 3);
        assert_eq!(b.median(), 120);
        assert_eq!(b.p90(), 260);
    }

    #[test]
    fn outage_filter_drops_only_all_failed_clusters_with_at_least_five_nodes() {
        let t0 = HISTORY_EPOCH + 1000;
        // 5 distinct nodes all failing within 10s adjacent gaps -> outage, dropped
        let outage = vec![
            pending("N1", t0, 0),
            pending("N2", t0 + 5, 0),
            pending("N3", t0 + 10, 0),
            pending("N4", t0 + 15, 0),
            pending("N5", t0 + 20, 0),
        ];
        assert!(filter_outages(&outage).is_empty());

        // Same 5 failures + 1 success in the same gap-chained cluster -> NOT an outage!
        let mut mixed = outage.clone();
        mixed.push(pending("N6", t0 + 25, 85));
        assert_eq!(filter_outages(&mixed).len(), 6);

        // Only 4 distinct nodes failing -> NOT an outage!
        assert_eq!(filter_outages(&outage[..4]).len(), 4);

        // 5 samples from only 2 distinct nodes -> NOT an outage!
        let dup_nodes = vec![
            pending("N1", t0, 0),
            pending("N2", t0 + 2, 0),
            pending("N1", t0 + 4, 0),
            pending("N2", t0 + 6, 0),
            pending("N1", t0 + 8, 0),
        ];
        assert_eq!(filter_outages(&dup_nodes).len(), 5);

        // Out-of-order timestamps from two separated batches (200s apart) must NOT merge!
        let out_of_order = vec![
            pending("N1", t0 + 200, 0),
            pending("N2", t0 + 202, 0),
            pending("N3", t0 + 204, 0),
            pending("N4", t0, 0),
            pending("N5", t0 + 2, 0),
        ];
        assert_eq!(
            filter_outages(&out_of_order).len(),
            5,
            "separated 3-node and 2-node failure batches must stay separate after sorting"
        );
    }

    #[test]
    fn bayesian_shrinkage_and_cost_penalize_small_samples_and_instability() {
        let now = HISTORY_EPOCH + 20 * HOUR_SPAN;
        let h = hour_of(now);
        // 2 tests -> unready
        let unready = compute_stats(&[HourBucket::new(h, 2, 2, 0, 40, 42)], now);
        assert_eq!(unready.stability, None);
        assert!(unready.cost.is_infinite());

        // 3 tests at 60ms vs 30 tests at 65ms: shrinkage pulls small sample toward prior 60
        let small = compute_stats(&[HourBucket::new(h, 3, 3, 0, 60, 62)], now);
        let seasoned = compute_stats(&[HourBucket::new(h, 30, 30, 0, 65, 68)], now);
        assert!(seasoned.stability.unwrap() > small.stability.unwrap());
        assert!(seasoned.cost < small.cost);

        // High packet loss / spikes heavily punished
        let stable = compute_stats(&[HourBucket::new(h, 20, 20, 0, 120, 130)], now);
        let lossy = compute_stats(&[HourBucket::new(h, 20, 14, 4, 90, 420)], now);
        assert!(stable.cost < lossy.cost);
    }

    #[test]
    fn half_life_decay_weights_recent_hours_more_strongly() {
        let now = HISTORY_EPOCH + 48 * HOUR_SPAN;
        let old_bad = HourBucket::new(hour_of(now - 36 * HOUR_SPAN), 10, 2, 0, 400, 600);
        let new_good = HourBucket::new(hour_of(now - HOUR_SPAN), 10, 10, 0, 80, 90);
        let recovering = compute_stats(&[old_bad, new_good], now);

        let old_good = HourBucket::new(hour_of(now - 36 * HOUR_SPAN), 10, 10, 0, 80, 90);
        let new_bad = HourBucket::new(hour_of(now - HOUR_SPAN), 10, 2, 0, 400, 600);
        let degrading = compute_stats(&[old_good, new_bad], now);

        assert!(recovering.availability > degrading.availability);
        assert!(recovering.cost < degrading.cost);
    }

    #[test]
    fn gate_limit_and_asymmetric_hysteresis_work_as_designed() {
        let limit = smart_gate_limit(&[40, 50, 60, 200], SmartSensitivity::Balanced);
        // P25 = 50 -> max(50*2, 50+100) = 150
        assert_eq!(limit, 150);

        // Kept node survives a single spike, evicted on two consecutive spikes
        assert!(!smart_over_limit(&[Some(50), Some(300)], 150, true, true));
        assert!(smart_over_limit(&[Some(200), Some(300)], 150, true, true));
        assert!(smart_over_limit(&[Some(200), None], 150, true, true));

        // Candidate rejected on single spike or (when entry=true) previous positive spike
        assert!(smart_over_limit(&[Some(50), Some(300)], 150, false, true));
        assert!(smart_over_limit(&[Some(300), Some(50)], 150, false, true));
        assert!(!smart_over_limit(&[Some(300), Some(50)], 150, false, false));
        assert!(!smart_over_limit(&[None, Some(50)], 150, false, true));
    }

    #[test]
    fn subscription_prefix_uses_longest_configured_name() {
        let subs = vec!["Air".into(), "Air_VIP".into(), "Backup".into()];
        assert_eq!(subscription_of("Air_HK 01", &subs), Some("Air"));
        assert_eq!(subscription_of("Air_VIP_HK 01", &subs), Some("Air_VIP"));
        assert_eq!(subscription_of("DIRECT", &subs), None);
        assert_eq!(subscription_of("Other_JP", &[]), Some("Other"));
    }

    #[test]
    fn persistence_roundtrips_and_degrades_on_corrupt_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("smart-history.json");
        let t0 = now_unix_secs() - 600;
        let h = SmartHistory::load(path.clone());
        // Override grace_until for deterministic test
        h.lock().grace_until = 0;
        for i in 0..4 {
            h.record(
                "http://t/",
                "Sub_HK",
                "Trojan",
                Some(80 + i * 2),
                t0 + i as i64 * 70,
            );
        }
        h.flush(true, t0 + 300);
        assert!(path.is_file());

        let reloaded = SmartHistory::load(path.clone());
        let st = reloaded.stats_for("http://t/", "Sub_HK", "Trojan", t0 + 400);
        assert_eq!(st.tests, 4);
        assert!(st.stability.unwrap() > 70);

        std::fs::write(&path, b"{not valid json").unwrap();
        let fallback = SmartHistory::load(path);
        assert_eq!(
            fallback
                .stats_for("http://t/", "Sub_HK", "Trojan", t0 + 400)
                .tests,
            0
        );
    }

    #[test]
    fn slow_threshold_uses_margin_half_or_double_swing_with_asymmetric_hysteresis() {
        let now = HISTORY_EPOCH + 30 * HOUR_SPAN;
        let h = hour_of(now);
        // median=80, p90=90 -> swing=10 -> 2*swing=20 < margin/2 (Balanced=50, Active=30)
        let steady = compute_stats(&[HourBucket::new(h, 20, 20, 0, 80, 90)], now);
        assert_eq!(
            smart_slow_limit(&steady, SmartSensitivity::Balanced),
            Some(130)
        );
        assert_eq!(smart_slow_limit(&steady, SmartSensitivity::Lazy), Some(130));
        assert_eq!(
            smart_slow_limit(&steady, SmartSensitivity::Active),
            Some(110)
        );

        // median=80, p90=120 -> swing=40 -> 2*swing=80 > margin/2 (50) -> limit = 80 + 80 = 160
        let swingy = compute_stats(&[HourBucket::new(h, 20, 20, 0, 80, 120)], now);
        assert_eq!(
            smart_slow_limit(&swingy, SmartSensitivity::Balanced),
            Some(160)
        );
        assert_eq!(
            smart_slow_limit(&swingy, SmartSensitivity::Active),
            Some(160)
        );

        // Unreliable history (< MIN_SCORE_TESTS) or < 2 recent probes never mark slow
        let unready = compute_stats(&[HourBucket::new(h, 2, 2, 0, 80, 90)], now);
        assert_eq!(smart_slow_limit(&unready, SmartSensitivity::Balanced), None);
        assert!(!smart_is_slow(
            &unready,
            &[Some(500), Some(500)],
            SmartSensitivity::Balanced,
            false,
            false
        ));
        assert!(!smart_is_slow(
            &steady,
            &[Some(500)],
            SmartSensitivity::Balanced,
            false,
            false
        ));
        assert!(!smart_is_slow(
            &steady,
            &[],
            SmartSensitivity::Balanced,
            false,
            false
        ));

        // Nested group is never judged slow against a single historical baseline
        assert!(!smart_is_slow(
            &steady,
            &[Some(500), Some(500)],
            SmartSensitivity::Balanced,
            false,
            true
        ));
        assert!(!smart_is_slow(
            &steady,
            &[Some(500), Some(500)],
            SmartSensitivity::Balanced,
            true,
            true
        ));

        // Boundary equality: delay == limit (130) is NOT slow; limit + 1 (131) IS slow
        assert!(!smart_is_slow(
            &steady,
            &[Some(130), Some(130)],
            SmartSensitivity::Balanced,
            false,
            false
        ));
        assert!(smart_is_slow(
            &steady,
            &[Some(80), Some(131)],
            SmartSensitivity::Balanced,
            false,
            false
        ));

        // Asymmetric hysteresis for kept node: single spike tolerated, two consecutive slow probes mark slow
        assert!(!smart_is_slow(
            &steady,
            &[Some(80), Some(200)],
            SmartSensitivity::Balanced,
            true,
            false
        ));
        assert!(smart_is_slow(
            &steady,
            &[Some(131), Some(200)],
            SmartSensitivity::Balanced,
            true,
            false
        ));
        assert!(!smart_is_slow(
            &steady,
            &[Some(200), Some(80)],
            SmartSensitivity::Balanced,
            true,
            false
        ));

        // Candidate entry hysteresis: Balanced/Lazy blocks previous positive slow probe, Active allows immediately
        assert!(smart_is_slow(
            &steady,
            &[Some(200), Some(80)],
            SmartSensitivity::Balanced,
            false,
            false
        ));
        assert!(smart_is_slow(
            &steady,
            &[Some(200), Some(80)],
            SmartSensitivity::Lazy,
            false,
            false
        ));
        assert!(!smart_is_slow(
            &steady,
            &[Some(200), Some(80)],
            SmartSensitivity::Active,
            false,
            false
        ));
        assert!(!smart_is_slow(
            &steady,
            &[None, Some(80)],
            SmartSensitivity::Balanced,
            false,
            false
        ));
    }

    #[test]
    fn flaky_checks_current_and_previous_natural_hour_thresholds_and_outage_filter() {
        let now = HISTORY_EPOCH + 30 * HOUR_SPAN + 1200;
        let cur = hour_of(now);

        // Fewer than 2 failures is never flaky, even at 50%
        assert!(!is_flaky_buckets(
            &[HourBucket::new(cur, 2, 1, 0, 80, 90)],
            now
        ));

        // Cross-hour boundary around 3%: 2/66 (3.03%) is flaky, 2/67 (2.985%) is not
        assert!(is_flaky_buckets(
            &[
                HourBucket::new(cur - 1, 33, 32, 0, 80, 90),
                HourBucket::new(cur, 33, 32, 0, 80, 90),
            ],
            now
        ));
        assert!(!is_flaky_buckets(
            &[
                HourBucket::new(cur - 1, 34, 33, 0, 80, 90),
                HourBucket::new(cur, 33, 32, 0, 80, 90),
            ],
            now
        ));

        // Exact 3%: 3/100 is flaky, 3/101 is not
        assert!(is_flaky_buckets(
            &[
                HourBucket::new(cur - 1, 50, 49, 0, 80, 90),
                HourBucket::new(cur, 50, 48, 0, 80, 90),
            ],
            now
        ));
        assert!(!is_flaky_buckets(
            &[
                HourBucket::new(cur - 1, 51, 50, 0, 80, 90),
                HourBucket::new(cur, 50, 48, 0, 80, 90),
            ],
            now
        ));

        // Failures from 2+ hours ago or future buckets do not count
        let old_only = compute_stats(
            &[
                HourBucket::new(cur - 2, 10, 0, 0, 0, 0),
                HourBucket::new(cur - 1, 10, 10, 0, 80, 90),
                HourBucket::new(cur, 10, 9, 0, 80, 90),
                HourBucket::new(cur + 1, 5, 0, 0, 0, 0),
            ],
            now,
        );
        assert!(!old_only.flaky);
        assert!(!is_flaky_buckets(
            &[HourBucket::new(0, 2, 0, 0, 0, 0)],
            HISTORY_EPOCH - 1
        ));

        // Outage cluster (>=5 distinct nodes all failing within 10s gaps) must NOT mark nodes flaky
        let h = SmartHistory::in_memory();
        let t0 = HISTORY_EPOCH + 40 * HOUR_SPAN + 100;
        for i in 0..4 {
            h.record("http://t/", "N1", "Trojan", Some(80), t0 + i * 70);
        }
        // Two 5-node local outage waves (separated by 120s so dedup would have accepted them if unfiltered)
        for wave in [t0 + 400, t0 + 520] {
            for idx in 1..=5 {
                h.record("http://t/", &format!("N{idx}"), "Trojan", None, wave + idx);
            }
        }
        assert!(
            !h.stats_for("http://t/", "N1", "Trojan", t0 + 600).flaky,
            "filtered outage clusters must not mark candidate flaky"
        );

        // Two isolated node-specific failures (not an outage) DO mark the node flaky
        h.record("http://t/", "N1", "Trojan", None, t0 + 700);
        h.record("http://t/", "N1", "Trojan", None, t0 + 770);
        assert!(
            h.stats_for("http://t/", "N1", "Trojan", t0 + 800).flaky,
            "two non-outage failures with >=3% rate must mark node flaky"
        );
    }
}
