use std::net::IpAddr;

use iroh::{EndpointId, TransportAddr, endpoint::Connection};
use serde::{Deserialize, Serialize};

/// Primary ALPN for transparent HTTP/1.1 + WebSocket-over-QUIC BiStream tunneling.
pub const ALPN_HTTP1: &[u8] = b"xopc/tunnel/http1/1";

/// Secondary ALPN reserved for lightweight control telemetry & peer keepalive.
pub const ALPN_CONTROL: &[u8] = b"xopc/control/1";

/// Per-launch local proxy guard header required on mobile/local loopback bridges.
pub const LOCAL_GUARD_HEADER: &str = "x-xopc-link-guard";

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

pub fn classify_transport_addr(addr: &TransportAddr) -> PeerPathKind {
    match addr {
        TransportAddr::Relay(_) => PeerPathKind::Relay,
        TransportAddr::Ip(sock) => match sock.ip() {
            IpAddr::V4(v4) => {
                if v4.is_private() || v4.is_loopback() || v4.is_link_local() {
                    PeerPathKind::DirectLan
                } else {
                    PeerPathKind::DirectIpv4
                }
            }
            IpAddr::V6(v6) => {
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

pub fn inspect_connection_path(conn: &Connection) -> PeerPathSnapshot {
    let remote_id: EndpointId = conn.remote_id();
    let mut selected_kind = PeerPathKind::Unknown;
    let mut selected_remote_addr = None;
    let mut selected_rtt_ms = None;
    let mut entries = Vec::new();

    for path in conn.paths().iter() {
        let kind = classify_transport_addr(path.remote_addr());
        let remote_addr = format!("{:?}", path.remote_addr());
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
