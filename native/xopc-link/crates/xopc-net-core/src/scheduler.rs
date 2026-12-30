use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::qos::{AdaptivePolicy, NetworkQuality};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RequestPriority {
    /// Interactive critical path: realtime handshake/ping, chat.send, abort, approvals, 401 refresh.
    P0Critical,
    /// Visible screen data: active conversation history, active run, foreground uploads.
    P1Visible,
    /// Background refreshes: sidebar list, overview, avatars, model/capability prewarm.
    P2Background,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestBudget {
    pub request_id: String,
    pub priority: RequestPriority,
    pub started_at_ms: i64,
    pub deadline_at_ms: i64,
    pub max_attempts: u32,
    pub attempts_used: u32,
}

impl RequestBudget {
    pub fn new(
        request_id: String,
        priority: RequestPriority,
        now_ms: i64,
        total_budget_ms: i64,
        max_attempts: u32,
    ) -> Self {
        Self {
            request_id,
            priority,
            started_at_ms: now_ms,
            deadline_at_ms: now_ms + total_budget_ms.max(1_000),
            max_attempts: max_attempts.max(1),
            attempts_used: 0,
        }
    }

    pub fn remaining_ms(&self, now_ms: i64) -> i64 {
        (self.deadline_at_ms - now_ms).max(0)
    }

    /// Allocates timeout for the next attempt bounded by remaining end-to-end deadline.
    pub fn next_attempt_timeout_ms(&mut self, now_ms: i64, preferred_ms: i64) -> Option<i64> {
        if self.attempts_used >= self.max_attempts {
            return None;
        }
        let remaining = self.remaining_ms(now_ms);
        if remaining < 500 {
            return None;
        }
        self.attempts_used += 1;
        Some(remaining.min(preferred_ms.max(1_000)))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "decision", rename_all = "snake_case")]
pub enum AdmissionDecision {
    Admit {
        #[serde(rename = "timeoutMs")]
        timeout_ms: i64,
        #[serde(rename = "maxAttempts")]
        max_attempts: u32,
    },
    Defer {
        reason: String,
    },
    RejectOffline,
}

#[derive(Debug, Clone, Default)]
pub struct PriorityScheduler {
    in_flight: HashMap<String, RequestPriority>,
}

impl PriorityScheduler {
    pub fn in_flight_count(&self) -> usize {
        self.in_flight.len()
    }

    pub fn in_flight_for_priority(&self, priority: RequestPriority) -> usize {
        self.in_flight.values().filter(|p| **p == priority).count()
    }

    pub fn try_admit(
        &mut self,
        request_id: &str,
        priority: RequestPriority,
        quality: NetworkQuality,
        is_loopback: bool,
        preferred_timeout_ms: Option<i64>,
    ) -> AdmissionDecision {
        if quality == NetworkQuality::Offline && !is_loopback {
            return AdmissionDecision::RejectOffline;
        }
        let policy = AdaptivePolicy::for_quality(if is_loopback && quality == NetworkQuality::Offline {
            NetworkQuality::Good
        } else {
            quality
        });

        if priority == RequestPriority::P2Background {
            if policy.pause_p2_background {
                return AdmissionDecision::Defer {
                    reason: "POOR_NETWORK_P2_PAUSED".to_string(),
                };
            }
            if self.in_flight_for_priority(RequestPriority::P2Background) >= policy.max_p2_concurrency {
                return AdmissionDecision::Defer {
                    reason: "P2_CONCURRENCY_LIMIT".to_string(),
                };
            }
        }

        // P0 always gets a reserved lane even when total concurrency is saturated by P1/P2.
        let total = self.in_flight.len();
        if priority != RequestPriority::P0Critical && total >= policy.max_total_concurrency {
            return AdmissionDecision::Defer {
                reason: "TOTAL_CONCURRENCY_LIMIT".to_string(),
            };
        }

        self.in_flight.insert(request_id.to_string(), priority);
        let timeout_ms = preferred_timeout_ms.unwrap_or(policy.interactive_deadline_ms.max(10_000));
        let max_attempts = match (priority, quality) {
            (RequestPriority::P0Critical, _) => 3,
            (RequestPriority::P1Visible, NetworkQuality::Poor) => 2,
            (RequestPriority::P1Visible, _) => 3,
            (RequestPriority::P2Background, _) => 1,
        };
        AdmissionDecision::Admit {
            timeout_ms,
            max_attempts,
        }
    }

    pub fn complete(&mut self, request_id: &str) {
        self.in_flight.remove(request_id);
    }
}
