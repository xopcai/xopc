use std::{convert::Infallible, net::SocketAddr, sync::Arc, time::Duration};

use http_body_util::{BodyExt, Full, LengthLimitError, Limited, combinators::UnsyncBoxBody};
use hyper::{
    HeaderMap, Method, Request, Response, StatusCode, Uri, Version,
    body::{Bytes, Incoming},
    header::{self, HeaderValue},
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use iroh::{
    EndpointId,
    endpoint::{Connection, VarInt},
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
    time::timeout,
};
use tracing::debug;

use crate::{
    gatekeeper::{ERR_CODE_UNAUTHORIZED, PeerAccessRole, PeerGatekeeper},
    protocol::{LOCAL_GUARD_HEADER, PEER_ID_HEADER},
};

const PAIRING_READ_TIMEOUT: Duration = Duration::from_secs(10);
const PAIRING_UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const PAIRING_UPSTREAM_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_PAIRING_HEAD_BYTES: usize = 8 * 1024;
const MAX_PAIRING_BODY_BYTES: usize = 4 * 1024;

type PairingResponse = Response<UnsyncBoxBody<Bytes, hyper::Error>>;

pub(crate) async fn serve_pairing_stream(
    stream: impl AsyncRead + AsyncWrite + Unpin,
    gateway: SocketAddr,
    peer: EndpointId,
    connection: Connection,
    gatekeeper: Arc<PeerGatekeeper>,
) -> hyper::Result<()> {
    // A single QUIC stream may carry several HTTP requests on a keep-alive connection.
    let service = service_fn(|request| {
        let connection = connection.clone();
        let gatekeeper = Arc::clone(&gatekeeper);
        async move {
            let response =
                handle_pairing_request(request, gateway, &peer, &connection, &gatekeeper).await;
            Ok::<_, Infallible>(response)
        }
    });
    hyper::server::conn::http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(PAIRING_READ_TIMEOUT)
        .max_buf_size(MAX_PAIRING_HEAD_BYTES)
        .serve_connection(TokioIo::new(stream), service)
        .await
}

async fn handle_pairing_request(
    request: Request<Incoming>,
    gateway: SocketAddr,
    peer: &EndpointId,
    connection: &Connection,
    gatekeeper: &PeerGatekeeper,
) -> PairingResponse {
    let initial_role = gatekeeper.role_for(peer);
    if initial_role == PeerAccessRole::Denied {
        connection.close(
            VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
            b"peer not authorized",
        );
        return pairing_status(StatusCode::FORBIDDEN, true);
    }
    if !is_public_pairing_request(request.method(), request.uri()) {
        // If the peer has already been upgraded to FullDevice, close this PairingOnly stream
        // so pooled HTTP/1.1 clients open a fresh FullDevice stream immediately.
        let force_close = initial_role != PeerAccessRole::PairingOnly;
        return pairing_status(StatusCode::FORBIDDEN, force_close);
    }

    let (mut parts, body) = request.into_parts();
    let body = match timeout(
        PAIRING_READ_TIMEOUT,
        Limited::new(body, MAX_PAIRING_BODY_BYTES).collect(),
    )
    .await
    {
        Ok(Ok(body)) => body.to_bytes(),
        Ok(Err(err)) if err.is::<LengthLimitError>() => {
            return pairing_status(
                StatusCode::PAYLOAD_TOO_LARGE,
                gatekeeper.role_for(peer) != PeerAccessRole::PairingOnly,
            );
        }
        Ok(Err(_)) => {
            return pairing_status(
                StatusCode::BAD_REQUEST,
                gatekeeper.role_for(peer) != PeerAccessRole::PairingOnly,
            );
        }
        Err(_) => {
            return pairing_status(
                StatusCode::REQUEST_TIMEOUT,
                gatekeeper.role_for(peer) != PeerAccessRole::PairingOnly,
            );
        }
    };

    // A request can outlive the pairing window while its body is being read.
    if gatekeeper.role_for(peer) == PeerAccessRole::Denied {
        connection.close(
            VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
            b"pairing window closed",
        );
        return pairing_status(StatusCode::FORBIDDEN, true);
    }

    remove_hop_headers(&mut parts.headers);
    parts.headers.remove(LOCAL_GUARD_HEADER);
    parts.headers.remove(PEER_ID_HEADER);
    parts.headers.remove(header::CONTENT_LENGTH);
    parts.headers.remove(header::EXPECT);
    if !parts.headers.contains_key(header::HOST) {
        let fallback_host = HeaderValue::from_str(&gateway.to_string())
            .unwrap_or_else(|_| HeaderValue::from_static("127.0.0.1"));
        parts.headers.insert(header::HOST, fallback_host);
    }
    if let Ok(peer_val) = HeaderValue::from_str(&peer.to_string()) {
        parts.headers.insert(PEER_ID_HEADER, peer_val);
    }
    parts
        .headers
        .insert(header::CONNECTION, HeaderValue::from_static("close"));
    parts.version = Version::HTTP_11;

    let request = Request::from_parts(parts, Full::new(body));
    match forward_pairing_request(gateway, request).await {
        Ok(mut response) => {
            let post_role = gatekeeper.role_for(peer);
            if post_role == PeerAccessRole::Denied {
                connection.close(
                    VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
                    b"peer not authorized",
                );
                return pairing_status(StatusCode::FORBIDDEN, true);
            }
            // Once upgraded to FullDevice, force the client to open a fresh full-access stream.
            if post_role != PeerAccessRole::PairingOnly {
                response
                    .headers_mut()
                    .insert(header::CONNECTION, HeaderValue::from_static("close"));
            }
            response
        }
        Err(err) => {
            debug!(%peer, %err, "pairing request to local Gateway failed");
            let post_role = gatekeeper.role_for(peer);
            if post_role == PeerAccessRole::Denied {
                connection.close(
                    VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
                    b"peer not authorized",
                );
            }
            pairing_status(
                StatusCode::BAD_GATEWAY,
                post_role != PeerAccessRole::PairingOnly,
            )
        }
    }
}

async fn forward_pairing_request(
    gateway: SocketAddr,
    request: Request<Full<Bytes>>,
) -> anyhow::Result<PairingResponse> {
    let upstream = timeout(PAIRING_UPSTREAM_CONNECT_TIMEOUT, TcpStream::connect(gateway))
        .await
        .map_err(|_| anyhow::anyhow!("timed out connecting to local Gateway"))??;
    upstream.set_nodelay(true)?;
    let response = timeout(PAIRING_UPSTREAM_REQUEST_TIMEOUT, async move {
        let (mut sender, connection) =
            hyper::client::conn::http1::handshake(TokioIo::new(upstream)).await?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let mut response = sender.send_request(request).await?;
        remove_hop_headers(response.headers_mut());
        Ok::<_, anyhow::Error>(response.map(BodyExt::boxed_unsync))
    })
    .await
    .map_err(|_| anyhow::anyhow!("timed out waiting for local Gateway pairing response"))??;
    Ok(response)
}

pub(crate) fn remove_hop_headers(headers: &mut HeaderMap) {
    let connection_headers: Vec<_> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|name| header::HeaderName::from_bytes(name.trim().as_bytes()).ok())
        .collect();
    for name in connection_headers {
        // Protect Host so a peer cannot strip it via `Connection: Host`.
        if name != header::HOST {
            headers.remove(name);
        }
    }
    for name in [
        header::CONNECTION,
        header::PROXY_AUTHENTICATE,
        header::PROXY_AUTHORIZATION,
        header::TE,
        header::TRAILER,
        header::TRANSFER_ENCODING,
        header::UPGRADE,
    ] {
        headers.remove(name);
    }
    headers.remove("keep-alive");
    headers.remove("proxy-connection");
}

fn pairing_status(status: StatusCode, close: bool) -> PairingResponse {
    let mut response = Response::new(
        Full::new(Bytes::new())
            .map_err(|err| match err {})
            .boxed_unsync(),
    );
    *response.status_mut() = status;
    if close {
        response
            .headers_mut()
            .insert(header::CONNECTION, HeaderValue::from_static("close"));
    }
    response
}

fn is_public_pairing_request(method: &Method, uri: &Uri) -> bool {
    if uri.scheme().is_some() || uri.authority().is_some() {
        return false;
    }
    match (method, uri.path()) {
        (&Method::GET, "/api/health") => true,
        (&Method::POST, "/api/device-pairing/probe" | "/api/device-pairing/requests") => true,
        (&Method::POST, path) => path
            .strip_prefix("/api/device-pairing/requests/")
            .and_then(|rest| rest.split_once('/'))
            .is_some_and(|(id, action)| {
                !id.is_empty()
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                    && matches!(action, "status" | "complete" | "cancel")
            }),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_gateway_health_and_public_pairing_routes_are_allowed() {
        for (method, path, allowed) in [
            (Method::GET, "/api/health?check=ready", true),
            (Method::POST, "/api/device-pairing/probe", true),
            (Method::POST, "/api/device-pairing/requests", true),
            (
                Method::POST,
                "/api/device-pairing/requests/test-id/status",
                true,
            ),
            (
                Method::POST,
                "/api/device-pairing/requests/test-id/complete",
                true,
            ),
            (
                Method::POST,
                "/api/device-pairing/requests/test-id/cancel",
                true,
            ),
            (
                Method::POST,
                "/api/device-pairing/requests/test-id/decision",
                false,
            ),
            (Method::POST, "/api/device-pairing/setups", false),
            (Method::GET, "/api/sessions", false),
        ] {
            assert_eq!(
                is_public_pairing_request(&method, &path.parse().unwrap()),
                allowed,
                "{method} {path}"
            );
        }
    }

    #[test]
    fn remove_hop_headers_protects_host_from_connection_header() {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, HeaderValue::from_static("127.0.0.1:18790"));
        headers.insert(header::CONNECTION, HeaderValue::from_static("Host, X-Custom"));
        headers.insert("x-custom", HeaderValue::from_static("drop-me"));
        headers.insert("x-keep", HeaderValue::from_static("keep-me"));

        remove_hop_headers(&mut headers);

        assert_eq!(headers.get(header::HOST).unwrap(), "127.0.0.1:18790");
        assert!(!headers.contains_key(header::CONNECTION));
        assert!(!headers.contains_key("x-custom"));
        assert_eq!(headers.get("x-keep").unwrap(), "keep-me");
    }
}
