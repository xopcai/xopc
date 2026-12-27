import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createReadFileTool } from '../../agent/tools/read.js';
import { ConfigSchema } from '../../config/schema.js';
import {
  createAigcMorseCueForPolicy,
  encodePcm16ToWav,
  generateAigcMorseCuePcm16,
  measureLeadingSpeechRms,
  prependAigcAudioCueToWav,
} from '../../voice/audio/aigc-audio-cue.js';
import {
  embedAigcMetadata,
  inspectInboundAigcMetadata,
  readAigcMetadata,
  resolveCompliancePolicy,
} from '../index.js';

const SAMPLE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
    + '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

function segmentRms(pcm16: Buffer, startSample: number, count: number): number {
  let sumSq = 0;
  for (let i = 0; i < count; i += 1) {
    const s = pcm16.readInt16LE((startSample + i) * 2) / 32_768;
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / Math.max(1, count));
}

function estimateZeroCrossingHz(pcm16: Buffer, sampleRate: number, startSample: number, count: number): number {
  let crossings = 0;
  let prev = pcm16.readInt16LE(startSample * 2);
  for (let i = 1; i < count; i += 1) {
    const cur = pcm16.readInt16LE((startSample + i) * 2);
    if ((prev <= 0 && cur > 0) || (prev >= 0 && cur < 0)) crossings += 1;
    prev = cur;
  }
  const durationSec = count / sampleRate;
  return crossings / (2 * durationSec);
}

describe('P2-1 TC260 §8.2b 800Hz "AI" Morse audio cue synthesizer', () => {
  it('generates exact 11t Morse "A" (.-) + "I" (..) cadence at 800Hz with matched RMS', () => {
    const sampleRate = 24_000;
    const unitMs = 120;
    const unitSamples = (sampleRate * unitMs) / 1_000; // 2880 samples
    const targetSpeechRms = 0.2;
    const relativeDb = -1.5;

    const pcm = generateAigcMorseCuePcm16({
      sampleRate,
      frequencyHz: 800,
      unitMs,
      targetSpeechRms,
      relativeDb,
      trailingSilenceMs: 0,
    });

    // Total length = 11t * 2 bytes/sample
    expect(pcm.length).toBe(11 * unitSamples * 2);

    // Active pulses: A-dot [0..1t], A-dash [2t..5t], I-dot [8t..9t], I-dot [10t..11t]
    const trim = Math.round(sampleRate * 0.01); // skip 5ms fade edges
    const expectedCueRms = targetSpeechRms * Math.pow(10, relativeDb / 20);
    const dashRms = segmentRms(pcm, 2 * unitSamples + trim, 3 * unitSamples - 2 * trim);
    expect(dashRms).toBeGreaterThan(expectedCueRms * 0.95);
    expect(dashRms).toBeLessThan(expectedCueRms * 1.05);

    // Silence gaps: intra-A [1t..2t], inter-letter A->I [5t..8t], intra-I [9t..10t]
    expect(segmentRms(pcm, 1 * unitSamples, unitSamples)).toBe(0);
    expect(segmentRms(pcm, 5 * unitSamples, 3 * unitSamples)).toBe(0);
    expect(segmentRms(pcm, 9 * unitSamples, unitSamples)).toBe(0);

    // Verify 800Hz tone frequency on the 3t dash pulse
    const hz = estimateZeroCrossingHz(pcm, sampleRate, 2 * unitSamples + trim, 3 * unitSamples - 2 * trim);
    expect(hz).toBeGreaterThan(792);
    expect(hz).toBeLessThan(808);
  });

  it('prepends matched cue to WAV under cn-gb45438, preserves AIGC chunk, and skips under minimal/off', () => {
    const sampleRate = 16_000;
    const speechPcm = Buffer.alloc(sampleRate * 2); // 1 second mono 440Hz mock speech
    for (let i = 0; i < sampleRate; i += 1) {
      const sample = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.25;
      speechPcm.writeInt16LE(Math.round(sample * 32_767), i * 2);
    }
    expect(measureLeadingSpeechRms(speechPcm, sampleRate, 1)).toBeCloseTo(0.25 / Math.SQRT2, 2);

    const taggedWav = embedAigcMetadata(encodePcm16ToWav(speechPcm, sampleRate, 1), 'audio/wav', {
      Label: '1',
      ContentProducer: 'xopc-tts',
      ProduceID: 'tts-1',
    });

    const minimalPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'minimal' } }), { env: {} });
    expect(createAigcMorseCueForPolicy(minimalPolicy)).toBeNull();
    expect(prependAigcAudioCueToWav(taggedWav, minimalPolicy).prepended).toBe(false);

    const cnPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'cn-gb45438' } }), { env: {} });
    const result = prependAigcAudioCueToWav(taggedWav, cnPolicy);
    expect(result.prepended).toBe(true);
    expect(result.buffer.length).toBeGreaterThan(taggedWav.length);
    // Preserves existing AIGC RIFF chunk after prepending cue.
    expect(readAigcMetadata(result.buffer, 'audio/wav')).toEqual({
      Label: '1',
      ContentProducer: 'xopc-tts',
      ProduceID: 'tts-1',
    });
  });
});

describe('P2-2 inbound AIGC metadata inspection & read_file provenance hint', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('respects inspectAigcMetadata and surfaceProvenanceHint toggles across profiles', () => {
    const taggedPng = embedAigcMetadata(SAMPLE_PNG, 'image/png', {
      Label: '1',
      ContentProducer: 'upstream-studio',
      ProduceID: 'img-900',
      ContentPropagator: 'social-net',
      PropagateID: 'prop-12',
    });

    const offPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'off' } }), { env: {} });
    const minimalPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'minimal' } }), { env: {} });
    const cnPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'cn-gb45438' } }), { env: {} });

    expect(inspectInboundAigcMetadata(taggedPng, 'image/png', offPolicy)).toEqual({
      inspected: false,
      detected: false,
      metadata: null,
      provenanceHint: null,
    });

    const minimalRes = inspectInboundAigcMetadata(taggedPng, 'image/png', minimalPolicy);
    expect(minimalRes.inspected).toBe(true);
    expect(minimalRes.detected).toBe(true);
    expect(minimalRes.metadata?.ContentProducer).toBe('upstream-studio');
    expect(minimalRes.provenanceHint).toBeNull();

    const cnRes = inspectInboundAigcMetadata(taggedPng, 'image/png', cnPolicy, { locale: 'zh' });
    expect(cnRes.detected).toBe(true);
    expect(cnRes.provenanceHint).toContain('AIGC 溯源提示');
    expect(cnRes.provenanceHint).toContain('ContentProducer=upstream-studio');
    expect(cnRes.provenanceHint).toContain('ContentPropagator=social-net');
  });

  it('attaches aigcMetadata and provenance hint when read_file loads an AI-tagged image under cn-gb45438', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-p2-inbound-'));
    tempDirs.push(dir);
    const taggedPng = embedAigcMetadata(SAMPLE_PNG, 'image/png', {
      Label: '1',
      ContentProducer: 'vendor-gen',
      ProduceID: 'gen-55',
    });
    const imgPath = join(dir, 'sample.png');
    writeFileSync(imgPath, taggedPng);

    const cnConfig = ConfigSchema.parse({ compliance: { profile: 'cn-gb45438' } });
    const tool = createReadFileTool(dir, { config: cnConfig, modelHasVision: true });
    const result = await tool.execute('call-1', { path: 'sample.png' });

    const textBlock = result.content.find((block) => block.type === 'text');
    expect(textBlock && 'text' in textBlock ? textBlock.text : '').toContain('AIGC Provenance');
    expect(textBlock && 'text' in textBlock ? textBlock.text : '').toContain('ContentProducer=vendor-gen');
    expect((result.details as { aigcMetadata?: { ProduceID?: string } }).aigcMetadata?.ProduceID).toBe('gen-55');
  });
});
