pub mod client;
pub mod config;
pub mod gatekeeper;
pub mod guard;
mod pairing;
pub mod protocol;
pub mod server;
pub mod voice_media;

pub use client::XopcLinkClient;
pub use config::{
    LinkEndpointConfig, QUIC_KEEP_ALIVE_INTERVAL, QUIC_MAX_IDLE_TIMEOUT,
    build_quic_transport_config, generate_secret_key, load_or_create_secret_key,
};
pub use gatekeeper::{PeerAccessRole, PeerGatekeeper};
pub use guard::{LocalGuardToken, verify_and_strip_local_guard};
pub use protocol::{
    ALPN_HTTP1, ALPN_VOICE_MEDIA_V4, LOCAL_GUARD_HEADER, PEER_ID_HEADER, PeerPathKind,
    PeerPathSnapshot,
};
pub use server::XopcLinkServer;
pub use voice_media::{VoiceClientMediaChannel, VoiceMediaRegistry, VoiceSessionRegistration};

#[cfg(test)]
mod integration_tests {
    use std::{
        convert::Infallible,
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
        time::Duration,
    };

    use http_body_util::{BodyExt, Full};
    use hyper::{
        Request, Response, StatusCode,
        body::{Bytes, Incoming},
        header::{self, HeaderValue},
        service::service_fn,
    };
    use hyper_util::rt::TokioIo;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{TcpListener, TcpStream},
    };

    use super::*;

    async fn spawn_mock_gateway(
        private_requests: Arc<AtomicUsize>,
        expected_peer_id: Option<String>,
    ) -> std::net::SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((sock, _)) = listener.accept().await else {
                    break;
                };
                let private_requests = Arc::clone(&private_requests);
                let expected_peer_id = expected_peer_id.clone();
                tokio::spawn(async move {
                    let service = service_fn(move |mut request: Request<Incoming>| {
                        let private_requests = Arc::clone(&private_requests);
                        let expected_peer_id = expected_peer_id.clone();
                        async move {
                            assert!(
                                !request.headers().contains_key(LOCAL_GUARD_HEADER),
                                "LOCAL_GUARD_HEADER leaked to upstream gateway!"
                            );
                            if let Some(expected_peer) = &expected_peer_id {
                                let actual = request
                                    .headers()
                                    .get(PEER_ID_HEADER)
                                    .and_then(|v| v.to_str().ok());
                                assert_eq!(
                                    actual,
                                    Some(expected_peer.as_str()),
                                    "PEER_ID_HEADER mismatch"
                                );
                            }

                            if request.uri().path() == "/ws"
                                && request.headers().contains_key(header::UPGRADE)
                            {
                                let on_upgrade = hyper::upgrade::on(&mut request);
                                tokio::spawn(async move {
                                    if let Ok(upgraded) = on_upgrade.await {
                                        let mut io = TokioIo::new(upgraded);
                                        let mut buf = [0u8; 64];
                                        if let Ok(n) = io.read(&mut buf).await
                                            && n > 0
                                        {
                                            let mut reply = b"echo:".to_vec();
                                            reply.extend_from_slice(&buf[..n]);
                                            let _ = io.write_all(&reply).await;
                                            let _ = io.shutdown().await;
                                        }
                                    }
                                });
                                let mut resp = Response::new(Full::new(Bytes::new()));
                                *resp.status_mut() = StatusCode::SWITCHING_PROTOCOLS;
                                resp.headers_mut().insert(
                                    header::CONNECTION,
                                    HeaderValue::from_static("Upgrade"),
                                );
                                resp.headers_mut()
                                    .insert(header::UPGRADE, HeaderValue::from_static("websocket"));
                                return Ok::<_, Infallible>(resp);
                            }

                            let body = match request.uri().path() {
                                "/api/health" => {
                                    Bytes::from_static(br#"{"status":"ok","ready":true}"#)
                                }
                                "/api/device-pairing/requests" => {
                                    request.into_body().collect().await.unwrap().to_bytes()
                                }
                                _ => {
                                    private_requests.fetch_add(1, Ordering::Relaxed);
                                    Bytes::from_static(br#"{"ok":true,"route":"private"}"#)
                                }
                            };
                            Ok::<_, Infallible>(Response::new(Full::new(body)))
                        }
                    });
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(TokioIo::new(sock), service)
                        .with_upgrades()
                        .await;
                });
            }
        });
        addr
    }

    async fn send_local_http(addr: std::net::SocketAddr, raw_req: &str) -> String {
        let mut stream = TcpStream::connect(addr).await.unwrap();
        let head = raw_req.strip_suffix("\r\n\r\n").unwrap();
        stream
            .write_all(format!("{head}\r\nConnection: close\r\n\r\n").as_bytes())
            .await
            .unwrap();
        let mut resp = String::new();
        stream.read_to_string(&mut resp).await.unwrap();
        resp
    }

    #[tokio::test]
    async fn end_to_end_allowlist_pairing_guard_and_revoke() {
        let private_requests = Arc::new(AtomicUsize::new(0));
        let gw_addr = spawn_mock_gateway(Arc::clone(&private_requests), None).await;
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

        let stream = TcpStream::connect(proxy_addr).await.unwrap();
        let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
            .await
            .unwrap();
        tokio::spawn(conn);
        for (method, path, body, status) in [
            ("GET", "/api/health", "", StatusCode::OK),
            ("POST", "/api/device-pairing/requests", "{}", StatusCode::OK),
            ("GET", "/api/sessions", "", StatusCode::FORBIDDEN),
            (
                "POST",
                "/api/device-pairing/setups",
                "{}",
                StatusCode::FORBIDDEN,
            ),
        ] {
            let request = Request::builder()
                .method(method)
                .uri(path)
                .header("host", "127.0.0.1")
                .header(LOCAL_GUARD_HEADER, guard)
                .body(Full::new(Bytes::from_static(body.as_bytes())))
                .unwrap();
            let response = sender.send_request(request).await.unwrap();
            assert_eq!(response.status(), status, "{method} {path}");
            let response_body = response.into_body().collect().await.unwrap().to_bytes();
            if path == "/api/device-pairing/requests" {
                assert_eq!(response_body, body);
            }
        }
        assert_eq!(private_requests.load(Ordering::Relaxed), 0);
        drop(sender);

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

    #[tokio::test]
    async fn full_device_keep_alive_strips_guard_rejects_duplicates_and_injects_peer_id() {
        let private_requests = Arc::new(AtomicUsize::new(0));
        let client = XopcLinkClient::start(LinkEndpointConfig::random_local_only(vec![]))
            .await
            .unwrap();
        let expected_peer = client.endpoint_id().to_string();

        let gw_addr =
            spawn_mock_gateway(Arc::clone(&private_requests), Some(expected_peer.clone())).await;
        let server = XopcLinkServer::start_with_allowed_peers(
            LinkEndpointConfig::random_local_only(vec![ALPN_HTTP1.to_vec()]),
            gw_addr,
            [client.endpoint_id()],
        )
        .await
        .unwrap();

        let proxy_addr = client
            .ensure_peer_proxy(server.endpoint_addr())
            .await
            .unwrap();
        let guard = client.local_guard_token();

        // Send multiple keep-alive requests over a SINGLE local TCP connection in FullDevice mode.
        let stream = TcpStream::connect(proxy_addr).await.unwrap();
        let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
            .await
            .unwrap();
        tokio::spawn(conn);

        for i in 0..3 {
            let req = Request::builder()
                .method("GET")
                .uri(format!("/api/sessions?n={i}"))
                .header("host", "127.0.0.1")
                .header(LOCAL_GUARD_HEADER, guard)
                // Attempt to spoof X-Xopc-Link-Peer-Id; server must strip and replace it.
                .header(PEER_ID_HEADER, "spoofed-peer-id")
                .body(Full::new(Bytes::new()))
                .unwrap();
            let resp = sender.send_request(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "keep-alive request #{i}");
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            assert!(body.windows(7).any(|w| w == b"private"));
        }
        assert_eq!(private_requests.load(Ordering::Relaxed), 3);

        // Request #4 on the SAME keep-alive connection WITHOUT guard header must be rejected (403).
        let unguarded_req = Request::builder()
            .method("GET")
            .uri("/api/sessions?n=4")
            .header("host", "127.0.0.1")
            .body(Full::new(Bytes::new()))
            .unwrap();
        let resp = sender.send_request(unguarded_req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            private_requests.load(Ordering::Relaxed),
            3,
            "unguarded keep-alive request must not reach gateway"
        );
        drop(sender);

        // Duplicate X-Xopc-Link-Guard headers must be rejected locally (403).
        let dup = send_local_http(
            proxy_addr,
            &format!(
                "GET /api/sessions HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(dup.starts_with("HTTP/1.1 403"), "duplicate guard must be 403, got: {dup}");
        assert_eq!(private_requests.load(Ordering::Relaxed), 3);

        client.close().await;
        server.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn full_device_websocket_upgrade_forwards_bidirectionally() {
        let private_requests = Arc::new(AtomicUsize::new(0));
        let client = XopcLinkClient::start(LinkEndpointConfig::random_local_only(vec![]))
            .await
            .unwrap();
        let gw_addr = spawn_mock_gateway(
            Arc::clone(&private_requests),
            Some(client.endpoint_id().to_string()),
        )
        .await;
        let server = XopcLinkServer::start_with_allowed_peers(
            LinkEndpointConfig::random_local_only(vec![ALPN_HTTP1.to_vec()]),
            gw_addr,
            [client.endpoint_id()],
        )
        .await
        .unwrap();

        let proxy_addr = client
            .ensure_peer_proxy(server.endpoint_addr())
            .await
            .unwrap();
        let guard = client.local_guard_token();

        let stream = TcpStream::connect(proxy_addr).await.unwrap();
        let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
            .await
            .unwrap();
        tokio::spawn(async move {
            let _ = conn.with_upgrades().await;
        });

        let req = Request::builder()
            .method("GET")
            .uri("/ws")
            .header("host", "127.0.0.1")
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header(LOCAL_GUARD_HEADER, guard)
            .body(Full::new(Bytes::new()))
            .unwrap();
        let mut resp = sender.send_request(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::SWITCHING_PROTOCOLS);

        let upgraded = hyper::upgrade::on(&mut resp).await.unwrap();
        let mut ws_io = TokioIo::new(upgraded);
        client.network_change().await;
        let health = tokio::time::timeout(
            Duration::from_secs(3),
            send_local_http(proxy_addr, &format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n")),
        )
        .await
        .unwrap();
        assert!(health.starts_with("HTTP/1.1 200"));
        client.network_change().await;
        ws_io.write_all(b"hello-over-ws").await.unwrap();
        let mut reply = Vec::new();
        ws_io.read_to_end(&mut reply).await.unwrap();
        assert_eq!(reply, b"echo:hello-over-ws");

        client.close().await;
        server.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn replace_allowed_peers_revokes_active_peer_even_when_pairing_window_is_open() {
        let private_requests = Arc::new(AtomicUsize::new(0));
        let gw_addr = spawn_mock_gateway(Arc::clone(&private_requests), None).await;
        let client = XopcLinkClient::start(LinkEndpointConfig::random_local_only(vec![]))
            .await
            .unwrap();
        let server = XopcLinkServer::start_with_allowed_peers(
            LinkEndpointConfig::random_local_only(vec![ALPN_HTTP1.to_vec()]),
            gw_addr,
            [client.endpoint_id()],
        )
        .await
        .unwrap();

        let proxy_addr = client
            .ensure_peer_proxy(server.endpoint_addr())
            .await
            .unwrap();
        let guard = client.local_guard_token();

        // Peer starts as FullDevice and accesses private route.
        let ok = send_local_http(
            proxy_addr,
            &format!(
                "GET /api/sessions HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(ok.contains(r#""route":"private""#), "got: {ok}");

        // Open pairing window, then replace_allowed_peers removing client.
        server.open_pairing_window(Duration::from_secs(60));
        server.gatekeeper().replace_allowed_peers(std::iter::empty());

        // Active QUIC connection for the removed peer must be terminated immediately.
        assert!(
            server.active_peers().is_empty(),
            "revoked peer connection must be removed even while pairing window is open"
        );

        // First request sees either connection termination (502) or PairingOnly rejection (403),
        // and MUST NOT reach the private route.
        let after = send_local_http(
            proxy_addr,
            &format!(
                "GET /api/sessions HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(
            after.starts_with("HTTP/1.1 403") || after.starts_with("HTTP/1.1 502"),
            "revoked peer must not retain FullDevice access, got: {after}"
        );
        // After reconnecting while pairing window is open, private routes must be 403.
        let after_reconnect = send_local_http(
            proxy_addr,
            &format!(
                "GET /api/sessions HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(
            after_reconnect.starts_with("HTTP/1.1 403"),
            "reconnected revoked peer must be PairingOnly (403 on private route), got: {after_reconnect}"
        );
        assert_eq!(private_requests.load(Ordering::Relaxed), 1);

        client.close().await;
        server.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn pairing_window_expiry_closes_unapproved_peer_connections() {
        let private_requests = Arc::new(AtomicUsize::new(0));
        let gw_addr = spawn_mock_gateway(Arc::clone(&private_requests), None).await;
        let server = XopcLinkServer::start(
            LinkEndpointConfig::random_local_only(vec![ALPN_HTTP1.to_vec()]),
            gw_addr,
        )
        .await
        .unwrap();
        let client = XopcLinkClient::start(LinkEndpointConfig::random_local_only(vec![]))
            .await
            .unwrap();

        server.open_pairing_window(Duration::from_millis(150));
        let proxy_addr = client
            .ensure_peer_proxy(server.endpoint_addr())
            .await
            .unwrap();
        let guard = client.local_guard_token();

        let health = send_local_http(
            proxy_addr,
            &format!(
                "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(health.contains(r#""ready":true"#), "got: {health}");
        assert_eq!(server.active_peers().len(), 1);

        tokio::time::sleep(Duration::from_millis(260)).await;
        assert!(
            server.active_peers().is_empty(),
            "expired pairing window must close unapproved connections"
        );

        let after_expiry = send_local_http(
            proxy_addr,
            &format!(
                "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(
            after_expiry.starts_with("HTTP/1.1 502")
                || after_expiry.starts_with("HTTP/1.1 403")
                || after_expiry.is_empty(),
            "expired pairing peer should fail, got: {after_expiry}"
        );

        client.close().await;
        server.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn pairing_stream_returns_connection_close_after_upgrade_to_full_device() {
        let private_requests = Arc::new(AtomicUsize::new(0));
        let gw_addr = spawn_mock_gateway(Arc::clone(&private_requests), None).await;
        let server = XopcLinkServer::start(
            LinkEndpointConfig::random_local_only(vec![ALPN_HTTP1.to_vec()]),
            gw_addr,
        )
        .await
        .unwrap();

        let raw_client = config::build_iroh_endpoint(&LinkEndpointConfig::random_local_only(vec![]))
            .await
            .unwrap();
        let client_id = raw_client.id();

        server.open_pairing_window(Duration::from_secs(60));
        let quic_conn = raw_client
            .connect(server.endpoint_addr(), ALPN_HTTP1)
            .await
            .unwrap();
        let (send, recv) = quic_conn.open_bi().await.unwrap();
        let (mut sender, http_conn) =
            hyper::client::conn::http1::handshake(TokioIo::new(tokio::io::join(recv, send)))
                .await
                .unwrap();
        tokio::spawn(http_conn);

        let req1 = Request::builder()
            .method("GET")
            .uri("/api/health")
            .header("host", "127.0.0.1")
            .body(Full::new(Bytes::new()))
            .unwrap();
        let resp1 = sender.send_request(req1).await.unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let _ = resp1.into_body().collect().await.unwrap();

        // Upgrade peer to FullDevice while this PairingOnly BiStream is still open.
        server.allow_peer(client_id);

        // Sending a private route on the stale PairingOnly stream must return 403 + Connection: close.
        let req2 = Request::builder()
            .method("GET")
            .uri("/api/sessions")
            .header("host", "127.0.0.1")
            .body(Full::new(Bytes::new()))
            .unwrap();
        let resp2 = sender.send_request(req2).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            resp2
                .headers()
                .get(header::CONNECTION)
                .and_then(|v| v.to_str().ok()),
            Some("close"),
            "upgraded PairingOnly stream must send Connection: close on 403"
        );

        raw_client.close().await;
        server.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn idempotent_reads_replay_after_reset_without_resending_a_mutation_or_upgrade() {
        use iroh::{
            endpoint::{Connection, VarInt},
            protocol::{AcceptError, ProtocolHandler, Router},
        };
        use std::sync::atomic::AtomicBool;

        #[derive(Debug, Clone)]
        struct ResettingPeerHandler {
            drop_next_stream: Arc<AtomicBool>,
            get_attempts: Arc<AtomicUsize>,
            head_attempts: Arc<AtomicUsize>,
            post_attempts: Arc<AtomicUsize>,
            get_with_body_attempts: Arc<AtomicUsize>,
            upgrade_attempts: Arc<AtomicUsize>,
        }

        impl ProtocolHandler for ResettingPeerHandler {
            async fn accept(&self, connection: Connection) -> Result<(), AcceptError> {
                while let Ok((mut send, mut recv)) = connection.accept_bi().await {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 1024];
                    while let Ok(Some(n)) = recv.read(&mut tmp).await {
                        buf.extend_from_slice(&tmp[..n]);
                        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                            break;
                        }
                    }

                    let head = String::from_utf8_lossy(&buf);
                    let request_line = head.lines().next().unwrap_or("");
                    if request_line.starts_with("GET /retry-get ") {
                        self.get_attempts.fetch_add(1, Ordering::SeqCst);
                    } else if request_line.starts_with("HEAD /retry-head ") {
                        self.head_attempts.fetch_add(1, Ordering::SeqCst);
                    } else if request_line.starts_with("POST /no-replay ") {
                        self.post_attempts.fetch_add(1, Ordering::SeqCst);
                    } else if request_line.starts_with("GET /get-with-body ") {
                        self.get_with_body_attempts.fetch_add(1, Ordering::SeqCst);
                    } else if request_line.starts_with("GET /ws ") {
                        self.upgrade_attempts.fetch_add(1, Ordering::SeqCst);
                    }

                    if self.drop_next_stream.swap(false, Ordering::SeqCst) {
                        // Simulate a stale connection reset BEFORE any response headers are sent.
                        connection.close(VarInt::from_u32(1), b"simulated stale reset");
                        break;
                    }

                    let response = if request_line.starts_with("HEAD ") {
                        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n"
                            .as_slice()
                    } else {
                        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK"
                            .as_slice()
                    };
                    let _ = send.write_all(response).await;
                    let _ = send.finish();
                }
                Ok(())
            }
        }

        let handler = ResettingPeerHandler {
            drop_next_stream: Arc::new(AtomicBool::new(false)),
            get_attempts: Arc::new(AtomicUsize::new(0)),
            head_attempts: Arc::new(AtomicUsize::new(0)),
            post_attempts: Arc::new(AtomicUsize::new(0)),
            get_with_body_attempts: Arc::new(AtomicUsize::new(0)),
            upgrade_attempts: Arc::new(AtomicUsize::new(0)),
        };

        let server_ep = config::build_iroh_endpoint(&LinkEndpointConfig::random_local_only(vec![
            ALPN_HTTP1.to_vec(),
        ]))
        .await
        .unwrap();
        let server_addr = server_ep.addr();
        let router = Router::builder(server_ep)
            .accept(ALPN_HTTP1, handler.clone())
            .spawn();

        let client = XopcLinkClient::start(LinkEndpointConfig::random_local_only(vec![]))
            .await
            .unwrap();
        let proxy_addr = client.ensure_peer_proxy(server_addr).await.unwrap();
        let guard = client.local_guard_token();

        // Warm up the cached QUIC connection.
        let warmup = send_local_http(
            proxy_addr,
            &format!(
                "GET /warmup HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(warmup.starts_with("HTTP/1.1 200"), "warmup failed: {warmup}");

        // 1. Empty GET hitting a stale reset on cached connection replays once transparently.
        handler.drop_next_stream.store(true, Ordering::SeqCst);
        let get_resp = send_local_http(
            proxy_addr,
            &format!(
                "GET /retry-get HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(
            get_resp.starts_with("HTTP/1.1 200") && get_resp.ends_with("OK"),
            "empty GET should transparently replay after reset, got: {get_resp}"
        );
        assert_eq!(handler.get_attempts.load(Ordering::SeqCst), 2);

        // 2. Empty HEAD hitting a stale reset on cached connection also replays once transparently.
        handler.drop_next_stream.store(true, Ordering::SeqCst);
        let head_resp = send_local_http(
            proxy_addr,
            &format!(
                "HEAD /retry-head HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(
            head_resp.starts_with("HTTP/1.1 200"),
            "empty HEAD should transparently replay after reset, got: {head_resp}"
        );
        assert_eq!(handler.head_attempts.load(Ordering::SeqCst), 2);

        // 3. POST hitting a stale reset MUST NOT be replayed.
        handler.drop_next_stream.store(true, Ordering::SeqCst);
        let mut post_stream = TcpStream::connect(proxy_addr).await.unwrap();
        post_stream
            .write_all(
                format!(
                    "POST /no-replay HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        let mut post_resp = String::new();
        post_stream.read_to_string(&mut post_resp).await.unwrap();
        assert!(
            post_resp.starts_with("HTTP/1.1 502"),
            "POST must not be replayed after reset, got: {post_resp}"
        );
        assert_eq!(handler.post_attempts.load(Ordering::SeqCst), 1);

        // Re-warm cached connection before testing GET with non-empty body.
        let warmup2 = send_local_http(
            proxy_addr,
            &format!(
                "GET /warmup2 HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(warmup2.starts_with("HTTP/1.1 200"), "warmup2 failed: {warmup2}");

        // 4. GET with a non-empty body MUST NOT be replayed.
        handler.drop_next_stream.store(true, Ordering::SeqCst);
        let mut get_body_stream = TcpStream::connect(proxy_addr).await.unwrap();
        get_body_stream
            .write_all(
                format!(
                    "GET /get-with-body HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\nContent-Length: 4\r\nConnection: close\r\n\r\ndata"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        let mut get_body_resp = String::new();
        get_body_stream
            .read_to_string(&mut get_body_resp)
            .await
            .unwrap();
        assert!(
            get_body_resp.starts_with("HTTP/1.1 502"),
            "GET with non-empty body must not be replayed, got: {get_body_resp}"
        );
        assert_eq!(handler.get_with_body_attempts.load(Ordering::SeqCst), 1);

        let warmup = send_local_http(
            proxy_addr,
            &format!(
                "GET /warmup HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n"
            ),
        )
        .await;
        assert!(warmup.starts_with("HTTP/1.1 200"));
        handler.drop_next_stream.store(true, Ordering::SeqCst);
        let mut upgrade = TcpStream::connect(proxy_addr).await.unwrap();
        upgrade.write_all(format!("GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nX-Xopc-Link-Guard: {guard}\r\n\r\n").as_bytes()).await.unwrap();
        let mut response = String::new();
        upgrade.read_to_string(&mut response).await.unwrap();
        assert!(response.starts_with("HTTP/1.1 502"));
        assert_eq!(handler.upgrade_attempts.load(Ordering::SeqCst), 1);

        client.close().await;
        router.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn stalled_peer_after_network_change_redials_once_for_concurrent_requests() {
        assert_stalled_peer_recovery(true).await;
    }

    #[tokio::test]
    async fn silent_peer_without_network_notification_recovers_concurrent_health_checks() {
        assert_stalled_peer_recovery(false).await;
    }

    async fn assert_stalled_peer_recovery(notify_network_change: bool) {
        use iroh::{
            endpoint::Connection,
            protocol::{AcceptError, ProtocolHandler, Router},
        };

        #[derive(Debug, Clone, Default)]
        struct PausedFirstConnection(Arc<AtomicUsize>);

        impl ProtocolHandler for PausedFirstConnection {
            async fn accept(&self, conn: Connection) -> Result<(), AcceptError> {
                if self.0.fetch_add(1, Ordering::SeqCst) == 0 {
                    // Keep the first transport open without delivering HTTP responses.
                    conn.closed().await;
                } else {
                    while let Ok((send, recv)) = conn.accept_bi().await {
                        let service = service_fn(|_: Request<Incoming>| async {
                            Ok::<_, Infallible>(Response::new(Full::new(Bytes::from_static(b"OK"))))
                        });
                        tokio::spawn(async move {
                            let _ = hyper::server::conn::http1::Builder::new()
                                .serve_connection(
                                    TokioIo::new(tokio::io::join(recv, send)),
                                    service,
                                )
                                .await;
                        });
                    }
                }
                Ok(())
            }
        }

        let server_endpoint =
            config::build_iroh_endpoint(&LinkEndpointConfig::random_local_only(vec![
                ALPN_HTTP1.to_vec(),
            ]))
            .await
            .unwrap();
        let peer = server_endpoint.addr();
        let handler = PausedFirstConnection::default();
        let server = Router::builder(server_endpoint)
            .accept(ALPN_HTTP1, handler.clone())
            .spawn();
        let client = XopcLinkClient::start(LinkEndpointConfig::random_local_only(vec![]))
            .await
            .unwrap();
        let proxy = client.ensure_peer_proxy(peer.clone()).await.unwrap();
        let path = if notify_network_change {
            client.network_change().await;
            client.network_change().await;
            "/chat"
        } else {
            "/api/health"
        };

        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {}\r\n\r\n",
            client.local_guard_token()
        );
        let results = tokio::time::timeout(Duration::from_secs(3), async {
            tokio::join!(
                send_local_http(proxy, &request),
                send_local_http(proxy, &request),
                send_local_http(proxy, &request)
            )
        })
        .await
        .expect("concurrent requests remained blocked on the old transport");
        for response in [results.0, results.1, results.2] {
            assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        }
        assert_eq!(handler.0.load(Ordering::SeqCst), 2);
        assert_eq!(client.prepare_peer_proxy(peer).await.unwrap(), proxy);

        client.close().await;
        server.shutdown().await.unwrap();
    }
}
