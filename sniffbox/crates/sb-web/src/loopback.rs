//! Fixed loopback transport for the Debian administrator workers.
use crate::{http, respond};
use std::io;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

// Match manage_common.MANAGEMENT_BODY_BYTES, including escaped legacy JSON.
pub(crate) const MAX_BODY: usize = 2 * 1024 * 1024 + 64 * 1024;
const MAX_RESPONSE: usize = 2 * 1024 * 1024;

pub(crate) fn origin_allowed(req: &http::ReqHead) -> bool {
    if req.method != "POST" { return true; }
    let origins: Vec<_> = req.headers.iter().filter(|(name, _)| name.eq_ignore_ascii_case("origin")).collect();
    // Bearer-authenticated command-line clients do not send Origin. Browsers
    // that do send it must match the public authority before loopback rewrite.
    if origins.is_empty() { return true; }
    let hosts: Vec<_> = req.headers.iter().filter(|(name, _)| name.eq_ignore_ascii_case("host")).collect();
    if origins.len() != 1 || hosts.len() != 1 { return false; }
    let (Ok(origin), Ok(host)) = (std::str::from_utf8(&origins[0].1), std::str::from_utf8(&hosts[0].1)) else {
        return false;
    };
    origin.eq_ignore_ascii_case(&format!("http://{host}")) || origin.eq_ignore_ascii_case(&format!("https://{host}"))
}

async fn request(method: &str, target: &str, token: &str, body: &[u8], port: u16) -> io::Result<Vec<u8>> {
    let mut upstream = TcpStream::connect(("127.0.0.1", port)).await?;
    let head = format!(
        "{method} {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    upstream.write_all(head.as_bytes()).await?;
    upstream.write_all(body).await?;
    let mut raw = Vec::new();
    upstream.take((MAX_RESPONSE + 1) as u64).read_to_end(&mut raw).await?;
    if raw.len() > MAX_RESPONSE {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "admin response too large"));
    }
    Ok(raw)
}

pub(crate) struct Backend {
    pub(crate) port: u16,
    pub(crate) unavailable_body: &'static [u8],
}

impl Backend {
    pub(crate) async fn forward(
        self, stream: &mut TcpStream, method: &str, path: &str, token: &str, ka: bool, body: &[u8],
    ) -> io::Result<()> {
        let timeout = match path {
            "/api/upload" => 60,
            "/api/client-export" | "/api/client-export/build" => 65,
            _ => 12,
        };
        let result = tokio::time::timeout(Duration::from_secs(timeout), request(method, path, token, body, self.port)).await;
        if let Ok(Ok(raw)) = result {
            if let Some(end) = raw.windows(4).position(|v| v == b"\r\n\r\n").map(|v| v + 4) {
                if let Ok(head) = http::parse_response(&raw[..end]) {
                    let body = &raw[end..];
                    if matches!(head.framing(false), Ok(http::Framing::Length(n)) if n == body.len() as u64)
                        && serde_json::from_slice::<serde_json::Value>(body).is_ok()
                    {
                        return respond::send(stream, head.status, &head.reason,
                            &[("Content-Type", "application/json; charset=utf-8"), ("Cache-Control", "no-store")],
                            body, ka).await;
                    }
                }
            }
        }
        respond::send(stream, 503, "Service Unavailable",
            &[("Content-Type", "application/json"), ("Cache-Control", "no-store")],
            self.unavailable_body, ka).await
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use tokio::net::{TcpListener, TcpSocket};

    pub(crate) async fn connected_pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (server, client) = tokio::join!(listener.accept(), TcpStream::connect(listener.local_addr().unwrap()));
        (server.unwrap().0, client.unwrap())
    }

    pub(crate) fn unavailable_socket() -> TcpSocket {
        // Keep the port reserved without listening so the attempted connection is refused.
        let socket = TcpSocket::new_v4().unwrap();
        socket.bind(([127, 0, 0, 1], 0).into()).unwrap();
        socket
    }
}
