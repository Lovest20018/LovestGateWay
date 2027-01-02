// Copyright (c) 2026, https://blog.03k.org. All rights reserved.

use crate::smart_history::{
    DelayStats, SmartHistory, SmartScope, SmartSensitivity, now_unix_secs, smart_gate_limit,
    smart_is_slow, smart_over_limit, subscription_of,
};
use crate::web_proxies::{RawNode, RawProviders, RawProxies};
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::watch;

pub use sb_ppgw::ppsub::SMART_HIDE_NODE;

const HIST_CAP: usize = 8;

const REGULAR_TIMEOUT_MS: u64 = 5000;

const LADDER_MS: [u64; 10] = [500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000];

const MAX_CONCURRENT: usize = 16;

const CYCLE_GAP: Duration = Duration::from_secs(30);

const CYCLE_GAP_MAX: Duration = Duration::from_secs(300);

const ANCHOR_CHECK: Duration = Duration::from_secs(30);

#[cfg(not(test))]
const CONFIRM_DELAY: Duration = Duration::from_secs(5);
#[cfg(test)]
const CONFIRM_DELAY: Duration = Duration::from_millis(20);

#[cfg(not(test))]
const DRAIN_PROBE: Duration = Duration::from_secs(3);
#[cfg(test)]
const DRAIN_PROBE: Duration = Duration::from_millis(20);
#[cfg(not(test))]
const DRAIN_RECHECK: Duration = Duration::from_secs(12);
#[cfg(test)]
const DRAIN_RECHECK: Duration = Duration::from_millis(20);

const BACKOFF_AFTER: u32 = 3;

const BACKOFF_BASE: Duration = Duration::from_secs(120);
const BACKOFF_MAX: Duration = Duration::from_secs(16 * 60);

const SUPERVISOR_TICK: Duration = Duration::from_secs(30);

const ERR_BACKOFF: Duration = Duration::from_secs(15);

const WAIT_CLASH: Duration = Duration::from_secs(5);

const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(15);

const SELECT_TIMEOUT: Duration = Duration::from_secs(5);

const MAX_RESP_BYTES: u64 = 64 * 1024 * 1024;

const JITTER_WEIGHT: f64 = 1.5;
const LOSS_PENALTY_MS: f64 = 2000.0;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmartGroup {
    pub name: String,
    pub url: String,
    pub sensitivity: SmartSensitivity,
    pub scope: SmartScope,
    pub scope_sub: String,
    pub fallback_other: bool,
}

impl SmartGroup {
    pub fn new(name: impl Into<String>, url: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            url: url.into(),
            sensitivity: SmartSensitivity::Balanced,
            scope: SmartScope::Global,
            scope_sub: String::new(),
            fallback_other: true,
        }
    }
}

#[derive(Debug, Default, Clone)]
pub struct NodeHist {
    samples: VecDeque<Option<u32>>,
}

impl NodeHist {
    pub fn push(&mut self, sample: Option<u32>) {
        if self.samples.len() == HIST_CAP {
            self.samples.pop_front();
        }
        self.samples.push_back(sample);
    }

    pub fn score(&self) -> f64 {
        let total = self.samples.len();
        if total == 0 {
            return f64::INFINITY;
        }
        let ok: Vec<f64> = self.samples.iter().flatten().map(|&d| d as f64).collect();
        if ok.is_empty() {
            return f64::INFINITY;
        }
        let mean = ok.iter().sum::<f64>() / ok.len() as f64;
        let var = ok.iter().map(|d| (d - mean).powi(2)).sum::<f64>() / ok.len() as f64;
        let loss = (total - ok.len()) as f64 / total as f64;
        mean + JITTER_WEIGHT * var.sqrt() + LOSS_PENALTY_MS * loss
    }

    pub fn is_empty(&self) -> bool {
        self.samples.is_empty()
    }

    pub fn last(&self) -> Option<Option<u32>> {
        self.samples.back().copied()
    }

    fn mean_ok(&self) -> Option<f64> {
        let ok: Vec<f64> = self.samples.iter().flatten().map(|&d| d as f64).collect();
        (!ok.is_empty()).then(|| ok.iter().sum::<f64>() / ok.len() as f64)
    }

    fn has_failures(&self) -> bool {
        self.samples.iter().any(Option::is_none)
    }
}

#[derive(Default)]
pub struct SmartStats(Mutex<HashMap<String, Value>>);

impl SmartStats {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Value>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn group_scores(&self, group: &str) -> Option<Value> {
        self.lock().get(group).cloned()
    }

    #[cfg(test)]
    fn publish(&self, group: &str, hist: &HashMap<String, NodeHist>) {
        self.publish_with(group, hist, &HashMap::new(), &HashSet::new());
    }

    fn publish_with(
        &self,
        group: &str,
        hist: &HashMap<String, NodeHist>,
        long_stats: &HashMap<String, DelayStats>,
        gated: &HashSet<String>,
    ) {
        let obj: serde_json::Map<String, Value> = hist
            .iter()
            .map(|(name, h)| {
                (
                    name.clone(),
                    node_json_with(h, long_stats.get(name), gated.contains(name)),
                )
            })
            .collect();
        self.lock().insert(group.to_string(), Value::Object(obj));
    }

    #[cfg(test)]
    fn publish_node(&self, group: &str, name: &str, h: &NodeHist) {
        self.publish_node_with(group, name, h, None, false);
    }

    fn publish_node_with(
        &self,
        group: &str,
        name: &str,
        h: &NodeHist,
        stats: Option<&DelayStats>,
        gated: bool,
    ) {
        let v = node_json_with(h, stats, gated);
        let mut g = self.lock();
        match g.get_mut(group) {
            Some(Value::Object(obj)) => {
                obj.insert(name.to_string(), v);
            }
            _ => {
                let mut obj = serde_json::Map::new();
                obj.insert(name.to_string(), v);
                g.insert(group.to_string(), Value::Object(obj));
            }
        }
    }

    fn retain_groups(&self, keep: &[SmartGroup]) {
        let keep: HashSet<&str> = keep.iter().map(|g| g.name.as_str()).collect();
        self.lock().retain(|k, _| keep.contains(k.as_str()));
    }
}

fn node_json_with(h: &NodeHist, stats: Option<&DelayStats>, gated: bool) -> Value {
    let score = stats
        .filter(|s| s.cost.is_finite())
        .map(|s| s.cost)
        .unwrap_or_else(|| h.score());
    let samples: Vec<Value> = h
        .samples
        .iter()
        .map(|s| s.map(Value::from).unwrap_or(Value::Null))
        .collect();
    let mut map = serde_json::Map::new();
    map.insert(
        "score".into(),
        if score.is_finite() {
            Value::from(score.round() as u64)
        } else {
            Value::Null
        },
    );
    map.insert("samples".into(), Value::Array(samples));
    if let Some(s) = stats.filter(|s| s.tests > 0) {
        map.insert("tests".into(), Value::from(s.tests as u64));
        map.insert(
            "availability".into(),
            Value::from((s.availability * 1000.0).round() / 1000.0),
        );
        if s.median > 0 {
            map.insert("median".into(), Value::from(s.median));
        }
        if s.p90 > 0 {
            map.insert("p90".into(), Value::from(s.p90));
        }
        if let Some(sw) = s.swing {
            map.insert("swing".into(), Value::from(sw));
        }
        if let Some(sr) = s.spike_rate {
            map.insert(
                "spikeRate".into(),
                Value::from((sr * 1000.0).round() / 1000.0),
            );
        }
        if let Some(st) = s.stability {
            map.insert("stability".into(), Value::from(st));
        }
    }
    if gated {
        map.insert("gated".into(), Value::Bool(true));
    }
    Value::Object(map)
}

macro_rules! st_log {
    ($($arg:tt)*) => {
        tracing::debug!("[LovestGateWay Smart Test] {}", format!($($arg)*))
    };
}

macro_rules! st_info {
    ($($arg:tt)*) => {
        tracing::info!("[LovestGateWay Smart Test] {}", format!($($arg)*))
    };
}

fn backoff_delay(streak: u32) -> Option<Duration> {
    let shift = streak.checked_sub(BACKOFF_AFTER)?.min(16);
    Some(BACKOFF_BASE.saturating_mul(1 << shift).min(BACKOFF_MAX))
}

fn next_gap(gap: Duration, settled: bool) -> Duration {
    if settled {
        gap.saturating_mul(2).min(CYCLE_GAP_MAX)
    } else {
        CYCLE_GAP
    }
}

fn via_node(c: &crate::clash_pull::ClashConn, group: &str, old: &str) -> bool {
    c.chains.first().is_some_and(|n| n == old)
        && c.chains.iter().any(|g| g == group)
        && c.inbound_type != "Inner"
}

fn stalled_on(
    group: &str,
    old: &str,
    before: &[crate::clash_pull::ClashConn],
    after: &[crate::clash_pull::ClashConn],
) -> (Vec<String>, Vec<String>) {
    let prev: HashMap<&str, (u64, u64)> = before
        .iter()
        .filter(|c| via_node(c, group, old))
        .map(|c| (c.id.as_str(), (c.upload, c.download)))
        .collect();
    let (mut stalled, mut moving) = (Vec::new(), Vec::new());
    for c in after.iter().filter(|c| via_node(c, group, old)) {
        match prev.get(c.id.as_str()) {
            Some(&bytes) if bytes == (c.upload, c.download) => stalled.push(c.id.clone()),
            Some(_) => moving.push(c.id.clone()),
            None => {}
        }
    }
    (stalled, moving)
}

#[derive(Debug, Clone, Copy)]
struct Backoff {
    streak: u32,
    until: Option<tokio::time::Instant>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PassOutcome {
    settled: bool,
}

#[derive(Default)]
struct GroupState {
    hist: HashMap<String, NodeHist>,
    long_stats: HashMap<String, DelayStats>,
    gated: HashSet<String>,
    backoff: HashMap<String, Backoff>,

    anchor: Option<Member>,
}

impl GroupState {
    fn observe(
        &mut self,
        node: &str,
        sample: Option<u32>,
        now: tokio::time::Instant,
    ) -> Option<Duration> {
        self.push(node, sample);
        if sample.is_some() {
            self.backoff.remove(node);
            return None;
        }
        let b = self.backoff.entry(node.to_string()).or_insert(Backoff {
            streak: 0,
            until: None,
        });
        b.streak += 1;
        let d = backoff_delay(b.streak);
        b.until = d.map(|d| now + d);
        d
    }

    fn confirmed_down(&self, node: &str) -> bool {
        !self.latest_ok(node) && self.backoff.get(node).is_some_and(|b| b.streak >= 2)
    }

    fn in_backoff(&self, node: &str, now: tokio::time::Instant) -> bool {
        self.backoff
            .get(node)
            .and_then(|b| b.until)
            .is_some_and(|until| now < until)
    }

    fn score(&self, node: &str) -> f64 {
        self.hist
            .get(node)
            .map(NodeHist::score)
            .unwrap_or(f64::INFINITY)
    }

    fn effective_score(&self, node: &str, use_long: bool) -> f64 {
        if use_long
            && let Some(s) = self.long_stats.get(node)
            && s.cost.is_finite()
        {
            return s.cost;
        }
        self.score(node)
    }

    fn push(&mut self, node: &str, sample: Option<u32>) {
        self.hist.entry(node.to_string()).or_default().push(sample);
    }

    fn latest_ok(&self, node: &str) -> bool {
        self.hist
            .get(node)
            .and_then(NodeHist::last)
            .is_some_and(|s| s.is_some())
    }

    fn latest_delay(&self, node: &str) -> Option<u32> {
        self.hist
            .get(node)
            .and_then(NodeHist::last)
            .flatten()
            .filter(|&d| d > 0)
    }

    fn recent_vec(&self, node: &str) -> Vec<Option<u32>> {
        self.hist
            .get(node)
            .map(|h| h.samples.iter().copied().collect())
            .unwrap_or_default()
    }

    fn gate_healthy(&self, node: &str, use_long: bool) -> bool {
        if use_long
            && let Some(s) = self.long_stats.get(node)
            && s.tests > 0
        {
            return s.availability >= 0.9;
        }
        self.hist.get(node).is_some_and(|h| !h.has_failures())
    }
}

pub fn parse_smart_groups(json: &str) -> Vec<SmartGroup> {
    let Ok(v) = serde_json::from_str::<Value>(json) else {
        return Vec::new();
    };
    let Some(arr) = v.get("node-groups").and_then(|x| x.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter(|g| g.get("smart").and_then(|s| s.as_bool()).unwrap_or(false))
        .filter_map(|g| {
            let name = g.get("name")?.as_str()?.trim();
            (!name.is_empty()).then(|| SmartGroup {
                name: name.to_string(),
                url: g
                    .get("speedtest_url")
                    .and_then(|u| u.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string(),
                sensitivity: g
                    .get("smart_sensitivity")
                    .and_then(|s| s.as_str())
                    .map(SmartSensitivity::parse)
                    .unwrap_or_default(),
                scope: g
                    .get("smart_scope")
                    .and_then(|s| s.as_str())
                    .map(SmartScope::parse)
                    .unwrap_or_default(),
                scope_sub: g
                    .get("smart_sub")
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string(),
                fallback_other: g
                    .get("smart_fallback_other")
                    .and_then(|b| b.as_bool())
                    .unwrap_or(true),
            })
        })
        .collect()
}

pub fn parse_sub_names(json: &str) -> Vec<String> {
    let Ok(v) = serde_json::from_str::<Value>(json) else {
        return Vec::new();
    };
    let Some(arr) = v.get("subs").and_then(|x| x.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|s| s.get("name")?.as_str().map(str::trim))
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Member {
    pub name: String,
    pub provider: Option<String>,
    pub proxy_type: String,
    pub is_group: bool,
}

fn is_group_type(typ: &str) -> bool {
    matches!(
        typ,
        "Selector" | "URLTest" | "Fallback" | "LoadBalance" | "Relay"
    )
}

impl Member {
    fn is_nested_group(&self) -> bool {
        self.is_group || is_group_type(&self.proxy_type)
    }
}

pub(crate) fn eligible_members(
    proxies: &RawProxies,
    providers: Option<&RawProviders>,
    group: &str,
) -> Option<(Vec<Member>, String)> {
    let g = proxies.proxies.get(group)?;
    let now = g.now.clone().unwrap_or_default();
    let all = g.all.as_ref()?;

    let mut prov_idx: HashMap<&str, (&str, &str)> = HashMap::new();
    if let Some(pv) = providers {
        for (pname, p) in &pv.providers {
            for node in &p.proxies {
                if let Some(n) = node.name.as_deref() {
                    prov_idx
                        .entry(n)
                        .or_insert((pname.as_str(), node.typ.as_deref().unwrap_or("")));
                }
            }
        }
    }
    let mut out = Vec::new();
    for m in all {
        if m == SMART_HIDE_NODE || m.contains("@@") {
            continue;
        }
        let (typ, provider, is_group) = match proxies.proxies.get(m) {
            Some(p) => {
                let typ = p.typ.as_deref().unwrap_or("");
                (typ, None, p.all.is_some() || is_group_type(typ))
            }
            None => match prov_idx.get(m.as_str()) {
                Some(&(pname, t)) => (t, Some(pname.to_string()), false),
                None => continue,
            },
        };
        if matches!(typ, "Reject" | "RejectDrop" | "Pass") {
            continue;
        }
        out.push(Member {
            name: m.clone(),
            provider,
            proxy_type: typ.to_string(),
            is_group,
        });
    }
    Some((out, now))
}

pub(crate) fn needs_providers(proxies: &RawProxies, group: &str) -> bool {
    let Some(all) = proxies.proxies.get(group).and_then(|g| g.all.as_ref()) else {
        return false;
    };
    all.iter()
        .any(|m| m != SMART_HIDE_NODE && !proxies.proxies.contains_key(m))
}

type SharedStates = Arc<Mutex<HashMap<String, GroupState>>>;

fn lock_states(states: &SharedStates) -> std::sync::MutexGuard<'_, HashMap<String, GroupState>> {
    states.lock().unwrap_or_else(|e| e.into_inner())
}

struct Runner {
    groups: Vec<SmartGroup>,
    subs: Vec<String>,
    cancel: watch::Sender<bool>,
}

pub fn spawn(
    clash_sock: PathBuf,
    stats: Arc<SmartStats>,
    fixed: Arc<crate::smart_fixed::SmartFixed>,
    history: Arc<SmartHistory>,
    shutdown: watch::Receiver<bool>,
) {
    tokio::spawn(supervise(clash_sock, stats, fixed, history, shutdown));
}

async fn supervise(
    sock: PathBuf,
    stats: Arc<SmartStats>,
    fixed: Arc<crate::smart_fixed::SmartFixed>,
    history: Arc<SmartHistory>,
    mut shutdown: watch::Receiver<bool>,
) {
    let states: SharedStates = Arc::new(Mutex::new(HashMap::new()));
    let mut runners: HashMap<String, Runner> = HashMap::new();
    let mut last_names: Vec<String> = Vec::new();
    st_log!("scheduler started (sock={})", sock.display());
    loop {
        let (groups, known_subs) = if crate::runtime::ppsub_active() {
            std::fs::read_to_string(crate::geo_cron::ppsub_config_path())
                .map(|j| (parse_smart_groups(&j), parse_sub_names(&j)))
                .unwrap_or_default()
        } else {
            (Vec::new(), Vec::new())
        };
        {
            let live: HashSet<&str> = groups.iter().map(|g| g.name.as_str()).collect();
            lock_states(&states).retain(|k, _| live.contains(k.as_str()));
        }
        stats.retain_groups(&groups);
        let names: Vec<String> = groups.iter().map(|g| g.name.clone()).collect();

        fixed.retain_groups(&names);
        if names != last_names {
            if names.is_empty() {
                st_log!("no smart group configured (ppsub.json), idle");
            } else {
                st_log!(
                    "managing {} smart group(s): {}",
                    names.len(),
                    names.join(", ")
                );
            }
            last_names = names;
        }
        let default_url = crate::web_proxies::read_test_url(Path::new("/tmp/ppgw.ini"));
        let buckets = bucket_by_url(&groups, &default_url);

        runners.retain(|url, r| {
            let keep = buckets.get(url) == Some(&r.groups) && r.subs == known_subs;
            if !keep {
                let _ = r.cancel.send(true);
                st_log!("runner for `{url}` stopped (config changed)");
            }
            keep
        });

        for (url, gs) in &buckets {
            if runners.contains_key(url) {
                continue;
            }
            let (ctx, crx) = watch::channel(false);
            st_log!(
                "runner for `{url}` started, covering: {}",
                group_names(gs).join(", ")
            );
            tokio::spawn(runner(
                sock.clone(),
                url.clone(),
                gs.clone(),
                known_subs.clone(),
                Arc::clone(&states),
                Arc::clone(&stats),
                Arc::clone(&fixed),
                Arc::clone(&history),
                crx,
            ));
            runners.insert(
                url.clone(),
                Runner {
                    groups: gs.clone(),
                    subs: known_subs.clone(),
                    cancel: ctx,
                },
            );
        }
        history.flush_if_due(now_unix_secs());
        if sleep_or_shutdown(SUPERVISOR_TICK, &mut shutdown).await {
            for r in runners.values() {
                let _ = r.cancel.send(true);
            }
            history.flush(true, now_unix_secs());
            break;
        }
    }
    st_log!("scheduler exited");
}

fn bucket_by_url(
    groups: &[SmartGroup],
    default_url: &str,
) -> std::collections::BTreeMap<String, Vec<SmartGroup>> {
    let mut buckets: std::collections::BTreeMap<String, Vec<SmartGroup>> = Default::default();
    let mut seen = std::collections::HashSet::new();
    for g in groups {
        if !seen.insert(g.name.clone()) {
            continue;
        }
        let url = if g.url.is_empty() {
            default_url.to_string()
        } else {
            g.url.clone()
        };
        buckets.entry(url).or_default().push(g.clone());
    }
    buckets
}

fn group_names(gs: &[SmartGroup]) -> Vec<String> {
    gs.iter().map(|g| g.name.clone()).collect()
}

async fn runner(
    sock: PathBuf,
    url: String,
    groups: Vec<SmartGroup>,
    known_subs: Vec<String>,
    states: SharedStates,
    stats: Arc<SmartStats>,
    fixed: Arc<crate::smart_fixed::SmartFixed>,
    history: Arc<SmartHistory>,
    mut cancel: watch::Receiver<bool>,
) {
    let mut gap = CYCLE_GAP;
    loop {
        if !sock.exists() {
            st_log!("clash api {} not up yet, idle", sock.display());
            if sleep_or_shutdown(WAIT_CLASH, &mut cancel).await {
                return;
            }
            continue;
        }
        let mut any_err = false;
        let mut settled = true;
        for g in &groups {
            if *cancel.borrow() {
                return;
            }
            let mut st = lock_states(&states).remove(&g.name).unwrap_or_default();
            let r = run_group_pass(
                &sock,
                g,
                &url,
                &known_subs,
                &mut st,
                &stats,
                &fixed,
                &history,
                &cancel,
            )
            .await;
            lock_states(&states).insert(g.name.clone(), st);
            match r {
                Ok(o) => settled &= o.settled,
                Err(e) => {
                    tracing::warn!(
                        "[LovestGateWay Smart Test] {}: clash api error ({e}), retry in {}s",
                        g.name,
                        ERR_BACKOFF.as_secs()
                    );
                    any_err = true;
                    break;
                }
            }
        }
        if any_err {
            gap = CYCLE_GAP;
            if sleep_or_shutdown(ERR_BACKOFF, &mut cancel).await {
                return;
            }
            continue;
        }
        let prev = gap;
        gap = next_gap(gap, settled);
        if gap != prev {
            st_log!(
                "`{url}`: next full sweep in {}s, current node(s) checked every {}s meanwhile",
                gap.as_secs(),
                ANCHOR_CHECK.as_secs()
            );
        }
        let deadline = tokio::time::Instant::now() + gap;
        loop {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            if left.is_zero() {
                break;
            }
            if sleep_or_shutdown(left.min(ANCHOR_CHECK), &mut cancel).await {
                return;
            }
            if tokio::time::Instant::now() >= deadline || *cancel.borrow() {
                break;
            }
            if check_anchors(&sock, &url, &groups, &states, &stats, &fixed, &history).await {
                gap = CYCLE_GAP;
                break;
            }
        }
    }
}

async fn sleep_or_shutdown(d: Duration, shutdown: &mut watch::Receiver<bool>) -> bool {
    tokio::select! {
        _ = tokio::time::sleep(d) => false,
        _ = shutdown.changed() => *shutdown.borrow(),
    }
}

fn observe_and_publish(
    group: &str,
    url: &str,
    st: &mut GroupState,
    stats: &SmartStats,
    history: &SmartHistory,
    m: &Member,
    d: Option<u32>,
) {
    let backoff = st.observe(&m.name, d, tokio::time::Instant::now());
    let now_sec = now_unix_secs();
    history.record(url, &m.name, &m.proxy_type, d, now_sec);
    let long = history.stats_for(url, &m.name, &m.proxy_type, now_sec);
    let display_score = if long.cost.is_finite() {
        long.cost
    } else {
        st.score(&m.name)
    };
    if long.tests > 0 {
        st.long_stats.insert(m.name.clone(), long);
    }
    log_result(group, &m.name, d, display_score);
    if let Some(b) = backoff {
        st_log!(
            "{group}: {} failed {} times in a row, retest in {}s",
            m.name,
            st.backoff.get(&m.name).map_or(0, |b| b.streak),
            b.as_secs()
        );
    }
    if let Some(h) = st.hist.get(&m.name) {
        stats.publish_node_with(
            group,
            &m.name,
            h,
            st.long_stats.get(&m.name),
            st.gated.contains(&m.name),
        );
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum CandidateTier {
    Normal = 0,
    Slow = 1,
    Flaky = 2,
}

impl CandidateTier {
    fn as_str(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::Slow => "slow",
            Self::Flaky => "flaky",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PickReason {
    Failover,
    FailoverRefine,
    PrimaryRecover,
    GatedOut,
    BetterScore,
    BetterTier {
        from: CandidateTier,
        to: CandidateTier,
    },
}

#[derive(Clone, Copy)]
struct EvalItem<'a> {
    member: &'a Member,
    tier: CandidateTier,
    cost: f64,
    latest_delay: Option<u32>,
}

impl EvalItem<'_> {
    fn cmp_rank(&self, other: &Self) -> std::cmp::Ordering {
        self.tier
            .cmp(&other.tier)
            .then_with(|| self.cost.total_cmp(&other.cost))
            .then_with(|| {
                self.latest_delay
                    .unwrap_or(u32::MAX)
                    .cmp(&other.latest_delay.unwrap_or(u32::MAX))
            })
            .then_with(|| self.member.name.cmp(&other.member.name))
    }
}

fn candidate_tier(
    m: &Member,
    st: &GroupState,
    recent: &[Option<u32>],
    level: SmartSensitivity,
    is_kept: bool,
) -> CandidateTier {
    let long = st.long_stats.get(&m.name);
    let flaky = long.is_some_and(|s| s.flaky);
    let slow = long.is_some_and(|s| smart_is_slow(s, recent, level, is_kept, m.is_nested_group()));
    if !is_kept && flaky {
        CandidateTier::Flaky
    } else if slow {
        CandidateTier::Slow
    } else {
        CandidateTier::Normal
    }
}

fn eval_item<'a>(
    m: &'a Member,
    st: &GroupState,
    recent: &[Option<u32>],
    level: SmartSensitivity,
    is_kept: bool,
    use_long: bool,
) -> EvalItem<'a> {
    EvalItem {
        member: m,
        tier: candidate_tier(m, st, recent, level, is_kept),
        cost: st.effective_score(&m.name, use_long),
        latest_delay: st.latest_delay(&m.name),
    }
}

fn delay_strictly_over_125pct(kept_delay: Option<u32>, best_delay: Option<u32>) -> bool {
    let (Some(kd), Some(bd)) = (kept_delay, best_delay) else {
        return false;
    };
    kd > 0 && bd > 0 && u64::from(kd) * 4 > u64::from(bd) * 5
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PickDecision {
    selected: String,
    switched: bool,
    reason: Option<PickReason>,
    gated: HashSet<String>,
    use_long: bool,
}

fn refresh_long_stats(
    st: &mut GroupState,
    history: &SmartHistory,
    url: &str,
    members: &[Member],
    now_sec: i64,
) {
    let pairs: Vec<(&str, &str)> = members
        .iter()
        .map(|m| (m.name.as_str(), m.proxy_type.as_str()))
        .collect();
    let batch = history.stats_batch(url, &pairs, now_sec);
    st.long_stats.clear();
    for (name, stat) in batch {
        if stat.tests > 0 {
            st.long_stats.insert(name, stat);
        }
    }
}

fn evaluate_pool(
    pool: &[&Member],
    current_in_pool: Option<&str>,
    cur_down: bool,
    level: SmartSensitivity,
    per_sub: bool,
    known_subs: &[String],
    st: &GroupState,
) -> (Option<String>, HashSet<String>, Option<PickReason>, bool) {
    let alive: Vec<&Member> = pool
        .iter()
        .copied()
        .filter(|m| st.latest_ok(&m.name))
        .collect();
    if alive.is_empty() {
        return (None, HashSet::new(), None, false);
    }
    let ready = alive
        .iter()
        .filter(|m| {
            st.long_stats
                .get(&m.name)
                .is_some_and(|s| s.stability.is_some())
        })
        .count();
    // Intentional Bettbox-aligned coverage guard: long-term Cost and short-window
    // NodeHist::score() use different numeric scales, so switch the whole pool once at
    // least half of alive members have reached MIN_SCORE_TESTS instead of mixing scales.
    let use_long = ready * 2 >= alive.len();

    let mut global_limit = u32::MAX;
    let mut sub_limits: HashMap<&str, u32> = HashMap::new();
    if per_sub {
        let mut by_sub_healthy: HashMap<&str, Vec<u32>> = HashMap::new();
        let mut by_sub_all: HashMap<&str, Vec<u32>> = HashMap::new();
        for m in &alive {
            if let Some(d) = st.latest_delay(&m.name) {
                let key = subscription_of(&m.name, known_subs).unwrap_or("");
                by_sub_all.entry(key).or_default().push(d);
                if st.gate_healthy(&m.name, use_long) {
                    by_sub_healthy.entry(key).or_default().push(d);
                }
            }
        }
        for (sub, all_delays) in by_sub_all {
            let delays = by_sub_healthy
                .get(sub)
                .filter(|v| !v.is_empty())
                .map(Vec::as_slice)
                .unwrap_or(&all_delays);
            sub_limits.insert(sub, smart_gate_limit(delays, level));
        }
    } else {
        let healthy_delays: Vec<u32> = alive
            .iter()
            .filter(|m| st.gate_healthy(&m.name, use_long))
            .filter_map(|m| st.latest_delay(&m.name))
            .collect();
        let all_delays: Vec<u32> = alive
            .iter()
            .filter_map(|m| st.latest_delay(&m.name))
            .collect();
        let delays = if !healthy_delays.is_empty() {
            &healthy_delays
        } else {
            &all_delays
        };
        global_limit = smart_gate_limit(delays, level);
    }

    let mut gated = HashSet::new();
    let mut best: Option<EvalItem<'_>> = None;
    let mut best_any: Option<EvalItem<'_>> = None;
    let mut kept: Option<EvalItem<'_>> = None;

    for &m in &alive {
        let is_kept = current_in_pool == Some(m.name.as_str()) && !cur_down;
        let limit = if per_sub {
            let key = subscription_of(&m.name, known_subs).unwrap_or("");
            sub_limits.get(key).copied().unwrap_or(u32::MAX)
        } else {
            global_limit
        };
        let recent = st.recent_vec(&m.name);
        let item = eval_item(m, st, &recent, level, is_kept, use_long);
        if best_any.is_none_or(|b| item.cmp_rank(&b).is_lt()) {
            best_any = Some(item);
        }
        if smart_over_limit(&recent, limit, is_kept, level.entry()) {
            gated.insert(m.name.clone());
            continue;
        }
        if best.is_none_or(|b| item.cmp_rank(&b).is_lt()) {
            best = Some(item);
        }
        if is_kept {
            kept = Some(item);
        }
    }

    let Some(best_item) = best else {
        if cur_down || current_in_pool.is_none() {
            let fallback = best_any.map(|item| item.member.name.clone());
            let reason = if cur_down {
                Some(PickReason::Failover)
            } else {
                Some(PickReason::PrimaryRecover)
            };
            return (fallback, gated, reason, use_long);
        }
        return (None, gated, None, use_long);
    };

    if let Some(kept_item) = kept {
        if kept_item.member.name == best_item.member.name {
            return (Some(kept_item.member.name.clone()), gated, None, use_long);
        }
        if kept_item.cost > best_item.cost * level.tolerance() {
            return (
                Some(best_item.member.name.clone()),
                gated,
                Some(PickReason::BetterScore),
                use_long,
            );
        }
        if best_item.tier < kept_item.tier
            && delay_strictly_over_125pct(kept_item.latest_delay, best_item.latest_delay)
        {
            return (
                Some(best_item.member.name.clone()),
                gated,
                Some(PickReason::BetterTier {
                    from: kept_item.tier,
                    to: best_item.tier,
                }),
                use_long,
            );
        }
        return (Some(kept_item.member.name.clone()), gated, None, use_long);
    }

    let reason = if cur_down {
        Some(PickReason::Failover)
    } else if current_in_pool.is_some() {
        Some(PickReason::GatedOut)
    } else {
        Some(PickReason::PrimaryRecover)
    };
    (Some(best_item.member.name.clone()), gated, reason, use_long)
}

fn is_primary_member(m: &Member, scope_sub: &str, known_subs: &[String]) -> bool {
    !scope_sub.is_empty() && subscription_of(&m.name, known_subs) == Some(scope_sub)
}

fn pick_best_member(
    members: &[Member],
    group: &SmartGroup,
    known_subs: &[String],
    st: &GroupState,
    current: &str,
    cur_down: bool,
) -> PickDecision {
    let all_refs: Vec<&Member> = members.iter().collect();
    let cur_in = |pool: &[&Member]| pool.iter().any(|m| m.name == current).then_some(current);

    let (chosen, gated, reason, use_long) = match group.scope {
        SmartScope::Global => evaluate_pool(
            &all_refs,
            cur_in(&all_refs),
            cur_down,
            group.sensitivity,
            false,
            known_subs,
            st,
        ),
        SmartScope::PerSub => evaluate_pool(
            &all_refs,
            cur_in(&all_refs),
            cur_down,
            group.sensitivity,
            true,
            known_subs,
            st,
        ),
        SmartScope::SingleSub => {
            let (primary, other): (Vec<&Member>, Vec<&Member>) = all_refs
                .iter()
                .copied()
                .partition(|m| is_primary_member(m, &group.scope_sub, known_subs));
            if primary.is_empty() {
                evaluate_pool(
                    &all_refs,
                    cur_in(&all_refs),
                    cur_down,
                    group.sensitivity,
                    false,
                    known_subs,
                    st,
                )
            } else if primary.iter().any(|m| st.latest_ok(&m.name)) {
                evaluate_pool(
                    &primary,
                    cur_in(&primary),
                    cur_down,
                    group.sensitivity,
                    false,
                    known_subs,
                    st,
                )
            } else if group.fallback_other && !other.is_empty() {
                evaluate_pool(
                    &other,
                    cur_in(&other),
                    cur_down,
                    group.sensitivity,
                    true,
                    known_subs,
                    st,
                )
            } else {
                (None, HashSet::new(), None, false)
            }
        }
    };

    match chosen {
        Some(sel) if sel != current => PickDecision {
            selected: sel,
            switched: true,
            reason,
            gated,
            use_long,
        },
        _ => PickDecision {
            selected: current.to_string(),
            switched: false,
            reason: None,
            gated,
            use_long,
        },
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_group_pass(
    sock: &Path,
    group_cfg: &SmartGroup,
    url: &str,
    known_subs: &[String],
    st: &mut GroupState,
    stats: &SmartStats,
    fixed: &crate::smart_fixed::SmartFixed,
    history: &SmartHistory,
    shutdown: &watch::Receiver<bool>,
) -> std::io::Result<PassOutcome> {
    let group = group_cfg.name.as_str();
    let unsettled = PassOutcome { settled: false };
    let px: RawProxies = fetch_typed(sock, "/proxies").await?;
    let providers: Option<RawProviders> = if needs_providers(&px, group) {
        Some(fetch_typed(sock, "/providers/proxies").await?)
    } else {
        None
    };
    let Some((members, now)) = eligible_members(&px, providers.as_ref(), group) else {
        st_log!("{group}: group not present in clash yet, skip this cycle");
        return Ok(unsettled);
    };
    if members.is_empty() {
        st_log!("{group}: no testable member, skip this cycle");
        return Ok(unsettled);
    }

    let live: HashSet<&str> = members.iter().map(|m| m.name.as_str()).collect();
    st.hist.retain(|k, _| live.contains(k.as_str()));
    st.long_stats.retain(|k, _| live.contains(k.as_str()));
    st.gated.retain(|k| live.contains(k.as_str()));
    st.backoff.retain(|k, _| live.contains(k.as_str()));

    let mut locked = fixed.get(group);
    if let Some(l) = &locked
        && !members.iter().any(|m| &m.name == l)
    {
        fixed.clear(group);
        st_info!("{group}: locked node `{l}` is gone from the group, lock released");
        locked = None;
    }

    let seeded = seed_from_clash(st, &members, &px, providers.as_ref(), url);
    if seeded > 0 {
        st_log!("{group}: seeded history for {seeded} node(s) from clash delay data");
    }
    refresh_long_stats(st, history, url, &members, now_unix_secs());
    stats.publish_with(group, &st.hist, &st.long_stats, &st.gated);

    let no_data: Vec<&Member> = members
        .iter()
        .filter(|m| st.hist.get(&m.name).is_none_or(NodeHist::is_empty))
        .collect();

    if no_data.len() == members.len() {
        let r = ladder_pass(
            sock,
            group_cfg,
            url,
            known_subs,
            st,
            &members,
            &now,
            locked.as_deref(),
            history,
        )
        .await;
        refresh_long_stats(st, history, url, &members, now_unix_secs());
        stats.publish_with(group, &st.hist, &st.long_stats, &st.gated);
        return r.map(|()| unsettled);
    }

    if !no_data.is_empty() {
        st_log!(
            "{group}: testing {} node(s) without history (concurrent, {}ms timeout)",
            no_data.len(),
            REGULAR_TIMEOUT_MS
        );
        for (m, d) in test_many(sock, &no_data, url, REGULAR_TIMEOUT_MS).await {
            observe_and_publish(group, url, st, stats, history, &m, d);
        }
        refresh_long_stats(st, history, url, &members, now_unix_secs());
        stats.publish_with(group, &st.hist, &st.long_stats, &st.gated);
    }
    let mut switched = false;

    let mut current = now.clone();
    if !members.iter().any(|m| m.name == current) {
        history.mark_grace(now_unix_secs());
        let pick = locked.clone().or_else(|| {
            let decision = pick_best_member(&members, group_cfg, known_subs, st, "", true);
            if !decision.selected.is_empty() {
                Some(decision.selected)
            } else {
                members
                    .iter()
                    .min_by(|a, b| st.score(&a.name).total_cmp(&st.score(&b.name)))
                    .map(|m| m.name.clone())
            }
        });
        if let Some(pick) = pick
            && select_node(sock, group, &pick).await?
        {
            st_info!(
                "{group}: current selection `{current}` invalid (clash reloaded?), reselected `{pick}`"
            );
            current = pick;
            switched = true;
        }
    }

    let anchor = locked.clone().unwrap_or_else(|| current.clone());
    st_log!(
        "{group}: sequential sweep over {} node(s), current `{current}` (sensitivity={}, scope={}){}",
        members.len(),
        group_cfg.sensitivity.as_str(),
        group_cfg.scope.as_str(),
        locked
            .as_deref()
            .map(|l| format!(", user-locked to `{l}`"))
            .unwrap_or_default()
    );
    if let Some(cur) = members.iter().find(|m| m.name == anchor) {
        let mut d = test_member(sock, cur, url, REGULAR_TIMEOUT_MS).await;

        if d.is_none() && !st.backoff.contains_key(&cur.name) {
            st_log!(
                "{group}: current node `{}` failed, retest in {}s to confirm",
                cur.name,
                CONFIRM_DELAY.as_secs()
            );
            if sleep_or_shutdown(CONFIRM_DELAY, &mut shutdown.clone()).await {
                return Ok(unsettled);
            }
            d = test_member(sock, cur, url, REGULAR_TIMEOUT_MS).await;
            if d.is_some() {
                st_log!(
                    "{group}: `{}` answered the retest, transient failure ignored",
                    cur.name
                );
            } else {
                observe_and_publish(group, url, st, stats, history, cur, None);
            }
        }
        observe_and_publish(group, url, st, stats, history, cur, d);
    }
    let anchor_ok = st.latest_ok(&anchor);

    if let Some(l) = locked.clone()
        && !st.latest_ok(&l)
    {
        fixed.clear(group);
        st_info!("{group}: locked node `{l}` is down, lock released, back to auto");
        locked = None;
    }

    if let Some(l) = locked.clone()
        && current != l
        && select_node(sock, group, &l).await?
    {
        st_info!("{group}: hold on user-locked `{l}` (was `{current}`)");
        current = l;
        switched = true;
    }

    let single_sub_active = group_cfg.scope == SmartScope::SingleSub
        && members
            .iter()
            .any(|m| is_primary_member(m, &group_cfg.scope_sub, known_subs));

    let mut primary_rest: Vec<&Member> = Vec::new();
    let mut other_rest: Vec<&Member> = Vec::new();
    for m in members.iter().filter(|m| m.name != anchor) {
        if single_sub_active && !is_primary_member(m, &group_cfg.scope_sub, known_subs) {
            other_rest.push(m);
        } else {
            primary_rest.push(m);
        }
    }
    let sort_by_rank = |list: &mut Vec<&Member>, st: &GroupState| {
        let level = group_cfg.sensitivity;
        list.sort_by(|a, b| {
            let ra = st.recent_vec(&a.name);
            let rb = st.recent_vec(&b.name);
            let ia = eval_item(a, st, &ra, level, false, true);
            let ib = eval_item(b, st, &rb, level, false, true);
            ia.cmp_rank(&ib)
        });
    };
    sort_by_rank(&mut primary_rest, st);
    sort_by_rank(&mut other_rest, st);

    let clock = tokio::time::Instant::now();
    let mut skipped = 0usize;
    let mut failover_from: Option<String> = None;

    // Phase 1: sweep primary candidates (or all members when not single_sub).
    // Only fail over immediately mid-sweep if `current` is confirmed down.
    for m in primary_rest {
        if *shutdown.borrow() {
            break;
        }
        if st.in_backoff(&m.name, clock) {
            skipped += 1;
            continue;
        }
        let d = test_member(sock, m, url, REGULAR_TIMEOUT_MS).await;
        observe_and_publish(group, url, st, stats, history, m, d);

        if locked.is_none()
            && st.confirmed_down(&current)
            && st.latest_ok(&m.name)
            && select_node(sock, group, &m.name).await?
        {
            st_info!(
                "{group}: switch `{current}` -> `{}` (current node failed twice in a row)",
                m.name
            );
            spawn_drain(sock.to_path_buf(), group.to_string(), current.clone());
            failover_from.get_or_insert_with(|| current.clone());
            current = m.name.clone();
            switched = true;
        }
    }

    // In SingleSub mode, probe other subscriptions only when all primary members are down
    // and fallback_other is enabled.
    if single_sub_active && group_cfg.fallback_other && !other_rest.is_empty() {
        let any_primary_ok = members.iter().any(|m| {
            is_primary_member(m, &group_cfg.scope_sub, known_subs) && st.latest_ok(&m.name)
        });
        if !any_primary_ok {
            st_log!(
                "{group}: primary subscription `{}` has no healthy node, probing {} fallback node(s)",
                group_cfg.scope_sub,
                other_rest.len()
            );
            for m in other_rest {
                if *shutdown.borrow() {
                    break;
                }
                if st.in_backoff(&m.name, clock) {
                    skipped += 1;
                    continue;
                }
                let d = test_member(sock, m, url, REGULAR_TIMEOUT_MS).await;
                observe_and_publish(group, url, st, stats, history, m, d);

                if locked.is_none()
                    && st.confirmed_down(&current)
                    && st.latest_ok(&m.name)
                    && select_node(sock, group, &m.name).await?
                {
                    st_info!(
                        "{group}: fallback switch `{current}` -> `{}` (primary `{}` unavailable)",
                        m.name,
                        group_cfg.scope_sub
                    );
                    spawn_drain(sock.to_path_buf(), group.to_string(), current.clone());
                    failover_from.get_or_insert_with(|| current.clone());
                    current = m.name.clone();
                    switched = true;
                }
            }
        }
    }

    // Phase 2: refresh long-term stats once and run unified scoped P25 gate + hysteresis decision.
    // When Phase 1 already performed an emergency failover, evaluate against the downed original
    // node so the temporary failover node does not gain is_kept flaky exemption, hysteresis, or
    // tolerance protection, while avoiding duplicate PUT/drain if it already matches the winner.
    refresh_long_stats(st, history, url, &members, now_unix_secs());
    let (eval_current, eval_cur_down) = match failover_from.as_deref() {
        Some(dead) => (dead, true),
        None => (current.as_str(), st.confirmed_down(&current)),
    };
    let decision = pick_best_member(
        &members,
        group_cfg,
        known_subs,
        st,
        eval_current,
        eval_cur_down,
    );
    st.gated = decision.gated.clone();

    let phase2_switch = decision.switched && decision.selected != current;
    let phase2_reason = if failover_from.is_some() {
        Some(PickReason::FailoverRefine)
    } else {
        decision.reason
    };

    if locked.is_none() && phase2_switch && select_node(sock, group, &decision.selected).await? {
        let old = current.clone();
        let cand_cost = st.effective_score(&decision.selected, decision.use_long);
        let cur_cost = st.effective_score(&old, decision.use_long);
        let cur_delay = st.latest_delay(&old);
        let cand_delay = st.latest_delay(&decision.selected);
        let msg = format_switch_log(
            group,
            &old,
            &decision.selected,
            phase2_reason,
            group_cfg,
            cur_cost,
            cand_cost,
            cur_delay,
            cand_delay,
        );
        st_info!("{msg}");
        if matches!(phase2_reason, Some(PickReason::Failover)) {
            spawn_drain(sock.to_path_buf(), group.to_string(), old);
        }
        current = decision.selected;
        switched = true;
    }

    stats.publish_with(group, &st.hist, &st.long_stats, &st.gated);

    st_log!(
        "{group}: sweep done, selected `{current}` (cost {}){}{}",
        fmt_score(st.effective_score(&current, decision.use_long)),
        if locked.is_some() { " [locked]" } else { "" },
        if skipped > 0 {
            format!(", {skipped} node(s) in backoff skipped")
        } else {
            String::new()
        }
    );

    let cur_score = st.effective_score(&current, decision.use_long);
    let recovering = members.iter().any(|m| {
        m.name != current
            && (!single_sub_active || is_primary_member(m, &group_cfg.scope_sub, known_subs))
            && st.latest_ok(&m.name)
            && st.hist.get(&m.name).is_some_and(|h| {
                h.has_failures() && h.mean_ok().is_some_and(|mean| mean < cur_score)
            })
    });
    let keep = locked.unwrap_or(current);
    st.anchor = members.iter().find(|m| m.name == keep).cloned();
    Ok(PassOutcome {
        settled: !switched && anchor_ok && !recovering,
    })
}

async fn check_anchors(
    sock: &Path,
    url: &str,
    groups: &[SmartGroup],
    states: &SharedStates,
    stats: &SmartStats,
    fixed: &crate::smart_fixed::SmartFixed,
    history: &SmartHistory,
) -> bool {
    let mut failed = false;
    for g in groups {
        let mut st = lock_states(states).remove(&g.name).unwrap_or_default();

        let target = match (fixed.get(&g.name), st.anchor.clone()) {
            (Some(l), Some(a)) if a.name != l => None,
            (_, a) => a,
        };
        if let Some(m) = target {
            match test_member(sock, &m, url, REGULAR_TIMEOUT_MS).await {
                Some(d) => observe_and_publish(&g.name, url, &mut st, stats, history, &m, Some(d)),
                None => {
                    st_info!(
                        "{}: current node `{}` failed its check, full sweep now",
                        g.name,
                        m.name
                    );
                    failed = true;
                }
            }
        }
        lock_states(states).insert(g.name.clone(), st);
        if failed {
            break;
        }
    }
    failed
}

#[allow(clippy::too_many_arguments)]
fn format_switch_log(
    group: &str,
    old: &str,
    selected: &str,
    reason: Option<PickReason>,
    group_cfg: &SmartGroup,
    cur_cost: f64,
    cand_cost: f64,
    cur_delay: Option<u32>,
    cand_delay: Option<u32>,
) -> String {
    match reason {
        Some(PickReason::Failover) => {
            format!("{group}: switch `{old}` -> `{selected}` (current node confirmed down)")
        }
        Some(PickReason::FailoverRefine) => format!(
            "{group}: switch `{old}` -> `{selected}` (refined after failover, cost {} vs {})",
            fmt_score(cand_cost),
            fmt_score(cur_cost)
        ),
        Some(PickReason::PrimaryRecover) => format!(
            "{group}: switch `{old}` -> `{selected}` (primary subscription `{}` recovered, cost {})",
            group_cfg.scope_sub,
            fmt_score(cand_cost)
        ),
        Some(PickReason::GatedOut) => format!(
            "{group}: switch `{old}` -> `{selected}` (current gated out, cost {} vs {})",
            fmt_score(cand_cost),
            fmt_score(cur_cost)
        ),
        Some(PickReason::BetterTier { from, to }) => format!(
            "{group}: switch `{old}` -> `{selected}` (health tier {} -> {}, delay {}ms > 1.25x {}ms, cost {} vs {})",
            from.as_str(),
            to.as_str(),
            cur_delay.unwrap_or(0),
            cand_delay.unwrap_or(0),
            fmt_score(cand_cost),
            fmt_score(cur_cost)
        ),
        Some(PickReason::BetterScore) | None => format!(
            "{group}: switch `{old}` -> `{selected}` (cost {} < {}, tol={:.2})",
            fmt_score(cand_cost),
            fmt_score(cur_cost),
            group_cfg.sensitivity.tolerance()
        ),
    }
}

fn log_result(group: &str, name: &str, delay: Option<u32>, score: f64) {
    match delay {
        Some(d) => st_log!("{group}: {name} -> {d}ms (score {})", fmt_score(score)),
        None => st_log!("{group}: {name} -> timeout (score {})", fmt_score(score)),
    }
}

fn fmt_score(s: f64) -> String {
    if s.is_finite() {
        format!("{}", s.round() as u64)
    } else {
        "∞".to_string()
    }
}

fn seed_from_clash(
    st: &mut GroupState,
    members: &[Member],
    px: &RawProxies,
    providers: Option<&RawProviders>,
    url: &str,
) -> usize {
    let mut seeded = 0;
    for m in members {
        if st.hist.get(&m.name).is_some_and(|h| !h.is_empty()) {
            continue;
        }

        let node: Option<&RawNode> = match px.proxies.get(&m.name) {
            Some(n) => Some(n),
            None => m.provider.as_ref().and_then(|pname| {
                providers?
                    .providers
                    .get(pname)?
                    .proxies
                    .iter()
                    .find(|n| n.name.as_deref() == Some(&m.name))
            }),
        };
        let Some(node) = node else { continue };
        let hist = node
            .extra
            .get(url)
            .map(|b| &b.history)
            .filter(|h| !h.is_empty())
            .or(Some(&node.history).filter(|h| !h.is_empty()));
        let Some(hist) = hist else { continue };
        let mut any = false;
        for e in hist.iter().rev().take(HIST_CAP).rev() {
            if let Some(d) = e.delay {
                st.push(&m.name, if d == 0 { None } else { Some(d as u32) });
                any = true;
            }
        }
        if any {
            seeded += 1;
        }
    }
    seeded
}

fn pick_ladder_best<'a>(
    results: &'a [(Member, Option<u32>)],
    locked: Option<&str>,
) -> Option<(&'a Member, u32)> {
    if let Some(l) = locked
        && let Some((m, Some(d))) = results.iter().find(|(m, d)| m.name == l && d.is_some())
    {
        return Some((m, *d));
    }
    results
        .iter()
        .filter_map(|(m, d)| d.map(|d| (m, d)))
        .min_by_key(|&(_, d)| d)
}

#[allow(clippy::too_many_arguments)]
async fn ladder_pass(
    sock: &Path,
    group_cfg: &SmartGroup,
    url: &str,
    known_subs: &[String],
    st: &mut GroupState,
    members: &[Member],
    now: &str,
    locked: Option<&str>,
    history: &SmartHistory,
) -> std::io::Result<()> {
    let group = group_cfg.name.as_str();
    let single_sub_active = group_cfg.scope == SmartScope::SingleSub
        && members
            .iter()
            .any(|m| is_primary_member(m, &group_cfg.scope_sub, known_subs));
    let refs: Vec<&Member> = if single_sub_active && !group_cfg.fallback_other {
        members
            .iter()
            .filter(|m| is_primary_member(m, &group_cfg.scope_sub, known_subs))
            .collect()
    } else {
        members.iter().collect()
    };
    st_log!(
        "{group}: no history at all, laddered concurrent probe over {} node(s)",
        refs.len()
    );
    for t in LADDER_MS {
        let results = test_many(sock, &refs, url, t).await;
        let now_sec = now_unix_secs();
        let mut ok = 0;
        for (m, d) in &results {
            if let Some(d) = d {
                ok += 1;
                st.push(&m.name, Some(*d));
                history.record(url, &m.name, &m.proxy_type, Some(*d), now_sec);
            }
        }
        let best = if single_sub_active && locked.is_none() {
            results
                .iter()
                .filter(|(m, _)| is_primary_member(m, &group_cfg.scope_sub, known_subs))
                .filter_map(|(m, d)| d.map(|d| (m, d)))
                .min_by_key(|&(_, d)| d)
                .or_else(|| {
                    group_cfg
                        .fallback_other
                        .then(|| pick_ladder_best(&results, None))
                        .flatten()
                })
        } else {
            pick_ladder_best(&results, locked)
        };
        st_log!("{group}: ladder timeout={t}ms -> {ok}/{} ok", refs.len());
        if let Some((m, d)) = best {
            if m.name == now || select_node(sock, group, &m.name).await? {
                st_info!("{group}: initial pick `{}` ({d}ms, lowest delay)", m.name);
            }
            return Ok(());
        }
    }
    tracing::warn!("[LovestGateWay Smart Test] {group}: all nodes timed out at every ladder step");
    Ok(())
}

async fn test_many(
    sock: &Path,
    members: &[&Member],
    url: &str,
    timeout_ms: u64,
) -> Vec<(Member, Option<u32>)> {
    let mut out = Vec::with_capacity(members.len());
    for chunk in members.chunks(MAX_CONCURRENT) {
        let mut set = tokio::task::JoinSet::new();
        for m in chunk {
            let (sock, m, url) = (sock.to_path_buf(), (*m).clone(), url.to_string());
            set.spawn(async move {
                let d = test_member(&sock, &m, &url, timeout_ms).await;
                (m, d)
            });
        }
        while let Some(r) = set.join_next().await {
            if let Ok(v) = r {
                out.push(v);
            }
        }
    }
    out
}

async fn test_member(sock: &Path, m: &Member, url: &str, timeout_ms: u64) -> Option<u32> {
    let enc = crate::web_proxies::pct_encode_segment(&m.name);
    let query = format!(
        "?timeout={timeout_ms}&url={}",
        crate::web_proxies::pct_encode_segment(url)
    );
    let path = match &m.provider {
        Some(p) => format!(
            "/providers/proxies/{}/{enc}/healthcheck{query}",
            crate::web_proxies::pct_encode_segment(p)
        ),
        None => format!("/proxies/{enc}/delay{query}"),
    };

    let (status, body) = uds_request(
        sock,
        "GET",
        &path,
        None,
        Duration::from_millis(timeout_ms + 3000),
    )
    .await
    .ok()?;
    if status != 200 {
        return None;
    }
    serde_json::from_slice::<Value>(&body)
        .ok()?
        .get("delay")?
        .as_u64()
        .map(|d| d as u32)
}

async fn select_node(sock: &Path, group: &str, name: &str) -> std::io::Result<bool> {
    let path = format!("/proxies/{}", crate::web_proxies::pct_encode_segment(group));
    let body = serde_json::json!({ "name": name }).to_string();
    let (status, _) = uds_request(sock, "PUT", &path, Some(&body), SELECT_TIMEOUT).await?;
    if !(200..300).contains(&status) {
        tracing::warn!(
            group,
            name,
            status,
            "smart speedtest: select rejected by clash"
        );
        return Ok(false);
    }
    Ok(true)
}

async fn fetch_connections(sock: &Path) -> std::io::Result<Vec<crate::clash_pull::ClashConn>> {
    let (status, body) = uds_request(sock, "GET", "/connections", None, SNAPSHOT_TIMEOUT).await?;
    if status != 200 {
        return Err(std::io::Error::other(format!(
            "clash /connections -> {status}"
        )));
    }
    Ok(crate::clash_pull::parse_connections(
        &String::from_utf8_lossy(&body),
    ))
}

async fn close_connections(sock: &Path, ids: &[String]) -> usize {
    let mut n = 0;
    for id in ids {
        let path = format!(
            "/connections/{}",
            crate::web_proxies::pct_encode_segment(id)
        );
        if let Ok((status, _)) = uds_request(sock, "DELETE", &path, None, SELECT_TIMEOUT).await
            && (200..300).contains(&status)
        {
            n += 1;
        }
    }
    n
}

fn spawn_drain(sock: PathBuf, group: String, old: String) {
    tokio::spawn(async move {
        let Ok(first) = fetch_connections(&sock).await else {
            return;
        };
        if !first.iter().any(|c| via_node(c, &group, &old)) {
            return;
        }
        tokio::time::sleep(DRAIN_PROBE).await;
        let Ok(second) = fetch_connections(&sock).await else {
            return;
        };
        let (stalled, mut moving) = stalled_on(&group, &old, &first, &second);
        let mut closed = close_connections(&sock, &stalled).await;
        if !moving.is_empty() {
            tokio::time::sleep(DRAIN_RECHECK).await;
            if let Ok(third) = fetch_connections(&sock).await {
                let keep: std::collections::HashSet<&str> =
                    moving.iter().map(String::as_str).collect();
                let second: Vec<_> = second
                    .into_iter()
                    .filter(|c| keep.contains(c.id.as_str()))
                    .collect();
                let (later, still) = stalled_on(&group, &old, &second, &third);
                closed += close_connections(&sock, &later).await;
                moving = still;
            }
        }
        st_info!(
            "{group}: moved off `{old}`: closed {closed} stalled/idle connection(s), kept {} still moving data",
            moving.len()
        );
    });
}

async fn fetch_typed<T: serde::de::DeserializeOwned>(
    sock: &Path,
    path: &str,
) -> std::io::Result<T> {
    let (status, body) = uds_request(sock, "GET", path, None, SNAPSHOT_TIMEOUT).await?;
    if status != 200 {
        return Err(std::io::Error::other(format!("clash {path} -> {status}")));
    }
    serde_json::from_slice(&body).map_err(std::io::Error::other)
}

async fn uds_request(
    sock: &Path,
    method: &str,
    path: &str,
    body: Option<&str>,
    timeout: Duration,
) -> std::io::Result<(u16, Vec<u8>)> {
    tokio::time::timeout(timeout, uds_request_inner(sock, method, path, body))
        .await
        .map_err(|_| {
            std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                format!("clash {path} did not answer within {timeout:?}"),
            )
        })?
}

async fn uds_request_inner(
    sock: &Path,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> std::io::Result<(u16, Vec<u8>)> {
    let mut up = UnixStream::connect(sock).await?;
    let req = match body {
        Some(b) => format!(
            "{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{b}",
            b.len()
        ),
        None => format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"),
    };
    up.write_all(req.as_bytes()).await?;
    up.flush().await?;
    let mut buf = Vec::new();
    let hl = sb_web::http::read_head(&mut up, &mut buf).await?;
    let resp = sb_web::http::parse_response(&buf[..hl])?;
    let status = resp.status;
    let chunked = matches!(resp.framing(false), Ok(sb_web::http::Framing::Chunked));
    let mut data = buf.split_off(hl);
    let mut rest = Vec::new();
    tokio::io::AsyncReadExt::take(&mut up, MAX_RESP_BYTES)
        .read_to_end(&mut rest)
        .await?;
    data.extend_from_slice(&rest);
    if chunked {
        data = dechunk(&data);
    }
    Ok((status, data))
}

fn dechunk(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < data.len() {
        let Some(rel) = data[i..].windows(2).position(|w| w == b"\r\n") else {
            break;
        };
        let nl = i + rel;
        let hex = std::str::from_utf8(&data[i..nl]).unwrap_or("");
        let size =
            usize::from_str_radix(hex.split(';').next().unwrap_or("").trim(), 16).unwrap_or(0);
        i = nl + 2;
        if size == 0 || i + size > data.len() {
            break;
        }
        out.extend_from_slice(&data[i..i + size]);
        i += size + 2;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rp(v: serde_json::Value) -> RawProxies {
        serde_json::from_value(v).unwrap()
    }
    fn rv(v: serde_json::Value) -> RawProviders {
        serde_json::from_value(v).unwrap()
    }
    fn hist(samples: &[Option<u32>]) -> NodeHist {
        let mut h = NodeHist::default();
        for s in samples {
            h.push(*s);
        }
        h
    }

    fn member(name: &str) -> Member {
        Member {
            name: name.to_string(),
            provider: None,
            proxy_type: "Socks5".to_string(),
            is_group: false,
        }
    }

    fn default_group(name: &str) -> SmartGroup {
        SmartGroup::new(name, "http://t/")
    }

    #[test]
    fn latest_ok_looks_only_at_the_newest_sample() {
        let mut st = GroupState::default();

        st.hist.insert("A".into(), hist(&[None, None, Some(120)]));
        st.hist
            .insert("B".into(), hist(&[Some(80), Some(80), None]));
        assert!(st.latest_ok("A"), "recovered node counts as up");
        assert!(!st.latest_ok("B"), "latest failure counts as down");
        assert!(!st.latest_ok("never-tested"), "no sample is not up");
    }

    #[test]
    fn ladder_prefers_the_locked_node_over_the_fastest() {
        let results = vec![
            (member("A"), Some(300)),
            (member("B"), Some(50)),
            (member("C"), None),
        ];

        assert_eq!(pick_ladder_best(&results, None).unwrap().0.name, "B");

        assert_eq!(pick_ladder_best(&results, Some("A")).unwrap().0.name, "A");

        assert_eq!(pick_ladder_best(&results, Some("C")).unwrap().0.name, "B");

        assert_eq!(pick_ladder_best(&results, Some("Z")).unwrap().0.name, "B");

        let all_fail = vec![(member("A"), None)];
        assert!(pick_ladder_best(&all_fail, Some("A")).is_none());
    }

    #[test]
    fn score_prefers_stable_low_latency() {
        let stable = hist(&[Some(100), Some(100), Some(100), Some(100)]);
        let jittery = hist(&[Some(50), Some(300), Some(50), Some(300)]);
        assert!(stable.score() < jittery.score());

        let lossy = hist(&[Some(100), None, Some(100), None]);
        let slow_stable = hist(&[Some(200), Some(200), Some(200), Some(200)]);
        assert!(slow_stable.score() < lossy.score());

        assert_eq!(hist(&[None, None]).score(), f64::INFINITY);
        assert_eq!(NodeHist::default().score(), f64::INFINITY);
    }

    #[test]
    fn hist_caps_at_8_samples() {
        let mut h = NodeHist::default();
        for i in 0..20 {
            h.push(Some(i));
        }
        assert_eq!(h.samples.len(), HIST_CAP);
        assert_eq!(h.samples.front(), Some(&Some(12)), "old sample evicted");
    }

    #[test]
    fn parse_smart_groups_filters_and_trims() {
        let j = r#"{"subs":[{"name":"Main"},{"name":"Backup"}],"node-groups":[
            {"name":"A","smart":true,"speedtest_url":" http://x ","smart_sensitivity":"lazy","smart_scope":"single_sub","smart_sub":" Main ","smart_fallback_other":false},
            {"name":"B","speedtest_url":"http://y","interval":300},
            {"name":"C","smart":true,"smart_scope":"per_sub","smart_sensitivity":"active"},
            {"name":"","smart":true},
            {"name":"D","smart":false}
        ]}"#;
        let g = parse_smart_groups(j);
        assert_eq!(
            g,
            vec![
                SmartGroup {
                    name: "A".into(),
                    url: "http://x".into(),
                    sensitivity: SmartSensitivity::Lazy,
                    scope: SmartScope::SingleSub,
                    scope_sub: "Main".into(),
                    fallback_other: false,
                },
                SmartGroup {
                    name: "C".into(),
                    url: "".into(),
                    sensitivity: SmartSensitivity::Active,
                    scope: SmartScope::PerSub,
                    scope_sub: String::new(),
                    fallback_other: true,
                },
            ]
        );
        assert_eq!(parse_sub_names(j), vec!["Main", "Backup"]);
        assert!(parse_smart_groups("not json").is_empty());
        assert!(parse_smart_groups("{}").is_empty());
    }

    #[test]
    fn eligible_members_skips_marker_and_reject_types() {
        let px = rp(json!({"proxies":{
            "Smart":{"type":"Selector","now":"N1","all":["N1","N2","DIRECT","REJECT",
                     "smartspeedtest@hide","Sub_Sub: 1.23G/2.00G@@2026-08-01"]},
            "N1":{"type":"Trojan"},
            "N2":{"type":"Vless"},
            "DIRECT":{"type":"Direct"},
            "REJECT":{"type":"Reject"},
            "smartspeedtest@hide":{"type":"Reject"},
            "Sub_Sub: 1.23G/2.00G@@2026-08-01":{"type":"Shadowsocks"}
        }}));
        let (m, now) = eligible_members(&px, None, "Smart").unwrap();
        let names: Vec<&str> = m.iter().map(|m| m.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["N1", "N2", "DIRECT"],
            "skip reject-type, tag nodes and traffic virtual nodes containing @@"
        );
        assert_eq!(now, "N1");
        assert!(m.iter().all(|m| m.provider.is_none()));

        assert!(eligible_members(&px, None, "Nope").is_none());
    }

    #[test]
    fn eligible_members_locates_provider_nodes() {
        let px = rp(json!({"proxies":{
            "Grp":{"type":"Selector","now":"P1","all":["P1","smartspeedtest@hide","Ghost"]}
        }}));
        let pv = rv(json!({"providers":{
            "Grp=(Pre🔗Grp)":{"proxies":[
                {"name":"P1","type":"Trojan"},
                {"name":"smartspeedtest@hide","type":"Reject"}
            ]}
        }}));
        assert!(needs_providers(&px, "Grp"));
        let (m, _) = eligible_members(&px, Some(&pv), "Grp").unwrap();
        assert_eq!(
            m.len(),
            1,
            "Ghost not found on either side → skip; tag nodes skipped"
        );
        assert_eq!(m[0].name, "P1");
        assert_eq!(m[0].provider.as_deref(), Some("Grp=(Pre🔗Grp)"));
    }

    #[test]
    fn needs_providers_false_when_all_toplevel() {
        let px = rp(json!({"proxies":{
            "Smart":{"all":["N1","smartspeedtest@hide"]},
            "N1":{"type":"Trojan"}
        }}));
        assert!(
            !needs_providers(&px, "Smart"),
            "tag nodes should not trigger provider pulls"
        );
        assert!(!needs_providers(&px, "Nope"));
    }

    #[test]
    fn bucket_groups_by_effective_url() {
        let gs = vec![
            SmartGroup::new("A", "http://x"),
            SmartGroup::new("B", ""),
            SmartGroup::new("C", "http://x"),
            SmartGroup::new("D", "http://def"),
            SmartGroup::new("A", "http://dup"),
        ];
        let b = bucket_by_url(&gs, "http://def");
        assert_eq!(b.len(), 2, "{b:?}");

        assert_eq!(group_names(&b["http://x"]), vec!["A", "C"]);
        assert_eq!(group_names(&b["http://def"]), vec!["B", "D"]);
    }

    #[test]
    fn seed_from_clash_prefers_url_bucket_and_falls_back() {
        let px = rp(json!({"proxies":{

            "N1":{"type":"Trojan",
                  "history":[{"delay":999}],
                  "extra":{"http://t":{"history":[{"delay":100},{"delay":0},{"delay":120}]}}},

            "N2":{"type":"Vless","history":[{"delay":300}],
                  "extra":{"http://other":{"history":[{"delay":280}]}}},

            "N3":{"type":"Vless","history":[]}
        }}));
        let members = vec![member("N1"), member("N2"), member("N3")];
        let mut st = GroupState::default();
        let n = seed_from_clash(&mut st, &members, &px, None, "http://t");
        assert_eq!(n, 2);
        assert_eq!(
            st.hist["N1"].samples,
            vec![Some(100), None, Some(120)],
            "extra[url] bucket takes priority, delay=0 counted as failure"
        );
        assert_eq!(
            st.hist["N2"].samples,
            vec![Some(300)],
            "top-level history fallback"
        );
        assert!(!st.hist.contains_key("N3"));

        let n2 = seed_from_clash(&mut st, &members, &px, None, "http://t");
        assert_eq!(n2, 0);
    }

    #[test]
    fn stats_publish_snapshot() {
        let stats = SmartStats::default();
        let mut hist = HashMap::new();
        hist.insert("N1".to_string(), hist_of(&[Some(100), None]));
        hist.insert("Dead".to_string(), hist_of(&[None]));
        stats.publish("G", &hist);
        let v = stats.group_scores("G").unwrap();
        assert_eq!(v["N1"]["samples"], json!([100, null]));
        assert!(v["N1"]["score"].as_u64().unwrap() >= 100);
        assert_eq!(v["Dead"]["score"], Value::Null, "all failed → score null");
        assert!(stats.group_scores("X").is_none());
        stats.retain_groups(&[]);
        assert!(stats.group_scores("G").is_none());
    }

    fn hist_of(samples: &[Option<u32>]) -> NodeHist {
        let mut h = NodeHist::default();
        for s in samples {
            h.push(*s);
        }
        h
    }

    #[test]
    fn incremental_publish_matches_full_rebuild() {
        let mut st = GroupState::default();
        for (name, s) in [
            ("A", Some(120)),
            ("B", None),
            ("C", Some(80)),
            ("D", Some(300)),
        ] {
            st.push(name, s);
        }
        let incremental = SmartStats::default();
        incremental.publish("G", &st.hist);

        for (name, s) in [
            ("C", Some(75)),
            ("A", None),
            ("D", Some(250)),
            ("D", Some(260)),
            ("E", Some(90)),
            ("B", Some(500)),
        ] {
            st.push(name, s);
            incremental.publish_node("G", name, st.hist.get(name).unwrap());
        }

        let full = SmartStats::default();
        full.publish("G", &st.hist);
        assert_eq!(
            incremental.group_scores("G"),
            full.group_scores("G"),
            "incremental updates must converge to the full rebuild"
        );
        let v = incremental.group_scores("G").unwrap();
        assert_eq!(v["D"]["samples"], json!([300, 250, 260]));
        assert_eq!(v["E"]["samples"], json!([90]));
    }

    #[test]
    fn publish_node_creates_missing_group() {
        let stats = SmartStats::default();
        stats.publish_node("G", "N1", &hist_of(&[Some(100)]));
        let v = stats
            .group_scores("G")
            .expect("group must be created on first node");
        assert_eq!(v["N1"]["samples"], json!([100]));
        assert_eq!(v["N1"]["score"], 100);

        stats.publish_node("H", "N2", &hist_of(&[None]));
        assert_eq!(stats.group_scores("H").unwrap()["N2"]["score"], Value::Null);
        assert!(stats.group_scores("G").unwrap().get("N2").is_none());
    }

    fn mock_clash_uds(dir: &tempfile::TempDir, reply: Option<&'static str>) -> PathBuf {
        let sock = dir.path().join("clash.sock");
        let ul = tokio::net::UnixListener::bind(&sock).unwrap();
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((mut s, _)) = ul.accept().await {
                let mut buf = vec![0u8; 8192];
                let _ = s.read(&mut buf).await;
                match reply {
                    Some(r) => {
                        let _ = s.write_all(r.as_bytes()).await;
                        let _ = s.flush().await;
                    }

                    None => held.push(s),
                }
            }
        });
        sock
    }

    #[tokio::test]
    async fn uds_request_gives_up_when_clash_never_answers() {
        let dir = tempfile::tempdir().unwrap();
        let sock = mock_clash_uds(&dir, None);
        let started = std::time::Instant::now();
        let e = uds_request(&sock, "GET", "/proxies", None, Duration::from_millis(200))
            .await
            .expect_err("must not hang");
        assert_eq!(e.kind(), std::io::ErrorKind::TimedOut);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "should bail at the deadline, took {:?}",
            started.elapsed()
        );
    }

    #[tokio::test]
    async fn select_node_reports_whether_clash_accepted_it() {
        let ok_dir = tempfile::tempdir().unwrap();
        let ok = mock_clash_uds(
            &ok_dir,
            Some("HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n"),
        );
        assert!(
            select_node(&ok, "G", "N1").await.unwrap(),
            "2xx means the switch really happened"
        );

        let bad_dir = tempfile::tempdir().unwrap();
        let bad = mock_clash_uds(
            &bad_dir,
            Some("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n"),
        );
        assert!(
            !select_node(&bad, "G", "ghost").await.unwrap(),
            "a rejected switch must not be reported as success"
        );
    }

    #[test]
    fn poisoned_stats_lock_still_serves_reads_and_writes() {
        let stats = Arc::new(SmartStats::default());
        let mut hist = HashMap::new();
        hist.insert("N1".to_string(), hist_of(&[Some(100)]));
        stats.publish("G", &hist);

        let poisoner = Arc::clone(&stats);
        let _ = std::thread::spawn(move || {
            let _guard = poisoner.0.lock().unwrap();
            panic!("poison the mutex");
        })
        .join();

        assert!(
            stats.group_scores("G").is_some(),
            "reads must survive a poisoned lock"
        );
        stats.publish("G2", &hist);
        assert!(
            stats.group_scores("G2").is_some(),
            "writes must survive a poisoned lock"
        );
        stats.publish_node("G2", "N9", &hist_of(&[Some(5)]));
        assert!(
            stats.group_scores("G2").unwrap().get("N9").is_some(),
            "incremental writes must survive a poisoned lock"
        );
        stats.retain_groups(&[SmartGroup::new("G2", "")]);
        assert!(stats.group_scores("G").is_none(), "retain must still prune");
    }

    #[test]
    fn backoff_starts_at_the_third_failure_doubles_and_caps() {
        assert_eq!(backoff_delay(1), None);
        assert_eq!(backoff_delay(2), None);
        assert_eq!(backoff_delay(3), Some(Duration::from_secs(120)));
        assert_eq!(backoff_delay(4), Some(Duration::from_secs(240)));
        assert_eq!(backoff_delay(5), Some(Duration::from_secs(480)));
        assert_eq!(backoff_delay(6), Some(Duration::from_secs(960)));
        assert_eq!(backoff_delay(7), Some(BACKOFF_MAX));
        assert_eq!(backoff_delay(u32::MAX), Some(BACKOFF_MAX));
    }

    #[test]
    fn gap_doubles_while_settled_and_snaps_back_on_any_change() {
        let mut g = CYCLE_GAP;
        let mut seen = Vec::new();
        for _ in 0..6 {
            g = next_gap(g, true);
            seen.push(g.as_secs());
        }
        assert_eq!(seen, vec![60, 120, 240, 300, 300, 300]);
        assert_eq!(next_gap(CYCLE_GAP_MAX, false), CYCLE_GAP);
    }

    #[test]
    fn observe_counts_consecutive_failures_and_success_clears() {
        let mut st = GroupState::default();
        let t0 = tokio::time::Instant::now();
        assert_eq!(st.observe("N", None, t0), None);
        assert_eq!(st.observe("N", None, t0), None);
        assert!(!st.in_backoff("N", t0), "two misses are not enough");
        assert_eq!(st.observe("N", None, t0), Some(BACKOFF_BASE));
        assert!(st.in_backoff("N", t0 + Duration::from_secs(60)));
        assert!(!st.in_backoff("N", t0 + BACKOFF_BASE), "backoff expires");
        assert_eq!(st.observe("N", None, t0), Some(BACKOFF_BASE * 2));
        assert_eq!(st.observe("N", Some(80), t0), None);
        assert!(st.backoff.is_empty(), "one success resets the streak");
        assert_eq!(
            st.hist["N"].samples.len(),
            5,
            "every result still feeds the score"
        );
    }

    struct FakeClash {
        _dir: tempfile::TempDir,
        sock: PathBuf,
        log: Arc<Mutex<Vec<String>>>,
        selects: Arc<Mutex<Vec<String>>>,
    }

    impl FakeClash {
        fn requests(&self) -> Vec<String> {
            self.log.lock().unwrap().clone()
        }

        fn selected_nodes(&self) -> Vec<String> {
            self.selects.lock().unwrap().clone()
        }
    }

    fn fake_clash(proxies: Value, delays: &[(&str, &[Option<u32>])]) -> FakeClash {
        fake_clash_with_conns(proxies, delays, Vec::new())
    }

    fn fake_clash_with_conns(
        proxies: Value,
        delays: &[(&str, &[Option<u32>])],
        conns: Vec<Value>,
    ) -> FakeClash {
        let mut conns: VecDeque<String> = conns.iter().map(Value::to_string).collect();
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("clash.sock");
        let ul = tokio::net::UnixListener::bind(&sock).unwrap();
        let log = Arc::new(Mutex::new(Vec::new()));
        let selects = Arc::new(Mutex::new(Vec::new()));
        let mut delays: HashMap<String, VecDeque<Option<u32>>> = delays
            .iter()
            .map(|(n, d)| (n.to_string(), d.iter().copied().collect()))
            .collect();
        let body = proxies.to_string();
        let lg = Arc::clone(&log);
        let sel = Arc::clone(&selects);
        tokio::spawn(async move {
            while let Ok((mut s, _)) = ul.accept().await {
                let mut buf = vec![0u8; 16384];
                let n = s.read(&mut buf).await.unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]).into_owned();
                let mut first = head.lines().next().unwrap_or("").split_whitespace();
                let method = first.next().unwrap_or("").to_string();
                let path = first
                    .next()
                    .unwrap_or("")
                    .split('?')
                    .next()
                    .unwrap_or("")
                    .to_string();
                lg.lock().unwrap().push(format!("{method} {path}"));
                if method == "PUT"
                    && let Some((_, req_body)) = head.split_once("\r\n\r\n")
                    && let Ok(v) = serde_json::from_str::<Value>(req_body)
                    && let Some(name) = v.get("name").and_then(Value::as_str)
                {
                    sel.lock().unwrap().push(name.to_string());
                }
                let delay_of = path
                    .strip_prefix("/proxies/")
                    .and_then(|p| p.strip_suffix("/delay"));
                let (status, resp) = match (method.as_str(), delay_of) {
                    ("GET", _) if path == "/proxies" => ("200 OK", body.clone()),
                    ("GET", _) if path == "/connections" => {
                        let snap = if conns.len() > 1 {
                            conns.pop_front()
                        } else {
                            conns.front().cloned()
                        };
                        (
                            "200 OK",
                            snap.unwrap_or_else(|| "{\"connections\":[]}".into()),
                        )
                    }
                    ("PUT", _) | ("DELETE", _) => ("204 No Content", String::new()),
                    ("GET", Some(name)) => match delays.get_mut(name).and_then(|q| {
                        if q.len() > 1 {
                            q.pop_front().flatten()
                        } else {
                            q.front().copied().flatten()
                        }
                    }) {
                        Some(d) => ("200 OK", format!("{{\"delay\":{d}}}")),
                        None => (
                            "503 Service Unavailable",
                            "{\"message\":\"Timeout\"}".to_string(),
                        ),
                    },
                    _ => ("404 Not Found", String::new()),
                };
                let msg = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp}",
                    resp.len()
                );
                let _ = s.write_all(msg.as_bytes()).await;
                let _ = s.shutdown().await;
            }
        });
        FakeClash {
            _dir: dir,
            sock,
            log,
            selects,
        }
    }

    fn three_node_group(now: &str) -> Value {
        json!({"proxies": {
            "G": {"type": "Selector", "now": now, "all": ["N1", "N2", "N3", SMART_HIDE_NODE]},
            "N1": {"type": "Socks5"}, "N2": {"type": "Socks5"}, "N3": {"type": "Socks5"}
        }})
    }

    fn state_with_history() -> GroupState {
        let mut st = GroupState::default();
        for n in ["N1", "N2", "N3"] {
            st.push(n, Some(100));
        }
        st
    }

    #[tokio::test]
    async fn sweep_skips_backed_off_nodes_but_always_tests_the_anchor() {
        let fc = fake_clash(
            three_node_group("N1"),
            &[("N1", &[Some(100)]), ("N2", &[None]), ("N3", &[Some(300)])],
        );
        let mut st = state_with_history();
        let later = tokio::time::Instant::now() + Duration::from_secs(600);
        for n in ["N1", "N2"] {
            st.backoff.insert(
                n.into(),
                Backoff {
                    streak: 5,
                    until: Some(later),
                },
            );
        }
        let (stats, fixed, history) = (
            SmartStats::default(),
            crate::smart_fixed::SmartFixed::in_memory(),
            SmartHistory::in_memory(),
        );
        let (_tx, rx) = watch::channel(false);
        let cfg = default_group("G");
        let out = run_group_pass(
            &fc.sock,
            &cfg,
            "http://t/",
            &[],
            &mut st,
            &stats,
            &fixed,
            &history,
            &rx,
        )
        .await
        .unwrap();
        let req = fc.requests();
        assert!(
            req.contains(&"GET /proxies/N1/delay".to_string()),
            "anchor must be tested even when backed off: {req:?}"
        );
        assert!(
            !req.contains(&"GET /proxies/N2/delay".to_string()),
            "backed-off node must be skipped: {req:?}"
        );
        assert!(
            req.contains(&"GET /proxies/N3/delay".to_string()),
            "{req:?}"
        );
        assert!(out.settled, "no switch and the anchor answered");
        assert!(
            !st.backoff.contains_key("N1"),
            "a success clears the anchor's streak"
        );
        assert_eq!(st.anchor.as_ref().map(|m| m.name.as_str()), Some("N1"));
    }

    #[tokio::test]
    async fn a_switch_makes_the_pass_unsettled_and_moves_the_anchor() {
        let fc = fake_clash(
            three_node_group("N1"),
            &[("N1", &[None]), ("N2", &[Some(400)]), ("N3", &[Some(50)])],
        );
        let mut st = state_with_history();
        let (stats, fixed, history) = (
            SmartStats::default(),
            crate::smart_fixed::SmartFixed::in_memory(),
            SmartHistory::in_memory(),
        );
        let (_tx, rx) = watch::channel(false);
        let cfg = default_group("G");
        let out = run_group_pass(
            &fc.sock,
            &cfg,
            "http://t/",
            &[],
            &mut st,
            &stats,
            &fixed,
            &history,
            &rx,
        )
        .await
        .unwrap();
        assert!(!out.settled, "a switch must reset the cadence");
        assert!(fc.requests().contains(&"PUT /proxies/G".to_string()));
        assert_eq!(st.anchor.as_ref().map(|m| m.name.as_str()), Some("N3"));
    }

    #[tokio::test]
    async fn a_confirmed_dead_current_node_fails_over_despite_its_history() {
        for missed_before in [true, false] {
            let fc = fake_clash(
                three_node_group("N1"),
                &[("N1", &[None]), ("N2", &[Some(120)]), ("N3", &[None])],
            );
            let mut st = GroupState::default();
            for _ in 0..7 {
                st.push("N1", Some(100));
            }
            for d in [Some(100), None, None, None] {
                st.push("N2", d);
            }
            for _ in 0..4 {
                st.push("N3", None);
            }
            if missed_before {
                st.backoff.insert(
                    "N1".into(),
                    Backoff {
                        streak: 1,
                        until: None,
                    },
                );
            }
            let (stats, fixed, history) = (
                SmartStats::default(),
                crate::smart_fixed::SmartFixed::in_memory(),
                SmartHistory::in_memory(),
            );
            let (_tx, rx) = watch::channel(false);
            let cfg = default_group("G");
            let out = run_group_pass(
                &fc.sock,
                &cfg,
                "http://t/",
                &[],
                &mut st,
                &stats,
                &fixed,
                &history,
                &rx,
            )
            .await
            .unwrap();
            let req = fc.requests();
            let n1_tests = req.iter().filter(|r| *r == "GET /proxies/N1/delay").count();
            assert_eq!(
                n1_tests,
                if missed_before { 1 } else { 2 },
                "a first failure is retested once, a repeat failure is not: {req:?}"
            );
            assert!(
                req.contains(&"PUT /proxies/G".to_string()),
                "missed before={missed_before}"
            );
            assert_eq!(st.anchor.as_ref().map(|m| m.name.as_str()), Some("N2"));
            assert!(!out.settled);
        }
    }

    #[tokio::test]
    async fn a_transient_failure_of_the_current_node_is_ignored() {
        let fc = fake_clash(
            three_node_group("N1"),
            &[
                ("N1", &[None, Some(100)]),
                ("N2", &[Some(300)]),
                ("N3", &[Some(300)]),
            ],
        );
        let mut st = state_with_history();
        let (stats, fixed, history) = (
            SmartStats::default(),
            crate::smart_fixed::SmartFixed::in_memory(),
            SmartHistory::in_memory(),
        );
        let (_tx, rx) = watch::channel(false);
        let cfg = default_group("G");
        let out = run_group_pass(
            &fc.sock,
            &cfg,
            "http://t/",
            &[],
            &mut st,
            &stats,
            &fixed,
            &history,
            &rx,
        )
        .await
        .unwrap();
        assert!(!fc.requests().contains(&"PUT /proxies/G".to_string()));
        assert!(!st.hist["N1"].has_failures(), "the blip must not be scored");
        assert!(!st.backoff.contains_key("N1"));
        assert!(out.settled, "nothing changed in the end");
    }

    #[tokio::test]
    async fn a_recovering_faster_node_keeps_the_cadence_fast() {
        for (n2_delay, want_settled) in [(5, false), (500, true)] {
            let fc = fake_clash(
                three_node_group("N1"),
                &[
                    ("N1", &[Some(150)]),
                    ("N2", &[Some(n2_delay)]),
                    ("N3", &[None]),
                ],
            );
            let mut st = GroupState::default();
            for _ in 0..7 {
                st.push("N1", Some(150));
            }
            for d in [Some(n2_delay), None, None, Some(n2_delay)] {
                st.push("N2", d);
            }
            let later = tokio::time::Instant::now() + Duration::from_secs(600);
            st.backoff.insert(
                "N3".into(),
                Backoff {
                    streak: 9,
                    until: Some(later),
                },
            );
            let (stats, fixed, history) = (
                SmartStats::default(),
                crate::smart_fixed::SmartFixed::in_memory(),
                SmartHistory::in_memory(),
            );
            let (_tx, rx) = watch::channel(false);
            let cfg = default_group("G");
            let out = run_group_pass(
                &fc.sock,
                &cfg,
                "http://t/",
                &[],
                &mut st,
                &stats,
                &fixed,
                &history,
                &rx,
            )
            .await
            .unwrap();
            assert!(
                !fc.requests().contains(&"PUT /proxies/G".to_string()),
                "N2 is still penalised for its misses"
            );
            assert_eq!(out.settled, want_settled, "N2 at {n2_delay}ms");
        }
    }

    fn cc(
        id: &str,
        chains: &[&str],
        up: u64,
        down: u64,
        typ: &str,
    ) -> crate::clash_pull::ClashConn {
        crate::clash_pull::ClashConn {
            id: id.into(),
            chains: chains.iter().map(|s| s.to_string()).collect(),
            upload: up,
            download: down,
            inbound_type: typ.into(),
            ..Default::default()
        }
    }

    fn conn_json(id: &str, chains: &[&str], up: u64, down: u64) -> Value {
        json!({"id": id, "chains": chains, "upload": up, "download": down, "metadata": {"type": "Socks5"}})
    }

    #[test]
    fn only_this_groups_idle_or_stuck_connections_on_the_old_node_are_picked() {
        let before = vec![
            cc("idle", &["N1", "G"], 10, 20, "Socks5"),
            cc("moving", &["N1", "G"], 10, 20, "Socks5"),
            cc("nested", &["N1", "G", "OUTER"], 3, 3, "Socks5"),
            cc("other-group", &["N1", "H"], 1, 1, "Socks5"),
            cc("inner", &["N1", "G"], 1, 1, "Inner"),
            cc("new-node", &["N2", "G"], 1, 1, "Socks5"),
            cc("gone", &["N1", "G"], 5, 5, "Socks5"),
        ];
        let mut after = before.clone();
        after.retain(|c| c.id != "gone");
        after
            .iter_mut()
            .find(|c| c.id == "moving")
            .unwrap()
            .download = 25;
        after.push(cc("fresh", &["N1", "G"], 0, 0, "Socks5"));
        let (stalled, moving) = stalled_on("G", "N1", &before, &after);
        assert_eq!(stalled, vec!["idle".to_string(), "nested".to_string()]);
        assert_eq!(moving, vec!["moving".to_string()]);
    }

    #[tokio::test]
    async fn failover_closes_stalled_connections_and_keeps_moving_ones() {
        let snaps = vec![
            json!({"connections": [conn_json("A", &["N1", "G"], 100, 100), conn_json("B", &["N1", "G"], 100, 100), conn_json("C", &["N2", "G"], 1, 1)]}),
            json!({"connections": [conn_json("A", &["N1", "G"], 100, 100), conn_json("B", &["N1", "G"], 100, 500), conn_json("C", &["N2", "G"], 1, 1)]}),
            json!({"connections": [conn_json("B", &["N1", "G"], 100, 900), conn_json("C", &["N2", "G"], 1, 1)]}),
        ];
        let fc = fake_clash_with_conns(
            three_node_group("N1"),
            &[("N1", &[None]), ("N2", &[Some(120)]), ("N3", &[None])],
            snaps,
        );
        let mut st = GroupState::default();
        for _ in 0..7 {
            st.push("N1", Some(100));
        }
        st.backoff.insert(
            "N1".into(),
            Backoff {
                streak: 1,
                until: None,
            },
        );
        st.push("N2", Some(100));
        let (stats, fixed, history) = (
            SmartStats::default(),
            crate::smart_fixed::SmartFixed::in_memory(),
            SmartHistory::in_memory(),
        );
        let (_tx, rx) = watch::channel(false);
        let cfg = default_group("G");
        run_group_pass(
            &fc.sock,
            &cfg,
            "http://t/",
            &[],
            &mut st,
            &stats,
            &fixed,
            &history,
            &rx,
        )
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(400)).await;
        let req = fc.requests();
        assert!(req.contains(&"PUT /proxies/G".to_string()), "{req:?}");
        assert_eq!(
            req.iter()
                .filter(|r| r.starts_with("GET /connections"))
                .count(),
            3,
            "first look, then the stall check, then the recheck of the moving one: {req:?}"
        );
        assert!(
            req.contains(&"DELETE /connections/A".to_string()),
            "{req:?}"
        );
        assert!(
            !req.iter()
                .any(|r| r == "DELETE /connections/B" || r == "DELETE /connections/C"),
            "{req:?}"
        );
    }

    #[tokio::test]
    async fn an_upgrade_switch_leaves_old_connections_alone() {
        let fc = fake_clash_with_conns(
            three_node_group("N1"),
            &[
                ("N1", &[Some(300)]),
                ("N2", &[Some(400)]),
                ("N3", &[Some(50)]),
            ],
            vec![json!({"connections": [conn_json("A", &["N1", "G"], 1, 1)]})],
        );
        let mut st = state_with_history();
        let (stats, fixed, history) = (
            SmartStats::default(),
            crate::smart_fixed::SmartFixed::in_memory(),
            SmartHistory::in_memory(),
        );
        let (_tx, rx) = watch::channel(false);
        let cfg = default_group("G");
        run_group_pass(
            &fc.sock,
            &cfg,
            "http://t/",
            &[],
            &mut st,
            &stats,
            &fixed,
            &history,
            &rx,
        )
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let req = fc.requests();
        assert!(req.contains(&"PUT /proxies/G".to_string()), "{req:?}");
        assert!(!req.iter().any(|r| r.contains("/connections")), "{req:?}");
    }

    #[tokio::test]
    async fn anchor_check_tests_only_the_anchor_and_flags_a_failure() {
        let group = vec![SmartGroup::new("G", "")];
        for (anchor_up, want) in [(true, false), (false, true)] {
            let n1 = [anchor_up.then_some(90)];
            let fc = fake_clash(
                three_node_group("N1"),
                &[("N1", &n1), ("N2", &[Some(10)]), ("N3", &[Some(10)])],
            );
            let states: SharedStates = Arc::new(Mutex::new(HashMap::new()));
            let mut st = state_with_history();
            st.anchor = Some(member("N1"));
            lock_states(&states).insert("G".into(), st);
            let (stats, fixed, history) = (
                SmartStats::default(),
                crate::smart_fixed::SmartFixed::in_memory(),
                SmartHistory::in_memory(),
            );
            let failed = check_anchors(
                &fc.sock,
                "http://t/",
                &group,
                &states,
                &stats,
                &fixed,
                &history,
            )
            .await;
            assert_eq!(failed, want, "anchor up={anchor_up}");
            assert_eq!(fc.requests(), vec!["GET /proxies/N1/delay".to_string()]);
            let g = lock_states(&states);
            let st = g.get("G").expect("state must be put back");
            assert!(
                !st.hist["N1"].has_failures(),
                "a failed check is not scored; the full sweep re-measures"
            );
            assert_eq!(st.hist["N1"].samples.len(), if anchor_up { 2 } else { 1 });
        }
    }

    #[test]
    fn dechunk_roundtrip() {
        assert_eq!(
            dechunk(b"4\r\nWiki\r\n5\r\npedia\r\n0\r\n\r\n"),
            b"Wikipedia"
        );
    }

    #[test]
    fn single_sub_scope_stays_in_primary_falls_back_when_all_down_and_recovers() {
        let subs = vec!["Main".into(), "Backup".into()];
        let members = vec![member("Main_HK1"), member("Main_HK2"), member("Backup_HK1")];
        let mut cfg = SmartGroup::new("G", "http://t/");
        cfg.scope = SmartScope::SingleSub;
        cfg.scope_sub = "Main".into();
        cfg.fallback_other = true;

        // Primary healthy: even though Backup_HK1 is much faster (20ms vs 120ms), stay in Main!
        let mut st = GroupState::default();
        st.push("Main_HK1", Some(120));
        st.push("Main_HK2", Some(180));
        st.push("Backup_HK1", Some(20));
        let d = pick_best_member(&members, &cfg, &subs, &st, "Main_HK1", false);
        assert!(!d.switched);
        assert_eq!(d.selected, "Main_HK1");

        // All primary down, fallback_other=true -> fail over to Backup_HK1
        st.push("Main_HK1", None);
        st.push("Main_HK2", None);
        let d2 = pick_best_member(&members, &cfg, &subs, &st, "Main_HK1", true);
        assert!(d2.switched);
        assert_eq!(d2.selected, "Backup_HK1");

        // Primary down, fallback_other=false -> do not switch to Backup_HK1
        cfg.fallback_other = false;
        let d_no_fb = pick_best_member(&members, &cfg, &subs, &st, "Main_HK1", true);
        assert!(!d_no_fb.switched);

        // Primary recovers while currently on Backup_HK1 -> switch back to Main_HK2
        cfg.fallback_other = true;
        st.push("Main_HK2", Some(110));
        let d3 = pick_best_member(&members, &cfg, &subs, &st, "Backup_HK1", false);
        assert!(d3.switched);
        assert_eq!(d3.selected, "Main_HK2");
        assert_eq!(d3.reason, Some(PickReason::PrimaryRecover));
    }

    #[test]
    fn per_sub_scope_computes_independent_p25_gates_per_subscription() {
        let subs = vec!["IPLC".into(), "Transit".into()];
        let members = vec![
            member("IPLC_1"),
            member("IPLC_2"),
            member("IPLC_3"),
            member("Transit_1"),
            member("Transit_2"),
        ];
        let mut st = GroupState::default();
        // IPLC has 30ms nodes -> global P25=30ms -> global limit=130ms (would gate out Transit 160ms!)
        for _ in 0..2 {
            st.push("IPLC_1", Some(30));
            st.push("IPLC_2", Some(35));
            st.push("IPLC_3", Some(40));
            st.push("Transit_1", Some(160));
            st.push("Transit_2", Some(170));
        }

        let mut global_cfg = SmartGroup::new("G", "http://t/");
        global_cfg.scope = SmartScope::Global;
        let dg = pick_best_member(&members, &global_cfg, &subs, &st, "IPLC_1", false);
        assert!(dg.gated.contains("Transit_1"));

        let mut per_sub_cfg = SmartGroup::new("G", "http://t/");
        per_sub_cfg.scope = SmartScope::PerSub;
        let dp = pick_best_member(&members, &per_sub_cfg, &subs, &st, "IPLC_1", false);
        assert!(
            !dp.gated.contains("Transit_1"),
            "per_sub must not gate out Transit using IPLC's P25 baseline"
        );
    }

    #[test]
    fn tolerance_hysteresis_prevents_small_flapping() {
        let members = vec![member("A"), member("B")];
        let mut st = GroupState::default();
        for _ in 0..4 {
            st.push("A", Some(105));
            st.push("B", Some(100));
        }
        let cfg = SmartGroup::new("G", "http://t/"); // balanced tol=1.15
        let d = pick_best_member(&members, &cfg, &[], &st, "A", false);
        assert!(!d.switched, "105 vs 100 is within 1.15x tolerance");
        assert_eq!(d.selected, "A");
    }

    #[test]
    fn lossy_recovering_node_does_not_poison_p25_gate_baseline() {
        let members = vec![member("Stable"), member("Lossy")];
        let mut st = GroupState::default();
        for _ in 0..4 {
            st.push("Stable", Some(150));
        }
        for d in [Some(5), None, None, Some(5), Some(5)] {
            st.push("Lossy", d);
        }
        let cfg = SmartGroup::new("G", "http://t/");
        let d = pick_best_member(&members, &cfg, &[], &st, "Stable", false);
        assert!(
            !d.switched && d.selected == "Stable",
            "a 40%-loss recovering node must not gate out a healthy current node"
        );
        assert!(!d.gated.contains("Stable"));
    }

    #[tokio::test]
    async fn single_sub_sweep_skips_other_subscriptions_while_primary_is_healthy() {
        let px = json!({"proxies": {
            "G": {"type": "Selector", "now": "Main_HK1", "all": ["Main_HK1", "Main_HK2", "Other_HK1", SMART_HIDE_NODE]},
            "Main_HK1": {"type": "Socks5"},
            "Main_HK2": {"type": "Socks5"},
            "Other_HK1": {"type": "Socks5"}
        }});
        let fc = fake_clash(
            px,
            &[
                ("Main_HK1", &[Some(120)]),
                ("Main_HK2", &[Some(140)]),
                ("Other_HK1", &[Some(15)]),
            ],
        );
        let mut st = GroupState::default();
        for n in ["Main_HK1", "Main_HK2", "Other_HK1"] {
            st.push(n, Some(100));
        }
        let mut cfg = SmartGroup::new("G", "http://t/");
        cfg.scope = SmartScope::SingleSub;
        cfg.scope_sub = "Main".into();
        cfg.fallback_other = true;
        let subs = vec!["Main".into(), "Other".into()];
        let (stats, fixed, history) = (
            SmartStats::default(),
            crate::smart_fixed::SmartFixed::in_memory(),
            SmartHistory::in_memory(),
        );
        let (_tx, rx) = watch::channel(false);
        run_group_pass(
            &fc.sock,
            &cfg,
            "http://t/",
            &subs,
            &mut st,
            &stats,
            &fixed,
            &history,
            &rx,
        )
        .await
        .unwrap();
        let req = fc.requests();
        assert!(req.contains(&"GET /proxies/Main_HK1/delay".to_string()));
        assert!(req.contains(&"GET /proxies/Main_HK2/delay".to_string()));
        assert!(
            !req.contains(&"GET /proxies/Other_HK1/delay".to_string()),
            "other subscription should not be probed while primary is healthy: {req:?}"
        );
        assert!(!req.contains(&"PUT /proxies/G".to_string()));
    }

    fn group_member(name: &str, typ: &str) -> Member {
        Member {
            name: name.to_string(),
            provider: None,
            proxy_type: typ.to_string(),
            is_group: true,
        }
    }

    fn stats_fixture(median: u32, swing: u32, cost: f64, flaky: bool) -> DelayStats {
        DelayStats {
            samples: 4,
            tests: 20,
            availability: if flaky { 0.9 } else { 1.0 },
            median,
            p90: median.saturating_add(swing),
            swing: Some(swing),
            spike_rate: Some(0.0),
            stability: Some(90),
            cost,
            flaky,
        }
    }

    #[test]
    fn eligible_members_distinguishes_nested_groups_from_leaf_nodes() {
        let px = rp(json!({"proxies":{
            "Policy":{"type":"Selector","now":"SubGrp","all":["SubGrp","Leaf","ProvLeaf","DIRECT",SMART_HIDE_NODE]},
            "SubGrp":{"type":"URLTest","now":"Leaf","all":["Leaf"]},
            "Leaf":{"type":"Trojan"},
            "DIRECT":{"type":"Direct"}
        }}));
        let pv = rv(json!({"providers":{
            "Air":{"proxies":[{"name":"ProvLeaf","type":"Vless"}]}
        }}));
        let (members, _) = eligible_members(&px, Some(&pv), "Policy").unwrap();
        let by_name: HashMap<&str, bool> = members
            .iter()
            .map(|m| (m.name.as_str(), m.is_nested_group()))
            .collect();
        assert_eq!(by_name.get("SubGrp"), Some(&true));
        assert_eq!(by_name.get("Leaf"), Some(&false));
        assert_eq!(by_name.get("ProvLeaf"), Some(&false));
        assert_eq!(by_name.get("DIRECT"), Some(&false));
    }

    #[test]
    fn tier_priority_ranks_normal_over_slow_over_flaky_and_exempts_current_from_flaky() {
        let members = vec![
            member("Cur"),
            member("Slow"),
            member("Flaky"),
            member("Normal"),
        ];
        let mut st = GroupState::default();
        // Cur is normal with high cost; Flaky has the lowest cost; Slow has lower cost than Normal.
        st.long_stats
            .insert("Cur".into(), stats_fixture(100, 10, 400.0, false));
        st.long_stats
            .insert("Flaky".into(), stats_fixture(60, 5, 100.0, true));
        st.long_stats
            .insert("Slow".into(), stats_fixture(50, 5, 120.0, false));
        st.long_stats
            .insert("Normal".into(), stats_fixture(90, 10, 200.0, false));

        for _ in 0..2 {
            st.push("Cur", Some(100));
            st.push("Flaky", Some(60));
            st.push("Slow", Some(120)); // > 50 + max(50, 10) = 100 -> Slow, still below P25 gate
            st.push("Normal", Some(90));
        }
        let cfg = SmartGroup::new("G", "http://t/");
        let d = pick_best_member(&members, &cfg, &[], &st, "Cur", false);
        assert!(d.switched);
        assert_eq!(
            d.selected, "Normal",
            "Normal must beat Slow and Flaky even with higher cost"
        );
        assert_eq!(d.reason, Some(PickReason::BetterScore));

        // Without Normal, Cur is genuinely down (latest_ok == false), so Slow must beat Flaky
        let mut st_down = GroupState::default();
        st_down.long_stats = st.long_stats.clone();
        st_down.hist = st.hist.clone();
        st_down.push("Cur", None);
        let no_normal = vec![member("Cur"), member("Slow"), member("Flaky")];
        let d2 = pick_best_member(&no_normal, &cfg, &[], &st_down, "Cur", true);
        assert!(d2.switched);
        assert_eq!(d2.selected, "Slow", "Slow must beat Flaky");
        assert_eq!(d2.reason, Some(PickReason::Failover));

        // Current node with flaky=true is NOT demoted to Flaky, so it stays over a lower-cost flaky candidate
        let cur_flaky_members = vec![member("Cur"), member("Flaky")];
        let mut st2 = GroupState::default();
        st2.long_stats
            .insert("Cur".into(), stats_fixture(100, 10, 200.0, true));
        st2.long_stats
            .insert("Flaky".into(), stats_fixture(60, 5, 100.0, true));
        for _ in 0..2 {
            st2.push("Cur", Some(100));
            st2.push("Flaky", Some(60));
        }
        let d3 = pick_best_member(&cur_flaky_members, &cfg, &[], &st2, "Cur", false);
        assert!(
            !d3.switched && d3.selected == "Cur",
            "current node is not demoted to flaky, so it beats a flaky candidate"
        );
    }

    #[test]
    fn better_tier_with_strictly_over_125pct_delay_switches_within_tolerance() {
        let members = vec![member("Cur"), member("Cand")];
        let cfg = SmartGroup::new("G", "http://t/"); // balanced tol=1.15

        // Case 1: Cur is Slow (median=50, swing=5 -> slow limit=100), cost=150;
        // Cand is Normal (median=100, swing=10 -> slow limit=150), cost=180 (worse cost than Cur!).
        // Delay 125ms vs 100ms is EXACTLY 1.25x -> must NOT switch.
        let mut st_exact = GroupState::default();
        st_exact
            .long_stats
            .insert("Cur".into(), stats_fixture(50, 5, 150.0, false));
        st_exact
            .long_stats
            .insert("Cand".into(), stats_fixture(100, 10, 180.0, false));
        for _ in 0..2 {
            st_exact.push("Cur", Some(125));
            st_exact.push("Cand", Some(100));
        }
        let d_exact = pick_best_member(&members, &cfg, &[], &st_exact, "Cur", false);
        assert!(
            !d_exact.switched,
            "125ms vs 100ms is exactly 1.25x, not strictly greater"
        );

        // Case 2: Delay 126ms vs 100ms is strictly > 1.25x -> MUST switch with BetterTier!
        let mut st_over = GroupState::default();
        st_over
            .long_stats
            .insert("Cur".into(), stats_fixture(50, 5, 150.0, false));
        st_over
            .long_stats
            .insert("Cand".into(), stats_fixture(100, 10, 180.0, false));
        for _ in 0..2 {
            st_over.push("Cur", Some(126));
            st_over.push("Cand", Some(100));
        }
        let d_over = pick_best_member(&members, &cfg, &[], &st_over, "Cur", false);
        assert!(d_over.switched);
        assert_eq!(d_over.selected, "Cand");
        assert_eq!(
            d_over.reason,
            Some(PickReason::BetterTier {
                from: CandidateTier::Slow,
                to: CandidateTier::Normal,
            })
        );

        // Case 3: Current has only 1 slow spike -> asymmetric hysteresis keeps it Normal -> no tier switch
        let mut st_single = GroupState::default();
        st_single
            .long_stats
            .insert("Cur".into(), stats_fixture(50, 5, 150.0, false));
        st_single
            .long_stats
            .insert("Cand".into(), stats_fixture(100, 10, 180.0, false));
        st_single.push("Cur", Some(50));
        st_single.push("Cur", Some(150));
        st_single.push("Cand", Some(100));
        st_single.push("Cand", Some(100));
        let d_single = pick_best_member(&members, &cfg, &[], &st_single, "Cur", false);
        assert!(
            !d_single.switched,
            "single slow spike on current must stay Normal"
        );

        // Case 4: Same tier (both Normal) within tolerance does NOT switch even when delay > 1.25x
        let mut st_same = GroupState::default();
        st_same
            .long_stats
            .insert("Cur".into(), stats_fixture(120, 20, 160.0, false));
        st_same
            .long_stats
            .insert("Cand".into(), stats_fixture(100, 10, 150.0, false));
        for _ in 0..2 {
            st_same.push("Cur", Some(140)); // <= 120 + 50 = 170 -> Normal
            st_same.push("Cand", Some(100)); // Normal; 140 > 1.25 * 100, but 160 <= 150 * 1.15
        }
        let d_same = pick_best_member(&members, &cfg, &[], &st_same, "Cur", false);
        assert!(
            !d_same.switched,
            "same-tier nodes must still respect cost tolerance"
        );
    }

    #[test]
    fn nested_group_is_not_demoted_to_slow_and_does_not_trigger_better_tier_switch() {
        let members = vec![group_member("SubGrp", "URLTest"), member("Leaf")];
        let mut st = GroupState::default();
        st.long_stats
            .insert("SubGrp".into(), stats_fixture(40, 5, 140.0, false));
        st.long_stats
            .insert("Leaf".into(), stats_fixture(100, 10, 170.0, false));
        for _ in 0..2 {
            st.push("SubGrp", Some(150)); // would exceed 40 + 50 = 90 if treated as a leaf node
            st.push("Leaf", Some(100));
        }
        let cfg = SmartGroup::new("G", "http://t/");
        let d = pick_best_member(&members, &cfg, &[], &st, "SubGrp", false);
        assert!(
            !d.switched && d.selected == "SubGrp",
            "nested group must not be marked slow by comparing against mixed leaf history"
        );
    }

    #[test]
    fn per_sub_and_single_sub_preserve_scopes_with_health_tiers() {
        let subs = vec!["Main".into(), "Backup".into()];
        let members = vec![
            member("Main_Slow"),
            member("Main_Normal"),
            member("Backup_Fast"),
        ];
        let mut st = GroupState::default();
        st.long_stats
            .insert("Main_Slow".into(), stats_fixture(50, 5, 140.0, false));
        st.long_stats
            .insert("Main_Normal".into(), stats_fixture(100, 10, 170.0, false));
        st.long_stats
            .insert("Backup_Fast".into(), stats_fixture(30, 5, 80.0, false));
        for _ in 0..2 {
            st.push("Main_Slow", Some(140)); // Slow (> 100) and > 1.25x Main_Normal (100ms)
            st.push("Main_Normal", Some(100));
            st.push("Backup_Fast", Some(30));
        }

        // SingleSub keeps selection inside Main, upgrading from Main_Slow to Main_Normal via BetterTier
        let mut single = SmartGroup::new("G", "http://t/");
        single.scope = SmartScope::SingleSub;
        single.scope_sub = "Main".into();
        let d = pick_best_member(&members, &single, &subs, &st, "Main_Slow", false);
        assert!(d.switched);
        assert_eq!(d.selected, "Main_Normal");
        assert_eq!(
            d.reason,
            Some(PickReason::BetterTier {
                from: CandidateTier::Slow,
                to: CandidateTier::Normal,
            })
        );

        // PerSub keeps independent P25 gates per subscription while applying health tiers and 1.25x switch
        let per_subs = vec!["IPLC".into(), "Transit".into()];
        let per_members = vec![
            member("IPLC_1"),
            member("IPLC_2"),
            member("IPLC_3"),
            member("Transit_Slow"),
            member("Transit_Normal"),
            member("Transit_Flaky"),
        ];
        let mut st_per = GroupState::default();
        st_per
            .long_stats
            .insert("IPLC_1".into(), stats_fixture(30, 5, 200.0, false));
        st_per
            .long_stats
            .insert("IPLC_2".into(), stats_fixture(35, 5, 210.0, false));
        st_per
            .long_stats
            .insert("IPLC_3".into(), stats_fixture(40, 5, 220.0, false));
        st_per
            .long_stats
            .insert("Transit_Slow".into(), stats_fixture(120, 10, 160.0, false));
        st_per.long_stats.insert(
            "Transit_Normal".into(),
            stats_fixture(140, 10, 175.0, false),
        );
        st_per
            .long_stats
            .insert("Transit_Flaky".into(), stats_fixture(130, 10, 110.0, true));
        for _ in 0..2 {
            st_per.push("IPLC_1", Some(30));
            st_per.push("IPLC_2", Some(35));
            st_per.push("IPLC_3", Some(40));
            st_per.push("Transit_Slow", Some(190)); // > 120 + max(50, 20) = 170 -> Slow, and > 1.25x 140
            st_per.push("Transit_Normal", Some(140));
            st_per.push("Transit_Flaky", Some(130));
        }
        let mut per_cfg = SmartGroup::new("G", "http://t/");
        per_cfg.scope = SmartScope::PerSub;
        let dp = pick_best_member(
            &per_members,
            &per_cfg,
            &per_subs,
            &st_per,
            "Transit_Slow",
            false,
        );
        assert!(
            !dp.gated.contains("Transit_Normal") && !dp.gated.contains("Transit_Slow"),
            "per_sub must compute Transit's P25 gate independently of IPLC"
        );
        assert!(dp.switched);
        assert_eq!(
            dp.selected, "Transit_Normal",
            "PerSub must prefer Normal Transit_Normal over Flaky Transit_Flaky and higher-cost IPLC nodes"
        );
        assert_eq!(
            dp.reason,
            Some(PickReason::BetterTier {
                from: CandidateTier::Slow,
                to: CandidateTier::Normal,
            })
        );
    }

    #[test]
    fn switch_log_formats_each_reason_accurately() {
        let mut cfg = SmartGroup::new("G", "http://t/");
        cfg.scope_sub = "Main".into();

        let tier_msg = format_switch_log(
            "G",
            "Cur",
            "Cand",
            Some(PickReason::BetterTier {
                from: CandidateTier::Slow,
                to: CandidateTier::Normal,
            }),
            &cfg,
            150.0,
            180.0,
            Some(126),
            Some(100),
        );
        assert!(
            tier_msg.contains("health tier slow -> normal"),
            "{tier_msg}"
        );
        assert!(tier_msg.contains("delay 126ms > 1.25x 100ms"), "{tier_msg}");
        assert!(tier_msg.contains("cost 180 vs 150"), "{tier_msg}");
        assert!(
            !tier_msg.contains('<'),
            "must not claim higher cost is < lower cost: {tier_msg}"
        );

        let score_msg = format_switch_log(
            "G",
            "Cur",
            "Cand",
            Some(PickReason::BetterScore),
            &cfg,
            200.0,
            120.0,
            Some(150),
            Some(100),
        );
        assert!(
            score_msg.contains("cost 120 < 200, tol=1.15"),
            "{score_msg}"
        );

        let refine_msg = format_switch_log(
            "G",
            "Temp",
            "Better",
            Some(PickReason::FailoverRefine),
            &cfg,
            166.0,
            222.0,
            Some(120),
            Some(100),
        );
        assert!(
            refine_msg.contains("refined after failover, cost 222 vs 166"),
            "{refine_msg}"
        );
        assert!(!refine_msg.contains('<'), "{refine_msg}");
    }

    #[test]
    fn all_gated_fallback_orders_by_tier_cost_delay_then_name() {
        let cfg = SmartGroup::new("G", "http://t/"); // balanced: entry=true
        let members = vec![
            member("Dead"),
            member("Flaky"),
            member("Slow"),
            member("Normal_B"),
            member("Normal_A"),
            member("Normal_Fast"),
        ];
        let mut st = GroupState::default();
        st.push("Dead", None);
        // Latest delays are 90-100ms -> P25=90 or 100 -> gate limit <= 200.
        // Previous sample 250ms (> 200) gates out every alive candidate under entry=true.
        st.long_stats
            .insert("Flaky".into(), stats_fixture(220, 20, 100.0, true));
        st.long_stats
            .insert("Slow".into(), stats_fixture(100, 5, 150.0, false));
        st.long_stats
            .insert("Normal_B".into(), stats_fixture(220, 20, 300.0, false));
        st.long_stats
            .insert("Normal_A".into(), stats_fixture(220, 20, 300.0, false));
        st.long_stats
            .insert("Normal_Fast".into(), stats_fixture(220, 20, 300.0, false));
        for (name, latest) in [
            ("Flaky", 100),
            ("Slow", 100),
            ("Normal_B", 100),
            ("Normal_A", 100),
            ("Normal_Fast", 90),
        ] {
            st.push(name, Some(250));
            st.push(name, Some(latest));
        }

        // All alive candidates gated; cur_down=true -> Normal beats Slow/Flaky, and lower latest_delay wins tie
        let d = pick_best_member(&members, &cfg, &[], &st, "Dead", true);
        assert!(d.switched);
        assert_eq!(d.selected, "Normal_Fast");
        assert_eq!(d.reason, Some(PickReason::Failover));
        assert!(d.gated.contains("Normal_Fast") && d.gated.contains("Flaky"));

        // Equal tier, cost, and latest_delay -> lexicographical name tie-break
        let tie_members = vec![
            member("Dead"),
            member("Flaky"),
            member("Slow"),
            member("Normal_B"),
            member("Normal_A"),
        ];
        let d_tie = pick_best_member(&tie_members, &cfg, &[], &st, "Dead", true);
        assert_eq!(d_tie.selected, "Normal_A");

        // Without Normal, Slow beats lower-cost Flaky
        let slow_vs_flaky = vec![member("Dead"), member("Flaky"), member("Slow")];
        let d_slow = pick_best_member(&slow_vs_flaky, &cfg, &[], &st, "Dead", true);
        assert_eq!(d_slow.selected, "Slow");

        // PrimaryRecover (current outside pool, !cur_down) also uses tier ordering
        let d_rec = pick_best_member(&slow_vs_flaky, &cfg, &[], &st, "Other", false);
        assert!(d_rec.switched);
        assert_eq!(d_rec.selected, "Slow");
        assert_eq!(d_rec.reason, Some(PickReason::PrimaryRecover));
    }

    #[tokio::test]
    async fn failover_probes_healthy_before_flaky_low_cost_without_duplicate_put_or_drain() {
        let snaps = vec![
            json!({"connections": [conn_json("A", &["N1", "G"], 100, 100)]}),
            json!({"connections": [conn_json("A", &["N1", "G"], 100, 100)]}),
        ];
        let fc = fake_clash_with_conns(
            three_node_group("N1"),
            &[("N1", &[None]), ("N2", &[Some(40)]), ("N3", &[Some(120)])],
            snaps,
        );
        let mut st = GroupState::default();
        st.push("N1", Some(100));
        st.push("N2", Some(40));
        st.push("N3", Some(120));
        st.backoff.insert(
            "N1".into(),
            Backoff {
                streak: 1,
                until: None,
            },
        );

        let history = SmartHistory::in_memory();
        let now_sec = now_unix_secs();
        // N2: flaky (2 isolated failures in the last ~6 minutes -> always in [cur_hour-1, cur_hour]),
        // 18 ok at 40ms -> lower cost (~230) than N3 (~244).
        for i in 0..18_i64 {
            history.record(
                "http://t/",
                "N2",
                "Socks5",
                Some(40),
                now_sec - 1600 + i * 70,
            );
        }
        history.record("http://t/", "N2", "Socks5", None, now_sec - 340);
        history.record("http://t/", "N2", "Socks5", None, now_sec - 270);
        // N3: healthy Normal node in a completed past hour, 20 ok at 120ms -> higher cost (~244).
        let past_hour =
            crate::smart_history::hour_start(crate::smart_history::hour_of(now_sec) - 2);
        for i in 0..20_i64 {
            history.record("http://t/", "N3", "Socks5", Some(120), past_hour + i * 70);
        }
        history.flush(true, now_sec);

        let (stats, fixed) = (
            SmartStats::default(),
            crate::smart_fixed::SmartFixed::in_memory(),
        );
        let (_tx, rx) = watch::channel(false);
        let cfg = default_group("G");
        run_group_pass(
            &fc.sock,
            &cfg,
            "http://t/",
            &[],
            &mut st,
            &stats,
            &fixed,
            &history,
            &rx,
        )
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;

        assert!(st.long_stats["N2"].flaky);
        assert!(!st.long_stats["N3"].flaky);
        assert!(st.long_stats["N2"].cost < st.long_stats["N3"].cost);

        let reqs = fc.requests();
        let n3_pos = reqs
            .iter()
            .position(|r| r == "GET /proxies/N3/delay")
            .expect("N3 must be probed");
        let n2_pos = reqs
            .iter()
            .position(|r| r == "GET /proxies/N2/delay")
            .expect("N2 must be probed");
        assert!(
            n3_pos < n2_pos,
            "healthy Normal candidate N3 must be probed before flaky lower-cost N2: {reqs:?}"
        );
        assert_eq!(
            fc.selected_nodes(),
            vec!["N3".to_string()],
            "exactly one PUT selecting N3 with no duplicate PUT: {reqs:?}"
        );
        assert_eq!(st.anchor.as_ref().map(|m| m.name.as_str()), Some("N3"));
        assert!(
            reqs.contains(&"DELETE /connections/A".to_string()),
            "{reqs:?}"
        );
        assert_eq!(
            reqs.iter().filter(|r| *r == "GET /connections").count(),
            2,
            "only one drain task should run for N1: {reqs:?}"
        );
    }

    #[tokio::test]
    async fn failover_phase2_refines_temporary_node_in_primary_and_single_sub_without_duplicate_drain()
     {
        // Part A: primary_rest fast failover picks N2 (probed first as Normal with 1 recent sample),
        // N2 becomes Slow after its 2nd 120ms probe (still lower cost than N3 and <= 1.25x N3's 100ms).
        // Phase 2 must NOT grant N2 is_kept protection, refining to Normal N3 without re-draining.
        let snaps = vec![
            json!({"connections": [
                conn_json("A", &["N1", "G"], 100, 100),
                conn_json("B", &["N2", "G"], 100, 100)
            ]}),
            json!({"connections": [
                conn_json("A", &["N1", "G"], 100, 100),
                conn_json("B", &["N2", "G"], 100, 100)
            ]}),
        ];
        let fc = fake_clash_with_conns(
            three_node_group("N1"),
            &[("N1", &[None]), ("N2", &[Some(120)]), ("N3", &[Some(100)])],
            snaps,
        );
        let mut st = GroupState::default();
        st.push("N1", Some(100));
        st.push("N2", Some(120));
        st.push("N3", Some(100));
        st.backoff.insert(
            "N1".into(),
            Backoff {
                streak: 1,
                until: None,
            },
        );

        let history = SmartHistory::in_memory();
        let now_sec = now_unix_secs();
        let past_hour =
            crate::smart_history::hour_start(crate::smart_history::hour_of(now_sec) - 2);
        for i in 0..20_i64 {
            let ts = past_hour + i * 70;
            history.record("http://t/", "N2", "Socks5", Some(50), ts);
            history.record("http://t/", "N3", "Socks5", Some(100), ts);
        }
        history.flush(true, now_sec);

        let (stats, fixed) = (
            SmartStats::default(),
            crate::smart_fixed::SmartFixed::in_memory(),
        );
        let (_tx, rx) = watch::channel(false);
        let cfg = default_group("G");
        run_group_pass(
            &fc.sock,
            &cfg,
            "http://t/",
            &[],
            &mut st,
            &stats,
            &fixed,
            &history,
            &rx,
        )
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;

        let reqs = fc.requests();
        assert_eq!(
            fc.selected_nodes(),
            vec!["N2".to_string(), "N3".to_string()],
            "fast failover to N2 then Phase 2 refinement to Normal N3: {reqs:?}"
        );
        assert_eq!(st.anchor.as_ref().map(|m| m.name.as_str()), Some("N3"));
        assert!(
            reqs.contains(&"DELETE /connections/A".to_string()),
            "{reqs:?}"
        );
        assert!(
            !reqs.contains(&"DELETE /connections/B".to_string()),
            "Phase 2 refinement must not drain connections on temporary live node N2: {reqs:?}"
        );
        assert_eq!(
            reqs.iter().filter(|r| *r == "GET /connections").count(),
            2,
            "only one drain task for N1 should run: {reqs:?}"
        );

        // Part B: SingleSub other_rest temporary fallback node also loses is_kept protection in Phase 2.
        let px_sub = json!({"proxies": {
            "G": {"type": "Selector", "now": "Main_Dead", "all": ["Main_Dead", "Other_Temp", "Other_Better", SMART_HIDE_NODE]},
            "Main_Dead": {"type": "Socks5"},
            "Other_Temp": {"type": "Socks5"},
            "Other_Better": {"type": "Socks5"}
        }});
        let sub_snaps = vec![
            json!({"connections": [
                conn_json("A", &["Main_Dead", "G"], 100, 100),
                conn_json("B", &["Other_Temp", "G"], 100, 100)
            ]}),
            json!({"connections": [
                conn_json("A", &["Main_Dead", "G"], 100, 100),
                conn_json("B", &["Other_Temp", "G"], 100, 100)
            ]}),
        ];
        let fc_sub = fake_clash_with_conns(
            px_sub,
            &[
                ("Main_Dead", &[None]),
                ("Other_Temp", &[Some(120)]),
                ("Other_Better", &[Some(100)]),
            ],
            sub_snaps,
        );
        let mut st_sub = GroupState::default();
        st_sub.push("Main_Dead", Some(100));
        st_sub.push("Other_Temp", Some(120));
        st_sub.push("Other_Better", Some(100));
        st_sub.backoff.insert(
            "Main_Dead".into(),
            Backoff {
                streak: 1,
                until: None,
            },
        );
        let history_sub = SmartHistory::in_memory();
        for i in 0..20_i64 {
            let ts = past_hour + i * 70;
            history_sub.record("http://t/", "Other_Temp", "Socks5", Some(50), ts);
            history_sub.record("http://t/", "Other_Better", "Socks5", Some(100), ts);
        }
        history_sub.flush(true, now_sec);

        let mut cfg_sub = SmartGroup::new("G", "http://t/");
        cfg_sub.scope = SmartScope::SingleSub;
        cfg_sub.scope_sub = "Main".into();
        cfg_sub.fallback_other = true;
        let subs = vec!["Main".into(), "Other".into()];
        run_group_pass(
            &fc_sub.sock,
            &cfg_sub,
            "http://t/",
            &subs,
            &mut st_sub,
            &SmartStats::default(),
            &crate::smart_fixed::SmartFixed::in_memory(),
            &history_sub,
            &rx,
        )
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;

        let sub_reqs = fc_sub.requests();
        assert_eq!(
            fc_sub.selected_nodes(),
            vec!["Other_Temp".to_string(), "Other_Better".to_string()],
            "SingleSub fallback should fast-failover to Other_Temp then refine to Normal Other_Better: {sub_reqs:?}"
        );
        assert_eq!(
            st_sub.anchor.as_ref().map(|m| m.name.as_str()),
            Some("Other_Better")
        );
        assert!(
            sub_reqs.contains(&"DELETE /connections/A".to_string()),
            "{sub_reqs:?}"
        );
        assert!(
            !sub_reqs.contains(&"DELETE /connections/B".to_string()),
            "{sub_reqs:?}"
        );
        assert_eq!(
            sub_reqs.iter().filter(|r| *r == "GET /connections").count(),
            2,
            "{sub_reqs:?}"
        );
    }

    #[tokio::test]
    async fn run_group_pass_switches_on_better_tier_when_unlocked_and_holds_when_locked() {
        for locked_n1 in [false, true] {
            let fc = fake_clash(
                three_node_group("N1"),
                &[("N1", &[Some(140)]), ("N2", &[Some(100)]), ("N3", &[None])],
            );
            let mut st = GroupState::default();
            st.push("N1", Some(140));
            st.push("N2", Some(100));
            st.push("N3", Some(100));

            // Seed all baseline samples into a single completed natural hour (cur_hour - 2)
            // and flush into compacted HourBuckets so the baseline never straddles an hour boundary
            // or conflicts with live samples recorded at now_unix_secs() during run_group_pass.
            let history = SmartHistory::in_memory();
            let now_sec = now_unix_secs();
            let past_hour_start =
                crate::smart_history::hour_start(crate::smart_history::hour_of(now_sec) - 2);
            for i in 0..20_i64 {
                let ts = past_hour_start + i * 70;
                history.record("http://t/", "N1", "Socks5", Some(50), ts);
                history.record("http://t/", "N2", "Socks5", Some(100), ts);
            }
            history.flush(true, now_sec);

            let stats = SmartStats::default();
            let fixed = crate::smart_fixed::SmartFixed::in_memory();
            if locked_n1 {
                fixed.set("G", "N1");
            }
            let (_tx, rx) = watch::channel(false);
            let cfg = default_group("G");
            run_group_pass(
                &fc.sock,
                &cfg,
                "http://t/",
                &[],
                &mut st,
                &stats,
                &fixed,
                &history,
                &rx,
            )
            .await
            .unwrap();
            assert_eq!(
                st.long_stats.get("N1").map(|s| (s.median, s.swing)),
                Some((50, Some(0)))
            );
            assert_eq!(
                st.long_stats.get("N2").map(|s| (s.median, s.swing)),
                Some((100, Some(0)))
            );
            let reqs = fc.requests();
            assert!(
                reqs.contains(&"GET /proxies/N1/delay".to_string()),
                "{reqs:?}"
            );
            assert!(
                reqs.contains(&"GET /proxies/N2/delay".to_string()),
                "{reqs:?}"
            );
            let switched = reqs.contains(&"PUT /proxies/G".to_string());
            assert_eq!(switched, !locked_n1, "locked_n1={locked_n1}, reqs={reqs:?}");
            assert_eq!(
                fc.selected_nodes(),
                if locked_n1 {
                    Vec::<String>::new()
                } else {
                    vec!["N2".to_string()]
                }
            );
            assert_eq!(
                st.anchor.as_ref().map(|m| m.name.as_str()),
                Some(if locked_n1 { "N1" } else { "N2" })
            );
        }
    }
}
