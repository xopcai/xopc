use std::{
    collections::{HashMap, HashSet},
    sync::RwLock,
    time::{Duration, Instant},
};

use iroh::{
    EndpointId,
    endpoint::{Connection, VarInt},
};

use crate::protocol::{PeerPathSnapshot, inspect_connection_path};

/// QUIC application error code used when a paired device is revoked.
pub const ERR_CODE_REVOKED: u32 = 4003;
/// QUIC application error code used when an unauthorized peer connects.
pub const ERR_CODE_UNAUTHORIZED: u32 = 4001;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerAccessRole {
    /// Approved paired device with full access to the local Gateway.
    FullDevice,
    /// Temporary unapproved peer allowed strictly while pairing window is open.
    PairingOnly,
    /// Rejected fail-closed.
    Denied,
}

#[derive(Debug, Default)]
struct GatekeeperState {
    allowed_peers: HashSet<EndpointId>,
    pairing_window_until: Option<Instant>,
    active_connections: HashMap<EndpointId, Vec<Connection>>,
}

/// Fail-closed peer authorization and active connection registry.
#[derive(Debug, Default)]
pub struct PeerGatekeeper {
    state: RwLock<GatekeeperState>,
}

impl PeerGatekeeper {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn allow_peer(&self, peer: EndpointId) {
        let mut guard = self.state.write().expect("gatekeeper lock poisoned");
        guard.allowed_peers.insert(peer);
    }

    pub fn replace_allowed_peers<I: IntoIterator<Item = EndpointId>>(&self, peers: I) {
        let next: HashSet<EndpointId> = peers.into_iter().collect();
        let to_close: Vec<Connection> = {
            let mut guard = self.state.write().expect("gatekeeper lock poisoned");
            let state = &mut *guard;
            state.allowed_peers = next;
            let pairing_open = state
                .pairing_window_until
                .is_some_and(|until| Instant::now() < until);
            let mut revoked = Vec::new();
            let allowed = &state.allowed_peers;
            state.active_connections.retain(|peer, conns| {
                if allowed.contains(peer) || pairing_open {
                    true
                } else {
                    revoked.extend(conns.drain(..));
                    false
                }
            });
            revoked
        };
        for conn in to_close {
            conn.close(VarInt::from_u32(ERR_CODE_REVOKED), b"peer revoked");
        }
    }

    /// Removes a peer from the allowlist and immediately terminates all its active QUIC connections.
    pub fn revoke_peer(&self, peer: &EndpointId) -> usize {
        let conns = {
            let mut guard = self.state.write().expect("gatekeeper lock poisoned");
            guard.allowed_peers.remove(peer);
            guard.active_connections.remove(peer).unwrap_or_default()
        };
        let closed = conns.len();
        for conn in conns {
            conn.close(VarInt::from_u32(ERR_CODE_REVOKED), b"peer revoked");
        }
        closed
    }

    pub fn open_pairing_window(&self, ttl: Duration) {
        let mut guard = self.state.write().expect("gatekeeper lock poisoned");
        guard.pairing_window_until = Some(Instant::now() + ttl);
    }

    pub fn close_pairing_window(&self) {
        let to_close: Vec<Connection> = {
            let mut guard = self.state.write().expect("gatekeeper lock poisoned");
            let state = &mut *guard;
            state.pairing_window_until = None;
            let mut unapproved = Vec::new();
            let allowed = &state.allowed_peers;
            state.active_connections.retain(|peer, conns| {
                if allowed.contains(peer) {
                    true
                } else {
                    unapproved.extend(conns.drain(..));
                    false
                }
            });
            unapproved
        };
        for conn in to_close {
            conn.close(
                VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
                b"pairing window closed",
            );
        }
    }

    pub fn role_for(&self, peer: &EndpointId) -> PeerAccessRole {
        let guard = self.state.read().expect("gatekeeper lock poisoned");
        if guard.allowed_peers.contains(peer) {
            return PeerAccessRole::FullDevice;
        }
        if guard
            .pairing_window_until
            .is_some_and(|until| Instant::now() < until)
        {
            return PeerAccessRole::PairingOnly;
        }
        PeerAccessRole::Denied
    }

    pub fn register_connection(&self, conn: Connection) {
        let peer = conn.remote_id();
        let mut guard = self.state.write().expect("gatekeeper lock poisoned");
        let list = guard.active_connections.entry(peer).or_default();
        list.retain(|c| c.close_reason().is_none());
        list.push(conn);
    }

    pub fn unregister_closed(&self, peer: &EndpointId) {
        let mut guard = self.state.write().expect("gatekeeper lock poisoned");
        if let Some(list) = guard.active_connections.get_mut(peer) {
            list.retain(|c| c.close_reason().is_none());
            if list.is_empty() {
                guard.active_connections.remove(peer);
            }
        }
    }

    pub fn active_peer_snapshots(&self) -> Vec<PeerPathSnapshot> {
        let guard = self.state.read().expect("gatekeeper lock poisoned");
        let mut out = Vec::new();
        for conns in guard.active_connections.values() {
            if let Some(conn) = conns.iter().rev().find(|c| c.close_reason().is_none()) {
                out.push(inspect_connection_path(conn));
            }
        }
        out
    }

    pub fn allowed_peer_count(&self) -> usize {
        self.state
            .read()
            .expect("gatekeeper lock poisoned")
            .allowed_peers
            .len()
    }
}

/// Checks whether an HTTP/1.1 request line is permitted for an unapproved peer during pairing.
pub fn is_pairing_request_line_allowed(request_line: &str) -> bool {
    let mut parts = request_line.split_whitespace();
    let Some(method) = parts.next() else {
        return false;
    };
    let Some(path) = parts.next() else {
        return false;
    };
    let clean_path = path.split('?').next().unwrap_or(path);
    match (method, clean_path) {
        ("GET", "/api/health") => true,
        ("POST", p) if p.starts_with("/api/device-pairing/") && !p.contains("..") => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_path_filter_allows_only_health_and_pairing() {
        assert!(is_pairing_request_line_allowed(
            "GET /api/health HTTP/1.1"
        ));
        assert!(is_pairing_request_line_allowed(
            "POST /api/device-pairing/requests HTTP/1.1"
        ));
        assert!(is_pairing_request_line_allowed(
            "POST /api/device-pairing/requests/abc/complete HTTP/1.1"
        ));
        assert!(!is_pairing_request_line_allowed(
            "GET /api/sessions HTTP/1.1"
        ));
        assert!(!is_pairing_request_line_allowed(
            "POST /api/device-pairing/../config HTTP/1.1"
        ));
        assert!(!is_pairing_request_line_allowed(
            "DELETE /api/device-pairing/setups/1 HTTP/1.1"
        ));
    }
}
