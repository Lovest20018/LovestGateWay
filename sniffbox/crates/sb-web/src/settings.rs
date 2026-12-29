//! Fixed authenticated routes for the independent Debian settings worker.
use crate::{http, loopback, respond};
use std::io;
use tokio::net::TcpStream;

pub(crate) const PORT: u16 = 8790;

fn target(method: &str, path: &str) -> Option<String> {
    let fixed = match (method, path) {
        ("GET", "/sniffbox/settings/client-export") => Some("/api/client-export"),
        ("POST", "/sniffbox/settings/client-export") => Some("/api/client-export"),
        ("POST", "/sniffbox/settings/client-export/build") => Some("/api/client-export/build"),
        ("POST", "/sniffbox/settings/client-export/rotate-token") => Some("/api/client-export/rotate-token"),
        ("POST", "/sniffbox/settings/client-export/preset") => Some("/api/client-export/preset"),
        ("GET", "/sniffbox/settings/config") => Some("/api/config"),
        ("GET", "/sniffbox/settings/status") => Some("/api/status"),
        ("GET", "/sniffbox/settings/policy") => Some("/api/policy"),
        ("GET", "/sniffbox/settings/diagnostics") => Some("/api/diagnostics"),
        ("GET", "/sniffbox/settings/backups") => Some("/api/backups"),
        ("GET", "/sniffbox/settings/gateway-update") => Some("/api/gateway-update"),
        ("POST", "/sniffbox/settings/gateway-update/check") => Some("/api/gateway-update/check"),
        ("POST", "/sniffbox/settings/gateway-update/update") => Some("/api/gateway-update/update"),
        ("POST", "/sniffbox/settings/preview") => Some("/api/preview"),
        ("POST", "/sniffbox/settings/policy/preview") => Some("/api/policy/preview"),
        ("POST", "/sniffbox/settings/apply") => Some("/api/apply"),
        ("POST", "/sniffbox/settings/recheck") => Some("/api/recheck"),
        ("POST", "/sniffbox/settings/backups/list") => Some("/api/backups/list"),
        ("POST", "/sniffbox/settings/restore/preview") => Some("/api/restore/preview"),
        ("POST", "/sniffbox/settings/recover/preview") => Some("/api/recover/preview"),
        _ => None,
    };
    if let Some(path) = fixed { return Some(path.to_string()); }
    if method == "GET" {
        let (prefix, identifier) = if let Some(id) = path.strip_prefix("/sniffbox/settings/gateway-update/jobs/") {
            ("/api/gateway-update/jobs/", id)
        } else { ("/api/jobs/", path.strip_prefix("/sniffbox/settings/jobs/")?) };
        if identifier.len() == 32 && identifier.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
            return Some(format!("{prefix}{identifier}"));
        }
    }
    None
}

pub(crate) async fn handle(
    stream: &mut TcpStream, req: &http::ReqHead, token: &str, ka: bool, body: &[u8], port: u16,
) -> io::Result<()> {
    if !loopback::origin_allowed(req) {
        return respond::send(stream, 403, "Forbidden",
            &[("Content-Type", "application/json"), ("Cache-Control", "no-store")],
            br#"{"error":"ORIGIN_REJECTED"}"#, ka).await;
    }
    let Some(path) = target(&req.method, &req.path) else {
        return respond::send(stream, 405, "Method Not Allowed", &[], b"", ka).await;
    };
    let backend = loopback::Backend { port, unavailable_body: br#"{"error":"Settings service is unavailable"}"# };
    backend.forward(stream, &req.method, &path, token, ka, body).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    #[tokio::test]
    async fn unavailable_settings_service_returns_settings_error() {
        let upstream = loopback::tests::unavailable_socket();
        let port = upstream.local_addr().unwrap().port();
        let (mut server, mut client) = loopback::tests::connected_pair().await;
        let request = http::parse_request(b"GET /sniffbox/settings/status HTTP/1.1\r\nHost: gateway.test\r\n\r\n").unwrap();
        let mut response = Vec::new();
        let (sent, received) = tokio::join!(
            async move { handle(&mut server, &request, "synthetic-token", false, b"", port).await },
            client.read_to_end(&mut response),
        );
        sent.unwrap();
        received.unwrap();
        let body_start = response.windows(4).position(|bytes| bytes == b"\r\n\r\n").unwrap() + 4;
        assert!(response.starts_with(b"HTTP/1.1 503 Service Unavailable\r\n"));
        assert_eq!(&response[body_start..], br#"{"error":"Settings service is unavailable"}"#);
    }

    #[tokio::test]
    async fn foreign_origin_is_rejected_before_forwarding() {
        let (mut server, mut client) = loopback::tests::connected_pair().await;
        let request = http::parse_request(b"POST /sniffbox/settings/recheck HTTP/1.1\r\nHost: gateway.test\r\nOrigin: https://foreign.invalid\r\n\r\n").unwrap();
        let task = tokio::spawn(async move { handle(&mut server, &request, "synthetic-token", false, b"{}", PORT).await.unwrap(); });
        let mut response = Vec::new();
        client.read_to_end(&mut response).await.unwrap();
        task.await.unwrap();
        assert!(response.starts_with(b"HTTP/1.1 403 "));
        assert!(response.ends_with(br#"{"error":"ORIGIN_REJECTED"}"#));
    }
    #[test]
    fn settings_routes_never_forward_arbitrary_paths_or_queries() {
        for (method, suffix) in [("GET", "gateway-update"), ("POST", "gateway-update/check"),
                                ("POST", "gateway-update/update"), ("GET", "gateway-update/jobs/0123456789abcdef0123456789abcdef")] {
            assert_eq!(target(method, &format!("/sniffbox/settings/{suffix}")).as_deref(), Some(format!("/api/{suffix}").as_str()));
            assert!(target(if method == "GET" { "POST" } else { "GET" }, &format!("/sniffbox/settings/{suffix}")).is_none());
            assert!(target(method, &format!("/sniffbox/settings/{suffix}?url=https://foreign.invalid")).is_none());
        }
        assert!(target("GET", "/sniffbox/settings/gateway-update/jobs/../../config").is_none());
        assert_eq!(target("POST", "/sniffbox/settings/apply").as_deref(), Some("/api/apply"));
        assert_eq!(target("GET", "/sniffbox/settings/status").as_deref(), Some("/api/status"));
        assert!(target("POST", "/sniffbox/settings/status").is_none());
        assert!(target("GET", "/sniffbox/settings/status?secret=true").is_none());
        assert_eq!(target("GET", "/sniffbox/settings/jobs/0123456789abcdef0123456789abcdef").as_deref(),
                   Some("/api/jobs/0123456789abcdef0123456789abcdef"));
        for path in ["/sniffbox/settings/config?url=http://example.com", "/sniffbox/settings/jobs/../config",
                     "/sniffbox/settings/jobs/0123456789abcdef0123456789abcdef?x=1", "/sniffbox/settings/recover"] {
            assert!(target("GET", path).is_none());
        }
        assert!(target("GET", "/sniffbox/settings/apply").is_none());
        assert!(target("POST", "/sniffbox/settings/config").is_none());
        assert_eq!(target("POST", "/sniffbox/settings/recheck").as_deref(), Some("/api/recheck"));
        assert!(target("GET", "/sniffbox/settings/recheck").is_none());
        assert!(target("POST", "/sniffbox/settings/recheck?x=1").is_none());
        for suffix in ["diagnostics", "backups"] {
            assert_eq!(target("GET", &format!("/sniffbox/settings/{suffix}")).as_deref(),
                       Some(format!("/api/{suffix}").as_str()));
            assert!(target("POST", &format!("/sniffbox/settings/{suffix}")).is_none());
            assert!(target("GET", &format!("/sniffbox/settings/{suffix}?path=/etc/shadow")).is_none());
        }
        for method in ["GET", "POST"] {
            assert_eq!(target(method, "/sniffbox/settings/client-export").as_deref(), Some("/api/client-export"));
        }
        for suffix in ["client-export/build", "client-export/rotate-token", "client-export/preset", "backups/list", "restore/preview", "recover/preview"] {
            assert_eq!(target("POST", &format!("/sniffbox/settings/{suffix}")).as_deref(),
                       Some(format!("/api/{suffix}").as_str()));
            assert!(target("GET", &format!("/sniffbox/settings/{suffix}")).is_none());
            assert!(target("POST", &format!("/sniffbox/settings/{suffix}?path=../../secret")).is_none());
        }
        assert!(target("POST", "/sniffbox/settings/restore").is_none());
        assert!(target("GET", "/sniffbox/settings/backups/download").is_none());
    }
}
