use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

const WINDOW_MS: i64 = 30_000;
const MAX_SAMPLES: usize = 24;
const UPGRADE_STABLE_MS: i64 = 10_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkEnvironment {
    Offline,
    Wifi,
    Cellular,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkQuality {
    Good,
    Degraded,
    Poor,
    Offline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageCompressionTarget {
    pub max_dimension: u32,
    pub target_bytes: u32,
    pub quality: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdaptivePolicy {
    pub quality: NetworkQuality,
    pub ping_interval_ms: i64,
    pub quick_probe_timeout_ms: i64,
    pub remote_silent_floor_ms: i64,
    pub tolerate_probe_miss: bool,
    pub max_total_concurrency: usize,
    pub max_p2_concurrency: usize,
    pub pause_p2_background: bool,
    pub interactive_deadline_ms: i64,
    pub upload_chunk_bytes: usize,
    pub image_target: ImageCompressionTarget,
}

impl AdaptivePolicy {
    pub fn for_quality(quality: NetworkQuality) -> Self {
        match quality {
            NetworkQuality::Good => Self {
                quality,
                ping_interval_ms: 15_000,
                quick_probe_timeout_ms: 3_000,
                remote_silent_floor_ms: 2_500,
                tolerate_probe_miss: false,
                max_total_concurrency: 8,
                max_p2_concurrency: 4,
                pause_p2_background: false,
                interactive_deadline_ms: 12_000,
                upload_chunk_bytes: 512 * 1024,
                image_target: ImageCompressionTarget {
                    max_dimension: 2048,
                    target_bytes: 2 * 1024 * 1024,
                    quality: 85,
                },
            },
            NetworkQuality::Degraded => Self {
                quality,
                ping_interval_ms: 15_000,
                quick_probe_timeout_ms: 5_000,
                remote_silent_floor_ms: 3_000,
                tolerate_probe_miss: false,
                max_total_concurrency: 4,
                max_p2_concurrency: 1,
                pause_p2_background: false,
                interactive_deadline_ms: 15_000,
                upload_chunk_bytes: 256 * 1024,
                image_target: ImageCompressionTarget {
                    max_dimension: 1600,
                    target_bytes: 1024 * 1024,
                    quality: 74,
                },
            },
            NetworkQuality::Poor => Self {
                quality,
                ping_interval_ms: 18_000,
                quick_probe_timeout_ms: 8_000,
                remote_silent_floor_ms: 4_000,
                tolerate_probe_miss: true,
                max_total_concurrency: 2,
                max_p2_concurrency: 0,
                pause_p2_background: true,
                interactive_deadline_ms: 15_000,
                upload_chunk_bytes: 128 * 1024,
                image_target: ImageCompressionTarget {
                    max_dimension: 1280,
                    target_bytes: 400 * 1024,
                    quality: 64,
                },
            },
            NetworkQuality::Offline => Self {
                quality,
                ping_interval_ms: 25_000,
                quick_probe_timeout_ms: 3_000,
                remote_silent_floor_ms: 2_500,
                tolerate_probe_miss: false,
                max_total_concurrency: 0,
                max_p2_concurrency: 0,
                pause_p2_background: true,
                interactive_deadline_ms: 0,
                upload_chunk_bytes: 128 * 1024,
                image_target: ImageCompressionTarget {
                    max_dimension: 1280,
                    target_bytes: 400 * 1024,
                    quality: 64,
                },
            },
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct NetworkSample {
    at_ms: i64,
    failed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QualitySnapshot {
    pub quality: NetworkQuality,
    pub ewma_rtt_ms: Option<u64>,
    pub failure_rate: f64,
    pub constrained: bool,
    pub policy: AdaptivePolicy,
}

#[derive(Debug, Clone)]
pub struct NetworkQualityEstimator {
    environment: NetworkEnvironment,
    constrained: bool,
    samples: VecDeque<NetworkSample>,
    ewma_rtt_ms: Option<f64>,
    current: NetworkQuality,
    last_downgrade_at_ms: i64,
}

impl Default for NetworkQualityEstimator {
    fn default() -> Self {
        Self {
            environment: NetworkEnvironment::Other,
            constrained: false,
            samples: VecDeque::with_capacity(MAX_SAMPLES),
            ewma_rtt_ms: None,
            current: NetworkQuality::Good,
            last_downgrade_at_ms: 0,
        }
    }
}

impl NetworkQualityEstimator {
    pub fn set_environment(&mut self, env: NetworkEnvironment, constrained: bool, now_ms: i64) -> NetworkQuality {
        let env_changed = self.environment != env;
        self.environment = env;
        self.constrained = constrained;
        if env_changed {
            self.samples.clear();
            self.ewma_rtt_ms = None;
            self.last_downgrade_at_ms = 0;
        }
        self.recompute(now_ms, env_changed)
    }

    pub fn record_rtt(&mut self, rtt_ms: u64, now_ms: i64) -> NetworkQuality {
        self.push_sample(
            NetworkSample {
                at_ms: now_ms,
                failed: false,
            },
            now_ms,
        );
        self.ewma_rtt_ms = Some(match self.ewma_rtt_ms {
            Some(prev) => prev * 0.7 + (rtt_ms as f64) * 0.3,
            None => rtt_ms as f64,
        });
        self.recompute(now_ms, false)
    }

    pub fn record_failure(&mut self, now_ms: i64) -> NetworkQuality {
        self.push_sample(
            NetworkSample {
                at_ms: now_ms,
                failed: true,
            },
            now_ms,
        );
        self.recompute(now_ms, false)
    }

    pub fn quality(&self) -> NetworkQuality {
        self.current
    }

    pub fn policy(&self) -> AdaptivePolicy {
        AdaptivePolicy::for_quality(self.current)
    }

    pub fn snapshot(&self, now_ms: i64) -> QualitySnapshot {
        let failure_rate = self.window_failure_rate(now_ms);
        QualitySnapshot {
            quality: self.current,
            ewma_rtt_ms: self.ewma_rtt_ms.map(|v| v.round() as u64),
            failure_rate,
            constrained: self.constrained,
            policy: self.policy(),
        }
    }

    fn push_sample(&mut self, sample: NetworkSample, now_ms: i64) {
        self.prune(now_ms);
        if self.samples.len() >= MAX_SAMPLES {
            self.samples.pop_front();
        }
        self.samples.push_back(sample);
    }

    fn prune(&mut self, now_ms: i64) {
        while let Some(front) = self.samples.front() {
            if now_ms - front.at_ms > WINDOW_MS {
                self.samples.pop_front();
            } else {
                break;
            }
        }
    }

    fn window_failure_rate(&self, now_ms: i64) -> f64 {
        let mut total = 0usize;
        let mut failed = 0usize;
        for sample in &self.samples {
            if now_ms - sample.at_ms <= WINDOW_MS {
                total += 1;
                if sample.failed {
                    failed += 1;
                }
            }
        }
        if total == 0 {
            0.0
        } else {
            (failed as f64) / (total as f64)
        }
    }

    fn recompute(&mut self, now_ms: i64, immediate_upgrade: bool) -> NetworkQuality {
        self.prune(now_ms);
        let raw = if self.environment == NetworkEnvironment::Offline {
            NetworkQuality::Offline
        } else if self.constrained {
            NetworkQuality::Poor
        } else {
            let rtt = self.ewma_rtt_ms.unwrap_or(0.0);
            let fail_rate = self.window_failure_rate(now_ms);
            if rtt > 800.0 || fail_rate > 0.10 {
                NetworkQuality::Poor
            } else if rtt >= 250.0 || fail_rate >= 0.02 {
                NetworkQuality::Degraded
            } else {
                NetworkQuality::Good
            }
        };

        let rank = |q: NetworkQuality| -> u8 {
            match q {
                NetworkQuality::Good => 3,
                NetworkQuality::Degraded => 2,
                NetworkQuality::Poor => 1,
                NetworkQuality::Offline => 0,
            }
        };

        if raw == NetworkQuality::Offline || self.current == NetworkQuality::Offline || immediate_upgrade {
            self.current = raw;
            if rank(raw) < rank(NetworkQuality::Good) {
                self.last_downgrade_at_ms = now_ms;
            }
        } else if rank(raw) < rank(self.current) {
            // Downgrade immediately to protect weak-network UX.
            self.current = raw;
            self.last_downgrade_at_ms = now_ms;
        } else if rank(raw) > rank(self.current)
            && now_ms - self.last_downgrade_at_ms >= UPGRADE_STABLE_MS
        {
            // Hysteresis prevents rapid flapping between tiers.
            self.current = raw;
        }
        self.current
    }
}
