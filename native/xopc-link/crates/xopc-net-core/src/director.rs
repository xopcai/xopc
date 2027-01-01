use std::collections::HashMap;
use std::future::Future;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::select;

use crate::qos::{NetworkEnvironment, NetworkQuality};

const ROUTE_CIRCUIT_OPEN_MS: i64 = 15_000;
const ROUTE_CIRCUIT_FAILURE_THRESHOLD: u32 = 2;
pub const P2P_CELLULAR_OBSERVATION_WINDOW_MS: u64 = 2_000;
pub const P2P_PROMOTION_BACKOFF_MS: [u64; 4] = [30_000, 60_000, 180_000, 300_000];
pub const P2P_STABILITY_REQUIRED_PROBES: usize = 2;
pub const P2P_STABILITY_PROBE_INTERVAL_MS: u64 = 1_200;
pub const P2P_MAX_REGRESSION_JITTER_MS: u64 = 180;
pub const P2P_MAX_STEADY_RTT_MS: u64 = 1_200;
pub const P2P_QUALITY_RATIO_MAX: f64 = 1.25;
pub const P2P_QUALITY_SLACK_MS: u64 = 40;
pub const P2P_HTTPS_DEGRADED_RTT_MS: u64 = 400;
pub const P2P_PREMATURE_FALLBACK_WINDOW_MS: i64 = 60_000;
pub const P2P_STABLE_TENURE_RESET_MS: i64 = 300_000;
pub const P2P_ANTI_FLAP_BACKOFF_MS: [i64; 3] = [120_000, 300_000, 600_000];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct P2pUpgradeDecision {
    pub allowed: bool,
    pub reason: String,
    pub steady_p2p_rtt_ms: Option<u64>,
    pub cooldown_remaining_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrafficBucket {
    P2pDirect,
    P2pRelay,
    Frp,
    Tailscale,
    CustomHttps,
    Cloud,
    Other,
}

impl TrafficBucket {
    pub fn classify(kind: ManagedRouteKind, p2p_path: Option<P2pPathKind>) -> Self {
        match kind {
            ManagedRouteKind::P2p => match p2p_path {
                Some(path) if path.is_direct() => Self::P2pDirect,
                _ => Self::P2pRelay,
            },
            ManagedRouteKind::XopcSecureLink => Self::Frp,
            ManagedRouteKind::Tailscale => Self::Tailscale,
            ManagedRouteKind::CustomHttps => Self::CustomHttps,
            ManagedRouteKind::Cloud => Self::Cloud,
        }
    }

    pub fn is_public_relay(self) -> bool {
        matches!(self, Self::Frp | Self::P2pRelay)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteTrafficCounter {
    pub requests: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteTelemetrySnapshot {
    pub buckets: HashMap<TrafficBucket, RouteTrafficCounter>,
    pub total_requests: u64,
    pub total_bytes: u64,
    pub p2p_direct_request_ratio: f64,
    pub public_relay_request_ratio: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ManagedRouteKind {
    P2p,
    Tailscale,
    XopcSecureLink,
    CustomHttps,
    Cloud,
}

impl ManagedRouteKind {
    pub fn is_p2p(self) -> bool {
        self == Self::P2p
    }

    pub fn is_https_fallback(self) -> bool {
        matches!(self, Self::Tailscale | Self::XopcSecureLink | Self::CustomHttps)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum P2pPathKind {
    DirectLan,
    DirectIpv6,
    DirectIpv4,
    Relay,
    Unknown,
}

impl P2pPathKind {
    pub fn is_direct(self) -> bool {
        matches!(self, Self::DirectLan | Self::DirectIpv6 | Self::DirectIpv4)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteDescriptor {
    pub id: String,
    pub kind: ManagedRouteKind,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealth {
    pub score: u8,
    pub ewma_rtt_ms: Option<u64>,
    pub consecutive_failures: u32,
    pub circuit_open_until_ms: Option<i64>,
}

impl Default for RouteHealth {
    fn default() -> Self {
        Self {
            score: 80,
            ewma_rtt_ms: None,
            consecutive_failures: 0,
            circuit_open_until_ms: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutePlan {
    pub ordered_routes: Vec<RouteDescriptor>,
    pub race_pair: Option<(RouteDescriptor, RouteDescriptor)>,
    pub stagger_ms: u64,
    pub realtime_stagger_ms: u64,
    pub p2p_circuit_open: bool,
    pub p2p_observation_window_ms: u64,
}

#[derive(Debug, Clone, Default)]
pub struct RouteDirector {
    routes: Vec<RouteDescriptor>,
    active_route_id: Option<String>,
    pinned_route: bool,
    health: HashMap<String, RouteHealth>,
    traffic: HashMap<TrafficBucket, RouteTrafficCounter>,
    last_p2p_promoted_at_ms: Option<i64>,
    p2p_flap_count: u32,
    p2p_flap_cooldown_until_ms: Option<i64>,
}

impl RouteDirector {
    pub fn configure(
        &mut self,
        routes: Vec<RouteDescriptor>,
        active_route_id: Option<String>,
        pinned_route: bool,
    ) {
        self.routes = routes;
        self.active_route_id = active_route_id.or_else(|| self.routes.first().map(|r| r.id.clone()));
        self.pinned_route = pinned_route;
        let ids: Vec<String> = self.routes.iter().map(|r| r.id.clone()).collect();
        self.health.retain(|k, _| ids.contains(k));
        for id in ids {
            self.health.entry(id).or_default();
        }
    }

    pub fn active_route(&self) -> Option<&RouteDescriptor> {
        let active_id = self.active_route_id.as_deref()?;
        self.routes.iter().find(|r| r.id == active_id).or_else(|| self.routes.first())
    }

    pub fn set_active_route(&mut self, route_id: &str, pinned: Option<bool>) -> bool {
        if !self.routes.iter().any(|r| r.id == route_id) {
            return false;
        }
        self.active_route_id = Some(route_id.to_string());
        if let Some(pin) = pinned {
            self.pinned_route = pin;
        }
        true
    }

    pub fn clear_circuits(&mut self) {
        for entry in self.health.values_mut() {
            entry.circuit_open_until_ms = None;
            entry.consecutive_failures = 0;
            entry.ewma_rtt_ms = None;
        }
        self.reset_p2p_flap_state();
    }

    pub fn record_p2p_promoted(&mut self, now_ms: i64) {
        self.last_p2p_promoted_at_ms = Some(now_ms);
    }

    pub fn record_p2p_fallback(&mut self, now_ms: i64) {
        if let Some(promoted_at) = self.last_p2p_promoted_at_ms.take() {
            let tenure = now_ms.saturating_sub(promoted_at);
            if tenure < P2P_PREMATURE_FALLBACK_WINDOW_MS {
                self.p2p_flap_count = self.p2p_flap_count.saturating_add(1);
                let idx = (self.p2p_flap_count.saturating_sub(1) as usize)
                    .min(P2P_ANTI_FLAP_BACKOFF_MS.len() - 1);
                self.p2p_flap_cooldown_until_ms = Some(now_ms + P2P_ANTI_FLAP_BACKOFF_MS[idx]);
            } else if tenure >= P2P_STABLE_TENURE_RESET_MS {
                self.p2p_flap_count = 0;
                self.p2p_flap_cooldown_until_ms = None;
            }
        }
    }

    pub fn reset_p2p_flap_state(&mut self) {
        self.last_p2p_promoted_at_ms = None;
        self.p2p_flap_count = 0;
        self.p2p_flap_cooldown_until_ms = None;
    }

    pub fn p2p_flap_cooldown_remaining_ms(&self, now_ms: i64) -> u64 {
        self.p2p_flap_cooldown_until_ms
            .map(|until| until.saturating_sub(now_ms).max(0) as u64)
            .unwrap_or(0)
    }

    pub fn next_p2p_promotion_delay_ms_with_cooldown(&self, attempt: u32, now_ms: i64) -> u64 {
        let base = Self::next_p2p_promotion_delay_ms(attempt);
        base.max(self.p2p_flap_cooldown_remaining_ms(now_ms))
    }

    pub fn record_success(&mut self, route_id: &str, rtt_ms: u64) {
        let entry = self.health.entry(route_id.to_string()).or_default();
        entry.consecutive_failures = 0;
        entry.circuit_open_until_ms = None;
        entry.score = entry.score.saturating_add(10).min(100);
        entry.ewma_rtt_ms = Some(match entry.ewma_rtt_ms {
            Some(prev) => ((prev as f64) * 0.7 + (rtt_ms as f64) * 0.3).round() as u64,
            None => rtt_ms,
        });
    }

    pub fn record_failure(&mut self, route_id: &str, now_ms: i64) {
        let entry = self.health.entry(route_id.to_string()).or_default();
        entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
        entry.score = entry.score.saturating_sub(25);
        if entry.consecutive_failures >= ROUTE_CIRCUIT_FAILURE_THRESHOLD {
            entry.circuit_open_until_ms = Some(now_ms + ROUTE_CIRCUIT_OPEN_MS);
        }
    }

    pub fn health_snapshot(&self) -> HashMap<String, RouteHealth> {
        self.health.clone()
    }

    pub fn stagger_delay_ms(
        env: NetworkEnvironment,
        quality: NetworkQuality,
        recovering: bool,
    ) -> u64 {
        if recovering || quality == NetworkQuality::Poor {
            return 300;
        }
        if env == NetworkEnvironment::Cellular || quality == NetworkQuality::Degraded {
            return 600;
        }
        1200
    }

    /// P2P-first dynamic stagger for realtime reconnects and cold/warm route races.
    /// Returns 0ms when P2P is circuit-broken so fallback starts immediately without stalling UX.
    pub fn realtime_stagger_delay_ms(
        env: NetworkEnvironment,
        quality: NetworkQuality,
        recovering: bool,
        p2p_warm: bool,
        p2p_circuit_open: bool,
    ) -> u64 {
        if p2p_circuit_open {
            return 0;
        }
        if p2p_warm {
            return if quality == NetworkQuality::Poor { 900 } else { 1200 };
        }
        if recovering || quality == NetworkQuality::Poor {
            return 700;
        }
        if env == NetworkEnvironment::Cellular || quality == NetworkQuality::Degraded {
            return 900;
        }
        1200
    }

    pub fn p2p_observation_window_ms(env: NetworkEnvironment) -> u64 {
        if env == NetworkEnvironment::Wifi {
            0
        } else {
            P2P_CELLULAR_OBSERVATION_WINDOW_MS
        }
    }

    pub fn next_p2p_promotion_delay_ms(attempt: u32) -> u64 {
        let idx = (attempt as usize).min(P2P_PROMOTION_BACKOFF_MS.len() - 1);
        P2P_PROMOTION_BACKOFF_MS[idx]
    }

    pub fn should_attempt_p2p_promotion(
        &self,
        foreground: bool,
        env: NetworkEnvironment,
        constrained: bool,
        busy: bool,
    ) -> bool {
        if !foreground || constrained || busy || env == NetworkEnvironment::Offline || self.pinned_route {
            return false;
        }
        let has_p2p = self.routes.iter().any(|r| r.kind.is_p2p());
        if !has_p2p {
            return false;
        }
        !self.active_route().is_some_and(|r| r.kind.is_p2p())
    }

    pub fn record_traffic(
        &mut self,
        kind: ManagedRouteKind,
        p2p_path: Option<P2pPathKind>,
        bytes: u64,
    ) {
        let bucket = TrafficBucket::classify(kind, p2p_path);
        let entry = self.traffic.entry(bucket).or_default();
        entry.requests = entry.requests.saturating_add(1);
        entry.bytes = entry.bytes.saturating_add(bytes);
    }

    pub fn telemetry_snapshot(&self) -> RouteTelemetrySnapshot {
        let mut total_requests = 0u64;
        let mut total_bytes = 0u64;
        let mut p2p_direct_requests = 0u64;
        let mut public_relay_requests = 0u64;
        for (&bucket, counter) in &self.traffic {
            total_requests = total_requests.saturating_add(counter.requests);
            total_bytes = total_bytes.saturating_add(counter.bytes);
            if bucket == TrafficBucket::P2pDirect {
                p2p_direct_requests = p2p_direct_requests.saturating_add(counter.requests);
            }
            if bucket.is_public_relay() {
                public_relay_requests = public_relay_requests.saturating_add(counter.requests);
            }
        }
        let denom = if total_requests == 0 { 1.0 } else { total_requests as f64 };
        RouteTelemetrySnapshot {
            buckets: self.traffic.clone(),
            total_requests,
            total_bytes,
            p2p_direct_request_ratio: if total_requests == 0 { 0.0 } else { p2p_direct_requests as f64 / denom },
            public_relay_request_ratio: if total_requests == 0 { 0.0 } else { public_relay_requests as f64 / denom },
        }
    }

    pub fn plan(
        &self,
        env: NetworkEnvironment,
        quality: NetworkQuality,
        recovering: bool,
        now_ms: i64,
    ) -> RoutePlan {
        self.plan_with_p2p_state(env, quality, recovering, false, now_ms)
    }

    pub fn plan_with_p2p_state(
        &self,
        env: NetworkEnvironment,
        quality: NetworkQuality,
        recovering: bool,
        p2p_warm: bool,
        now_ms: i64,
    ) -> RoutePlan {
        let p2p_circuit_open = self
            .routes
            .iter()
            .find(|r| r.kind.is_p2p())
            .is_some_and(|r| self.is_circuit_open(&r.id, now_ms));
        let mut ordered = self.ordered_candidates(now_ms);
        if ordered.is_empty() {
            ordered = self.routes.clone();
        }
        let stagger_ms = Self::stagger_delay_ms(env, quality, recovering);
        let realtime_stagger_ms = Self::realtime_stagger_delay_ms(
            env,
            quality,
            recovering,
            p2p_warm,
            p2p_circuit_open,
        );
        let race_pair = if !self.pinned_route && ordered.len() >= 2 && ordered[0].kind.is_p2p() {
            ordered
                .iter()
                .skip(1)
                .find(|r| r.kind.is_https_fallback())
                .map(|fallback| (ordered[0].clone(), fallback.clone()))
        } else {
            None
        };
        RoutePlan {
            ordered_routes: ordered,
            race_pair,
            stagger_ms,
            realtime_stagger_ms,
            p2p_circuit_open,
            p2p_observation_window_ms: Self::p2p_observation_window_ms(env),
        }
    }

    /// Stability-gated, quality-compared, anti-flapping P2P upgrade policy.
    /// Requires 2 consecutive clean probes without sharp RTT regression and verifies P2P is
    /// competitive with (or rescues a degraded) active HTTPS route.
    pub fn evaluate_p2p_upgrade_gate(
        &self,
        env: NetworkEnvironment,
        p2p_path: P2pPathKind,
        probe_rtts_ms: &[u64],
        active_https_rtt_ms: Option<u64>,
        https_quality: NetworkQuality,
        now_ms: i64,
    ) -> P2pUpgradeDecision {
        let reject = |reason: &str, steady: Option<u64>, cooldown: u64| P2pUpgradeDecision {
            allowed: false,
            reason: reason.to_string(),
            steady_p2p_rtt_ms: steady,
            cooldown_remaining_ms: cooldown,
        };

        if self.pinned_route {
            return reject("route_pinned", None, 0);
        }
        let cooldown = self.p2p_flap_cooldown_remaining_ms(now_ms);
        if cooldown > 0 {
            return reject("anti_flap_cooldown", None, cooldown);
        }
        if let Some(active) = self.active_route()
            && active.kind.is_p2p()
        {
            return reject("already_on_p2p", None, 0);
        }
        if let Some(p2p) = self.routes.iter().find(|r| r.kind.is_p2p())
            && self.is_circuit_open(&p2p.id, now_ms)
        {
            return reject("p2p_circuit_open", None, 0);
        }
        if env != NetworkEnvironment::Wifi && !p2p_path.is_direct() {
            return reject("cellular_non_direct", None, 0);
        }
        if probe_rtts_ms.len() < P2P_STABILITY_REQUIRED_PROBES {
            return reject("insufficient_probes", probe_rtts_ms.last().copied(), 0);
        }

        let first = probe_rtts_ms[probe_rtts_ms.len() - 2];
        let steady = probe_rtts_ms[probe_rtts_ms.len() - 1];

        // Allow cold-start improvement (first >> steady), but reject sharp regression spikes.
        let allowed_regression = P2P_MAX_REGRESSION_JITTER_MS.max(first);
        if steady > first.saturating_add(allowed_regression) {
            return reject("unstable_jitter", Some(steady), 0);
        }

        let baseline_https_rtt = active_https_rtt_ms.or_else(|| {
            self.active_route()
                .and_then(|active| self.health.get(&active.id))
                .and_then(|h| h.ewma_rtt_ms)
        });

        let https_degraded = https_quality == NetworkQuality::Poor
            || baseline_https_rtt.is_some_and(|rtt| rtt >= P2P_HTTPS_DEGRADED_RTT_MS);

        if let Some(https_rtt) = baseline_https_rtt
            && https_rtt > 0
        {
            let max_allowed = if https_degraded {
                https_rtt.saturating_add(P2P_QUALITY_SLACK_MS)
            } else {
                let ratio_cap = ((https_rtt as f64) * P2P_QUALITY_RATIO_MAX).round() as u64;
                ratio_cap.max(https_rtt.saturating_add(P2P_QUALITY_SLACK_MS))
            };
            if steady > max_allowed {
                return reject("slower_than_https", Some(steady), 0);
            }
        } else if steady > P2P_MAX_STEADY_RTT_MS && https_quality != NetworkQuality::Poor {
            return reject("p2p_rtt_too_high", Some(steady), 0);
        }

        P2pUpgradeDecision {
            allowed: true,
            reason: if https_degraded {
                "rescue_degraded_https".to_string()
            } else if p2p_path.is_direct() {
                "stable_direct_p2p".to_string()
            } else {
                "stable_wifi_p2p".to_string()
            },
            steady_p2p_rtt_ms: Some(steady),
            cooldown_remaining_ms: 0,
        }
    }

    /// Make-before-break upgrade policy: when currently on HTTPS fallback, only promote to P2P
    /// on Wi-Fi or when P2P has achieved a direct path that is not significantly slower than HTTPS.
    pub fn should_upgrade_to_p2p(
        &self,
        env: NetworkEnvironment,
        p2p_path: P2pPathKind,
        p2p_rtt_ms: Option<u64>,
    ) -> bool {
        if self.pinned_route {
            return false;
        }
        let Some(active) = self.active_route() else {
            return false;
        };
        if active.kind.is_p2p() {
            return false;
        }
        if env != NetworkEnvironment::Wifi && !p2p_path.is_direct() {
            return false;
        }
        if let (Some(p2p_rtt), Some(https_rtt)) = (
            p2p_rtt_ms,
            self.health.get(&active.id).and_then(|h| h.ewma_rtt_ms),
        ) && https_rtt > 0
            && p2p_rtt > ((https_rtt as f64) * 1.2).round() as u64
        {
            return false;
        }
        true
    }

    fn ordered_candidates(&self, now_ms: i64) -> Vec<RouteDescriptor> {
        let mut available: Vec<RouteDescriptor> = self
            .routes
            .iter()
            .filter(|r| !self.is_circuit_open(&r.id, now_ms))
            .cloned()
            .collect();
        let mut tripped: Vec<RouteDescriptor> = self
            .routes
            .iter()
            .filter(|r| self.is_circuit_open(&r.id, now_ms))
            .cloned()
            .collect();

        let sort_group = |group: &mut Vec<RouteDescriptor>| {
            if !self.pinned_route
                && let Some(pos) = group.iter().position(|r| r.kind.is_p2p())
            {
                let p2p = group.remove(pos);
                group.sort_by(|a, b| self.route_priority_cmp(a, b));
                group.insert(0, p2p);
                return;
            }
            group.sort_by(|a, b| {
                let a_active = self.active_route_id.as_deref() == Some(a.id.as_str());
                let b_active = self.active_route_id.as_deref() == Some(b.id.as_str());
                b_active.cmp(&a_active).then_with(|| self.route_priority_cmp(a, b))
            });
        };

        sort_group(&mut available);
        sort_group(&mut tripped);
        available.extend(tripped);
        available
    }

    fn route_priority_cmp(&self, a: &RouteDescriptor, b: &RouteDescriptor) -> std::cmp::Ordering {
        let score_a = self.health.get(&a.id).map(|h| h.score).unwrap_or(80);
        let score_b = self.health.get(&b.id).map(|h| h.score).unwrap_or(80);
        score_b.cmp(&score_a)
    }

    fn is_circuit_open(&self, route_id: &str, now_ms: i64) -> bool {
        self.health
            .get(route_id)
            .and_then(|h| h.circuit_open_until_ms)
            .map(|until| now_ms < until)
            .unwrap_or(false)
    }
}

/// Staggered Happy Eyeballs async race: starts `primary` immediately; launches `fallback` after
/// `stagger` (or immediately on non-fatal primary failure); returns the first success.
pub async fn staggered_race<T, E, F1, F2, Fut1, Fut2>(
    stagger: Duration,
    is_fatal: impl Fn(&E) -> bool,
    primary: F1,
    fallback: F2,
) -> Result<T, E>
where
    F1: FnOnce() -> Fut1,
    F2: FnOnce() -> Fut2,
    Fut1: Future<Output = Result<T, E>>,
    Fut2: Future<Output = Result<T, E>>,
{
    let primary_fut = primary();
    tokio::pin!(primary_fut);

    select! {
        res = &mut primary_fut => {
            match res {
                Ok(val) => return Ok(val),
                Err(err) => {
                    if is_fatal(&err) {
                        return Err(err);
                    }
                    return fallback().await;
                }
            }
        }
        _ = tokio::time::sleep(stagger) => {}
    }

    let fallback_fut = fallback();
    tokio::pin!(fallback_fut);

    let mut primary_done = false;
    let mut fallback_done = false;
    let mut last_err: Option<E> = None;

    while !primary_done || !fallback_done {
        select! {
            res = &mut primary_fut, if !primary_done => {
                primary_done = true;
                match res {
                    Ok(val) => return Ok(val),
                    Err(err) => {
                        if is_fatal(&err) {
                            return Err(err);
                        }
                        last_err = Some(err);
                    }
                }
            }
            res = &mut fallback_fut, if !fallback_done => {
                fallback_done = true;
                match res {
                    Ok(val) => return Ok(val),
                    Err(err) => {
                        if is_fatal(&err) {
                            return Err(err);
                        }
                        last_err = Some(err);
                    }
                }
            }
        }
    }

    Err(last_err.expect("staggered_race exhausted without error"))
}
