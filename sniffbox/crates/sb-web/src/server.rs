// Copyright (c) 2026, https://blog.03k.org. All rights reserved.

use crate::acl::AdminAcl;
use crate::events::LogTx;
use crate::screen::ScreenHistory;
use crate::traffic::TrafficSource;
use crate::{
    clash_logs, connections, gate, http, native, proxy_unix, respond, router, screen_poll, session,
    static_files,
};
use arc_swap::ArcSwap;
use std::io;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

pub struct ServerConfig {
    pub listen: SocketAddr,

    pub token: crate::auth::TokenHandle,
    pub sessions: Arc<session::Sessions>,

    pub admin: Arc<ArcSwap<AdminAcl>>,
    pub clash_sock: PathBuf,

    pub clash_enabled: bool,
    pub webroot: PathBuf,
    pub client_sub_dir: PathBuf,
    pub client_sub_token_file: PathBuf,

    pub screen_dev: PathBuf,

    pub screen_history: Arc<ScreenHistory>,

    pub log_tx: Option<LogTx>,

    pub client_remarks: Arc<crate::client_remarks::ClientRemarksStore>,
    pub client_neighbors: Option<Arc<crate::client_neighbors::ClientNeighbors>>,

    pub traffic: Option<Arc<dyn TrafficSource>>,

    pub connections: Option<Arc<dyn crate::connections::ConnectionsSource>>,

    pub nodes: Option<Arc<dyn crate::nodes::NodesSource>>,

    pub info: Option<Arc<dyn crate::info::InfoSource>>,

    pub proxies: Option<Arc<dyn crate::proxies::ProxiesSource>>,

    pub reload_cmd: Option<Vec<String>>,

    pub reload_inflight: Arc<AtomicBool>,

    pub group_delay_inflight: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,

    pub probe: Option<Arc<dyn crate::probe::ProbeSource>>,

    pub clash_control: Option<Arc<dyn crate::clash_ctl::ClashControl>>,

    pub geo: Option<Arc<dyn crate::geo::GeoControl>>,

    pub cloudflared: Option<Arc<dyn crate::cloudflared::CloudflaredSource>>,

    pub cloudflared_log: Option<Arc<ScreenHistory>>,
}

const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

const MAX_NATIVE_BODY: usize = 32 * 1024;

const MAX_DRAIN_BODY: u64 = 1024 * 1024;

fn internal_address(mut address: SocketAddr) -> Option<SocketAddr> {
    if address.ip().is_unspecified() || address.ip().is_loopback() { return None; }
    address.set_ip(if address.is_ipv4() { std::net::Ipv4Addr::LOCALHOST.into() }
        else { std::net::Ipv6Addr::LOCALHOST.into() });
    Some(address)
}

async fn bind_internal(address: SocketAddr) -> io::Result<Option<TcpListener>> {
    match internal_address(address) {
        Some(address) => Ok(Some(TcpListener::bind(address).await?)),
        None => Ok(None),
    }
}

pub async fn serve(cfg: Arc<ServerConfig>, shutdown: watch::Receiver<bool>) -> io::Result<()> {
    let listener = TcpListener::bind(cfg.listen).await?;
    run(listener, cfg, shutdown).await
}

pub async fn run(
    listener: TcpListener,
    cfg: Arc<ServerConfig>,
    mut shutdown: watch::Receiver<bool>,
) -> io::Result<()> {
    // Bind before starting any tasks: a missing private channel is a startup
    // failure, never an apparently healthy UI with broken management calls.
    let internal = bind_internal(listener.local_addr()?).await?;
    tracing::info!(
        listen = %cfg.listen,
        clash_sock = %cfg.clash_sock.display(),
        webroot = %cfg.webroot.display(),
        "web server listening"
    );

    if cfg.clash_enabled {
        if let Some(tx) = cfg.log_tx.clone() {
            clash_logs::spawn(cfg.clash_sock.clone(), tx, shutdown.clone());
        }
    } else {
        tracing::info!(
            "clash not running (outbound mode bypasses it); /logs consumer + clash reverse-proxy disabled"
        );
    }

    screen_poll::spawn(
        cfg.screen_dev.clone(),
        cfg.screen_history.clone(),
        shutdown.clone(),
    );
    loop {
        tokio::select! {
            _ = shutdown.changed() => {
                if *shutdown.borrow() { break; }
            }
            accepted = async {
                match &internal {
                    Some(private) => tokio::select! {
                        accepted = listener.accept() => accepted,
                        accepted = private.accept() => accepted,
                    },
                    None => listener.accept().await,
                }
            } => {
                let (stream, peer) = match accepted {
                    Ok(x) => x,
                    Err(e) => { tracing::warn!(%e, "web accept failed"); continue; }
                };
                let cfg = cfg.clone();

                let sd = shutdown.clone();
                tokio::spawn(async move {
                    if let Err(e) = handle_conn(stream, peer, cfg, sd).await {
                        tracing::debug!(%peer, %e, "web conn closed with error");
                    }
                });
            }
        }
    }
    tracing::info!("web server shutting down");
    cfg.sessions.shutdown()
}

async fn handle_conn(
    mut stream: TcpStream,
    peer: SocketAddr,
    cfg: Arc<ServerConfig>,
    shutdown: watch::Receiver<bool>,
) -> io::Result<()> {

    if !cfg.admin.load().allows(peer.ip()) {
        return Ok(());
    }
    let _ = stream.set_nodelay(true);

    let mut carry: Vec<u8> = Vec::new();
    loop {
        let head_len = match tokio::time::timeout(
            IDLE_TIMEOUT,
            http::read_head(&mut stream, &mut carry),
        )
        .await
        {
            Ok(Ok(n)) => n,
            Ok(Err(e)) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(()),
            Ok(Err(e)) => return Err(e),
            Err(_) => return Ok(()),
        };
        let body_prefix = carry.split_off(head_len);
        let mut req = match http::parse_request(&carry) {
            Ok(r) => r,
            Err(_) => {
                let _ = respond::send(
                    &mut stream,
                    400,
                    "Bad Request",
                    &[],
                    b"bad request\n",
                    false,
                )
                .await;
                return Ok(());
            }
        };
        carry.clear();

        let route = router::classify(&req.method, req.path_only());
        let ka = req.keep_alive();

        let local_ctl = req.path_only() == "/sniffbox/clash/up";
        if local_ctl && (!peer.ip().is_loopback() || req.headers.iter().any(|(key, _)| key.eq_ignore_ascii_case("origin") || key.eq_ignore_ascii_case("sec-fetch-site"))) {
            respond::forbidden(&mut stream, "loopback only\n", ka).await?;
            carry = consume_body(&mut stream, req.framing()?, body_prefix).await?;
            if !ka {
                return Ok(());
            }
            continue;
        }

        if req.path_only().starts_with("/sniffbox/auth/") {
            let read = http::read_body_bounded(&mut stream, req.framing()?, body_prefix, 1024);
            let (body, leftover) = match tokio::time::timeout(Duration::from_secs(10), read).await {
                Ok(Ok(value)) => value,
                _ => { respond::send(&mut stream, 400, "Bad Request", &[], b"invalid login request", false).await?; return Ok(()); }
            };
            session::handle(&mut stream, &req, &cfg, peer.ip(), &body, ka).await?;
            carry = leftover;
            if !ka { return Ok(()); }
            continue;
        }
        // Give the remarks POST its origin error before cookie gating discards cross-origin sessions.
        if req.path_only() == crate::client_remarks::PATH && !crate::loopback::origin_allowed(&req) {
            native::reject_client_remarks_origin(&mut stream, false).await?;
            return Ok(());
        }

        let lease = if route.needs_auth() && session::cookie_allowed(&req) {
            session::cookie(&req).and_then(|raw| cfg.sessions.authorize(raw, cfg.token.load().as_str(), std::time::Instant::now()))
        } else { None };
        if route.needs_auth() && !local_ctl && lease.is_none()
            && !session::internal(&req, peer.ip(), cfg.token.load().as_str()) {
            respond::unauthorized(&mut stream, ka).await?;
            carry = consume_body(&mut stream, req.framing()?, body_prefix).await?;
            if !ka {
                return Ok(());
            }
            continue;
        }

        if lease.is_some() && router::active_get(req.path_only()) && req.method != "POST" {
            respond::send(&mut stream, 405, "Method Not Allowed", &[("Allow", "POST")], b"", ka).await?;
            carry = consume_body(&mut stream, req.framing()?, body_prefix).await?;
            if !ka { return Ok(()); }
            continue;
        }
        if router::active_get(req.path_only()) && req.method == "POST" {
            req.method = "GET".to_string();
        }
        match route {
            router::Route::ProxyClash => {

                let path = req.path_only();

                let _gate = match router::group_delay_target(&req.method, path) {
                    Some(g) => match gate::Gate::try_acquire(&cfg.group_delay_inflight, &g) {
                        Some(guard) => Some(guard),
                        None => {
                            tracing::info!(%peer, group = %g, "group delay already in flight");
                            respond::send(
                                &mut stream,
                                429,
                                "Too Many Requests",
                                &[("Content-Type", "application/json"), ("Retry-After", "2")],
                                br#"{"message":"group delay already in flight"}"#,
                                ka,
                            )
                            .await?;
                            carry = consume_body(&mut stream, req.framing()?, body_prefix).await?;
                            if !ka {
                                return Ok(());
                            }
                            continue;
                        }
                    },
                    None => None,
                };
                let is_conn = path == "/connections" || path.starts_with("/connections/");
                let is_delete = req.method.eq_ignore_ascii_case("DELETE");
                let self_serve = is_conn && !(cfg.clash_enabled && is_delete);
                if let Some(src) = cfg.connections.as_ref().filter(|_| self_serve) {

                    match session::guard(&cfg, lease.as_ref(), connections::handle(&mut stream, &req, path, src, ka)).await? {
                        connections::Outcome::KeepAlive => {
                            carry = consume_body(&mut stream, req.framing()?, body_prefix).await?;
                            continue;
                        }
                        connections::Outcome::Close => return Ok(()),
                    }
                } else if !cfg.clash_enabled {

                    respond::send(
                        &mut stream,
                        503,
                        "Service Unavailable",
                        &[("Content-Type", "text/plain")],
                        b"clash not running (sniffbox outbound mode bypasses it)\n",
                        ka,
                    )
                    .await?;
                } else {

                    let (outcome, leftover) =
                        session::guard(&cfg, lease.as_ref(), proxy_unix::proxy(&mut stream, &req, &body_prefix, &cfg.clash_sock)).await?;
                    match outcome {
                        proxy_unix::ProxyOutcome::KeepAlive => {
                            carry = leftover;
                            continue;
                        }
                        proxy_unix::ProxyOutcome::Close => return Ok(()),
                    }
                }
            }
            router::Route::ClientSub => {
                crate::client_sub::handle(&mut stream, &req, &cfg, ka).await?;
            }
            router::Route::RedirectRoot => {
                respond::redirect(&mut stream, "/ui", ka).await?;
            }
            router::Route::Static => {
                let ui_root = cfg.webroot.join("ui");
                serve_static(&mut stream, &ui_root, &req, "/ui", ka).await?;
            }
            router::Route::DataFiles => {

                let root = cfg.webroot.join("data");
                serve_static(&mut stream, &root, &req, "/data", ka).await?;
            }
            router::Route::Blocked => {
                tracing::info!(%peer, method = %req.method, path = %req.path_only(), "blocked dangerous clash API");
                respond::forbidden(&mut stream, "blocked by sniffbox\n", ka).await?;
            }
            router::Route::GeoUpdate => {
                geo_update(&mut stream, &cfg, ka).await?;
            }
            router::Route::ConfigPatch => {

                let (body, leftover) = match http::read_body_bounded(
                    &mut stream,
                    req.framing()?,
                    body_prefix,
                    MAX_NATIVE_BODY,
                )
                .await
                {
                    Ok(v) => v,
                    Err(e) if e.kind() == io::ErrorKind::InvalidData => {
                        respond::send(
                            &mut stream,
                            413,
                            "Payload Too Large",
                            &[],
                            b"body too large\n",
                            false,
                        )
                        .await?;
                        return Ok(());
                    }
                    Err(e) => return Err(e),
                };
                if lease.as_ref().is_some_and(|lease| !cfg.sessions.valid(lease, cfg.token.load().as_str(), std::time::Instant::now())) {
                    respond::unauthorized(&mut stream, false).await?; return Ok(());
                }
                if !router::configs_patch_mode_only(&body) {
                    tracing::info!(%peer, path = %req.path_only(), "blocked clash PATCH /configs (only mode change allowed)");
                    respond::forbidden(&mut stream, "only mode change allowed\n", ka).await?;
                } else if !cfg.clash_enabled {
                    respond::send(
                        &mut stream,
                        503,
                        "Service Unavailable",
                        &[("Content-Type", "text/plain")],
                        b"clash not running (sniffbox outbound mode bypasses it)\n",
                        ka,
                    )
                    .await?;
                } else {

                    let (outcome, _) =
                        proxy_unix::proxy(&mut stream, &req, &body, &cfg.clash_sock).await?;
                    match outcome {
                        proxy_unix::ProxyOutcome::KeepAlive => {}
                        proxy_unix::ProxyOutcome::Close => return Ok(()),
                    }
                }
                carry = leftover;
                if !ka {
                    return Ok(());
                }
                continue;
            }
            router::Route::ConfigGet => {

                if let Some(src) = cfg.proxies.clone() {
                    let body = tokio::task::spawn_blocking(move || src.mode_json())
                        .await
                        .unwrap_or_else(|_| r#"{"mode":"rule"}"#.to_string());
                    respond::send(
                        &mut stream,
                        200,
                        "OK",
                        &[("Content-Type", "application/json")],
                        body.as_bytes(),
                        ka,
                    )
                    .await?;
                } else {

                    respond::send(
                        &mut stream,
                        503,
                        "Service Unavailable",
                        &[("Content-Type", "text/plain")],
                        b"clash not running (sniffbox outbound mode bypasses it)\n",
                        ka,
                    )
                    .await?;
                }
            }
            router::Route::Native => {
                let max_body = match req.path_only() {
                    crate::client_remarks::PATH => crate::client_remarks::MAX_BODY,
                    // Allow JSON escaping. Workers enforce decoded byte limits.
                    "/sniffbox/subscription/upload" => 8 * 1024 * 1024 + 65536,
                    "/sniffbox/subscription/static" |
                    "/sniffbox/subscription/apply" => crate::loopback::MAX_BODY,
                    path if path.starts_with("/sniffbox/settings/") => crate::loopback::MAX_BODY,
                    _ => MAX_NATIVE_BODY,
                };
                let (body, leftover) = match http::read_body_bounded(
                    &mut stream,
                    req.framing()?,
                    body_prefix,
                    max_body,
                )
                .await
                {
                    Ok(v) => v,
                    Err(e) if e.kind() == io::ErrorKind::InvalidData => {
                        respond::send(
                            &mut stream,
                            413,
                            "Payload Too Large",
                            &[],
                            b"body too large\n",
                            false,
                        )
                        .await?;
                        return Ok(());
                    }
                    Err(e) => return Err(e),
                };

                if session::guard(&cfg, lease.as_ref(), native::handle(&mut stream, &req, &cfg, ka, &body, &shutdown)).await? {
                    carry = leftover;
                    if !ka {
                        return Ok(());
                    }
                    continue;
                }
                return Ok(());
            }
        }

        carry = consume_body(&mut stream, req.framing()?, body_prefix).await?;
        if !ka {
            return Ok(());
        }
    }
}

async fn geo_update(stream: &mut TcpStream, cfg: &ServerConfig, ka: bool) -> io::Result<()> {
    let Some(src) = cfg.geo.clone() else {
        return respond::not_found(stream, ka).await;
    };
    let json = src.update().await;
    respond::send(
        stream,
        200,
        "OK",
        &[("Content-Type", "application/json")],
        json.as_bytes(),
        ka,
    )
    .await
}

async fn serve_static(
    stream: &mut TcpStream,
    webroot: &Path,
    req: &http::ReqHead,
    prefix: &str,
    ka: bool,
) -> io::Result<()> {
    let Some(file_path) = static_files::resolve_prefixed(webroot, req.path_only(), prefix) else {
        return respond::forbidden(stream, "bad path\n", ka).await;
    };
    if !tokio::fs::metadata(&file_path)
        .await
        .is_ok_and(|entry| entry.is_file())
    {
        return respond::not_found(stream, ka).await;
    }

    let accepts = req
        .headers
        .iter()
        .filter(|(name, _)| name.eq_ignore_ascii_case("accept-encoding"))
        .map(|(_, value)| String::from_utf8_lossy(value))
        .collect::<Vec<_>>();
    let accepted = accepts.join(",");
    let accepted = (!accepts.is_empty()).then_some(accepted.as_str());
    let compressed = if prefix == "/ui"
        && static_files::prefer_gzip(accepted, true) == Some(true)
        && matches!(
            file_path.extension().and_then(|v| v.to_str()),
            Some("html" | "js" | "css")
        ) {
        let mut name = file_path.as_os_str().to_owned();
        name.push(".gz");
        tokio::fs::read(Path::new(&name)).await.ok()
    } else {
        None
    };
    let gzip = compressed.is_some();
    if static_files::prefer_gzip(accepted, gzip).is_none() {
        return respond::send(
            stream,
            406,
            "Not Acceptable",
            &[("Vary", "Accept-Encoding")],
            b"",
            ka,
        )
        .await;
    }
    let body = match compressed {
        Some(bytes) => bytes,
        None => match tokio::fs::read(&file_path).await {
            Ok(bytes) => bytes,
            Err(_) => return respond::not_found(stream, ka).await,
        },
    };
    let cache = static_files::cache_control(&file_path);
    let etag = static_files::etag(&body, gzip);
    if matches!(req.method.as_str(), "GET" | "HEAD")
        && req.headers.iter().any(|(name, value)| {
            name.eq_ignore_ascii_case("if-none-match")
                && static_files::if_none_match_hits(value, &etag)
        })
    {
        return respond::not_modified(
            stream,
            &[
                ("ETag", &etag),
                ("Cache-Control", cache),
                ("Vary", "Accept-Encoding"),
            ],
            ka,
        )
        .await;
    }
    let headers = [
        ("Content-Type", static_files::content_type(&file_path)),
        ("Cache-Control", cache),
        ("ETag", &etag),
    ];
    respond::encoded_file(stream, &headers, &body, gzip, req.method == "HEAD", ka).await
}

#[cfg(test)]
mod session_http_tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    fn config() -> Arc<ServerConfig> {
        Arc::new(ServerConfig {
            client_sub_dir: "/var/lib/lovestgw/client-export".into(),
            client_sub_token_file: "/var/lib/lovestgw/client-sub-token".into(),
            listen: "127.0.0.1:0".parse().unwrap(), token: crate::auth::token_handle(crate::auth::derive_secret("synthetic-password")),
            sessions: Arc::new(session::Sessions::default()), admin: crate::acl::admin_handle(AdminAcl::default()),
            clash_sock: PathBuf::from("/missing-fixture.sock"), clash_enabled: false, webroot: PathBuf::from("/missing-fixture-root"),
            screen_dev: PathBuf::from("/missing-fixture-screen"), screen_history: ScreenHistory::new(10),
            log_tx: None, traffic: None, connections: None, nodes: None, info: None, proxies: None,
            client_remarks: Arc::new(crate::client_remarks::ClientRemarksStore::in_memory()),
            client_neighbors: None,
            reload_cmd: None, reload_inflight: Arc::new(AtomicBool::new(false)), group_delay_inflight: Arc::new(std::sync::Mutex::new(Default::default())),
            probe: None, clash_control: None, geo: None, cloudflared: None, cloudflared_log: None,
        })
    }
    async fn exchange(cfg: Arc<ServerConfig>, wire: String, remote: bool) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap(); let address = listener.local_addr().unwrap();
        let serve = async {
            let (stream, mut peer) = listener.accept().await.unwrap();
            if remote { peer.set_ip("192.0.2.10".parse().unwrap()); }
            let (_tx, rx) = watch::channel(false);
            handle_conn(stream, peer, cfg, rx).await.unwrap();
        };
        let read = async {
            let mut stream = TcpStream::connect(address).await.unwrap();stream.write_all(wire.as_bytes()).await.unwrap();
            let mut bytes = vec![]; stream.read_to_end(&mut bytes).await.unwrap();String::from_utf8(bytes).unwrap()
        };
        let (_, result) = tokio::join!(serve, read); result
    }
    fn request(method: &str, path: &str, extra: &str, body: &str) -> String {
        format!("{method} {path} HTTP/1.1\r\nHost: gateway.test\r\nConnection: close\r\nContent-Length: {}\r\n{extra}\r\n{body}", body.len())
    }

    #[tokio::test]
    async fn client_subscription_is_token_only_and_rotates_live() {
        let dir = tempfile::tempdir().unwrap();
        let mut cfg = config();
        let inner = Arc::get_mut(&mut cfg).unwrap();
        inner.client_sub_dir = dir.path().to_owned();
        inner.client_sub_token_file = dir.path().join("token");
        let token = "A".repeat(43);
        let get = request("GET", &format!("/sub/client?token={token}"), "", "");
        assert!(exchange(cfg.clone(), get.clone(), true).await.starts_with("HTTP/1.1 404"));
        std::fs::write(&cfg.client_sub_token_file, &token).unwrap();
        let status = dir.path().join("status.json");
        let latest = dir.path().join("latest.yaml");
        std::fs::write(&latest, "test").unwrap();
        std::fs::write(&status, r#"{"enabled":false}"#).unwrap();
        assert!(exchange(cfg.clone(), get.clone(), true).await.starts_with("HTTP/1.1 404"));
        std::fs::write(&status, r#"{"enabled":true,"profile_name":"a\r\nInjected: 1","userinfo_header":"total=2"}"#).unwrap();
        let response = exchange(cfg.clone(), get.clone(), true).await;
        assert!(response.starts_with("HTTP/1.1 200") && response.ends_with("\r\n\r\ntest"));
        assert!(response.contains("subscription-userinfo: total=2") && !response.contains("Injected"));
        assert!(response.contains("Cache-Control: no-store") && !response.contains(&token));
        let head = request("HEAD", "/sub/client", &format!("Authorization: Bearer {token}\r\n"), "");
        assert_eq!(exchange(cfg.clone(), head, true).await, response.trim_end_matches("test"));
        std::fs::write(&cfg.client_sub_token_file, "B".repeat(43)).unwrap();
        assert!(exchange(cfg.clone(), get.clone(), true).await.starts_with("HTTP/1.1 401"));
        std::fs::write(&cfg.client_sub_token_file, token).unwrap();
        std::fs::remove_file(&latest).unwrap();
        std::os::unix::fs::symlink(status, latest).unwrap();
        assert!(exchange(cfg, get, true).await.starts_with("HTTP/1.1 404"));
        assert_ne!(router::classify("POST", "/sub/client"), router::Route::ClientSub);
    }

    #[tokio::test]
    async fn traffic_range_http_and_sse_serve_the_requested_view() {
        struct Fixture;
        impl TrafficSource for Fixture {
            fn snapshot_json(&self) -> Arc<String> { Arc::new("[]".into()) }
            fn view_json(&self, range: &str) -> Option<Arc<String>> {
                Some(Arc::new(serde_json::json!({"range": range, "rows": []}).to_string()))
            }
            fn totals(&self) -> (u64, u64) { (0, 0) }
            fn clear(&self) {}
        }
        let mut cfg = config();
        Arc::get_mut(&mut cfg).unwrap().traffic = Some(Arc::new(Fixture));
        let proof = cfg.token.load_full();
        let raw = cfg.sessions.issue(&proof, None, std::time::Instant::now()).unwrap();
        let cookie = format!("Cookie: ppgw_session={raw}\r\n");
        let path = "/sniffbox/traffic/view?range=5m";
        let response = exchange(cfg.clone(), request("GET", path, &cookie, ""), true).await;
        assert!(response.starts_with("HTTP/1.1 200") && response.contains("Cache-Control: no-store"));
        let body: serde_json::Value = serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(body["range"], "5m");
        let bad = exchange(cfg.clone(), request("GET", "/sniffbox/traffic/view?range=2h", &cookie, ""), true).await;
        assert!(bad.starts_with("HTTP/1.1 400"));

        for path in ["/sniffbox/traffic/view/sse?range=6h", "/sniffbox/traffic/sse"] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let (stop, shutdown) = watch::channel(false);
            let served = cfg.clone();
            let server = tokio::spawn(async move {
                let (stream, _) = listener.accept().await.unwrap();
                handle_conn(stream, "192.0.2.10:1234".parse().unwrap(), served, shutdown).await.unwrap();
            });
            let mut reader = BufReader::new(TcpStream::connect(address).await.unwrap());
            reader.get_mut().write_all(request("GET", path, &cookie, "").as_bytes()).await.unwrap();
            let (_, event) = read_sse_event(&mut reader).await;
            if path.contains("/view/") {
                assert_eq!(event["range"], "6h");
            } else {
                assert_eq!(event, serde_json::json!([]));
            }
            stop.send(true).unwrap();
            tokio::time::timeout(Duration::from_secs(2), server).await.unwrap().unwrap();
        }
    }

    #[tokio::test]
    async fn client_remarks_require_authentication_and_same_origin() {
        let cfg = config();
        let path = "/sniffbox/client-remarks";
        let body = r#"{"ip":"[::FFFF:192.168.1.10]","remark":" 客厅电视 "}"#;
        for (method, body) in [("GET", ""), ("POST", body)] {
            let denied = exchange(cfg.clone(), request(method, path, "", body), true).await;
            assert!(denied.starts_with("HTTP/1.1 401"));
        }
        let proof = cfg.token.load_full();
        let raw = cfg.sessions.issue(&proof, None, std::time::Instant::now()).unwrap();
        let cookie = format!("Cookie: ppgw_session={raw}\r\n");
        let rejected = format!("{cookie}Origin: http://other.test\r\n");
        let accepted = format!("{cookie}Origin: http://gateway.test\r\n");
        let rejected = exchange(cfg.clone(), request("POST", path, &rejected, body), true).await;
        assert!(rejected.starts_with("HTTP/1.1 403") && rejected.ends_with(r#"{"error":"ORIGIN_REJECTED"}"#));
        let empty = exchange(cfg.clone(), request("GET", path, &cookie, ""), true).await;
        assert!(empty.starts_with("HTTP/1.1 200") && empty.ends_with(r#"{"remarks":{}}"#));

        let saved = exchange(cfg.clone(), request("POST", path, &accepted, body), true).await;
        assert!(saved.starts_with("HTTP/1.1 200") && saved.contains("Cache-Control: no-store\r\n"));
        let saved: serde_json::Value = serde_json::from_str(saved.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(saved, serde_json::json!({"ip":"192.168.1.10","remark":"客厅电视","remarks":{"192.168.1.10":"客厅电视"}}));
        let fetched = exchange(cfg.clone(), request("GET", path, &cookie, ""), true).await;
        assert!(fetched.contains("Cache-Control: no-store\r\n") && fetched.ends_with(r#"{"remarks":{"192.168.1.10":"客厅电视"}}"#));

        for (body, code) in [
            (r#"{"ip":"example.com","remark":"a"}"#, "INVALID_IP"),
            (r#"{"ip":"192.168.1.10","remark":"a\u0000b"}"#, "INVALID_REMARK"),
            (r#"{"ip":"192.168.1.10"}"#, "BAD_REQUEST"),
            (r#"{"ip":"192.168.1.10","remark":2}"#, "BAD_REQUEST"),
            (r#"{"ip":"192.168.1.10","remark":null,"extra":3}"#, "BAD_REQUEST"),
            (r#"["192.168.1.10","fixture"]"#, "BAD_REQUEST"),
            ("{", "BAD_REQUEST"),
        ] {
            let bad = exchange(cfg.clone(), request("POST", path, &accepted, body), true).await;
            assert!(bad.starts_with("HTTP/1.1 400") && bad.ends_with(&format!(r#"{{"error":"{code}"}}"#)), "{bad}");
        }
        let large_body = format!("{body}{}", " ".repeat(crate::client_remarks::MAX_BODY - body.len()));
        let at_limit = exchange(cfg.clone(), request("POST", path, &accepted, &large_body), true).await;
        assert!(at_limit.starts_with("HTTP/1.1 200"));
        let oversized_request = format!(
            "POST {path} HTTP/1.1\r\nHost: gateway.test\r\nConnection: close\r\nContent-Length: {}\r\n{accepted}\r\n",
            crate::client_remarks::MAX_BODY + 1,
        );
        let oversized = exchange(cfg.clone(), oversized_request, true).await;
        assert!(oversized.starts_with("HTTP/1.1 413"));
        let unsupported = exchange(cfg.clone(), request("PUT", path, &accepted, ""), true).await;
        assert!(unsupported.starts_with("HTTP/1.1 405") && unsupported.contains("Allow: GET, POST\r\n"));
        let removed = exchange(cfg.clone(), request("POST", path, &accepted, r#"{"ip":"192.168.1.10","remark":null}"#), true).await;
        assert!(removed.starts_with("HTTP/1.1 200") && removed.ends_with(r#"{"ip":"192.168.1.10","remark":"","remarks":{}}"#));
    }

    #[tokio::test]
    async fn client_remarks_persist_failure_leaves_get_unchanged() {
        let directory = tempfile::tempdir().unwrap();
        let blocked = directory.path().join("blocked.json");
        std::fs::create_dir(&blocked).unwrap();
        let mut cfg = config();
        Arc::get_mut(&mut cfg).unwrap().client_remarks =
            Arc::new(crate::client_remarks::ClientRemarksStore::load(blocked));
        let raw = cfg.sessions.issue(cfg.token.load().as_str(), None, std::time::Instant::now()).unwrap();
        let cookie = format!("Cookie: ppgw_session={raw}\r\nOrigin: http://gateway.test\r\n");
        let path = "/sniffbox/client-remarks";
        let response = exchange(cfg.clone(), request("POST", path, &cookie, r#"{"ip":"192.168.1.10","remark":"test"}"#), true).await;
        assert!(response.starts_with("HTTP/1.1 500") && response.ends_with(r#"{"error":"REMARKS_STORAGE_UNREADABLE"}"#), "{response}");
        let fetched = exchange(cfg, request("GET", path, &cookie, ""), true).await;
        assert!(fetched.starts_with("HTTP/1.1 200") && fetched.ends_with(r#"{"remarks":{}}"#));
    }

    #[tokio::test]
    async fn client_remarks_device_endpoint_retains_the_ip_projection() {
        let cfg = config();
        let raw = cfg.sessions.issue(cfg.token.load().as_str(), None, std::time::Instant::now()).unwrap();
        let cookie = format!("Cookie: ppgw_session={raw}\r\nOrigin: https://gateway.test\r\n");
        let path = "/sniffbox/client-remarks";
        let body = r#"{"ips":["192.168.1.10","[2001:DB8::1]","::ffff:192.168.1.10"],"remark":"TV"}"#;
        let saved = exchange(cfg.clone(), request("POST", path, &cookie, body), true).await;
        assert!(saved.starts_with("HTTP/1.1 200") && saved.contains("Cache-Control: no-store\r\n"));
        let payload: serde_json::Value = serde_json::from_str(saved.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(payload, serde_json::json!({"device_id":1,"devices":{"1":{"remark":"TV","ips":["192.168.1.10","2001:db8::1"]}},"remarks":{"192.168.1.10":"TV","2001:db8::1":"TV"}}));
        let conflict = exchange(cfg.clone(), request("POST", path, &cookie, r#"{"ips":["2001:db8::1"],"remark":"Different"}"#), true).await;
        assert!(conflict.starts_with("HTTP/1.1 409") && conflict.ends_with(r#"{"error":"IP_ALREADY_ASSIGNED"}"#));
        let old_view = exchange(cfg.clone(), request("GET", path, &cookie, ""), true).await;
        assert!(old_view.ends_with(r#"{"remarks":{"192.168.1.10":"TV","2001:db8::1":"TV"}}"#));
        let device_view = exchange(cfg, request("GET", "/sniffbox/client-remarks?view=devices", &cookie, ""), true).await;
        let fetched: serde_json::Value = serde_json::from_str(device_view.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(fetched["devices"], payload["devices"]);
    }

    #[tokio::test]
    async fn client_mac_suggestions_require_session_and_fresh_evidence_at_confirmation() {
        let ip = "192.0.2.41";
        let mut cfg = config();
        Arc::get_mut(&mut cfg).unwrap().client_neighbors =
            Some(crate::client_neighbors::ClientNeighbors::fixture(ip.parse().unwrap(), [2, 0, 0, 0, 0, 1], 2));
        let raw = cfg.sessions.issue(cfg.token.load().as_str(), None, std::time::Instant::now()).unwrap();
        let cookie = format!("Cookie: ppgw_session={raw}\r\nOrigin: http://gateway.test\r\n");
        let lookup = "/sniffbox/client-remarks?view=neighbor&ip=192.0.2.41";
        let rejected = exchange(cfg.clone(), request("GET", lookup, "", ""), true).await;
        assert!(rejected.starts_with("HTTP/1.1 401"));
        let response = exchange(cfg.clone(), request("GET", lookup, &cookie, ""), true).await;
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        let record: serde_json::Value = serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(record["suggestion"]["confirmable"], true);
        assert_eq!(record["suggestion"]["locally_administered"], true);
        let path = "/sniffbox/client-remarks";
        let body = |mac: &str| serde_json::json!({
            "ips": [], "remark": "Phone",
            "mac": { "action": "confirm", "ip": ip, "binding": {"interface": "lan0", "mac": mac}}
        }).to_string();
        let changed = exchange(cfg.clone(), request("POST", path, &cookie, &body("02:00:00:00:00:07")), true).await;
        assert!(changed.starts_with("HTTP/1.1 409") && changed.ends_with(r#"{"error":"NEIGHBOR_CHANGED"}"#));
        let saved = exchange(cfg.clone(), request("POST", path, &cookie, &body("02:00:00:00:00:01")), true).await;
        assert!(saved.starts_with("HTTP/1.1 200"), "{saved}");
        let record: serde_json::Value = serde_json::from_str(saved.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(record["remarks"], serde_json::json!({}));
        assert_eq!(record["devices"]["1"]["ips"], serde_json::json!([]));
        let current = exchange(cfg, request("GET", lookup, &cookie, ""), true).await;
        let record: serde_json::Value = serde_json::from_str(current.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(record["suggestion"]["device_id"], 1);
    }

    async fn read_sse_event(reader: &mut BufReader<TcpStream>) -> (Option<u64>, serde_json::Value) {
        tokio::time::timeout(Duration::from_secs(2), async {
            let mut id = None;
            let mut data = None;
            loop {
                let mut line = String::new();
                assert_ne!(
                    reader.read_line(&mut line).await.unwrap(),
                    0,
                    "unexpected SSE EOF"
                );
                if let Some(value) = line.strip_prefix("id: ") {
                    id = Some(value.trim_end().parse().unwrap());
                } else if let Some(value) = line.strip_prefix("data: ") {
                    data = Some(serde_json::from_str(value).unwrap());
                } else if line.trim_end().is_empty()
                    && let Some(data) = data
                {
                    return (id, data);
                }
            }
        })
        .await
        .expect("timed out waiting for an SSE event")
    }

    #[tokio::test]
    async fn logs_sse_authenticates_and_replays_retained_sequences_with_gap_and_epoch() {
        use crate::events::{LogHub, LogSource};

        let hub = LogHub::new(8, 2, 4096);
        let mut cfg = config();
        Arc::get_mut(&mut cfg).unwrap().log_tx = Some(hub.clone());
        let raw = cfg
            .sessions
            .issue(cfg.token.load().as_str(), None, std::time::Instant::now())
            .unwrap();
        let cookie = format!("Cookie: ppgw_session={raw}\r\n");
        let epoch = hub.epoch();
        hub.emit(LogSource::Sniffbox, "info", "evicted");
        hub.emit(LogSource::Clash, "info", "retained one");
        hub.emit(LogSource::Sniffbox, "warn", "retained two");
        let denied = exchange(
            cfg.clone(),
            request("GET", "/sniffbox/logs/sse?since=0", "", ""),
            true,
        )
        .await;
        assert!(denied.starts_with("HTTP/1.1 401"));

        for (query, expected, gap) in [
            (format!("?since=0&epoch={epoch}"), vec![2, 3], true),
            (format!("?since=2&epoch={epoch}"), vec![3], false),
            (format!("?since=9&epoch={}", epoch - 1), vec![2, 3], false),
            (String::new(), vec![], false),
        ] {
            let last_before = hub.replay(0).events.last().unwrap().seq;
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let (stop, shutdown) = watch::channel(false);
            let served = cfg.clone();
            let server = tokio::spawn(async move {
                let (stream, _) = listener.accept().await.unwrap();
                handle_conn(stream, "192.0.2.10:1234".parse().unwrap(), served, shutdown)
                    .await
                    .unwrap();
            });
            let mut reader = BufReader::new(TcpStream::connect(address).await.unwrap());
            reader
                .get_mut()
                .write_all(
                    request("GET", &format!("/sniffbox/logs/sse{query}"), &cookie, "").as_bytes(),
                )
                .await
                .unwrap();
            let mut headers = String::new();
            tokio::time::timeout(Duration::from_secs(2), async {
                while !headers.ends_with("\r\n\r\n") {
                    assert_ne!(reader.read_line(&mut headers).await.unwrap(), 0);
                }
            })
            .await
            .unwrap();
            assert!(headers.starts_with("HTTP/1.1 200"));
            if !query.is_empty() {
                let (id, hello) = read_sse_event(&mut reader).await;
                assert_eq!(id, None);
                assert_eq!(hello["hello"], true);
                assert_eq!(hello["epoch"], epoch);
                assert_eq!(hello["gap"], gap);
                for sequence in expected {
                    let (id, row) = read_sse_event(&mut reader).await;
                    assert_eq!(id, Some(sequence));
                    assert_eq!(row["seq"], sequence);
                }
            } else {
                hub.emit(LogSource::Sniffbox, "info", "new live log");
                let (id, row) = read_sse_event(&mut reader).await;
                assert_eq!(id, Some(last_before + 1));
                assert_eq!(row["msg"], "new live log");
            }
            stop.send(true).unwrap();
            server.await.unwrap();
        }
    }

    struct MutationCounter(std::sync::atomic::AtomicUsize);
    impl crate::traffic::TrafficSource for MutationCounter {
        fn snapshot_json(&self) -> Arc<String> { Arc::new("[]".to_string()) }
        fn totals(&self) -> (u64, u64) { (0, 0) }
        fn clear(&self) { self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst); }
    }
    impl crate::nodes::NodesSource for MutationCounter {
        fn nodes_json(&self) -> String { "[]".to_string() }
        fn clear(&self) { self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst); }
    }
    #[tokio::test]
    async fn http_cookie_mutations_require_post_and_same_origin_even_without_fetch_metadata() {
        let mut cfg = config();
        let count = Arc::new(MutationCounter(std::sync::atomic::AtomicUsize::new(0)));
        let inner = Arc::get_mut(&mut cfg).unwrap();
        inner.traffic = Some(count.clone()); inner.nodes = Some(count.clone());
        let proof = cfg.token.load().to_string();
        let raw = cfg.sessions.issue(&proof, None, std::time::Instant::now()).unwrap();
        let cookie = format!("Cookie: ppgw_session={raw}\r\n");
        for path in ["/sniffbox/traffic/clear", "/sniffbox/nodes/clear", "/sniffbox/reload"] {
            for method in ["GET", "HEAD"] {
                let response = exchange(cfg.clone(), request(method, path, &cookie, ""), true).await;
                assert!(response.starts_with("HTTP/1.1 405"), "{method} {path}: {response}");
            }
            for origin in ["", "Origin: http://gateway.test:9000\r\n", "Origin: https://evil.test\r\n"] {
                let response = exchange(cfg.clone(), request("POST", path, &format!("{cookie}{origin}"), ""), true).await;
                assert!(response.starts_with("HTTP/1.1 401"));
            }
        }
        assert_eq!(count.0.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert!(!cfg.reload_inflight.load(std::sync::atomic::Ordering::SeqCst));
        for path in ["/sniffbox/traffic/clear", "/sniffbox/nodes/clear"] {
            let response = exchange(cfg.clone(), request("POST", path,
                &format!("{cookie}Origin: http://gateway.test\r\n"), ""), true).await;
            assert!(response.starts_with("HTTP/1.1 200"));
            let response = exchange(cfg.clone(), request("POST", path,
                &format!("Authorization: Bearer {proof}\r\n"), ""), false).await;
            assert!(response.starts_with("HTTP/1.1 200"));
        }
        assert_eq!(count.0.load(std::sync::atomic::Ordering::SeqCst), 4);
        for path in ["/proxies/A/delay", "/group/A/delay", "/providers/proxies/A/healthcheck", "/providers/proxies/A/B/healthcheck"] {
            let response = exchange(cfg.clone(), request("GET", path, &cookie, ""), true).await;
            assert!(response.starts_with("HTTP/1.1 401"));
            let response = exchange(cfg.clone(), request("GET", path, &format!("{cookie}Origin: http://gateway.test\r\n"), ""), true).await;
            assert!(response.starts_with("HTTP/1.1 405"));
            let response = exchange(cfg.clone(), request("POST", path, &format!("{cookie}Origin: http://gateway.test\r\n"), ""), true).await;
            assert!(response.starts_with("HTTP/1.1 503"));
            let response = exchange(cfg.clone(), request("GET", path, &format!("Authorization: Bearer {proof}\r\n"), ""), false).await;
            assert!(response.starts_with("HTTP/1.1 503"));
        }
    }

    #[tokio::test]
    async fn companion_listener_binds_and_serves_local_bearer_then_releases_port() {
        for public in ["192.0.2.10:0", "[fd00::10]:0"] {
            let private = bind_internal(public.parse().unwrap()).await.unwrap().unwrap();
            let address = private.local_addr().unwrap();
            let cfg = config(); let proof = cfg.token.load().to_string();
            let served = cfg.clone();
            let task = tokio::spawn(async move {
                let (stream, peer) = private.accept().await.unwrap();
                assert!(peer.ip().is_loopback());
                let (_tx, rx) = watch::channel(false);
                handle_conn(stream, peer, served, rx).await.unwrap();
            });
            let mut client = TcpStream::connect(address).await.unwrap();
            client.write_all(request("GET", "/configs", &format!("Authorization: Bearer {proof}\r\n"), "").as_bytes()).await.unwrap();
            let mut response = Vec::new(); client.read_to_end(&mut response).await.unwrap();
            assert!(response.starts_with(b"HTTP/1.1 503"));
            task.await.unwrap(); drop(client);
            let rebound = TcpListener::bind(address).await.unwrap();
            let mut specified: SocketAddr = public.parse().unwrap(); specified.set_port(address.port());
            assert!(bind_internal(specified).await.is_err(), "occupied private channel must fail startup");
            drop(rebound);
        }
    }

    #[tokio::test]
    async fn shared_server_shutdown_releases_the_listener() {
        let cfg = config();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (tx, rx) = watch::channel(false);
        let task = tokio::spawn(run(listener, cfg, rx));
        tx.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(2), task).await.unwrap().unwrap().unwrap();
        let _rebound = TcpListener::bind(address).await.unwrap();
    }

    #[test]
    fn private_listener_address_contract() {
        for (public, private) in [
            ("192.0.2.10:18080", Some("127.0.0.1:18080")),
            ("[fd00::10]:18080", Some("[::1]:18080")),
            ("0.0.0.0:18080", None), ("[::]:18080", None),
            ("127.0.0.2:18080", None), ("[::1]:18080", None),
        ] {
            assert_eq!(internal_address(public.parse().unwrap()).map(|a| a.to_string()), private.map(str::to_owned));
        }
    }

    #[tokio::test]
    async fn remote_login_cookie_logout_and_permanent_bearer_boundary() {
        let cfg = config(); let proof = crate::auth::derive_secret("synthetic-password");
        let bearer = format!("Authorization: Bearer {proof}\r\n");
        let denied = exchange(cfg.clone(), request("GET", "/configs", &bearer, ""), true).await;
        assert!(denied.starts_with("HTTP/1.1 401"));
        let local = exchange(cfg.clone(), request("GET", "/configs", &bearer, ""), false).await;
        assert!(local.starts_with("HTTP/1.1 503"), "local bearer reaches the authenticated route");
        let payload = serde_json::json!({"proof":proof}).to_string();
        let denied = exchange(cfg.clone(), request("POST", "/sniffbox/auth/login", "Origin: https://evil.test\r\n", &payload), true).await;
        assert!(denied.starts_with("HTTP/1.1 403"));
        let login = exchange(cfg.clone(), request("POST", "/sniffbox/auth/login", "Origin: https://gateway.test\r\n", &payload), true).await;
        assert!(login.starts_with("HTTP/1.1 200")); assert!(login.contains("HttpOnly; SameSite=Strict")); assert!(login.contains("; Secure\r\n"));
        let cookie = login.lines().find_map(|line| line.strip_prefix("Set-Cookie: ")).unwrap().split(';').next().unwrap();
        assert!(!cookie.contains(&proof));
        let header = format!("Cookie: {cookie}\r\n");
        let status = exchange(cfg.clone(), request("GET", "/sniffbox/auth/session", &header, ""), true).await;
        assert!(status.contains("\"authenticated\":true")); assert!(!status.contains(cookie)); assert!(!status.contains(&proof));
        let protected = exchange(cfg.clone(), request("GET", "/configs", &header, ""), true).await;
        assert!(protected.starts_with("HTTP/1.1 503"));
        let csrf = exchange(cfg.clone(), request("PATCH", "/configs", &header, "{}"), true).await;
        assert!(csrf.starts_with("HTTP/1.1 401"));
        let logout = exchange(cfg.clone(), request("POST", "/sniffbox/auth/logout", &format!("{header}Origin: https://gateway.test\r\n"), "{}"), true).await;
        assert!(logout.contains("Max-Age=0"));
        let denied = exchange(cfg.clone(), request("GET", "/configs", &header, ""), true).await;
        assert!(denied.starts_with("HTTP/1.1 401"));
        for _ in 0..10 {
            let failure = exchange(
                cfg.clone(),
                request(
                    "POST",
                    "/sniffbox/auth/login",
                    "Origin: http://gateway.test\r\n",
                    "{}",
                ),
                true,
            )
            .await;
            assert!(failure.starts_with("HTTP/1.1 401"));
        }
        let limited = exchange(cfg, request("POST", "/sniffbox/auth/login", "Origin: http://gateway.test\r\n", &payload), true).await;
        assert!(limited.starts_with("HTTP/1.1 429")); assert!(limited.contains("Retry-After: 60"));
    }
    #[tokio::test]
    async fn real_sse_socket_closes_on_logout_password_rotation_and_expiry() {
        for kind in ["logout", "password", "expiry"] {
            let mut cfg = config();
            if kind == "expiry" {
                Arc::get_mut(&mut cfg).unwrap().sessions = Arc::new(session::Sessions::with_limits(Duration::from_millis(250), Duration::from_millis(250)));
            }
            let proof = cfg.token.load().to_string();
            let raw = cfg.sessions.issue(&proof, None, std::time::Instant::now()).unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap(); let served = cfg.clone();
            let task = tokio::spawn(async move {
                let (stream, mut peer) = listener.accept().await.unwrap(); peer.set_ip("192.0.2.10".parse().unwrap());
                let (_tx, rx) = watch::channel(false); handle_conn(stream, peer, served, rx).await
            });
            let mut client = TcpStream::connect(address).await.unwrap();
            client.write_all(request("GET", "/sniffbox/screen/sse", &format!("Cookie: ppgw_session={raw}\r\n"), "").as_bytes()).await.unwrap();
            let mut head = Vec::new();
            tokio::time::timeout(Duration::from_secs(2), async {
                while !head.ends_with(b"\r\n\r\n") { head.push(client.read_u8().await.unwrap()); }
            }).await.unwrap();
            assert!(head.starts_with(b"HTTP/1.1 200"));
            if kind == "logout" {
                let response = exchange(cfg.clone(), request("POST", "/sniffbox/auth/logout", &format!("Cookie: ppgw_session={raw}\r\nOrigin: http://gateway.test\r\n"), "{}"), true).await;
                assert!(response.starts_with("HTTP/1.1 200"));
            } else if kind == "password" { cfg.token.store(Arc::new(crate::auth::derive_secret("changed-password"))); }
            let mut remaining = Vec::new();
            tokio::time::timeout(Duration::from_secs(3), client.read_to_end(&mut remaining)).await.unwrap().unwrap();
            assert_eq!(task.await.unwrap().unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        }
    }
    #[tokio::test]
    async fn revocation_closes_pending_streams_and_password_change_invalidates_cookie() {
        let cfg = config(); let proof = cfg.token.load().to_string();
        let raw = cfg.sessions.issue(&proof, None, std::time::Instant::now()).unwrap();
        let lease = cfg.sessions.authorize(&raw, &proof, std::time::Instant::now()).unwrap();
        let work = session::guard(&cfg, Some(&lease), std::future::pending::<io::Result<()>>());
        let cancel = async { tokio::task::yield_now().await; cfg.sessions.revoke(&raw).unwrap(); };
        let (result, _) = tokio::time::timeout(Duration::from_secs(2), async { tokio::join!(work, cancel) }).await.unwrap();
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        let raw = cfg.sessions.issue(&proof, None, std::time::Instant::now()).unwrap();
        cfg.token.store(Arc::new(crate::auth::derive_secret("changed-password")));
        let denied = exchange(cfg, request("GET", "/configs", &format!("Cookie: ppgw_session={raw}\r\n"), ""), true).await;
        assert!(denied.starts_with("HTTP/1.1 401"));
    }
}

#[cfg(test)]
mod static_response_tests {
    use super::*;

    async fn exchange(
        method: &str,
        encoding: Option<&str>,
        with_gzip: bool,
        etag: Option<&str>,
    ) -> Vec<u8> {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("app.js"), b"fixture-raw").unwrap();
        if with_gzip { std::fs::write(root.path().join("app.js.gz"), b"fixture-gzip").unwrap(); }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let headers = [("Accept-Encoding", encoding), ("If-None-Match", etag)]
            .into_iter()
            .filter_map(|(key, value)| {
                value.map(|value| (key.to_string(), value.as_bytes().to_vec()))
            })
            .collect();
        let req = http::ReqHead {
            method: method.into(),
            path: "/ui/app.js".into(),
            http11: true,
            headers,
        };
        let serve = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            serve_static(&mut stream, root.path(), &req, "/ui", false)
                .await
                .unwrap();
        };
        let read = async {
            let mut stream = TcpStream::connect(address).await.unwrap();
            let mut bytes = Vec::new();
            stream.read_to_end(&mut bytes).await.unwrap();
            bytes
        };
        let (_, bytes) = tokio::join!(serve, read);
        bytes
    }

    #[tokio::test]
    async fn static_http_revalidates_the_selected_representation() {
        let compressed =
            String::from_utf8(exchange("GET", Some("gzip"), true, None).await).unwrap();
        let etag = compressed
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .unwrap();
        for method in ["GET", "HEAD"] {
            let conditional = format!("\"other\", W/{etag}");
            let unchanged =
                String::from_utf8(exchange(method, Some("gzip"), true, Some(&conditional)).await)
                    .unwrap();
            assert!(unchanged.starts_with("HTTP/1.1 304 "));
            assert!(unchanged.contains(&format!("ETag: {etag}\r\n")));
            assert!(unchanged.contains("Vary: Accept-Encoding\r\n"));
            assert!(unchanged.contains("Cache-Control: public, max-age=31536000, immutable\r\n"));
            assert!(!unchanged.contains("Content-Length:"));
            assert!(unchanged.ends_with("\r\n\r\n"));
        }
        let raw = String::from_utf8(exchange("GET", None, true, Some(etag)).await).unwrap();
        assert!(raw.starts_with("HTTP/1.1 200 "));
        assert!(raw.ends_with("\r\n\r\nfixture-raw"));
        assert_ne!(
            raw.lines().find_map(|line| line.strip_prefix("ETag: ")),
            Some(etag)
        );
    }

    #[tokio::test]
    async fn static_http_negotiates_encoding_and_preserves_head_metadata() {
        let wire = String::from_utf8(exchange("GET", Some("gzip"), true, None).await).unwrap();
        assert!(wire.contains("Content-Encoding: gzip\r\n"));
        assert!(wire.contains("Content-Type: application/javascript; charset=utf-8\r\n"));
        assert!(wire.contains("Content-Length: 12\r\n"));
        assert!(wire.ends_with("\r\n\r\nfixture-gzip"));
        let head = String::from_utf8(exchange("HEAD", Some("gzip"), true, None).await).unwrap();
        assert!(head.contains("Content-Length: 12\r\n")); assert!(head.ends_with("\r\n\r\n"));
        for encoding in [None, Some("gzip;q=0,*;q=1"), Some("gzip;q=0.5,identity;q=1")] {
            let raw = String::from_utf8(exchange("GET", encoding, true, None).await).unwrap();
            assert!(!raw.contains("Content-Encoding:")); assert!(raw.contains("Vary: Accept-Encoding\r\n"));
            assert!(raw.ends_with("\r\n\r\nfixture-raw"));
        }
        for (encoding, available) in [("*;q=0", true), ("gzip,identity;q=0", false)] {
            let wire =
                String::from_utf8(exchange("GET", Some(encoding), available, None).await).unwrap();
            assert!(wire.starts_with("HTTP/1.1 406 "));
        }
    }
}

async fn consume_body(
    stream: &mut TcpStream,
    framing: http::Framing,
    prefix: Vec<u8>,
) -> io::Result<Vec<u8>> {
    use http::Framing;
    match framing {
        Framing::None => Ok(prefix),
        Framing::Length(n) => {
            if n > MAX_DRAIN_BODY {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "declared body too large to drain",
                ));
            }
            let n = n as usize;
            if prefix.len() >= n {
                Ok(prefix[n..].to_vec())
            } else {
                let mut need = n - prefix.len();
                let mut sink = [0u8; 8192];
                while need > 0 {
                    let r = stream.read(&mut sink[..need.min(8192)]).await?;
                    if r == 0 {
                        return Err(io::Error::new(
                            io::ErrorKind::UnexpectedEof,
                            "eof draining body",
                        ));
                    }
                    need -= r;
                }
                Ok(Vec::new())
            }
        }
        Framing::Chunked => {

            let mut sink = tokio::io::sink();
            let mut bounded = AsyncReadExt::take(stream, MAX_DRAIN_BODY);
            http::relay_body(&mut bounded, &mut sink, Framing::Chunked, &prefix).await
        }
        Framing::Eof => Ok(Vec::new()),
    }
}
