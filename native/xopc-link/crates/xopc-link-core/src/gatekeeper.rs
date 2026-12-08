use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, RwLock},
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
/// Hard upper bound on pairing window TTL (24 hours) to prevent overflow and unbounded exposure.
pub const MAX_PAIRING_WINDOW_TTL: Duration = Duration::from_secs(86_400);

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
    pairing_window_generation: u64,
    active_connections: HashMap<EndpointId, Vec<Connection>>,
}

/// Fail-closed peer authorization and active connection registry.
#[derive(Debug, Default)]
pub struct PeerGatekeeper {
    state: Arc<RwLock<GatekeeperState>>,
}

fn role_for_locked(state: &GatekeeperState, peer: &EndpointId) -> PeerAccessRole {
    if state.allowed_peers.contains(peer) {
        return PeerAccessRole::FullDevice;
    }
    if state
        .pairing_window_until
        .is_some_and(|until| Instant::now() < until)
    {
        return PeerAccessRole::PairingOnly;
    }
    PeerAccessRole::Denied
}

fn close_pairing_window_if_generation(state_lock: &RwLock<GatekeeperState>, expected_gen: u64) {
    let to_close: Vec<Connection> = {
        let mut guard = state_lock.write().expect("gatekeeper lock poisoned");
        let state = &mut *guard;
        if state.pairing_window_generation != expected_gen {
            return;
        }
        state.pairing_window_until = None;
        let mut unapproved = Vec::new();
        let allowed = &state.allowed_peers;
        state.active_connections.retain(|peer, conns| {
            if allowed.contains(peer) {
                true
            } else {
                unapproved.append(conns);
                false
            }
        });
        unapproved
    };
    for conn in to_close {
        conn.close(
            VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
            b"pairing window expired",
        );
    }
}

impl PeerGatekeeper {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_allowed_peers<I: IntoIterator<Item = EndpointId>>(peers: I) -> Self {
        let state = GatekeeperState {
            allowed_peers: peers.into_iter().collect(),
            ..GatekeeperState::default()
        };
        Self {
            state: Arc::new(RwLock::new(state)),
        }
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
            let prev_allowed = std::mem::replace(&mut state.allowed_peers, next);
            let pairing_open = state
                .pairing_window_until
                .is_some_and(|until| Instant::now() < until);
            let mut revoked = Vec::new();
            let allowed = &state.allowed_peers;
            state.active_connections.retain(|peer, conns| {
                if allowed.contains(peer) {
                    true
                } else if prev_allowed.contains(peer) {
                    // Unconditionally terminate peers removed from the allowlist, even while pairing is open.
                    revoked.append(conns);
                    false
                } else if pairing_open {
                    true
                } else {
                    revoked.append(conns);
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
        let ttl = ttl.min(MAX_PAIRING_WINDOW_TTL);
        if ttl.is_zero() {
            self.close_pairing_window();
            return;
        }
        let Some(deadline) = Instant::now().checked_add(ttl) else {
            self.close_pairing_window();
            return;
        };
        let generation = {
            let mut guard = self.state.write().expect("gatekeeper lock poisoned");
            guard.pairing_window_generation = guard.pairing_window_generation.wrapping_add(1);
            guard.pairing_window_until = Some(deadline);
            guard.pairing_window_generation
        };
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let state_arc = Arc::clone(&self.state);
            handle.spawn(async move {
                tokio::time::sleep(ttl).await;
                close_pairing_window_if_generation(&state_arc, generation);
            });
        }
    }

    pub fn close_pairing_window(&self) {
        let to_close: Vec<Connection> = {
            let mut guard = self.state.write().expect("gatekeeper lock poisoned");
            let state = &mut *guard;
            state.pairing_window_generation = state.pairing_window_generation.wrapping_add(1);
            state.pairing_window_until = None;
            let mut unapproved = Vec::new();
            let allowed = &state.allowed_peers;
            state.active_connections.retain(|peer, conns| {
                if allowed.contains(peer) {
                    true
                } else {
                    unapproved.append(conns);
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
        role_for_locked(&guard, peer)
    }

    /// Atomically authorizes `conn` and registers it under a single write lock, eliminating
    /// TOCTOU races with `revoke_peer`, `replace_allowed_peers`, and `close_pairing_window`.
    pub fn try_register_connection(&self, conn: Connection) -> PeerAccessRole {
        let peer = conn.remote_id();
        let mut guard = self.state.write().expect("gatekeeper lock poisoned");
        let role = role_for_locked(&guard, &peer);
        if role != PeerAccessRole::Denied {
            let list = guard.active_connections.entry(peer).or_default();
            list.retain(|c| c.close_reason().is_none());
            list.push(conn);
        }
        role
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::generate_secret_key;

    #[test]
    fn open_pairing_window_caps_extreme_ttl_without_panic() {
        let gk = PeerGatekeeper::new();
        let peer = generate_secret_key().public();

        gk.open_pairing_window(Duration::MAX);
        assert_eq!(gk.role_for(&peer), PeerAccessRole::PairingOnly);

        gk.open_pairing_window(Duration::ZERO);
        assert_eq!(gk.role_for(&peer), PeerAccessRole::Denied);
    }

    #[tokio::test]
    async fn pairing_window_timer_expires_and_respects_generation() {
        let gk = PeerGatekeeper::new();
        let peer = generate_secret_key().public();

        gk.open_pairing_window(Duration::from_millis(60));
        assert_eq!(gk.role_for(&peer), PeerAccessRole::PairingOnly);

        // Re-open with a longer TTL; the first timer's generation must not close the new window.
        gk.open_pairing_window(Duration::from_millis(200));
        tokio::time::sleep(Duration::from_millis(90)).await;
        assert_eq!(gk.role_for(&peer), PeerAccessRole::PairingOnly);

        tokio::time::sleep(Duration::from_millis(160)).await;
        assert_eq!(gk.role_for(&peer), PeerAccessRole::Denied);
    }
}
