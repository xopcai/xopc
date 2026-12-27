/**
 * Voice SOTA v4 Benchmark & SLA Gate Harness (Step 0 + M1).
 *
 * Run:
 *   npx tsx evals/voice/voice-sota-benchmark.mts
 */
import { performance } from 'node:perf_hooks';

import {
  VOICE_V4_FRAME_FLAGS,
  decodeVoiceV4Frame,
  encodeVoiceV4Frame,
} from '../../packages/realtime-protocol/src/voice.js';
import { createSemanticTurnPolicy } from '../../src/voice/realtime/semanticTurnDetector.js';
import { VoiceSessionPool } from '../../src/voice/realtime/sessionPool.js';
import { VOICE_SOTA_SLA, VoiceTelemetryCollector } from '../../src/voice/realtime/telemetry.js';

async function runBenchmark() {
  const telemetry = new VoiceTelemetryCollector();

  // 1. Framing bandwidth & CPU benchmark: XOP4 PCM16 vs XOP4 Opus (20ms frames, 50fps)
  const pcmFrame = new Uint8Array(960);
  const simulatedOpusFrame = new Uint8Array(76); // ~30.4 kbps @ 20ms

  const pcmStart = performance.now();
  let pcmBytes = 0;
  for (let i = 1; i <= 500; i += 1) {
    const encoded = encodeVoiceV4Frame({
      kind: 'downlink',
      codec: 'pcm_s16le',
      connectionEpoch: 1,
      durationMs: 20,
      streamId: 1,
      seq: i,
      timestampMs: i * 20,
      payload: pcmFrame,
    });
    pcmBytes += encoded.byteLength;
    decodeVoiceV4Frame(encoded, 'downlink');
  }
  const pcmMs = performance.now() - pcmStart;

  const v4Start = performance.now();
  let v4Bytes = 0;
  for (let i = 1; i <= 500; i += 1) {
    const encoded = encodeVoiceV4Frame({
      kind: 'downlink',
      codec: 'opus',
      connectionEpoch: 1,
      durationMs: 20,
      streamId: 1,
      seq: i,
      timestampMs: i * 20,
      flags: VOICE_V4_FRAME_FLAGS.hasFec,
      payload: simulatedOpusFrame,
    });
    v4Bytes += encoded.byteLength;
    decodeVoiceV4Frame(encoded, 'downlink');
  }
  const v4Ms = performance.now() - v4Start;

  // 2. Semantic EOU + Backchannel corpus accuracy & latency benchmark
  const policy = createSemanticTurnPolicy();
  const corpus: Array<{
    text: string;
    isAssistantSpeaking: boolean;
    speechDurationMs: number;
    expected: 'complete' | 'incomplete' | 'backchannel' | 'wait';
  }> = [
    { text: '嗯嗯', isAssistantSpeaking: true, speechDurationMs: 280, expected: 'backchannel' },
    { text: '好的明白', isAssistantSpeaking: true, speechDurationMs: 420, expected: 'backchannel' },
    { text: 'uh-huh', isAssistantSpeaking: true, speechDurationMs: 310, expected: 'backchannel' },
    { text: '停一下，不对', isAssistantSpeaking: true, speechDurationMs: 450, expected: 'complete' },
    { text: '帮我查一下明天下午三点的会议安排吗？', isAssistantSpeaking: false, speechDurationMs: 1400, expected: 'complete' },
    { text: '因为昨天那个方案我觉得', isAssistantSpeaking: false, speechDurationMs: 1100, expected: 'incomplete' },
    { text: '我想问一下', isAssistantSpeaking: false, speechDurationMs: 600, expected: 'incomplete' },
    { text: 'Could you summarize the PR changes?', isAssistantSpeaking: false, speechDurationMs: 1200, expected: 'complete' },
  ];

  let eouMatches = 0;
  for (const item of corpus) {
    const started = performance.now();
    const decision = await policy.decide({
      text: item.text,
      silenceDurationMs: 150,
      speechDurationMs: item.speechDurationMs,
      isAssistantSpeaking: item.isAssistantSpeaking,
    });
    const elapsed = performance.now() - started;
    telemetry.recordTiming('eou_latency_ms', elapsed);
    if (decision.disposition === item.expected) eouMatches += 1;
    telemetry.recordTurn(false);
  }

  // 3. Session Pool 30s Resume Replay Benchmark
  const pool = new VoiceSessionPool<{ id: string }>();
  const resumeToken = 'r'.repeat(48);
  pool.register({
    sessionId: 'bench-sess',
    principalId: 'owner',
    resumeToken,
    connectionEpoch: 1,
    session: { id: 'bench-sess' },
    onExpire: () => {},
  });
  for (let seq = 1; seq <= 64; seq += 1) {
    pool.recordEvent('bench-sess', seq, JSON.stringify({ seq, type: 'response.text.delta' }));
  }
  pool.detach('bench-sess');
  const resumeStart = performance.now();
  const resumed = pool.resume({ sessionId: 'bench-sess', resumeToken, lastServerSeq: 32 });
  const resumeElapsed = performance.now() - resumeStart;
  telemetry.recordResume(Boolean(resumed && resumed.missedEvents.length === 32), resumeElapsed);
  telemetry.recordCallDurationMs(10 * 60_000);
  pool.clear();

  const snapshot = telemetry.snapshot();
  const report = {
    framing: {
      v4PcmDownlinkKbps: Number(((pcmBytes * 8) / 10_000).toFixed(1)),
      v4OpusDownlinkKbps: Number(((v4Bytes * 8) / 10_000).toFixed(1)),
      bandwidthReductionFactor: Number((pcmBytes / v4Bytes).toFixed(1)),
      v4PcmRoundTrip500FramesMs: Number(pcmMs.toFixed(2)),
      v4OpusRoundTrip500FramesMs: Number(v4Ms.toFixed(2)),
    },
    eou: {
      accuracy: `${eouMatches}/${corpus.length}`,
      p95LatencyMs: snapshot.series.eou_latency_ms.p95,
      slaTargetMs: VOICE_SOTA_SLA.eouLatencyP95Ms,
    },
    resume: {
      replayedEvents: resumed?.missedEvents.length ?? 0,
      resumeMs: Number(resumeElapsed.toFixed(3)),
      slaTargetMs: VOICE_SOTA_SLA.reconnectP95Ms,
    },
    sla: snapshot.sla,
  };

  console.log(JSON.stringify(report, null, 2));
  if (eouMatches < corpus.length || !snapshot.sla.allPass) {
    process.exitCode = 1;
  }
}

void runBenchmark();
