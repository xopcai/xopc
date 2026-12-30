use serde::{Deserialize, Serialize};

pub const CLOUD_WAKE_BACKOFF_MS: [i64; 10] = [
    600, 1_000, 1_500, 2_000, 2_500, 3_000, 3_000, 3_500, 4_000, 4_000,
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum CloudHttpAction {
    ReturnResponse,
    RefreshAccessTokenOnce,
    MarkInsufficientCredits,
    MarkInviteRequired { revoked: bool },
    WakeRetryAfter {
        #[serde(rename = "delayMs")]
        delay_ms: i64,
        attempt: usize,
    },
}

pub fn evaluate_cloud_http_response(
    status: u16,
    error_code: Option<&str>,
    retry_after_ms: Option<i64>,
    refreshed_once: bool,
    wake_attempt: usize,
) -> CloudHttpAction {
    if (200..300).contains(&status) {
        return CloudHttpAction::ReturnResponse;
    }
    if status == 401 && !refreshed_once {
        return CloudHttpAction::RefreshAccessTokenOnce;
    }
    if status == 402 {
        return CloudHttpAction::MarkInsufficientCredits;
    }
    let normalized = error_code.unwrap_or("").trim().to_ascii_lowercase();
    if status == 403 && (normalized == "invite_required" || normalized == "access_revoked") {
        return CloudHttpAction::MarkInviteRequired {
            revoked: normalized == "access_revoked",
        };
    }
    let is_waking = status == 503
        && (matches!(
            normalized.as_str(),
            "instance_waking" | "cell_quiescing" | "cell_waking"
        ) || retry_after_ms.is_some());
    if is_waking && wake_attempt < CLOUD_WAKE_BACKOFF_MS.len() {
        let delay_ms = retry_after_ms
            .map(|ms| ms.clamp(400, 4_000))
            .unwrap_or(CLOUD_WAKE_BACKOFF_MS[wake_attempt]);
        return CloudHttpAction::WakeRetryAfter {
            delay_ms,
            attempt: wake_attempt + 1,
        };
    }
    CloudHttpAction::ReturnResponse
}
