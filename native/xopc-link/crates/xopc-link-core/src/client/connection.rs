use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::{Context, Result, bail};
use http_body_util::Empty;
use hyper::{Request, body::Bytes, header};
use hyper_util::rt::TokioIo;
use iroh::{Endpoint, EndpointAddr, endpoint::Connection};
use tokio::{
    sync::watch,
    time::{Instant, timeout},
};
use tracing::debug;

use crate::protocol::{ALPN_HTTP1, inspect_connection_path};

pub(super) const PEER_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const FAILED_DIAL_COOLDOWN: Duration = Duration::from_millis(250);
const MAX_HEALTH_PROBE_TIME: Duration = Duration::from_secs(2);

type DialResult = std::result::Result<Connection, Arc<str>>;
type PendingDial = watch::Receiver<Option<DialResult>>;

struct PeerState {
    address: EndpointAddr,
    active: Option<Connection>,
    pending: Option<PendingDial>,
    last_error: Option<(Instant, Arc<str>)>,
}

/// Coordinates one dial per peer. Existing streams own their connection independently.
pub(super) struct PeerConnection {
    endpoint: Endpoint,
    state: Mutex<PeerState>,
    network_generation: watch::Sender<u64>,
}

impl PeerConnection {
    pub(super) fn new(endpoint: Endpoint, address: EndpointAddr) -> Arc<Self> {
        let (network_generation, _) = watch::channel(0);
        Arc::new(Self {
            endpoint,
            state: Mutex::new(PeerState {
                address,
                active: None,
                pending: None,
                last_error: None,
            }),
            network_generation,
        })
    }

    pub(super) fn update_address(&self, address: EndpointAddr) {
        let mut state = self.state.lock().expect("peer state lock poisoned");
        if state.address != address {
            state.address = address;
            state.last_error = None;
            self.bump_generation();
        }
    }

    pub(super) fn active(&self) -> Option<Connection> {
        self.state
            .lock()
            .expect("peer state lock poisoned")
            .active
            .as_ref()
            .filter(|conn| conn.close_reason().is_none())
            .cloned()
    }

    pub(super) fn invalidate(&self, failed: &Connection) {
        let mut state = self.state.lock().expect("peer state lock poisoned");
        if state
            .active
            .as_ref()
            .is_some_and(|conn| conn.stable_id() == failed.stable_id())
        {
            state.active = None;
        }
    }

    pub(super) fn network_changed(self: &Arc<Self>) {
        let mut state = self.state.lock().expect("peer state lock poisoned");
        state.last_error = None;
        self.bump_generation();
        if state.pending.is_none() {
            self.start_dial(&mut state, true);
        }
    }

    /// A silent path can remain open even when the OS never reports a network change.
    pub(super) async fn check_stalled_path(self: &Arc<Self>, stalled: &Connection) -> Result<bool> {
        tokio::time::sleep(Duration::from_millis(1200)).await;
        {
            let mut state = self.state.lock().expect("peer state lock poisoned");
            if state.pending.is_none()
                && state
                    .active
                    .as_ref()
                    .is_some_and(|conn| conn.stable_id() == stalled.stable_id())
            {
                self.start_dial(&mut state, true);
            }
        }
        let (current, _) = self.get().await?;
        Ok(current.stable_id() != stalled.stable_id())
    }

    fn bump_generation(&self) {
        self.network_generation
            .send_modify(|generation| *generation = generation.wrapping_add(1));
    }

    pub(super) async fn get(self: &Arc<Self>) -> Result<(Connection, bool)> {
        let mut pending = {
            let mut state = self.state.lock().expect("peer state lock poisoned");
            if let Some(pending) = &state.pending {
                pending.clone()
            } else if let Some(connection) = &state.active
                && connection.close_reason().is_none()
            {
                return Ok((connection.clone(), true));
            } else if let Some((until, error)) = &state.last_error
                && *until > Instant::now()
            {
                bail!("{error}");
            } else {
                self.start_dial(&mut state, false)
            }
        };
        let result = pending
            .wait_for(Option::is_some)
            .await
            .context("peer dial task stopped")?
            .clone()
            .expect("peer dial reported a result");
        result
            .map(|connection| (connection, false))
            .map_err(|error| anyhow::anyhow!("{error}"))
    }

    pub(super) fn prewarm(self: &Arc<Self>) {
        let mut state = self.state.lock().expect("peer state lock poisoned");
        if state.pending.is_none() && state.active.is_none() && state.last_error.is_none() {
            self.start_dial(&mut state, false);
        }
    }

    fn start_dial(self: &Arc<Self>, state: &mut PeerState, check_existing: bool) -> PendingDial {
        let (result, pending) = watch::channel(None);
        state.pending = Some(pending.clone());
        let peer = self.clone();
        let generation = self.network_generation.subscribe();
        tokio::spawn(async move { peer.dial(check_existing, generation, result).await });
        pending
    }

    async fn dial(
        &self,
        mut check_existing: bool,
        mut generation: watch::Receiver<u64>,
        result_tx: watch::Sender<Option<DialResult>>,
    ) {
        loop {
            let (current_generation, address, active) = {
                let state = self.state.lock().expect("peer state lock poisoned");
                (
                    *generation.borrow_and_update(),
                    state.address.clone(),
                    state.active.clone(),
                )
            };
            let previous_id = active.as_ref().map(Connection::stable_id);
            let result = tokio::select! {
                biased;
                _ = generation.changed() => {
                    check_existing = true;
                    continue;
                }
                _ = self.endpoint.closed() => Err(anyhow::anyhow!("xopc-link endpoint closed")),
                result = self.connect(&address, active, check_existing) => result,
            }
            .map_err(|error| Arc::<str>::from(format!("{error:#}")));
            let mut state = self.state.lock().expect("peer state lock poisoned");
            if *generation.borrow() != current_generation && !self.endpoint.is_closed() {
                check_existing = true;
                continue;
            }
            if state.active.is_none()
                && result
                    .as_ref()
                    .is_ok_and(|conn| Some(conn.stable_id()) == previous_id)
            {
                continue;
            }
            match &result {
                Ok(connection) => {
                    state.active = Some(connection.clone());
                    state.last_error = None;
                }
                Err(error) => {
                    state.active = None;
                    state.last_error = Some((Instant::now() + FAILED_DIAL_COOLDOWN, error.clone()));
                }
            }
            state.pending = None;
            result_tx.send_replace(Some(result));
            return;
        }
    }

    async fn connect(
        &self,
        address: &EndpointAddr,
        active: Option<Connection>,
        check_existing: bool,
    ) -> Result<Connection> {
        let Some(active) = active.filter(|conn| check_existing && conn.close_reason().is_none())
        else {
            return self.dial_fresh(address, check_existing).await;
        };
        let rtt_ms = inspect_connection_path(&active).rtt_ms.unwrap_or(0);
        let migration_window = Duration::from_millis((rtt_ms.saturating_mul(3)).clamp(450, 1200));
        let existing = timeout(MAX_HEALTH_PROBE_TIME, probe_gateway(&active));
        tokio::pin!(existing);
        tokio::select! {
            result = &mut existing => {
                return match result {
                    Ok(Ok(())) => Ok(active.clone()),
                    _ => self.dial_fresh(address, true).await,
                };
            }
            _ = tokio::time::sleep(migration_window) => {}
        }
        debug!(peer_id = %address.id, "peer did not respond after network change, trying a new connection");
        let candidate = self.dial_fresh(address, true);
        tokio::pin!(candidate);
        tokio::select! {
            biased;
            result = &mut existing => match result {
                Ok(Ok(())) => Ok(active.clone()),
                _ => candidate.await,
            },
            result = &mut candidate => match result {
                // A failed dial can finish before the old path has completed migration.
                Err(_) if matches!(existing.await, Ok(Ok(()))) => Ok(active.clone()),
                other => other,
            },
        }
    }

    async fn dial_fresh(&self, address: &EndpointAddr, check_gateway: bool) -> Result<Connection> {
        let fresh = timeout(
            PEER_CONNECT_TIMEOUT,
            self.endpoint.connect(address.clone(), ALPN_HTTP1),
        )
        .await
        .with_context(|| format!("timed out connecting to peer {}", address.id))?
        .with_context(|| format!("failed to connect to peer {}", address.id))?;
        if check_gateway {
            timeout(MAX_HEALTH_PROBE_TIME, probe_gateway(&fresh))
                .await
                .context("gateway recovery probe timed out")??;
        }
        Ok(fresh)
    }
}

async fn probe_gateway(connection: &Connection) -> Result<()> {
    let (send, recv) = connection.open_bi().await?;
    let (mut sender, stream) =
        hyper::client::conn::http1::handshake(TokioIo::new(tokio::io::join(recv, send))).await?;
    let request = Request::get("/api/health")
        .header(header::HOST, "127.0.0.1")
        .header(header::CONNECTION, "close")
        .body(Empty::<Bytes>::new())?;
    let response = sender.send_request(request);
    tokio::pin!(response);
    let response = tokio::select! {
        biased;
        response = &mut response => response?,
        result = stream => {
            result?;
            response.await?
        }
    };
    if !response.status().is_success() {
        bail!("gateway recovery probe returned {}", response.status());
    }
    Ok(())
}
