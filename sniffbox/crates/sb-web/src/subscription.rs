//! Fixed loopback bridge for the Debian administrator UI, after native bearer/ACL checks.
use crate::{http, loopback, respond};
use std::io;
use tokio::net::TcpStream;

pub(crate) const PORT: u16 = 8789;

fn target(method: &str, path: &str) -> Option<&'static str> {
    match (method, path) {
        ("POST", "/sniffbox/subscription/upload") => Some("/api/upload"),
        ("GET", "/sniffbox/subscription/static") => Some("/api/static"),
        ("POST", "/sniffbox/subscription/static") => Some("/api/static"),
        ("GET", "/sniffbox/subscription/status") => Some("/api/status"),
        ("GET", "/sniffbox/subscription/providers") => Some("/api/providers"),
        ("GET", "/sniffbox/subscription/config") => Some("/api/config"),
        ("POST", "/sniffbox/subscription/apply") => Some("/api/subscription"),
        ("GET", "/sniffbox/subscription/maintenance") => Some("/api/maintenance"),
        ("POST", "/sniffbox/subscription/core/check") => Some("/api/core/check"),
        ("POST", "/sniffbox/subscription/core/update") => Some("/api/core/update"),
        ("POST", "/sniffbox/subscription/core/rollback") => Some("/api/core/rollback"),
        ("POST", "/sniffbox/subscription/policy/reset") => Some("/api/policy/reset"),
        _ => None,
    }
}

pub(crate) async fn handle(
    stream: &mut TcpStream,
    req: &http::ReqHead,
    token: &str,
    ka: bool,
    body: &[u8],
    port: u16,
) -> io::Result<()> {
    if !loopback::origin_allowed(req) {
        return respond::send(stream, 403, "Forbidden",
            &[("Content-Type", "application/json"), ("Cache-Control", "no-store")],
            br#"{"error":"ORIGIN_REJECTED"}"#, ka).await;
    }
    let Some(path) = target(&req.method, &req.path) else {
        return respond::send(stream, 405, "Method Not Allowed", &[], b"", ka).await;
    };
    let backend = loopback::Backend { port, unavailable_body: br#"{"error":"Subscription service is unavailable"}"# };
    backend.forward(stream, &req.method, path, token, ka, body).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::loopback::origin_allowed;
    use tokio::io::AsyncReadExt;

    #[tokio::test]
    async fn unavailable_subscription_service_returns_subscription_error() {
        let upstream = loopback::tests::unavailable_socket();
        let port = upstream.local_addr().unwrap().port();
        let (mut server, mut client) = loopback::tests::connected_pair().await;
        let request = http::parse_request(b"GET /sniffbox/subscription/status HTTP/1.1\r\nHost: gateway.test\r\n\r\n").unwrap();
        let mut response = Vec::new();
        let (sent, received) = tokio::join!(
            async move { handle(&mut server, &request, "synthetic-token", false, b"", port).await },
            client.read_to_end(&mut response),
        );
        sent.unwrap();
        received.unwrap();
        let body_start = response.windows(4).position(|bytes| bytes == b"\r\n\r\n").unwrap() + 4;
        assert!(response.starts_with(b"HTTP/1.1 503 Service Unavailable\r\n"));
        assert_eq!(&response[body_start..], br#"{"error":"Subscription service is unavailable"}"#);
    }

    #[test]
    fn browser_post_origin_is_checked_before_loopback_rewrite() {
        let request = |headers: &str| http::parse_request(format!(
            "POST /sniffbox/subscription/apply HTTP/1.1\r\n{headers}\r\n").as_bytes()).unwrap();
        assert!(origin_allowed(&request("Host: gateway.test:8080\r\n")));
        for origin in ["http://gateway.test:8080", "https://GATEWAY.test:8080"] {
            assert!(origin_allowed(&request(&format!("Host: gateway.test:8080\r\nOrigin: {origin}\r\n"))));
        }
        assert!(origin_allowed(&request("Host: [::1]:8080\r\nOrigin: http://[::1]:8080\r\n")));
        for origin in ["https://foreign.invalid", "null", "http://gateway.test:8081", "http://gateway.test:8080/"] {
            assert!(!origin_allowed(&request(&format!("Host: gateway.test:8080\r\nOrigin: {origin}\r\n"))));
        }
        assert!(!origin_allowed(&request("Host: gateway.test\r\nOrigin: http://gateway.test\r\nOrigin: http://gateway.test\r\n")));
        assert!(!origin_allowed(&request("Host: gateway.test\r\nHost: foreign.invalid\r\nOrigin: http://gateway.test\r\n")));
        assert!(!origin_allowed(&request("Origin: http://gateway.test\r\n")));
    }

    #[test]
    fn only_fixed_admin_operations_are_forwarded() {
        assert_eq!(target("GET", "/sniffbox/subscription/static"), Some("/api/static"));
        assert_eq!(target("POST", "/sniffbox/subscription/static"), Some("/api/static"));
        assert_eq!(target("POST", "/sniffbox/subscription/upload"), Some("/api/upload"));
        assert!(target("GET", "/sniffbox/subscription/upload").is_none());
        assert_eq!(target("GET", "/sniffbox/subscription/status"), Some("/api/status"));
        assert_eq!(target("GET", "/sniffbox/subscription/providers"), Some("/api/providers"));
        assert!(target("POST", "/sniffbox/subscription/providers").is_none());
        assert!(target("GET", "/sniffbox/subscription/providers?config=true").is_none());
        assert_eq!(target("GET", "/sniffbox/subscription/config"), Some("/api/config"));
        assert_eq!(target("POST", "/sniffbox/subscription/apply"), Some("/api/subscription"));
        assert!(target("GET", "/sniffbox/subscription/apply").is_none());
        assert!(target("POST", "/sniffbox/subscription/status").is_none());
        assert!(target("GET", "/sniffbox/subscription/status?url=http://example.com").is_none());
        assert!(target("POST", "/api/login").is_none());
    }
}
