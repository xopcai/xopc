use std::collections::VecDeque;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::cloud::evaluate_cloud_http_response;
use crate::director::{
    ManagedRouteKind, P2pPathKind, RouteDescriptor, RouteDirector, RoutePlan,
    RouteTelemetrySnapshot,
};
use crate::qos::{AdaptivePolicy, NetworkEnvironment, NetworkQuality, NetworkQualityEstimator, QualitySnapshot};
use crate::scheduler::{AdmissionDecision, PriorityScheduler, RequestPriority};
use crate::supervisor::{
    BlockedReason, ConnectingStage, ConnectionSupervisor, DisconnectDecision, NetworkStatus,
    ProbePlan, RouteKind, SupervisorAction, TopicCursorRegistry, TransportPhase, WakeupReason,
    classify_failure,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum NetEvent {
    TransportStateChanged {
        phase: TransportPhase,
        quality: NetworkQuality,
        #[serde(rename = "activeRouteId")]
        active_route_id: Option<String>,
        #[serde(rename = "ewmaRttMs")]
        ewma_rtt_ms: Option<u64>,
        policy: AdaptivePolicy,
    },
    QualityChanged {
        quality: NetworkQuality,
        policy: AdaptivePolicy,
    },
    RouteSwitched {
        #[serde(rename = "routeId")]
        route_id: String,
        url: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum NetCommand {
    SetProfile {
        routes: Vec<RouteDescriptor>,
        #[serde(rename = "activeRouteId")]
        active_route_id: Option<String>,
        #[serde(rename = "pinnedRoute", default)]
        pinned_route: bool,
    },
    UpdateOsState {
        environment: NetworkEnvironment,
        #[serde(default)]
        constrained: bool,
        #[serde(default = "default_true")]
        foreground: bool,
    },
    Wakeup {
        reason: WakeupReason,
    },
    RecordSample {
        #[serde(rename = "routeId")]
        route_id: Option<String>,
        #[serde(rename = "rttMs")]
        rtt_ms: Option<u64>,
        #[serde(default)]
        failed: bool,
    },
    PlanRoute {
        #[serde(default)]
        recovering: bool,
        #[serde(rename = "p2pWarm", default)]
        p2p_warm: bool,
    },
    ShouldUpgradeToP2p {
        #[serde(rename = "p2pPath")]
        p2p_path: P2pPathKind,
        #[serde(rename = "p2pRttMs")]
        p2p_rtt_ms: Option<u64>,
    },
    EvaluateP2pUpgradeGate {
        #[serde(rename = "p2pPath")]
        p2p_path: P2pPathKind,
        #[serde(rename = "probeRttsMs")]
        probe_rtts_ms: Vec<u64>,
        #[serde(rename = "activeHttpsRttMs")]
        active_https_rtt_ms: Option<u64>,
    },
    RecordP2pPromoted,
    RecordP2pFallback,
    PlanP2pPromotion {
        #[serde(default)]
        attempt: u32,
        #[serde(default)]
        constrained: bool,
        #[serde(default)]
        busy: bool,
    },
    RecordTraffic {
        #[serde(rename = "routeKind")]
        route_kind: ManagedRouteKind,
        #[serde(rename = "p2pPath")]
        p2p_path: Option<P2pPathKind>,
        #[serde(default)]
        bytes: u64,
    },
    GetRouteTelemetry,
    SetActiveRoute {
        #[serde(rename = "routeId")]
        route_id: String,
        pinned: Option<bool>,
    },
    BeginAttempt,
    UpdateStage {
        stage: ConnectingStage,
        generation: u64,
    },
    MarkConnected {
        generation: u64,
    },
    MarkStable {
        generation: u64,
    },
    RecordDisconnect {
        generation: u64,
        established: bool,
        #[serde(rename = "failedProbe", default)]
        failed_probe: bool,
        #[serde(rename = "httpStatus")]
        http_status: Option<u16>,
        #[serde(rename = "closeCode")]
        close_code: Option<u16>,
        #[serde(rename = "errorCode")]
        error_code: Option<String>,
        detail: Option<String>,
        #[serde(rename = "randomUnit", default = "default_half")]
        random_unit: f64,
    },
    PlanProbe {
        reason: WakeupReason,
    },
    AdmitRequest {
        #[serde(rename = "requestId")]
        request_id: String,
        priority: RequestPriority,
        #[serde(rename = "preferredTimeoutMs")]
        preferred_timeout_ms: Option<i64>,
    },
    CompleteRequest {
        #[serde(rename = "requestId")]
        request_id: String,
    },
    EvaluateCloudResponse {
        status: u16,
        #[serde(rename = "errorCode")]
        error_code: Option<String>,
        #[serde(rename = "retryAfterMs")]
        retry_after_ms: Option<i64>,
        #[serde(rename = "refreshedOnce", default)]
        refreshed_once: bool,
        #[serde(rename = "wakeAttempt", default)]
        wake_attempt: usize,
    },
    SubscribeTopic {
        topic: String,
        #[serde(rename = "afterSeq")]
        after_seq: Option<u64>,
    },
    UnsubscribeTopic {
        topic: String,
    },
    CommitTopicCursor {
        topic: String,
        seq: u64,
        #[serde(rename = "ownerGeneration")]
        owner_generation: u64,
    },
    HelloSubscriptions,
    PollEvents,
    Snapshot,
}

fn default_true() -> bool {
    true
}

fn default_half() -> f64 {
    0.5
}

pub fn system_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug)]
pub struct XopcNetRuntime {
    pub director: RouteDirector,
    pub qos: NetworkQualityEstimator,
    pub supervisor: ConnectionSupervisor,
    pub scheduler: PriorityScheduler,
    pub cursors: TopicCursorRegistry,
    pub environment: NetworkEnvironment,
    pub foreground: bool,
    events: VecDeque<NetEvent>,
}

impl Default for XopcNetRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl XopcNetRuntime {
    pub fn new() -> Self {
        Self {
            director: RouteDirector::default(),
            qos: NetworkQualityEstimator::default(),
            supervisor: ConnectionSupervisor::new(RouteKind::Remote, false),
            scheduler: PriorityScheduler::default(),
            cursors: TopicCursorRegistry::default(),
            environment: NetworkEnvironment::Other,
            foreground: true,
            events: VecDeque::with_capacity(64),
        }
    }

    pub fn execute(&mut self, cmd: NetCommand, now_ms: i64) -> Value {
        match cmd {
            NetCommand::SetProfile {
                routes,
                active_route_id,
                pinned_route,
            } => {
                self.director.configure(routes, active_route_id, pinned_route);
                self.sync_supervisor_route_kind();
                self.push_transport_event(now_ms);
                json!({ "ok": true, "activeRoute": self.director.active_route() })
            }
            NetCommand::UpdateOsState {
                environment,
                constrained,
                foreground,
            } => {
                let prev_env = self.environment;
                let prev_quality = self.qos.quality();
                self.environment = environment;
                self.foreground = foreground;
                if prev_env != environment && environment != NetworkEnvironment::Offline {
                    self.director.clear_circuits();
                }
                let next_quality = self.qos.set_environment(environment, constrained, now_ms);
                let net_status = match environment {
                    NetworkEnvironment::Offline => NetworkStatus::Offline,
                    _ => NetworkStatus::Online,
                };
                let action: SupervisorAction = self.supervisor.update_network(net_status, next_quality);
                if next_quality != prev_quality {
                    self.push_event(NetEvent::QualityChanged {
                        quality: next_quality,
                        policy: self.qos.policy(),
                    });
                }
                self.push_transport_event(now_ms);
                json!({
                    "ok": true,
                    "quality": next_quality,
                    "policy": self.qos.policy(),
                    "action": action,
                })
            }
            NetCommand::Wakeup { reason } => {
                let action = self.supervisor.receive_wakeup(reason, self.qos.quality());
                self.push_transport_event(now_ms);
                json!({ "ok": true, "action": action })
            }
            NetCommand::RecordSample {
                route_id,
                rtt_ms,
                failed,
            } => {
                let prev_quality = self.qos.quality();
                let next_quality = if failed {
                    if let Some(ref rid) = route_id {
                        self.director.record_failure(rid, now_ms);
                    }
                    self.qos.record_failure(now_ms)
                } else if let Some(rtt) = rtt_ms {
                    if let Some(ref rid) = route_id {
                        self.director.record_success(rid, rtt);
                    }
                    self.qos.record_rtt(rtt, now_ms)
                } else {
                    prev_quality
                };
                if next_quality != prev_quality {
                    self.push_event(NetEvent::QualityChanged {
                        quality: next_quality,
                        policy: self.qos.policy(),
                    });
                }
                json!({
                    "ok": true,
                    "quality": next_quality,
                    "policy": self.qos.policy(),
                })
            }
            NetCommand::PlanRoute {
                recovering,
                p2p_warm,
            } => {
                let plan: RoutePlan = self.director.plan_with_p2p_state(
                    self.environment,
                    self.qos.quality(),
                    recovering,
                    p2p_warm,
                    now_ms,
                );
                json!({ "ok": true, "plan": plan })
            }
            NetCommand::ShouldUpgradeToP2p {
                p2p_path,
                p2p_rtt_ms,
            } => {
                let upgrade =
                    self.director
                        .should_upgrade_to_p2p(self.environment, p2p_path, p2p_rtt_ms);
                json!({
                    "ok": true,
                    "upgrade": upgrade,
                    "observationWindowMs": RouteDirector::p2p_observation_window_ms(self.environment),
                })
            }
            NetCommand::EvaluateP2pUpgradeGate {
                p2p_path,
                probe_rtts_ms,
                active_https_rtt_ms,
            } => {
                let decision = self.director.evaluate_p2p_upgrade_gate(
                    self.environment,
                    p2p_path,
                    &probe_rtts_ms,
                    active_https_rtt_ms,
                    self.qos.quality(),
                    now_ms,
                );
                json!({
                    "ok": true,
                    "decision": decision,
                    "observationWindowMs": RouteDirector::p2p_observation_window_ms(self.environment),
                })
            }
            NetCommand::RecordP2pPromoted => {
                self.director.record_p2p_promoted(now_ms);
                json!({ "ok": true })
            }
            NetCommand::RecordP2pFallback => {
                self.director.record_p2p_fallback(now_ms);
                json!({
                    "ok": true,
                    "cooldownRemainingMs": self.director.p2p_flap_cooldown_remaining_ms(now_ms),
                })
            }
            NetCommand::PlanP2pPromotion {
                attempt,
                constrained,
                busy,
            } => {
                let cooldown = self.director.p2p_flap_cooldown_remaining_ms(now_ms);
                let should_attempt = cooldown == 0
                    && self.director.should_attempt_p2p_promotion(
                        self.foreground,
                        self.environment,
                        constrained,
                        busy,
                    );
                json!({
                    "ok": true,
                    "shouldAttempt": should_attempt,
                    "nextDelayMs": self.director.next_p2p_promotion_delay_ms_with_cooldown(attempt, now_ms),
                    "cooldownRemainingMs": cooldown,
                    "observationWindowMs": RouteDirector::p2p_observation_window_ms(self.environment),
                })
            }
            NetCommand::RecordTraffic {
                route_kind,
                p2p_path,
                bytes,
            } => {
                self.director.record_traffic(route_kind, p2p_path, bytes);
                let telemetry: RouteTelemetrySnapshot = self.director.telemetry_snapshot();
                json!({ "ok": true, "telemetry": telemetry })
            }
            NetCommand::GetRouteTelemetry => {
                let telemetry: RouteTelemetrySnapshot = self.director.telemetry_snapshot();
                json!({ "ok": true, "telemetry": telemetry })
            }
            NetCommand::SetActiveRoute { route_id, pinned } => {
                let switched = self.director.set_active_route(&route_id, pinned);
                if switched {
                    self.sync_supervisor_route_kind();
                    if let Some(route) = self.director.active_route().cloned() {
                        self.push_event(NetEvent::RouteSwitched {
                            route_id: route.id,
                            url: route.url,
                        });
                    }
                    self.push_transport_event(now_ms);
                }
                json!({ "ok": true, "switched": switched })
            }
            NetCommand::BeginAttempt => {
                self.supervisor.set_desired(true);
                let generation = self.supervisor.begin_attempt();
                self.push_transport_event(now_ms);
                json!({ "ok": true, "generation": generation })
            }
            NetCommand::UpdateStage { stage, generation } => {
                self.supervisor.update_stage(stage, generation);
                self.push_transport_event(now_ms);
                json!({ "ok": true })
            }
            NetCommand::MarkConnected { generation } => {
                let ok = self.supervisor.mark_connected(generation, now_ms);
                self.push_transport_event(now_ms);
                json!({ "ok": true, "connected": ok })
            }
            NetCommand::MarkStable { generation } => {
                let stable = self.supervisor.mark_stable_if_eligible(generation, now_ms);
                json!({ "ok": true, "stable": stable })
            }
            NetCommand::RecordDisconnect {
                generation,
                established,
                failed_probe,
                http_status,
                close_code,
                error_code,
                detail,
                random_unit,
            } => {
                let blocked: Option<BlockedReason> =
                    classify_failure(http_status, close_code, error_code.as_deref());
                let decision: DisconnectDecision = self.supervisor.record_disconnect(
                    generation,
                    established,
                    failed_probe,
                    blocked,
                    detail,
                    self.foreground,
                    now_ms,
                    random_unit,
                );
                self.push_transport_event(now_ms);
                json!({ "ok": true, "decision": decision })
            }
            NetCommand::PlanProbe { reason } => {
                let plan: Option<ProbePlan> = ProbePlan::for_wakeup(
                    reason,
                    self.supervisor.route_kind,
                    self.supervisor.effective_network(),
                    self.qos.quality(),
                    self.supervisor.is_p2p,
                );
                json!({ "ok": true, "plan": plan })
            }
            NetCommand::AdmitRequest {
                request_id,
                priority,
                preferred_timeout_ms,
            } => {
                let decision: AdmissionDecision = self.scheduler.try_admit(
                    &request_id,
                    priority,
                    self.qos.quality(),
                    self.supervisor.route_kind == RouteKind::Loopback,
                    preferred_timeout_ms,
                );
                json!({ "ok": true, "admission": decision })
            }
            NetCommand::CompleteRequest { request_id } => {
                self.scheduler.complete(&request_id);
                json!({ "ok": true })
            }
            NetCommand::EvaluateCloudResponse {
                status,
                error_code,
                retry_after_ms,
                refreshed_once,
                wake_attempt,
            } => {
                let action = evaluate_cloud_http_response(
                    status,
                    error_code.as_deref(),
                    retry_after_ms,
                    refreshed_once,
                    wake_attempt,
                );
                json!({ "ok": true, "cloudAction": action })
            }
            NetCommand::SubscribeTopic { topic, after_seq } => {
                let owner = self.cursors.subscribe(&topic, after_seq);
                json!({ "ok": true, "ownerGeneration": owner })
            }
            NetCommand::UnsubscribeTopic { topic } => {
                self.cursors.unsubscribe(&topic);
                json!({ "ok": true })
            }
            NetCommand::CommitTopicCursor {
                topic,
                seq,
                owner_generation,
            } => {
                let committed = self.cursors.commit(&topic, seq, owner_generation);
                json!({ "ok": true, "committed": committed })
            }
            NetCommand::HelloSubscriptions => {
                json!({ "ok": true, "subscriptions": self.cursors.hello_subscriptions() })
            }
            NetCommand::PollEvents => {
                let drained: Vec<NetEvent> = self.events.drain(..).collect();
                json!({ "ok": true, "events": drained })
            }
            NetCommand::Snapshot => {
                let qsnap: QualitySnapshot = self.qos.snapshot(now_ms);
                json!({
                    "ok": true,
                    "phase": self.supervisor.phase,
                    "generation": self.supervisor.generation,
                    "environment": self.environment,
                    "foreground": self.foreground,
                    "quality": qsnap,
                    "activeRoute": self.director.active_route(),
                    "routeHealth": self.director.health_snapshot(),
                    "routeTelemetry": self.director.telemetry_snapshot(),
                    "inFlight": self.scheduler.in_flight_count(),
                })
            }
        }
    }

    fn sync_supervisor_route_kind(&mut self) {
        if let Some(route) = self.director.active_route() {
            self.supervisor.is_p2p = route.kind.is_p2p();
            self.supervisor.route_kind = RouteKind::classify(&route.url, route.kind.is_p2p());
        }
    }

    fn push_transport_event(&mut self, now_ms: i64) {
        let qsnap = self.qos.snapshot(now_ms);
        self.push_event(NetEvent::TransportStateChanged {
            phase: self.supervisor.phase.clone(),
            quality: qsnap.quality,
            active_route_id: self.director.active_route().map(|r| r.id.clone()),
            ewma_rtt_ms: qsnap.ewma_rtt_ms,
            policy: qsnap.policy,
        });
    }

    fn push_event(&mut self, event: NetEvent) {
        if self.events.len() >= 128 {
            self.events.pop_front();
        }
        self.events.push_back(event);
    }
}
