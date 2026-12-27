import { describe, expect, it } from 'vitest';

import { VoiceTelemetryCollector } from '../telemetry.js';

describe('VoiceTelemetryCollector', () => {
  it('computes percentiles and evaluates SOTA SLA gates', () => {
    const collector = new VoiceTelemetryCollector();
    for (const ms of [310, 380, 420, 450, 480, 620, 710]) {
      collector.recordClientMetric('speech_end_to_audio_received', ms);
    }
    collector.recordClientMetric('barge_in_fade_ms', 92);
    collector.recordResume(true, 410);
    collector.recordTiming('approval_push_ms', 18);
    collector.recordTiming('eou_latency_ms', 24);
    collector.recordCallDurationMs(15 * 60_000);
    for (let i = 0; i < 120; i += 1) collector.recordTurn(false);

    const snap = collector.snapshot();
    expect(snap.series.ttfa_ms.p50).toBe(450);
    expect(snap.series.ttfa_ms.p95).toBe(710);
    expect(snap.sla.allPass).toBe(true);

    // Violate barge-in and echo rate SLAs
    collector.recordClientMetric('barge_in_fade_ms', 450);
    collector.recordTurn(true);
    collector.recordTurn(true);
    const failed = collector.snapshot();
    expect(failed.sla.bargeInPass).toBe(false);
    expect(failed.sla.echoFalseTriggerPass).toBe(false);
    expect(failed.sla.allPass).toBe(false);
  });
});
