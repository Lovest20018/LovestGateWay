//! Revocable browser sessions. The password-derived bearer is never a remote session.
use crate::{auth, http::ReqHead};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::io::{self, Read};
use std::net::{IpAddr, Ipv6Addr};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::sync::watch;
mod store;
use store::Store;

pub const COOKIE: &str = "ppgw_session";
pub const ABSOLUTE_SECONDS: u64 = 12 * 60 * 60;
const IDLE_SECONDS: u64 = 30 * 60;
const MAX_SESSIONS: usize = 128;
const MAX_SOURCES: usize = 1024;

struct Session {
    created: Instant,
    used: Instant,
    revoke: watch::Sender<bool>,
}
#[derive(Default)]
struct State {
    credential: String,
    last_write: Option<Instant>,
    closed: bool,
    sessions: HashMap<String, Session>,
    attempts: HashMap<IpAddr, VecDeque<Instant>>,
    global_attempts: VecDeque<Instant>,
}
pub struct Sessions {
    state: Mutex<State>,
    store: Option<Store>,
    absolute: Duration,
    idle: Duration,
}
pub struct Lease {
    key: String,
    pub context: String,
    pub remaining: u64,
    pub revoked: watch::Receiver<bool>,
}

impl Default for Sessions {
    fn default() -> Self {
        Self { state: Mutex::new(State::default()), store: None, absolute: Duration::from_secs(ABSOLUTE_SECONDS), idle: Duration::from_secs(IDLE_SECONDS) }
    }
}
fn digest(value: &str) -> String { hex::encode(Sha256::digest(value.as_bytes())) }

fn source_prefix(ip: IpAddr) -> IpAddr {
    match ip.to_canonical() {
        IpAddr::V6(address) => {
            IpAddr::V6(Ipv6Addr::from_bits(address.to_bits() & (u128::MAX << 64)))
        }
        ipv4 => ipv4,
    }
}
impl Sessions {
    pub fn from_environment(credential: &str) -> io::Result<Self> {
        let Some(path) = std::env::var_os("PPGW_SESSION_STORE") else { return Ok(Self::default()); };
        let store = Store::new(path.into())?;
        Ok(Self::open(store, credential, Instant::now()))
    }
    fn open(store: Store, credential: &str, now: Instant) -> Self {
        let mut result = Self::default();
        let sessions = store.load(credential, now, result.absolute, result.idle).unwrap_or_default();
        result.store = Some(store);
        let mut state = result.state.lock().unwrap();
        state.credential = credential.to_owned();
        state.sessions = sessions;
        // Replace rejected snapshots and drop expired entries before serving requests.
        let _ = result.persist(&mut state, now);
        drop(state);
        result
    }
    fn persist(&self, state: &mut State, now: Instant) -> io::Result<()> {
        if let Some(store) = &self.store {
            if let Err(error) = store.save(state) {
                tracing::warn!("could not save browser session state");
                store.invalidate()?;
                return Err(error);
            }
            state.last_write = Some(now);
        }
        Ok(())
    }
    pub fn shutdown(&self) -> io::Result<()> {
        let mut state = self.state.lock().unwrap();
        if state.closed { return Ok(()); }
        state.closed = true;
        self.persist(&mut state, Instant::now())
    }
    #[cfg(test)]
    pub(crate) fn with_limits(absolute: Duration, idle: Duration) -> Self {
        Self { absolute, idle, ..Default::default() }
    }
    fn fresh(&self, session: &Session, now: Instant) -> bool {
        now.duration_since(session.created) < self.absolute && now.duration_since(session.used) < self.idle
    }
    fn synchronize(&self, state: &mut State, credential: &str, now: Instant) {
        if state.credential != credential {
            for session in state.sessions.values() { let _ = session.revoke.send(true); }
            state.sessions.clear();
            state.credential = credential.to_owned();
            let _ = self.persist(state, now);
        }
        state.sessions.retain(|_, session| {
            let keep = self.fresh(session, now);
            if !keep { let _ = session.revoke.send(true); }
            keep
        });
    }
    // All requests observe the current limits, and only rejected credentials spend the quota.
    pub fn attempt(&self, ip: IpAddr, now: Instant, failed: bool) -> bool {
        let ip = source_prefix(ip);
        let mut state = self.state.lock().unwrap();
        let recent = |time: &Instant| now.duration_since(*time) < Duration::from_secs(60);
        state.global_attempts.retain(recent);
        state.attempts.retain(|_, rows| {
            rows.retain(recent);
            !rows.is_empty()
        });
        if state.global_attempts.len() >= 100 {
            return false;
        }
        if state.attempts.get(&ip).is_some_and(|rows| rows.len() >= 10) {
            return false;
        }
        if failed {
            if !state.attempts.contains_key(&ip) && state.attempts.len() >= MAX_SOURCES {
                return false;
            }
            state.attempts.entry(ip).or_default().push_back(now);
            state.global_attempts.push_back(now);
        }
        true
    }
    pub fn issue(&self, credential: &str, old: Option<&str>, now: Instant) -> io::Result<String> {
        let mut state = self.state.lock().unwrap();
        if state.closed { return Err(io::Error::other("server shutting down")); }
        self.synchronize(&mut state, credential, now);
        let mut bytes = [0u8; 32];
        std::fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
        if let Some(old) = old {
            if let Some(session) = state.sessions.remove(&digest(old)) { let _ = session.revoke.send(true); }
        }
        if state.sessions.len() >= MAX_SESSIONS { return Err(io::Error::other("session capacity")); }
        let raw = hex::encode(bytes);
        let (revoke, _) = watch::channel(false);
        state.sessions.insert(digest(&raw), Session { created: now, used: now, revoke });
        if let Err(error) = self.persist(&mut state, now) {
            state.sessions.remove(&digest(&raw));
            return Err(error);
        }
        Ok(raw)
    }
    pub fn authorize(&self, raw: &str, credential: &str, now: Instant) -> Option<Lease> {
        let mut state = self.state.lock().unwrap();
        if state.closed { return None; }
        self.synchronize(&mut state, credential, now);
        let key = digest(raw);
        let session = state.sessions.get_mut(&key)?;
        session.used = now;
        let lease = Lease { context: key[..24].into(), key, remaining: (self.absolute - now.duration_since(session.created)).as_secs(), revoked: session.revoke.subscribe() };
        if self.store.is_some() && state.last_write.is_none_or(|last| now.duration_since(last).as_secs() >= 60) {
            let _ = self.persist(&mut state, now);
        }
        Some(lease)
    }
    pub fn valid(&self, lease: &Lease, credential: &str, now: Instant) -> bool {
        let mut state = self.state.lock().unwrap();
        self.synchronize(&mut state, credential, now);
        state.sessions.contains_key(&lease.key)
    }
    pub fn revoke(&self, raw: &str) -> io::Result<()> {
        let mut state = self.state.lock().unwrap();
        if let Some(session) = state.sessions.remove(&digest(raw)) { let _ = session.revoke.send(true); }
        self.persist(&mut state, Instant::now())
    }
    pub fn revoke_all(&self, credential: &str) {
        let mut state = self.state.lock().unwrap();
        for session in state.sessions.values() { let _ = session.revoke.send(true); }
        state.sessions.clear();
        state.credential = credential.to_owned();
        let _ = self.persist(&mut state, Instant::now());
    }
}

// Reject duplicate values rather than accepting the first of two authorities.
fn one<'a>(req: &'a ReqHead, name: &str) -> Option<&'a str> {
    let mut rows = req.headers.iter().filter(|(key, _)| key.eq_ignore_ascii_case(name));
    let (_, value) = rows.next()?;
    if rows.next().is_some() { return None; }
    std::str::from_utf8(value).ok()
}
pub fn same_origin(req: &ReqHead) -> bool {
    let (Some(origin), Some(host)) = (one(req, "origin"), one(req, "host")) else { return false; };
    origin.eq_ignore_ascii_case(&format!("http://{host}")) || origin.eq_ignore_ascii_case(&format!("https://{host}"))
}
pub fn cookie_allowed(req: &ReqHead) -> bool {
    if one(req, "host").is_none() { return false; }
    if req.headers.iter().filter(|(key, _)| key.eq_ignore_ascii_case("sec-fetch-site")).count() > 1 { return false; }
    if one(req, "sec-fetch-site").is_some_and(|value| value != "same-origin" && value != "none") { return false; }
    if req.headers.iter().any(|(key, _)| key.eq_ignore_ascii_case("origin")) && !same_origin(req) { return false; }
    (matches!(req.method.as_str(), "GET" | "HEAD") && !crate::router::active_get(req.path_only())) || same_origin(req)
}
pub fn cookie(req: &ReqHead) -> Option<&str> {
    let cookies = one(req, "cookie")?;
    let mut found = None;
    for entry in cookies.split(';') {
        let Some((name, value)) = entry.trim().split_once('=') else { continue; };
        if name == COOKIE {
            if found.is_some() || value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) { return None; }
            found = Some(value);
        }
    }
    found
}
pub fn cookie_header(req: &ReqHead, raw: &str, max_age: u64) -> String {
    let secure = one(req, "origin").is_some_and(|origin| origin.starts_with("https://"));
    format!("{COOKIE}={raw}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{}", if secure { "; Secure" } else { "" })
}
pub fn internal(req: &ReqHead, ip: IpAddr, expected: &str) -> bool {
    ip.is_loopback() && !req.headers.iter().any(|(key, _)| ["origin", "sec-fetch-site", "forwarded", "x-forwarded-for", "x-real-ip"].iter().any(|name| key.eq_ignore_ascii_case(name)))
        && req.headers.iter().filter(|(key, _)| key.eq_ignore_ascii_case("authorization")).count() == 1
        && auth::check_bearer(req.header("authorization"), expected)
}

// Dropping the in-flight socket future closes SSE/WebSocket streams. No detached task
// outlives a connection; password rotation is checked even if no requests arrive.
pub async fn guard<T>(cfg: &crate::server::ServerConfig, lease: Option<&Lease>, work: impl std::future::Future<Output = io::Result<T>>) -> io::Result<T> {
    let Some(lease) = lease else { return work.await; };
    if !cfg.sessions.valid(lease, cfg.token.load().as_str(), Instant::now()) { return Err(io::Error::new(io::ErrorKind::PermissionDenied, "session expired")); }
    let mut revoked = lease.revoked.clone();
    tokio::pin!(work);
    loop {
        tokio::select! {
            value = &mut work => return value,
            _ = revoked.changed() => return Err(io::Error::new(io::ErrorKind::PermissionDenied, "session revoked")),
            _ = tokio::time::sleep(Duration::from_secs(1)) => {
                if !cfg.sessions.valid(lease, cfg.token.load().as_str(), Instant::now()) { return Err(io::Error::new(io::ErrorKind::PermissionDenied, "session expired")); }
            }
        }
    }
}

pub async fn handle(stream: &mut tokio::net::TcpStream, req: &ReqHead, cfg: &crate::server::ServerConfig, ip: IpAddr, body: &[u8], ka: bool) -> io::Result<()> {
    use crate::respond;
    let mut set_cookie = None;
    let path = req.path_only();
    let (status, reason, json) = match (req.method.as_str(), path) {
        ("GET", "/sniffbox/auth/session") if cookie_allowed(req) => {
            let lease = cookie(req).and_then(|raw| cfg.sessions.authorize(raw, cfg.token.load().as_str(), Instant::now()));
            (200, "OK", match lease {
                Some(lease) => serde_json::json!({"authenticated":true,"context":lease.context,"expires_in":lease.remaining}),
                None => serde_json::json!({"authenticated":false}),
            })
        }
        ("POST", "/sniffbox/auth/login") if same_origin(req) && cookie_allowed(req) => {
            let parsed = serde_json::from_slice::<serde_json::Value>(body).ok();
            let proof = parsed.as_ref().filter(|v| v.as_object().is_some_and(|v| v.len() == 1)).and_then(|v| v.get("proof")).and_then(|v| v.as_str());
            let credential = cfg.token.load();
            let correct = proof.is_some_and(|proof| {
                proof.len() == 64
                    && auth::check_bearer(
                        Some(format!("Bearer {proof}").as_bytes()),
                        credential.as_str(),
                    )
            });
            let now = Instant::now();
            if !cfg.sessions.attempt(ip, now, !correct) {
                return respond::send(
                    stream,
                    429,
                    "Too Many Requests",
                    &[
                        ("Cache-Control", "no-store"),
                        ("Retry-After", "60"),
                        ("Content-Type", "application/json"),
                    ],
                    br#"{"error":"LOGIN_RATE_LIMITED"}"#,
                    ka,
                )
                .await;
            }
            if correct {
                match cfg.sessions.issue(credential.as_str(), cookie(req), now) {
                    Ok(raw) => { set_cookie = Some(cookie_header(req, &raw, ABSOLUTE_SECONDS)); (200, "OK", serde_json::json!({"authenticated":true})) },
                    Err(_) => (503, "Service Unavailable", serde_json::json!({"error":"SESSION_UNAVAILABLE"})),
                }
            } else { (401, "Unauthorized", serde_json::json!({"error":"LOGIN_REQUIRED"})) }
        }
        ("POST", "/sniffbox/auth/logout") if same_origin(req) && cookie_allowed(req) => {
            if let Some(raw) = cookie(req) {
                if cfg.sessions.revoke(raw).is_err() {
                    return respond::send(stream, 503, "Service Unavailable", &[("Cache-Control", "no-store"), ("Content-Type", "application/json")], br#"{"error":"SESSION_UNAVAILABLE"}"#, ka).await;
                }
            }
            set_cookie = Some(cookie_header(req, "", 0));
            (200, "OK", serde_json::json!({"authenticated":false}))
        }
        (_, "/sniffbox/auth/login" | "/sniffbox/auth/logout" | "/sniffbox/auth/session") => (403, "Forbidden", serde_json::json!({"error":"ORIGIN_REJECTED"})),
        _ => (404, "Not Found", serde_json::json!({"error":"NOT_FOUND"})),
    };
    let mut headers = vec![("Content-Type", "application/json"), ("Cache-Control", "no-store")];
    if let Some(cookie) = set_cookie.as_deref() { headers.push(("Set-Cookie", cookie)); }
    respond::send(stream, status, reason, &headers, json.to_string().as_bytes(), ka).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
    use std::path::Path;

    fn reopen(path: &Path, credential: &str, now: Instant) -> Sessions {
        Sessions::open(Store::new(path.into()).unwrap(), credential, now)
    }

    #[test]
    fn runtime_snapshot_preserves_only_digests_and_throttles_touches() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("sessions.json");
        let now = Instant::now();
        let sessions = reopen(&path, "core-secret", now);
        let raw = sessions.issue("core-secret", None, now).unwrap();
        let snapshot = || fs::read_to_string(&path).unwrap();
        let first = snapshot();
        assert!(!first.contains(&raw) && !first.contains("core-secret"));
        assert!(first.contains(&digest(&raw)));
        assert!(first.contains(&digest("ppgw-session-store-v1:core-secret")));
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
        let touch = |seconds| sessions.authorize(&raw, "core-secret", now + Duration::from_secs(seconds)).unwrap();
        touch(59);
        assert_eq!(snapshot(), first);
        touch(60);
        let second = snapshot();
        assert_ne!(second, first);
        touch(110);
        sessions.shutdown().unwrap();
        assert_ne!(snapshot(), second);
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
        let later = now + Duration::from_secs(110 + IDLE_SECONDS - 5);
        let restored = reopen(&path, "core-secret", later);
        assert!(restored.authorize(&raw, "core-secret", later).is_some());
        restored.revoke(&raw).unwrap();
        assert!(reopen(&path, "core-secret", later).authorize(&raw, "core-secret", later).is_none());
    }

    #[test]
    fn stored_sessions_expire_and_password_changes_survive_restart() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("sessions.json");
        let now = Instant::now();
        for elapsed in [IDLE_SECONDS, ABSOLUTE_SECONDS] {
            let sessions = reopen(&path, "old", now);
            let raw = sessions.issue("old", None, now).unwrap();
            if elapsed == ABSOLUTE_SECONDS {
                for step in (900..ABSOLUTE_SECONDS).step_by(900) {
                    sessions.authorize(&raw, "old", now + Duration::from_secs(step)).unwrap();
                }
            }
            let later = now + Duration::from_secs(elapsed + 1);
            assert!(reopen(&path, "old", later).authorize(&raw, "old", later).is_none());
        }
        let sessions = reopen(&path, "old", now);
        let raw = sessions.issue("old", None, now).unwrap();
        assert!(reopen(&path, "new", now).authorize(&raw, "new", now).is_none());
        let raw = sessions.issue("old", None, now).unwrap();
        assert!(sessions.authorize(&raw, "changed", now).is_none());
        assert!(reopen(&path, "old", now).authorize(&raw, "old", now).is_none());
        let raw = sessions.issue("changed", None, now).unwrap();
        sessions.revoke_all("next");
        assert!(reopen(&path, "next", now).authorize(&raw, "next", now).is_none());
    }

    #[test]
    fn corrupt_foreign_oversize_and_unsafe_snapshots_are_discarded() {
        use serde_json::{Value, json};
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("sessions.json");
        let now = Instant::now();
        let sessions = reopen(&path, "proof", now);
        let raw = sessions.issue("proof", None, now).unwrap();
        let original = fs::read(&path).unwrap();
        let original_doc: Value = serde_json::from_slice(&original).unwrap();
        let rejected = || {
            assert!(reopen(&path, "proof", now).authorize(&raw, "proof", now).is_none());
            let doc: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            assert_eq!(doc["sessions"], json!([]));
        };
        for (field, value) in [("schema", json!(2)), ("boot_id", json!("another-boot")),
            ("sessions", json!(vec![original_doc["sessions"][0].clone(); MAX_SESSIONS + 1]))] {
            let mut doc = original_doc.clone();
            doc[field] = value;
            fs::write(&path, doc.to_string()).unwrap();
            rejected();
        }
        for (field, value) in [("key", json!("invalid")), ("created_mono_secs", json!(-1)),
            ("used_mono_secs", json!(u64::MAX))] {
            let mut doc = original_doc.clone();
            doc["sessions"][0][field] = value;
            fs::write(&path, doc.to_string()).unwrap();
            rejected();
        }
        fs::write(&path, "{").unwrap();
        rejected();
        fs::write(&path, &original).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        rejected();
        let other = directory.path().join("other");
        fs::rename(&path, &other).unwrap();
        fs::write(&other, &original).unwrap();
        symlink(&other, &path).unwrap();
        rejected();
        assert_eq!(fs::read(other).unwrap(), original);
        assert!(fs::symlink_metadata(path).unwrap().is_file());
    }
    fn request(method: &str, headers: &[(&str, &str)]) -> ReqHead {
        ReqHead { method: method.into(), path: "/sniffbox/auth/login".into(), http11: true,
            headers: headers.iter().map(|(key, value)| ((*key).into(), value.as_bytes().to_vec())).collect() }
    }
    #[test]
    fn real_random_sessions_expire_revoke_and_change_password() {
        let sessions = Sessions { absolute: Duration::from_secs(12), idle: Duration::from_secs(3), ..Default::default() };
        let now = Instant::now();
        let first = sessions.issue("password-proof", None, now).unwrap();
        let second = sessions.issue("password-proof", None, now).unwrap();
        assert_eq!(first.len(), 64); assert_ne!(first, second);
        let first_lease = sessions.authorize(&first, "password-proof", now).unwrap();
        sessions.revoke(&first).unwrap();
        assert!(*first_lease.revoked.borrow()); assert!(!sessions.valid(&first_lease, "password-proof", now));
        assert!(sessions.authorize(&second, "password-proof", now + Duration::from_secs(2)).is_some());
        assert!(sessions.authorize(&second, "password-proof", now + Duration::from_secs(5)).is_none());
        let third = sessions.issue("password-proof", None, now).unwrap();
        let lease = sessions.authorize(&third, "password-proof", now).unwrap();
        assert!(!sessions.valid(&lease, "changed-proof", now)); assert!(*lease.revoked.borrow());
        assert!(Sessions::default().authorize(&third, "password-proof", now).is_none());
        let raw = sessions.issue("changed-proof", None, now).unwrap();
        for step in [2, 4, 6, 8, 10] { assert!(sessions.authorize(&raw, "changed-proof", now + Duration::from_secs(step)).is_some()); }
        assert!(sessions.authorize(&raw, "changed-proof", now + Duration::from_secs(12)).is_none());
    }
    #[test]
    fn limits_are_bounded_and_do_not_evict_existing_sessions() {
        let sessions = Sessions::default();
        let now = Instant::now();
        let ip = "192.0.2.1".parse().unwrap();
        for _ in 0..10 {
            assert!(sessions.attempt(ip, now, true));
        }
        assert!(!sessions.attempt(ip, now, true));
        assert!(sessions.attempt(ip, now + Duration::from_secs(60), true));
        let first = sessions.issue("proof", None, now).unwrap();
        for _ in 1..MAX_SESSIONS { sessions.issue("proof", None, now).unwrap(); }
        assert!(sessions.issue("proof", None, now).is_err());
        assert!(sessions.authorize(&first, "proof", now).is_some());
        for value in 1..=100 {
            let _ = sessions.attempt(format!("192.0.2.{value}").parse().unwrap(), now, true);
        }
        assert!(!sessions.attempt("198.51.100.1".parse().unwrap(), now, true));
    }
    #[test]
    fn failed_credentials_share_aligned_ip_buckets_without_counting_successes() {
        let sessions = Sessions::default();
        let now = Instant::now();
        let v4 = "192.0.2.1".parse().unwrap();
        let mapped = "::ffff:192.0.2.1".parse().unwrap();
        for _ in 0..30 {
            assert!(sessions.attempt(v4, now, false));
        }
        for _ in 0..10 {
            assert!(sessions.attempt(mapped, now, true));
        }
        assert!(!sessions.attempt(v4, now, true));
        for _ in 0..10 {
            assert!(sessions.attempt("2001:db8:1:2::1".parse().unwrap(), now, true));
        }
        assert!(!sessions.attempt("2001:db8:1:2::fe".parse().unwrap(), now, true));
        assert!(sessions.attempt("2001:db8:1:3::fe".parse().unwrap(), now, true));
    }
    #[test]
    fn cookie_csrf_and_internal_boundaries_are_strict() {
        let raw = "a".repeat(64);
        let base = [("Host", "gateway.test"), ("Origin", "https://gateway.test")];
        let req = request("POST", &base);
        assert!(same_origin(&req)); assert!(cookie_allowed(&req));
        assert!(cookie_header(&req, &raw, 1).contains("HttpOnly; SameSite=Strict; Max-Age=1; Secure"));
        for headers in [vec![("Host", "gateway.test"), ("Origin", "https://evil.test")], vec![("Host", "gateway.test")], vec![("Host", "gateway.test"), ("Origin", "https://gateway.test"), ("Origin", "https://gateway.test")]] { assert!(!cookie_allowed(&request("POST", &headers))); }
        assert!(!cookie_allowed(&request("GET", &[("Sec-Fetch-Site", "cross-site")])));
        let header = format!("ppgw_session={raw}; ppgw_session={raw}");
        assert!(cookie(&request("GET", &[("Cookie", &header)])).is_none());
        let header = format!("ppgw_session={raw}"); let req = request("GET", &[("Cookie", &header)]);
        assert_eq!(cookie(&req), Some(raw.as_str()));
        let req = request("GET", &[("Authorization", "Bearer proof")]);
        assert!(internal(&req, "127.0.0.1".parse().unwrap(), "proof"));
        assert!(!internal(&req, "192.0.2.1".parse().unwrap(), "proof"));
        assert!(!internal(&request("GET", &[("Authorization", "Bearer proof"), ("Origin", "http://localhost")]), "127.0.0.1".parse().unwrap(), "proof"));
        assert!(!internal(&request("GET", &[("Authorization", "Bearer proof"), ("X-Forwarded-For", "192.0.2.1")]), "127.0.0.1".parse().unwrap(), "proof"));
    }
}
