pub mod client;
pub mod config;
pub mod gatekeeper;
pub mod guard;
pub mod protocol;
pub mod server;

pub use client::XopcLinkClient;
pub use config::{LinkEndpointConfig, generate_secret_key, load_or_create_secret_key};
pub use gatekeeper::{PeerAccessRole, PeerGatekeeper};
pub use guard::LocalGuardToken;
pub use protocol::{ALPN_CONTROL, ALPN_HTTP1, LOCAL_GUARD_HEADER, PeerPathKind, PeerPathSnapshot};
pub use server::XopcLinkServer;

#[cfg(test)]
mod integration_tests {
    use std::time::Duration;

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{TcpListener, TcpStream},
    };

    use super::*;

    async fn spawn_mock_gateway() -> std::net::SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first = req.lines().next().unwrap_or("");
                    let body = if first.starts_with("GET /api/health") {
                        r#"{"status":"ok","ready":true}"#
                    } else if first.starts_with("POST /api/device-pairing/requests") {
                        r#"{"ok":true,"pairing":"accepted"}"#
                    } else {
                        r#"{"ok":true,"route":"private"}"#
                    };
                    // Ensure local guard header was stripped before reaching Gateway
                    assert!(
                        !req.to_lowercase().contains(LOCAL_GUARD_HEADER),
                        "local guard header leaked to Gateway!"
                    );
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        });
        addr
    }

    async fn send_local_http(addr: std::net::SocketAddr, raw_req: &str) -> String {
        let mut stream = TcpStream::connect(addr).await.unwrap();
        stream.write_all(raw_req.as_bytes()).await.unwrap();
        let mut resp = String::new();
        stream.read_to_string(&mut resp).await.unwrap();
        resp
    }

    #[tokio::test]
    async fn end_to_end_allowlist_pairing_guard_and_revoke() {
        let gw_addr = spawn_mock_gateway().await;
        let server = XopcLinkServer::start(
            LinkEndpointConfig::random_local_only(vec![ALPN_HTTP1.to_vec()]),
            gw_addr,
        )
        .await
        .unwrap();

        let client = XopcLinkClient::start(LinkEndpointConfig::random_local_only(vec![]))
            .await
            .unwrap();

        // 1. Open pairing window: unapproved client can reach /api/health & /api/device-pairing/*,
        //    but private routes are blocked at Rust gatekeeper.
        server.open_pairing_window(Duration::from_secs(60));
        let proxy_addr = client
            .ensure_peer_proxy(server.endpoint_addr())
            .await
            .unwrap();

        // 2. Request without X-Xopc-Link-Guard is rejected locally (403)
        let unguarded = send_local_http(
            proxy_addr,
            "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await;
        assert!(unguarded.starts_with("HTTP/1.1 403"), "got: {unguarded}");

        // 3. Guarded pairing request succeeds
        let guard = client.local_guard_token();
        let health = send_local_http(
            proxy_addr,
            &format!(
                "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(health.contains(r#""ready":true"#), "got: {health}");

        // 4. Private route is blocked while still PairingOnly
        let blocked = send_local_http(
            proxy_addr,
            &format!(
                "GET /api/sessions HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(blocked.starts_with("HTTP/1.1 403"), "got: {blocked}");

        // 5. Approve peer -> immediate upgrade to FullDevice without reconnecting
        server.allow_peer(client.endpoint_id());
        let allowed = send_local_http(
            proxy_addr,
            &format!(
                "GET /api/sessions HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(allowed.contains(r#""route":"private""#), "got: {allowed}");

        // 6. Inspect path snapshot (local host should establish a direct path, not relay)
        let snap = client
            .peer_path_snapshot(&server.endpoint_id())
            .await
            .expect("path snapshot");
        assert!(
            matches!(
                snap.selected_kind,
                PeerPathKind::DirectLan | PeerPathKind::DirectIpv6 | PeerPathKind::DirectIpv4
            ),
            "expected direct local path, got {:?}",
            snap.selected_kind
        );

        // 7. Revoke peer -> active QUIC connection terminated immediately
        server.close_pairing_window();
        let closed_count = server.revoke_peer(&client.endpoint_id());
        assert_eq!(closed_count, 1);

        let after_revoke = send_local_http(
            proxy_addr,
            &format!(
                "GET /api/sessions HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(
            after_revoke.starts_with("HTTP/1.1 502") || after_revoke.is_empty(),
            "revoked peer should fail, got: {after_revoke}"
        );

        client.close().await;
        server.shutdown().await.unwrap();
    }
}
