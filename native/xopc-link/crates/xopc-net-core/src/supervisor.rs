use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use url::Url;

use crate::qos::{AdaptivePolicy, NetworkQuality};

pub const BASE_BACKOFF_DELAY_MS: i64 = 1_000;
pub const MAX_BACKOFF_DELAY_MS: i64 = 300_000;
pub const FOREGROUND_MAX_BACKOFF_DELAY_MS: i64 = 15_000;
pub const SESSION_LOSS_DELAY_MS: i64 = 250;
pub const STABILITY_RESET_AFTER_MS: i64 = 30_000;
pub const FOREGROUND_PROBE_TIMEOUT_MS: i64 = 15_000;
pub const LONG_RESUME_LOCAL_PROBE_TIMEOUT_MS: i64 = 1_500;
pub const SILENT_CHECK_AFTER_MS: i64 = 500;
pub const SILENT_RECHECK_EVERY_MS: i64 = 1_000;
pub const LONG_BACKGROUND_THRESHOLD_MS: i64 = 30_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkStatus {
    Unknown,
    Offline,
    Online,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectingStage {
    Preparing,
    Opening,
    Synchronizing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlockedReason {
    Authentication,
    Configuration,
    Permission,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum TransportPhase {
    Available,
    Offline,
    Connecting {
        stage: ConnectingStage,
    },
    Backoff {
        attempt: u32,
        #[serde(rename = "retryAtMs")]
        retry_at_ms: Option<i64>,
        reason: Option<String>,
    },
    Connected,
    Blocked {
        reason: BlockedReason,
    },
}

impl TransportPhase {
    pub fn is_blocked(&self) -> bool {
        matches!(self, Self::Blocked { .. })
    }

    pub fn is_backoff(&self) -> bool {
        matches!(self, Self::Backoff { .. })
    }

    pub fn is_connecting(&self) -> bool {
        matches!(self, Self::Connecting { .. })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RouteKind {
    Loopback,
    Lan,
    Remote,
}

impl RouteKind {
    pub fn answers_quickly(self) -> bool {
        matches!(self, Self::Loopback | Self::Lan)
    }

    pub fn classify(url: &str, is_p2p: bool) -> Self {
        if is_p2p || url.to_ascii_lowercase().starts_with("xopc-p2p://") {
            return Self::Remote;
        }
        let Ok(parsed) = Url::parse(url) else {
            return Self::Remote;
        };
        let Some(host) = parsed.host_str() else {
            return Self::Remote;
        };
        let bare = host.trim_matches(['[', ']']).to_ascii_lowercase();
        if bare == "localhost"
            || bare.ends_with(".localhost")
            || bare == "127.0.0.1"
            || bare == "::1"
            || bare == "0:0:0:0:0:0:0:1"
            || bare.starts_with("127.")
        {
            return Self::Loopback;
        }
        if bare.ends_with(".local") || !bare.contains('.') {
            if bare.contains(':') {
                if bare.starts_with("fe80:") || bare.starts_with("fc") || bare.starts_with("fd") {
                    return Self::Lan;
                }
                return Self::Remote;
            }
            return Self::Lan;
        }
        if let Some(octets) = parse_ipv4(&bare) {
            let (a, b) = (octets[0], octets[1]);
            if a == 10
                || (a == 100 && (64..=127).contains(&b))
                || (a == 172 && (16..=31).contains(&b))
                || (a == 192 && b == 168)
                || (a == 169 && b == 254)
            {
                return Self::Lan;
            }
        }
        Self::Remote
    }

    pub fn resolve_network_status(os_status: NetworkStatus, route_kind: Self) -> NetworkStatus {
        if os_status == NetworkStatus::Offline && route_kind == Self::Loopback {
            return NetworkStatus::Unknown;
        }
        os_status
    }
}

fn parse_ipv4(host: &str) -> Option<[u8; 4]> {
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut out = [0u8; 4];
    for (idx, part) in parts.into_iter().enumerate() {
        out[idx] = part.parse::<u8>().ok()?;
    }
    Some(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WakeupReason {
    ApplicationActive,
    ApplicationActiveProbe,
    ApplicationActiveLong,
    CredentialsChanged,
    NetworkChanged,
    RetryRequested,
    ApplicationFocused,
}

impl WakeupReason {
    pub fn resets_retry_backoff(self) -> bool {
        matches!(
            self,
            Self::ApplicationActive
                | Self::ApplicationActiveProbe
                | Self::ApplicationActiveLong
                | Self::NetworkChanged
                | Self::RetryRequested
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbePlan {
    pub timeout_ms: i64,
    pub tolerates_miss: bool,
    pub silent_check_after_ms: Option<i64>,
    pub silent_recheck_every_ms: i64,
    pub remote_silent_floor_ms: Option<i64>,
    pub is_long_resume: bool,
}

impl ProbePlan {
    pub fn for_wakeup(
        reason: WakeupReason,
        route_kind: RouteKind,
        network_status: NetworkStatus,
        quality: NetworkQuality,
        is_p2p: bool,
    ) -> Option<Self> {
        let policy = AdaptivePolicy::for_quality(quality);
        let quick_ms = policy.quick_probe_timeout_ms;
        let silent_floor = if route_kind.answers_quickly() {
            None
        } else {
            Some(policy.remote_silent_floor_ms)
        };
        match reason {
            WakeupReason::ApplicationActive => Some(Self {
                timeout_ms: FOREGROUND_PROBE_TIMEOUT_MS,
                tolerates_miss: true,
                silent_check_after_ms: None,
                silent_recheck_every_ms: SILENT_RECHECK_EVERY_MS,
                remote_silent_floor_ms: None,
                is_long_resume: false,
            }),
            WakeupReason::ApplicationActiveLong => Some(Self {
                timeout_ms: if route_kind.answers_quickly() {
                    LONG_RESUME_LOCAL_PROBE_TIMEOUT_MS
                } else {
                    quick_ms
                },
                tolerates_miss: policy.tolerate_probe_miss,
                silent_check_after_ms: Some(SILENT_CHECK_AFTER_MS),
                silent_recheck_every_ms: SILENT_RECHECK_EVERY_MS,
                remote_silent_floor_ms: silent_floor,
                is_long_resume: true,
            }),
            WakeupReason::ApplicationActiveProbe | WakeupReason::RetryRequested => {
                let timeout = if reason == WakeupReason::RetryRequested
                    || route_kind.answers_quickly()
                    || is_p2p
                {
                    quick_ms
                } else {
                    FOREGROUND_PROBE_TIMEOUT_MS
                };
                Some(Self {
                    timeout_ms: timeout,
                    tolerates_miss: policy.tolerate_probe_miss,
                    silent_check_after_ms: Some(SILENT_CHECK_AFTER_MS),
                    silent_recheck_every_ms: SILENT_RECHECK_EVERY_MS,
                    remote_silent_floor_ms: silent_floor,
                    is_long_resume: false,
                })
            }
            WakeupReason::NetworkChanged => {
                let timeout = if network_status == NetworkStatus::Offline
                    || route_kind.answers_quickly()
                    || is_p2p
                {
                    quick_ms
                } else {
                    FOREGROUND_PROBE_TIMEOUT_MS
                };
                Some(Self {
                    timeout_ms: timeout,
                    tolerates_miss: policy.tolerate_probe_miss,
                    silent_check_after_ms: Some(SILENT_CHECK_AFTER_MS),
                    silent_recheck_every_ms: SILENT_RECHECK_EVERY_MS,
                    remote_silent_floor_ms: silent_floor,
                    is_long_resume: false,
                })
            }
            WakeupReason::CredentialsChanged | WakeupReason::ApplicationFocused => None,
        }
    }
}

pub fn compute_backoff_delay_ms(
    failure_count: u32,
    established: bool,
    random_unit: f64,
    foreground: bool,
) -> i64 {
    let clamped = random_unit.clamp(0.0, 1.0);
    if established && failure_count == 0 {
        return ((SESSION_LOSS_DELAY_MS as f64) * (0.5 + clamped * 0.5)).round() as i64;
    }
    let exp = (failure_count.saturating_add(1)).min(20);
    let max_delay = if foreground {
        FOREGROUND_MAX_BACKOFF_DELAY_MS
    } else {
        MAX_BACKOFF_DELAY_MS
    };
    let ceiling = max_delay.min(BASE_BACKOFF_DELAY_MS.saturating_mul(1i64 << exp));
    let half = (ceiling as f64) / 2.0;
    (half + half * clamped).round() as i64
}

pub fn classify_failure(
    http_status: Option<u16>,
    close_code: Option<u16>,
    error_code: Option<&str>,
) -> Option<BlockedReason> {
    if let Some(code) = close_code {
        match code {
            4401 | 4403 => return Some(BlockedReason::Authentication),
            4409 => return Some(BlockedReason::Unsupported),
            1009 | 4400 => return Some(BlockedReason::Configuration),
            _ => {}
        }
    }
    if let Some(status) = http_status {
        match status {
            401..=403 => return Some(BlockedReason::Authentication),
            426 => return Some(BlockedReason::Unsupported),
            _ => {}
        }
    }
    if let Some(raw) = error_code {
        match raw.trim().to_ascii_uppercase().as_str() {
            "DEVICE_AUTH_DENIED"
            | "INVALID_REALTIME_TICKET"
            | "NOT_PAIRED"
            | "GATEWAY_IDENTITY_MISMATCH"
            | "UNAUTHORIZED"
            | "FORBIDDEN"
            | "INSUFFICIENT_CREDITS" => return Some(BlockedReason::Authentication),
            "CLIENT_UPDATE_REQUIRED" | "GATEWAY_UPDATE_REQUIRED" => {
                return Some(BlockedReason::Unsupported)
            }
            _ => {}
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum SupervisorAction {
    None,
    ProbeLiveSocket {
        reason: WakeupReason,
        plan: ProbePlan,
    },
    WakeForReconnect {
        #[serde(rename = "resetBackoff")]
        reset_backoff: bool,
        #[serde(rename = "ignoreOffline")]
        ignore_offline: bool,
    },
    ParkOffline,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "decision", rename_all = "snake_case")]
pub enum DisconnectDecision {
    IgnoredStaleGeneration,
    ParkedOffline,
    ParkedBlocked { reason: BlockedReason },
    ReconnectImmediately,
    Backoff {
        #[serde(rename = "delayMs")]
        delay_ms: i64,
        attempt: u32,
    },
}

#[derive(Debug, Clone)]
pub struct ConnectionSupervisor {
    pub route_kind: RouteKind,
    pub is_p2p: bool,
    pub desired: bool,
    pub raw_network: NetworkStatus,
    pub phase: TransportPhase,
    pub generation: u64,
    pub failure_count: u32,
    pub attempt: u32,
    pub connected_at_ms: Option<i64>,
    pub is_stable_connected: bool,
    pub last_failure: Option<String>,
    pub ignore_offline_next: bool,
}

impl ConnectionSupervisor {
    pub fn new(route_kind: RouteKind, is_p2p: bool) -> Self {
        Self {
            route_kind,
            is_p2p,
            desired: false,
            raw_network: NetworkStatus::Unknown,
            phase: TransportPhase::Available,
            generation: 0,
            failure_count: 0,
            attempt: 0,
            connected_at_ms: None,
            is_stable_connected: false,
            last_failure: None,
            ignore_offline_next: false,
        }
    }

    pub fn effective_network(&self) -> NetworkStatus {
        RouteKind::resolve_network_status(self.raw_network, self.route_kind)
    }

    pub fn set_desired(&mut self, desired: bool) {
        self.desired = desired;
        if !desired {
            self.generation += 1;
            self.failure_count = 0;
            self.attempt = 0;
            self.connected_at_ms = None;
            self.is_stable_connected = false;
            self.ignore_offline_next = false;
            self.phase = TransportPhase::Available;
        }
    }

    pub fn update_network(
        &mut self,
        status: NetworkStatus,
        quality: NetworkQuality,
    ) -> SupervisorAction {
        let prev = self.effective_network();
        self.raw_network = status;
        let next = self.effective_network();
        match &self.phase {
            TransportPhase::Connected => {
                if let Some(plan) = ProbePlan::for_wakeup(
                    WakeupReason::NetworkChanged,
                    self.route_kind,
                    next,
                    quality,
                    self.is_p2p,
                ) {
                    return SupervisorAction::ProbeLiveSocket {
                        reason: WakeupReason::NetworkChanged,
                        plan,
                    };
                }
                SupervisorAction::None
            }
            TransportPhase::Offline => {
                if next == NetworkStatus::Offline {
                    return SupervisorAction::None;
                }
                self.reset_backoff();
                SupervisorAction::WakeForReconnect {
                    reset_backoff: true,
                    ignore_offline: false,
                }
            }
            TransportPhase::Backoff { .. } => {
                if next == NetworkStatus::Offline {
                    self.phase = TransportPhase::Offline;
                    return SupervisorAction::ParkOffline;
                }
                if prev != next || next == NetworkStatus::Online {
                    self.reset_backoff();
                    return SupervisorAction::WakeForReconnect {
                        reset_backoff: true,
                        ignore_offline: false,
                    };
                }
                SupervisorAction::None
            }
            TransportPhase::Blocked { .. } => SupervisorAction::None,
            TransportPhase::Available | TransportPhase::Connecting { .. } => {
                if next == NetworkStatus::Offline && !self.ignore_offline_next {
                    SupervisorAction::ParkOffline
                } else {
                    SupervisorAction::None
                }
            }
        }
    }

    pub fn receive_wakeup(
        &mut self,
        reason: WakeupReason,
        quality: NetworkQuality,
    ) -> SupervisorAction {
        if reason == WakeupReason::ApplicationFocused {
            return SupervisorAction::None;
        }
        match self.phase.clone() {
            TransportPhase::Connected => {
                if let Some(plan) = ProbePlan::for_wakeup(
                    reason,
                    self.route_kind,
                    self.effective_network(),
                    quality,
                    self.is_p2p,
                ) {
                    return SupervisorAction::ProbeLiveSocket { reason, plan };
                }
                SupervisorAction::None
            }
            TransportPhase::Blocked { reason: blocked } => {
                if reason == WakeupReason::RetryRequested
                    || (reason == WakeupReason::CredentialsChanged
                        && blocked == BlockedReason::Authentication)
                {
                    self.phase = TransportPhase::Available;
                    self.last_failure = None;
                    self.reset_backoff();
                    let ignore_offline = reason == WakeupReason::RetryRequested;
                    self.ignore_offline_next = ignore_offline;
                    return SupervisorAction::WakeForReconnect {
                        reset_backoff: true,
                        ignore_offline,
                    };
                }
                SupervisorAction::None
            }
            TransportPhase::Offline | TransportPhase::Backoff { .. } => {
                let is_offline = self.phase == TransportPhase::Offline;
                if reason == WakeupReason::RetryRequested {
                    self.reset_backoff();
                    self.ignore_offline_next = true;
                    return SupervisorAction::WakeForReconnect {
                        reset_backoff: true,
                        ignore_offline: true,
                    };
                }
                if !reason.resets_retry_backoff()
                    || (is_offline && self.effective_network() == NetworkStatus::Offline)
                {
                    return SupervisorAction::None;
                }
                self.reset_backoff();
                SupervisorAction::WakeForReconnect {
                    reset_backoff: true,
                    ignore_offline: false,
                }
            }
            TransportPhase::Available | TransportPhase::Connecting { .. } => {
                if reason == WakeupReason::RetryRequested {
                    self.reset_backoff();
                    self.ignore_offline_next = true;
                    return SupervisorAction::WakeForReconnect {
                        reset_backoff: true,
                        ignore_offline: true,
                    };
                }
                if reason == WakeupReason::ApplicationActiveLong && self.phase.is_connecting() {
                    self.reset_backoff();
                    return SupervisorAction::WakeForReconnect {
                        reset_backoff: true,
                        ignore_offline: false,
                    };
                }
                SupervisorAction::None
            }
        }
    }

    pub fn begin_attempt(&mut self) -> u64 {
        self.generation += 1;
        self.attempt = self.failure_count + 1;
        self.connected_at_ms = None;
        self.is_stable_connected = false;
        self.ignore_offline_next = false;
        self.phase = TransportPhase::Connecting {
            stage: ConnectingStage::Preparing,
        };
        self.generation
    }

    pub fn update_stage(&mut self, stage: ConnectingStage, generation: u64) {
        if generation == self.generation && self.phase.is_connecting() {
            self.phase = TransportPhase::Connecting { stage };
        }
    }

    pub fn mark_connected(&mut self, generation: u64, now_ms: i64) -> bool {
        if generation != self.generation {
            return false;
        }
        self.connected_at_ms = Some(now_ms);
        self.is_stable_connected = false;
        self.last_failure = None;
        self.phase = TransportPhase::Connected;
        true
    }

    pub fn mark_stable_if_eligible(&mut self, generation: u64, now_ms: i64) -> bool {
        if generation != self.generation || self.phase != TransportPhase::Connected {
            return false;
        }
        let Some(connected_at) = self.connected_at_ms else {
            return false;
        };
        if now_ms - connected_at < STABILITY_RESET_AFTER_MS {
            return false;
        }
        self.is_stable_connected = true;
        self.failure_count = 0;
        true
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_disconnect(
        &mut self,
        generation: u64,
        established: bool,
        failed_probe: bool,
        blocked_reason: Option<BlockedReason>,
        detail: Option<String>,
        foreground: bool,
        now_ms: i64,
        random_unit: f64,
    ) -> DisconnectDecision {
        if generation != self.generation {
            return DisconnectDecision::IgnoredStaleGeneration;
        }
        let stable = established
            && self
                .connected_at_ms
                .map(|at| now_ms - at >= STABILITY_RESET_AFTER_MS)
                .unwrap_or(false);
        self.connected_at_ms = None;
        self.is_stable_connected = false;

        if established {
            self.last_failure = None;
            if stable {
                self.failure_count = 0;
            }
        } else {
            self.last_failure = detail.clone();
        }

        if let Some(reason) = blocked_reason {
            self.last_failure = detail;
            self.phase = TransportPhase::Blocked { reason };
            return DisconnectDecision::ParkedBlocked { reason };
        }
        if failed_probe {
            self.reset_backoff();
            if self.effective_network() == NetworkStatus::Offline {
                self.ignore_offline_next = true;
            }
            self.phase = TransportPhase::Connecting {
                stage: ConnectingStage::Preparing,
            };
            return DisconnectDecision::ReconnectImmediately;
        }
        if self.effective_network() == NetworkStatus::Offline && !self.ignore_offline_next {
            self.phase = TransportPhase::Offline;
            return DisconnectDecision::ParkedOffline;
        }

        let delay_ms = compute_backoff_delay_ms(
            self.failure_count,
            established,
            random_unit,
            foreground,
        );
        self.failure_count += 1;
        self.attempt = self.failure_count;
        self.phase = TransportPhase::Backoff {
            attempt: self.attempt,
            retry_at_ms: Some(now_ms + delay_ms),
            reason: self.last_failure.clone(),
        };
        DisconnectDecision::Backoff {
            delay_ms,
            attempt: self.attempt,
        }
    }

    pub fn reset_backoff(&mut self) {
        self.failure_count = 0;
        self.attempt = 0;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubscriptionSyncState {
    Empty,
    Cached,
    Synchronizing,
    Live,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopicCursor {
    pub topic: String,
    pub cursor: u64,
    pub owner_generation: u64,
    pub sync_state: SubscriptionSyncState,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct TopicCursorRegistry {
    next_owner: u64,
    entries: BTreeMap<String, TopicCursor>,
}

impl TopicCursorRegistry {
    pub fn subscribe(&mut self, topic: &str, after_seq: Option<u64>) -> u64 {
        self.next_owner += 1;
        let owner = self.next_owner;
        let prev_cursor = self.entries.get(topic).map(|e| e.cursor).unwrap_or(0);
        let cursor = after_seq.unwrap_or(prev_cursor).max(prev_cursor);
        self.entries.insert(
            topic.to_string(),
            TopicCursor {
                topic: topic.to_string(),
                cursor,
                owner_generation: owner,
                sync_state: SubscriptionSyncState::Synchronizing,
                error: None,
            },
        );
        owner
    }

    pub fn unsubscribe(&mut self, topic: &str) {
        self.entries.remove(topic);
    }

    pub fn commit(&mut self, topic: &str, seq: u64, owner_generation: u64) -> bool {
        let Some(entry) = self.entries.get_mut(topic) else {
            return false;
        };
        if entry.owner_generation != owner_generation || seq <= entry.cursor {
            return false;
        }
        entry.cursor = seq;
        true
    }

    pub fn mark_live(&mut self, topic: &str, cursor: Option<u64>) -> bool {
        let Some(entry) = self.entries.get_mut(topic) else {
            return false;
        };
        if let Some(c) = cursor {
            entry.cursor = entry.cursor.max(c);
        }
        entry.sync_state = SubscriptionSyncState::Live;
        entry.error = None;
        true
    }

    pub fn mark_gap(&mut self, topic: &str, recoverable: bool) -> bool {
        let Some(entry) = self.entries.get_mut(topic) else {
            return false;
        };
        if !recoverable {
            entry.cursor = 0;
        }
        entry.sync_state = if entry.cursor > 0 {
            SubscriptionSyncState::Cached
        } else {
            SubscriptionSyncState::Empty
        };
        entry.error = Some("REALTIME_GAP".to_string());
        true
    }

    pub fn hello_subscriptions(&self) -> Vec<serde_json::Value> {
        self.entries
            .values()
            .map(|entry| {
                let mut obj = serde_json::json!({
                    "topic": entry.topic,
                    "view": "compact"
                });
                if entry.cursor > 0 {
                    obj["afterSeq"] = serde_json::json!(entry.cursor);
                }
                obj
            })
            .collect()
    }
}
