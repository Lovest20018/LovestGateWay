//! Read-only snapshots use a separate, hot-rotatable credential.
use crate::{auth, http, respond, ServerConfig};
use std::io::{self, Read};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use tokio::net::TcpStream;

fn read(path: &Path, limit: u64) -> Option<Vec<u8>> {
    if path.canonicalize().ok()? != path { return None; }
    let file = std::fs::OpenOptions::new().read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > limit { return None; }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= limit && !bytes.is_empty()).then_some(bytes)
}

pub(crate) async fn handle(
    stream: &mut TcpStream, req: &http::ReqHead, cfg: &ServerConfig, ka: bool,
) -> io::Result<()> {
    let no_store = [("Cache-Control", "no-store")];
    let token = read(&cfg.client_sub_token_file, 1024)
        .and_then(|raw| String::from_utf8(raw).ok());
    let Some(expected) = token.as_deref().map(str::trim).filter(|v| v.len() >= 16) else {
        return respond::send(stream, 404, "Not Found", &no_store, b"", ka).await;
    };
    let query = req.path.split_once('?').and_then(|(_, q)|
        q.split('&').find_map(|pair| pair.strip_prefix("token=")));
    if !auth::check_bearer(req.header("authorization"), expected)
        && !query.is_some_and(|q| auth::constant_time_eq(q.as_bytes(), expected.as_bytes())) {
        return respond::send(stream, 401, "Unauthorized", &no_store, b"", ka).await;
    }
    let status = read(&cfg.client_sub_dir.join("status.json"), 65536)
        .and_then(|v| serde_json::from_slice::<serde_json::Value>(&v).ok());
    let Some(status) = status.filter(|v| v["enabled"] == true) else {
        return respond::send(stream, 404, "Not Found", &no_store, b"", ka).await;
    };
    let Some(body) = read(&cfg.client_sub_dir.join("latest.yaml"), 8 * 1024 * 1024) else {
        return respond::send(stream, 404, "Not Found", &no_store, b"", ka).await;
    };
    let name = status["profile_name"].as_str().filter(|s| {
        !s.is_empty() && s.len() <= 110 && !s.contains("..")
            && s.as_bytes()[0].is_ascii_alphanumeric()
            && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
    }).unwrap_or("Bettbox.yaml");
    let suffix = if name.ends_with(".yaml") || name.ends_with(".yml") { "" } else { ".yaml" };
    let attachment = format!("attachment; filename=\"{name}{suffix}\"");
    let hours = status["update_interval_hours"].as_u64()
        .filter(|n| (1..=168).contains(n)).unwrap_or(12).to_string();
    let mut headers = vec![
        ("Content-Type", "text/yaml; charset=utf-8"),
        ("Content-Disposition", attachment.as_str()),
        ("profile-update-interval", hours.as_str()), no_store[0],
    ];
    if let Some(info) = status["userinfo_header"].as_str()
        .filter(|s| !s.is_empty() && s.len() <= 512 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"=; ".contains(&b))) {
        headers.push(("subscription-userinfo", info));
    }
    respond::send_representation(stream, 200, "OK", &headers, &body, req.method == "HEAD", ka).await
}
