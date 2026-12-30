export const VOICE_SOTA_SLA = {
  ttfaP50Ms: 500,
  ttfaP95Ms: 900,
  bargeInP95Ms: 150,
  reconnectP95Ms: 1_500,
  approvalPushP95Ms: 150,
  underrunPerMinMax: 0.1,
  echoFalseTriggerRateMax: 0.01,
  eouLatencyP95Ms: 120,
} as const;

export type VoiceTimingSeriesName =
  | 'ttfa_ms'
  | 'barge_in_ms'
  | 'reconnect_resume_ms'
  | 'approval_push_ms'
  | 'eou_latency_ms'
  | 'jitter_ms'
  | 'fast_path_ms';

export interface VoicePercentileSummary {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface VoiceTelemetrySnapshot {
  capturedAt: string;
  activeCallMinutes: number;
  series: Record<VoiceTimingSeriesName, VoicePercentileSummary>;
  counters: {
    underruns: number;
    echoFalseTriggers: number;
    totalTurns: number;
    resumesSucceeded: number;
    resumesFailed: number;
    bargeInAutoDowngrades: number;
    fastPathHits: number;
    fastPathFallbacks: number;
  };
  rates: {
    underrunsPerMin: number;
    echoFalseTriggerRate: number;
    resumeSuccessRate: number;
  };
  sla: {
    ttfaP50Pass: boolean;
    ttfaP95Pass: boolean;
    bargeInPass: boolean;
    reconnectPass: boolean;
    approvalPushPass: boolean;
    underrunPass: boolean;
    echoFalseTriggerPass: boolean;
    eouLatencyPass: boolean;
    allPass: boolean;
  };
}

const MAX_SAMPLES_PER_SERIES = 1_000;
const SERIES_NAMES: readonly VoiceTimingSeriesName[] = [
  'ttfa_ms',
  'barge_in_ms',
  'reconnect_resume_ms',
  'approval_push_ms',
  'eou_latency_ms',
  'jitter_ms',
  'fast_path_ms',
];

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

function summarize(values: readonly number[]): VoicePercentileSummary {
  if (values.length === 0) return { count: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: Number(percentile(sorted, 50).toFixed(2)),
    p95: Number(percentile(sorted, 95).toFixed(2)),
    p99: Number(percentile(sorted, 99).toFixed(2)),
    max: Number(sorted[sorted.length - 1]!.toFixed(2)),
  };
}

export class VoiceTelemetryCollector {
  private readonly samples = new Map<VoiceTimingSeriesName, number[]>();
  private underruns = 0;
  private echoFalseTriggers = 0;
  private totalTurns = 0;
  private resumesSucceeded = 0;
  private resumesFailed = 0;
  private bargeInAutoDowngrades = 0;
  private fastPathHits = 0;
  private fastPathFallbacks = 0;
  private callDurationMs = 0;

  constructor() {
    for (const name of SERIES_NAMES) this.samples.set(name, []);
  }

  recordTiming(name: VoiceTimingSeriesName, valueMs: number): void {
    if (!Number.isFinite(valueMs) || valueMs < 0) return;
    const bucket = this.samples.get(name);
    if (!bucket) return;
    if (bucket.length >= MAX_SAMPLES_PER_SERIES) bucket.shift();
    bucket.push(valueMs);
  }

  recordClientMetric(name: string, valueMs?: number, count?: number): void {
    if (name === 'speech_end_to_audio_received' || name === 'speech_end_to_audio_scheduled') {
      if (valueMs !== undefined) this.recordTiming('ttfa_ms', valueMs);
    } else if (name === 'barge_in_fade_ms' || name === 'local_stop') {
      if (valueMs !== undefined) this.recordTiming('barge_in_ms', valueMs);
    } else if (name === 'reconnect_resume_ms') {
      if (valueMs !== undefined) this.recordTiming('reconnect_resume_ms', valueMs);
    } else if (name === 'jitter_ms') {
      if (valueMs !== undefined) this.recordTiming('jitter_ms', valueMs);
    } else if (name === 'underrun_count' && count !== undefined && count > 0) {
      this.underruns += Math.floor(count);
    }
  }

  recordTurn(echoFalseTrigger = false): void {
    this.totalTurns += 1;
    if (echoFalseTrigger) this.echoFalseTriggers += 1;
  }

  recordResume(succeeded: boolean, durationMs?: number): void {
    if (succeeded) {
      this.resumesSucceeded += 1;
      if (durationMs !== undefined) this.recordTiming('reconnect_resume_ms', durationMs);
    } else {
      this.resumesFailed += 1;
    }
  }

  recordBargeInAutoDowngrade(): void {
    this.bargeInAutoDowngrades += 1;
  }

  recordFastPath(durationMs: number, fellBack = false): void {
    this.recordTiming('fast_path_ms', durationMs);
    if (fellBack) this.fastPathFallbacks += 1;
    else this.fastPathHits += 1;
  }

  recordCallDurationMs(durationMs: number): void {
    if (Number.isFinite(durationMs) && durationMs > 0) this.callDurationMs += durationMs;
  }

  snapshot(): VoiceTelemetrySnapshot {
    const series = Object.fromEntries(
      SERIES_NAMES.map((name) => [name, summarize(this.samples.get(name) ?? [])]),
    ) as Record<VoiceTimingSeriesName, VoicePercentileSummary>;

    const activeCallMinutes = Number((this.callDurationMs / 60_000).toFixed(3));
    const underrunsPerMin = activeCallMinutes > 0
      ? Number((this.underruns / activeCallMinutes).toFixed(4))
      : this.underruns > 0 ? this.underruns : 0;
    const echoFalseTriggerRate = this.totalTurns > 0
      ? Number((this.echoFalseTriggers / this.totalTurns).toFixed(4))
      : 0;
    const totalResumes = this.resumesSucceeded + this.resumesFailed;
    const resumeSuccessRate = totalResumes > 0
      ? Number((this.resumesSucceeded / totalResumes).toFixed(4))
      : 1;

    const ttfaP50Pass = series.ttfa_ms.count === 0 || series.ttfa_ms.p50 < VOICE_SOTA_SLA.ttfaP50Ms;
    const ttfaP95Pass = series.ttfa_ms.count === 0 || series.ttfa_ms.p95 < VOICE_SOTA_SLA.ttfaP95Ms;
    const bargeInPass = series.barge_in_ms.count === 0 || series.barge_in_ms.p95 < VOICE_SOTA_SLA.bargeInP95Ms;
    const reconnectPass = series.reconnect_resume_ms.count === 0 || series.reconnect_resume_ms.p95 < VOICE_SOTA_SLA.reconnectP95Ms;
    const approvalPushPass = series.approval_push_ms.count === 0 || series.approval_push_ms.p95 < VOICE_SOTA_SLA.approvalPushP95Ms;
    const underrunPass = underrunsPerMin < VOICE_SOTA_SLA.underrunPerMinMax;
    const echoFalseTriggerPass = echoFalseTriggerRate < VOICE_SOTA_SLA.echoFalseTriggerRateMax;
    const eouLatencyPass = series.eou_latency_ms.count === 0 || series.eou_latency_ms.p95 < VOICE_SOTA_SLA.eouLatencyP95Ms;

    return {
      capturedAt: new Date().toISOString(),
      activeCallMinutes,
      series,
      counters: {
        underruns: this.underruns,
        echoFalseTriggers: this.echoFalseTriggers,
        totalTurns: this.totalTurns,
        resumesSucceeded: this.resumesSucceeded,
        resumesFailed: this.resumesFailed,
        bargeInAutoDowngrades: this.bargeInAutoDowngrades,
        fastPathHits: this.fastPathHits,
        fastPathFallbacks: this.fastPathFallbacks,
      },
      rates: {
        underrunsPerMin,
        echoFalseTriggerRate,
        resumeSuccessRate,
      },
      sla: {
        ttfaP50Pass,
        ttfaP95Pass,
        bargeInPass,
        reconnectPass,
        approvalPushPass,
        underrunPass,
        echoFalseTriggerPass,
        eouLatencyPass,
        allPass:
          ttfaP50Pass &&
          ttfaP95Pass &&
          bargeInPass &&
          reconnectPass &&
          approvalPushPass &&
          underrunPass &&
          echoFalseTriggerPass &&
          eouLatencyPass,
      },
    };
  }

  reset(): void {
    for (const name of SERIES_NAMES) this.samples.set(name, []);
    this.underruns = 0;
    this.echoFalseTriggers = 0;
    this.totalTurns = 0;
    this.resumesSucceeded = 0;
    this.resumesFailed = 0;
    this.bargeInAutoDowngrades = 0;
    this.fastPathHits = 0;
    this.fastPathFallbacks = 0;
    this.callDurationMs = 0;
  }
}

export const voiceTelemetry = new VoiceTelemetryCollector();
