use std::net::{IpAddr, Ipv4Addr};

use iroh::{EndpointId, TransportAddr, endpoint::Connection};
use serde::{Deserialize, Serialize};

/// Primary ALPN for transparent HTTP/1.1 + WebSocket-over-QUIC BiStream tunneling.
pub const ALPN_HTTP1: &[u8] = b"xopc/tunnel/http1/1";

/// Unreliable QUIC Datagram (+ framed BiStream fallback) media ALPN for Voice Protocol v4.
pub const ALPN_VOICE_MEDIA_V4: &[u8] = b"xopc/voice/media/4";

/// Per-launch local proxy guard header required on mobile/local loopback bridges.
pub const LOCAL_GUARD_HEADER: &str = "x-xopc-link-guard";

/// Header injected by the desktop server with the authenticated remote peer EndpointId.
/// Any client-supplied value is stripped before forwarding to the local Gateway.
pub const PEER_ID_HEADER: &str = "x-xopc-link-peer-id";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PeerPathKind {
    DirectLan,
    DirectIpv6,
    DirectIpv4,
    Relay,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PathEntry {
    pub kind: PeerPathKind,
    pub selected: bool,
    pub remote_addr: String,
    pub rtt_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerPathSnapshot {
    pub remote_endpoint_id: String,
    pub selected_kind: PeerPathKind,
    pub selected_remote_addr: Option<String>,
    pub rtt_ms: Option<u64>,
    pub paths: Vec<PathEntry>,
}

fn classify_ipv4(v4: Ipv4Addr) -> PeerPathKind {
    if v4.is_private() || v4.is_loopback() || v4.is_link_local() {
        PeerPathKind::DirectLan
    } else {
        PeerPathKind::DirectIpv4
    }
}

pub fn classify_transport_addr(addr: &TransportAddr) -> PeerPathKind {
    match addr {
        TransportAddr::Relay(_) => PeerPathKind::Relay,
        TransportAddr::Ip(sock) => match sock.ip() {
            IpAddr::V4(v4) => classify_ipv4(v4),
            IpAddr::V6(v6) => {
                if let Some(v4) = v6.to_ipv4_mapped() {
                    return classify_ipv4(v4);
                }
                if v6.is_loopback() || v6.is_unique_local() || v6.is_unicast_link_local() {
                    PeerPathKind::DirectLan
                } else {
                    PeerPathKind::DirectIpv6
                }
            }
        },
        _ => PeerPathKind::Unknown,
    }
}

pub fn format_transport_addr(addr: &TransportAddr) -> String {
    match addr {
        TransportAddr::Ip(sock) => sock.to_string(),
        TransportAddr::Relay(url) => url.to_string(),
        other => format!("{other:?}"),
    }
}

pub fn inspect_connection_path(conn: &Connection) -> PeerPathSnapshot {
    let remote_id: EndpointId = conn.remote_id();
    let mut selected_kind = PeerPathKind::Unknown;
    let mut selected_remote_addr = None;
    let mut selected_rtt_ms = None;
    let mut entries = Vec::new();

    for path in conn.paths().iter() {
        let kind = classify_transport_addr(path.remote_addr());
        let remote_addr = format_transport_addr(path.remote_addr());
        let rtt_ms = path.rtt().as_millis() as u64;
        let selected = path.is_selected();
        if selected {
            selected_kind = kind;
            selected_remote_addr = Some(remote_addr.clone());
            selected_rtt_ms = Some(rtt_ms);
        }
        entries.push(PathEntry {
            kind,
            selected,
            remote_addr,
            rtt_ms,
        });
    }

    PeerPathSnapshot {
        remote_endpoint_id: remote_id.to_string(),
        selected_kind,
        selected_remote_addr,
        rtt_ms: selected_rtt_ms,
        paths: entries,
    }
}

#[cfg(test)]
mod tests {
    use std::net::{Ipv6Addr, SocketAddr};

    use super::*;

    #[test]
    fn classifies_ipv4_mapped_ipv6_correctly() {
        let lan_mapped = TransportAddr::Ip(SocketAddr::new(
            IpAddr::V6(Ipv4Addr::new(192, 168, 1, 42).to_ipv6_mapped()),
            4433,
        ));
        assert_eq!(classify_transport_addr(&lan_mapped), PeerPathKind::DirectLan);

        let public_mapped = TransportAddr::Ip(SocketAddr::new(
            IpAddr::V6(Ipv4Addr::new(8, 8, 8, 8).to_ipv6_mapped()),
            4433,
        ));
        assert_eq!(
            classify_transport_addr(&public_mapped),
            PeerPathKind::DirectIpv4
        );

        let public_v6 = TransportAddr::Ip(SocketAddr::new(
            IpAddr::V6("2001:4860:4860::8888".parse::<Ipv6Addr>().unwrap()),
            4433,
        ));
        assert_eq!(
            classify_transport_addr(&public_v6),
            PeerPathKind::DirectIpv6
        );

        let ula_v6 = TransportAddr::Ip(SocketAddr::new(
            IpAddr::V6("fd00::1".parse::<Ipv6Addr>().unwrap()),
            4433,
        ));
        assert_eq!(classify_transport_addr(&ula_v6), PeerPathKind::DirectLan);
    }

    #[test]
    fn formats_transport_addr_cleanly() {
        let ip_addr = TransportAddr::Ip("192.168.1.42:4433".parse().unwrap());
        assert_eq!(format_transport_addr(&ip_addr), "192.168.1.42:4433");

        let relay_addr = TransportAddr::Relay("https://relay.xopc.ai/".parse().unwrap());
        assert_eq!(format_transport_addr(&relay_addr), "https://relay.xopc.ai/");
    }
}
