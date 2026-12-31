pub mod cloud;
pub mod director;
pub mod qos;
pub mod runtime;
pub mod scheduler;
pub mod supervisor;

pub use cloud::{CLOUD_WAKE_BACKOFF_MS, CloudHttpAction, evaluate_cloud_http_response};
pub use director::{
    ManagedRouteKind, P2P_CELLULAR_OBSERVATION_WINDOW_MS, P2P_PROMOTION_BACKOFF_MS, P2pPathKind,
    RouteDescriptor, RouteDirector, RouteHealth, RoutePlan, RouteTelemetrySnapshot,
    RouteTrafficCounter, TrafficBucket, staggered_race,
};
pub use qos::{
    AdaptivePolicy, ImageCompressionTarget, NetworkEnvironment, NetworkQuality,
    NetworkQualityEstimator, QualitySnapshot,
};
pub use runtime::{NetCommand, NetEvent, XopcNetRuntime, system_now_ms};
pub use scheduler::{AdmissionDecision, PriorityScheduler, RequestBudget, RequestPriority};
pub use supervisor::{
    BlockedReason, ConnectingStage, ConnectionSupervisor, DisconnectDecision, NetworkStatus,
    ProbePlan, RouteKind, SubscriptionSyncState, SupervisorAction, TopicCursor,
    TopicCursorRegistry, TransportPhase, WakeupReason, classify_failure, compute_backoff_delay_ms,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn qos_downgrades_immediately_on_weak_network_and_pauses_p2() {
        let mut rt = XopcNetRuntime::new();
        rt.execute(
            NetCommand::UpdateOsState {
                environment: NetworkEnvironment::Cellular,
                constrained: false,
                foreground: true,
            },
            1_000,
        );
        assert_eq!(rt.qos.quality(), NetworkQuality::Good);

        // Simulate high-RTT weak network (950ms)
        rt.execute(
            NetCommand::RecordSample {
                route_id: Some("https-1".into()),
                rtt_ms: Some(950),
                failed: false,
            },
            1_500,
        );
        assert_eq!(rt.qos.quality(), NetworkQuality::Poor);
        let policy = rt.qos.policy();
        assert!(policy.pause_p2_background);
        assert_eq!(policy.image_target.max_dimension, 1280);
        assert_eq!(policy.image_target.target_bytes, 400 * 1024);
        assert_eq!(policy.upload_chunk_bytes, 128 * 1024);

        // P2 background request is deferred while P0 critical is still admitted
        let p2 = rt.scheduler.try_admit("bg-1", RequestPriority::P2Background, NetworkQuality::Poor, false, None);
        assert!(matches!(p2, AdmissionDecision::Defer { .. }));
        let p0 = rt.scheduler.try_admit("msg-1", RequestPriority::P0Critical, NetworkQuality::Poor, false, None);
        assert!(matches!(p0, AdmissionDecision::Admit { .. }));

        // Hysteresis prevents immediate upgrade before 10s stability window
        for step in 1..=6 {
            rt.qos.record_rtt(60, 1_500 + step * 500);
        }
        assert_eq!(rt.qos.quality(), NetworkQuality::Poor);

        // After 10s of stable low RTT, upgrades back to Good
        rt.qos.record_rtt(50, 12_000);
        assert_eq!(rt.qos.quality(), NetworkQuality::Good);
    }

    #[test]
    fn route_director_circuits_blackhole_primary_and_blocks_cellular_relay_upgrade() {
        let mut director = RouteDirector::default();
        director.configure(
            vec![
                RouteDescriptor {
                    id: "p2p".into(),
                    kind: ManagedRouteKind::P2p,
                    url: "xopc-p2p://abcd".into(),
                },
                RouteDescriptor {
                    id: "https".into(),
                    kind: ManagedRouteKind::XopcSecureLink,
                    url: "https://gw.xopc.ai".into(),
                },
            ],
            Some("p2p".into()),
            false,
        );

        // Healthy Wi-Fi plan races P2P vs HTTPS with 1200ms stagger
        let plan_wifi = director.plan(NetworkEnvironment::Wifi, NetworkQuality::Good, false, 1_000);
        assert_eq!(plan_wifi.stagger_ms, 1200);
        assert_eq!(plan_wifi.race_pair.as_ref().unwrap().0.id, "p2p");
        assert_eq!(plan_wifi.race_pair.as_ref().unwrap().1.id, "https");

        // Two consecutive P2P blackhole failures trip circuit breaker for 15s -> HTTPS becomes primary
        director.record_failure("p2p", 2_000);
        director.record_failure("p2p", 2_500);
        let plan_after_trip = director.plan(NetworkEnvironment::Cellular, NetworkQuality::Poor, true, 3_000);
        assert_eq!(plan_after_trip.ordered_routes[0].id, "https");
        assert_eq!(plan_after_trip.stagger_ms, 300);

        // Switch active to HTTPS; on cellular, P2P relay must NOT trigger upgrade
        director.set_active_route("https", Some(false));
        director.record_success("https", 120);
        assert!(!director.should_upgrade_to_p2p(NetworkEnvironment::Cellular, P2pPathKind::Relay, Some(100)));
        // Direct IPv6 faster than HTTPS DOES upgrade
        assert!(director.should_upgrade_to_p2p(NetworkEnvironment::Cellular, P2pPathKind::DirectIpv6, Some(90)));
        // Direct path much slower than HTTPS (>1.2x) does NOT upgrade
        assert!(!director.should_upgrade_to_p2p(NetworkEnvironment::Cellular, P2pPathKind::DirectIpv6, Some(220)));
    }

    #[tokio::test]
    async fn staggered_race_falls_back_when_primary_stalls() {
        let winner = staggered_race(
            Duration::from_millis(20),
            |_: &&str| false,
            || async {
                tokio::time::sleep(Duration::from_millis(200)).await;
                Ok::<_, &str>("p2p")
            },
            || async {
                tokio::time::sleep(Duration::from_millis(5)).await;
                Ok::<_, &str>("https")
            },
        )
        .await;
        assert_eq!(winner, Ok("https"));
    }

    #[test]
    fn supervisor_adapts_probe_timeouts_and_tracks_hello_subscriptions() {
        let mut rt = XopcNetRuntime::new();
        rt.execute(
            NetCommand::SubscribeTopic {
                topic: "sessions".into(),
                after_seq: Some(12),
            },
            1_000,
        );
        let hello = rt.execute(NetCommand::HelloSubscriptions, 1_000);
        assert_eq!(hello["subscriptions"][0]["topic"], "sessions");
        assert_eq!(hello["subscriptions"][0]["afterSeq"], 12);

        // Weak network widens quick probe timeout to 8000ms and enables miss tolerance
        rt.qos.record_rtt(1_200, 1_100);
        let probe_res = rt.execute(
            NetCommand::PlanProbe {
                reason: WakeupReason::NetworkChanged,
            },
            1_200,
        );
        assert_eq!(probe_res["plan"]["remoteSilentFloorMs"], 4000);
        assert_eq!(probe_res["plan"]["toleratesMiss"], true);
    }

    #[test]
    fn request_budget_bounds_retries_and_cloud_wake_respects_retry_after() {
        let mut budget = RequestBudget::new("r1".into(), RequestPriority::P0Critical, 1_000, 10_000, 3);
        assert_eq!(budget.next_attempt_timeout_ms(1_000, 6_000), Some(6_000));
        assert_eq!(budget.next_attempt_timeout_ms(7_000, 6_000), Some(4_000));
        assert_eq!(budget.next_attempt_timeout_ms(10_800, 6_000), None);

        assert_eq!(
            evaluate_cloud_http_response(503, Some("instance_waking"), Some(1_500), false, 0),
            CloudHttpAction::WakeRetryAfter {
                delay_ms: 1_500,
                attempt: 1,
            }
        );
        assert_eq!(
            evaluate_cloud_http_response(401, None, None, false, 0),
            CloudHttpAction::RefreshAccessTokenOnce
        );
        assert_eq!(
            evaluate_cloud_http_response(402, Some("insufficient_credits"), None, false, 0),
            CloudHttpAction::MarkInsufficientCredits
        );
    }

    #[test]
    fn p2p_first_plan_dynamic_stagger_promotion_backoff_and_traffic_telemetry() {
        let mut rt = XopcNetRuntime::new();
        rt.execute(
            NetCommand::SetProfile {
                routes: vec![
                    RouteDescriptor {
                        id: "p2p".into(),
                        kind: ManagedRouteKind::P2p,
                        url: "xopc-p2p://abcd".into(),
                    },
                    RouteDescriptor {
                        id: "frp".into(),
                        kind: ManagedRouteKind::XopcSecureLink,
                        url: "https://gw.frp.xopc.ai".into(),
                    },
                ],
                active_route_id: Some("frp".into()),
                pinned_route: false,
            },
            1_000,
        );
        rt.execute(
            NetCommand::UpdateOsState {
                environment: NetworkEnvironment::Cellular,
                constrained: false,
                foreground: true,
            },
            1_000,
        );

        // Cold cellular P2P gets 900ms realtime stagger (not 300ms) and 2000ms observation window
        let cold_plan = rt.execute(
            NetCommand::PlanRoute {
                recovering: false,
                p2p_warm: false,
            },
            1_000,
        );
        assert_eq!(cold_plan["plan"]["realtimeStaggerMs"], 900);
        assert_eq!(cold_plan["plan"]["p2pCircuitOpen"], false);
        assert_eq!(cold_plan["plan"]["p2pObservationWindowMs"], P2P_CELLULAR_OBSERVATION_WINDOW_MS);

        // Warm P2P gets 1200ms realtime stagger
        let warm_plan = rt.execute(
            NetCommand::PlanRoute {
                recovering: false,
                p2p_warm: true,
            },
            1_000,
        );
        assert_eq!(warm_plan["plan"]["realtimeStaggerMs"], 1200);

        // Tripping P2P circuit drops realtimeStaggerMs to 0ms and orders FRP first
        rt.execute(
            NetCommand::RecordSample {
                route_id: Some("p2p".into()),
                rtt_ms: None,
                failed: true,
            },
            1_100,
        );
        rt.execute(
            NetCommand::RecordSample {
                route_id: Some("p2p".into()),
                rtt_ms: None,
                failed: true,
            },
            1_200,
        );
        let tripped_plan = rt.execute(
            NetCommand::PlanRoute {
                recovering: true,
                p2p_warm: false,
            },
            1_300,
        );
        assert_eq!(tripped_plan["plan"]["p2pCircuitOpen"], true);
        assert_eq!(tripped_plan["plan"]["realtimeStaggerMs"], 0);
        assert_eq!(tripped_plan["plan"]["orderedRoutes"][0]["id"], "frp");

        // Promotion plan respects foreground/constrained/busy guards and escalates backoff
        let promo_ok = rt.execute(
            NetCommand::PlanP2pPromotion {
                attempt: 0,
                constrained: false,
                busy: false,
            },
            1_300,
        );
        assert_eq!(promo_ok["shouldAttempt"], true);
        assert_eq!(promo_ok["nextDelayMs"], 30_000);

        let promo_busy = rt.execute(
            NetCommand::PlanP2pPromotion {
                attempt: 2,
                constrained: false,
                busy: true,
            },
            1_300,
        );
        assert_eq!(promo_busy["shouldAttempt"], false);
        assert_eq!(promo_busy["nextDelayMs"], 180_000);

        // Traffic telemetry tracks p2p_direct vs p2p_relay vs frp
        rt.execute(
            NetCommand::RecordTraffic {
                route_kind: ManagedRouteKind::P2p,
                p2p_path: Some(P2pPathKind::DirectLan),
                bytes: 4096,
            },
            1_400,
        );
        rt.execute(
            NetCommand::RecordTraffic {
                route_kind: ManagedRouteKind::XopcSecureLink,
                p2p_path: None,
                bytes: 1024,
            },
            1_500,
        );
        let telemetry = rt.execute(NetCommand::GetRouteTelemetry, 1_500);
        assert_eq!(telemetry["telemetry"]["totalRequests"], 2);
        assert_eq!(telemetry["telemetry"]["totalBytes"], 5120);
        assert_eq!(telemetry["telemetry"]["p2pDirectRequestRatio"], 0.5);
        assert_eq!(telemetry["telemetry"]["publicRelayRequestRatio"], 0.5);
    }
}
