import { Activity, CheckCircle2, Loader2, Mic, Radio, Square, Volume2, Waves } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  ensureElectronMicrophonePermission,
  requestPreferredMicrophoneStream,
} from '@/features/voice/microphone-access';
import { acquireMicrophoneLease, releaseMicrophoneLease } from '@/features/voice/microphone-lease';
import { VoiceCallContext } from '@/features/voice/realtime/voice-call-context';
import { VoiceSessionClient } from '@/features/voice/realtime/voice-session-client';
import type { VoiceSettingsMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import {
  supportsAudioOutputSelection,
  useVoicePreferencesStore,
} from '@/stores/voice-preferences-store';
import { PcmFrameCapture, PcmStreamEncoder } from '@xopcai/composer-core/pcm-wav-recorder';

import { fetchRealtimeVoiceStatus, type RealtimeVoiceStatus } from './voice-config-api';

type MicPhase = 'idle' | 'connecting' | 'listening' | 'passed' | 'error';
type SpeakerPhase = 'idle' | 'playing' | 'passed' | 'error';
type AecPhase = 'idle' | 'running' | 'done' | 'error';
type ProbePhase = 'idle' | 'running' | 'done' | 'error';

export type EchoLeakRating = 'good' | 'warning' | 'check_headset';

export interface EchoLeakAssessment {
  rating: EchoLeakRating;
  baselineRms: number;
  probeRms: number;
  excessRms: number;
  echoCancellation: boolean | null;
}

export interface TransportReadinessResult {
  preferredTransport: 'webrtc-opus' | 'websocket-opus' | 'websocket-pcm';
  browserSupportsWebRtc: boolean;
  gatewaySupportsWebRtc: boolean;
  protocolVersion: number;
}

export interface ReadinessProbeResult {
  latencyMs: number;
  status: RealtimeVoiceStatus;
  transport: TransportReadinessResult;
  preflightOk: boolean | null;
}

type AudioContextWithSinkId = AudioContext & {
  setSinkId?: (deviceId: string) => Promise<void>;
};

export function computeTimeDomainRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i] ?? 0;
    sumSquares += v * v;
  }
  return Math.sqrt(sumSquares / samples.length);
}

export function assessEchoLeak(input: {
  baselineRms: number;
  probeRms: number;
  echoCancellation: boolean | null;
}): EchoLeakAssessment {
  const baselineRms = Math.max(0, Number.isFinite(input.baselineRms) ? input.baselineRms : 0);
  const probeRms = Math.max(0, Number.isFinite(input.probeRms) ? input.probeRms : 0);
  const excessRms = Math.max(0, probeRms - baselineRms);
  let rating: EchoLeakRating;
  if (probeRms >= 0.14 || excessRms >= 0.09) {
    rating = 'check_headset';
  } else if (probeRms >= 0.06 || excessRms >= 0.035 || input.echoCancellation === false) {
    rating = 'warning';
  } else {
    rating = 'good';
  }
  return {
    rating,
    baselineRms,
    probeRms,
    excessRms,
    echoCancellation: input.echoCancellation,
  };
}

export function resolveTransportReadiness(
  status: RealtimeVoiceStatus,
  browserSupportsWebRtc = typeof RTCPeerConnection !== 'undefined',
): TransportReadinessResult {
  const transports = status.capabilities.mediaTransports ?? ['websocket-pcm'];
  const gatewaySupportsWebRtc = transports.includes('webrtc-opus');
  const gatewaySupportsWsOpus = transports.includes('websocket-opus');
  const preferredTransport: TransportReadinessResult['preferredTransport'] =
    browserSupportsWebRtc && gatewaySupportsWebRtc
      ? 'webrtc-opus'
      : gatewaySupportsWsOpus
        ? 'websocket-opus'
        : 'websocket-pcm';
  const versions = status.capabilities.protocolVersions ?? [3];
  const protocolVersion = versions.length > 0 ? Math.max(...versions) : 3;
  return {
    preferredTransport,
    browserSupportsWebRtc,
    gatewaySupportsWebRtc,
    protocolVersion,
  };
}

function sampleAnalyserRms(analyser: AnalyserNode): number {
  const size = analyser.fftSize || 1024;
  if (typeof analyser.getFloatTimeDomainData === 'function') {
    const buffer = new Float32Array(size);
    analyser.getFloatTimeDomainData(buffer);
    return computeTimeDomainRms(buffer);
  }
  if (typeof analyser.getByteTimeDomainData === 'function') {
    const bytes = new Uint8Array(size);
    analyser.getByteTimeDomainData(bytes);
    const floats = new Float32Array(bytes.length);
    for (let i = 0; i < bytes.length; i += 1) {
      floats[i] = ((bytes[i] ?? 128) - 128) / 128;
    }
    return computeTimeDomainRms(floats);
  }
  return 0;
}

function waitMs(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function applyAudioContextSinkId(
  context: AudioContextWithSinkId,
  speakerId: string,
): Promise<{ applied: boolean; unsupported: boolean }> {
  if (!speakerId) return { applied: false, unsupported: !supportsAudioOutputSelection() };
  if (typeof context.setSinkId !== 'function') {
    return { applied: false, unsupported: true };
  }
  try {
    await context.setSinkId(speakerId);
    return { applied: true, unsupported: false };
  } catch {
    return { applied: false, unsupported: false };
  }
}

/**
 * Plays a short pleasant dual-tone chime (440 Hz -> 660 Hz, ~450 ms) routed to the selected speaker.
 */
export async function playSpeakerTestChime(
  speakerId: string,
  signal: AbortSignal,
): Promise<{ usedSelectedDevice: boolean; sinkUnsupported: boolean }> {
  if (typeof AudioContext === 'undefined') {
    throw new Error('Web Audio API is unavailable');
  }
  const context = new AudioContext() as AudioContextWithSinkId;
  const masterGain = context.createGain();
  masterGain.gain.value = 0.2;
  masterGain.connect(context.destination);

  const oscillators: OscillatorNode[] = [];
  const cleanup = async () => {
    for (const osc of oscillators) {
      try { osc.stop(); } catch { /* already stopped */ }
      try { osc.disconnect(); } catch { /* ignore */ }
    }
    try { masterGain.disconnect(); } catch { /* ignore */ }
    if (context.state !== 'closed') {
      await context.close().catch(() => {});
    }
  };

  try {
    signal.throwIfAborted();
    if (typeof context.resume === 'function') {
      await context.resume();
    }
    const sink = await applyAudioContextSinkId(context, speakerId);
    signal.throwIfAborted();

    const now = context.currentTime;
    const notes: Array<{ frequency: number; startOffset: number; duration: number }> = [
      { frequency: 440, startOffset: 0, duration: 0.21 },
      { frequency: 660, startOffset: 0.22, duration: 0.23 },
    ];
    for (const note of notes) {
      const osc = context.createOscillator();
      const env = context.createGain();
      osc.type = 'sine';
      osc.frequency.value = note.frequency;
      const startAt = now + note.startOffset;
      const endAt = startAt + note.duration;
      env.gain.setValueAtTime(0, startAt);
      env.gain.linearRampToValueAtTime(1, startAt + 0.02);
      env.gain.setValueAtTime(1, endAt - 0.04);
      env.gain.linearRampToValueAtTime(0, endAt);
      osc.connect(env);
      env.connect(masterGain);
      osc.start(startAt);
      osc.stop(endAt + 0.01);
      oscillators.push(osc);
    }

    await waitMs(480, signal);
    return { usedSelectedDevice: sink.applied, sinkUnsupported: sink.unsupported };
  } finally {
    await cleanup();
  }
}

function formatTemplate(template: string, values: Record<string, string>): string {
  return Object.entries(values).reduce(
    (acc, [key, value]) => acc.replaceAll(`{{${key}}}`, value),
    template,
  );
}

/**
 * Closed-loop voice diagnostic workbench:
 * - Microphone & live dictation verification (with live RMS level meter)
 * - Speaker dual-tone playback test (respecting persisted output device via setSinkId)
 * - Acoustic echo leak & AEC check (reference tone + AnalyserNode RMS comparison)
 * - Realtime voice readiness & round-trip latency probe
 */
export function VoiceDiagnostics({ v, canListen, disabled, onVerified }: {
  v: VoiceSettingsMessages;
  canListen: boolean;
  disabled: boolean;
  onVerified?: (result: { input: boolean }) => void;
}) {
  const s = v.setup;
  const d = v.diagnostics;
  const callActive = useContext(VoiceCallContext)?.active ?? false;
  const speakerId = useVoicePreferencesStore((state) => state.speakerId);

  // 1. Microphone & dictation state
  const [phase, setPhase] = useState<MicPhase>('idle');
  const [transcript, setTranscript] = useState('');
  const [micLevel, setMicLevel] = useState(0);
  const [error, setError] = useState('');
  const phaseRef = useRef<MicPhase>('idle');
  const disposeRef = useRef<(() => void) | null>(null);

  // 2. Speaker playback state
  const [speakerPhase, setSpeakerPhase] = useState<SpeakerPhase>('idle');
  const [speakerMessage, setSpeakerMessage] = useState('');
  const speakerAbortRef = useRef<AbortController | null>(null);

  // 3. Acoustic echo leak / AEC state
  const [aecPhase, setAecPhase] = useState<AecPhase>('idle');
  const [aecResult, setAecResult] = useState<EchoLeakAssessment | null>(null);
  const [aecError, setAecError] = useState('');
  const aecDisposeRef = useRef<(() => void) | null>(null);

  // 4. Readiness & latency probe state
  const [probePhase, setProbePhase] = useState<ProbePhase>('idle');
  const [probeResult, setProbeResult] = useState<ReadinessProbeResult | null>(null);
  const [probeError, setProbeError] = useState('');
  const probeAbortRef = useRef<AbortController | null>(null);

  const transition = (next: MicPhase) => {
    phaseRef.current = next;
    setPhase(next);
  };
  const stopMic = () => {
    disposeRef.current?.();
    disposeRef.current = null;
    setMicLevel(0);
  };
  const stopSpeaker = () => {
    speakerAbortRef.current?.abort();
    speakerAbortRef.current = null;
  };
  const stopAec = () => {
    aecDisposeRef.current?.();
    aecDisposeRef.current = null;
  };
  const stopProbe = () => {
    probeAbortRef.current?.abort();
    probeAbortRef.current = null;
  };

  useEffect(() => () => {
    disposeRef.current?.();
    speakerAbortRef.current?.abort();
    aecDisposeRef.current?.();
    probeAbortRef.current?.abort();
  }, []);

  async function runMicTest() {
    stopMic();
    stopAec();
    onVerified?.({ input: false });
    setTranscript('');
    setMicLevel(0);
    setError('');
    transition('connecting');
    const controller = new AbortController();
    const leaseOwner = Symbol('voice-diagnostics-mic');
    let leaseAcquired = false;
    let stream: MediaStream | undefined;
    let capture: PcmFrameCapture | undefined;
    let client: VoiceSessionClient | undefined;
    const stopInput = () => {
      if (leaseAcquired) {
        leaseAcquired = false;
        releaseMicrophoneLease(leaseOwner);
      }
      if (capture) {
        const cap = capture;
        capture = undefined;
        cap.cancel();
      }
      if (stream) {
        const sRef = stream;
        stream = undefined;
        sRef.getTracks().forEach((track) => track.stop());
      }
      if (client) {
        const cli = client;
        client = undefined;
        cli.stop('surface_closed');
      }
    };
    if (!acquireMicrophoneLease(leaseOwner)) {
      fail(s.testFailed);
      return;
    }
    leaseAcquired = true;
    const timeout = window.setTimeout(() => fail(s.timeout), 60_000);
    const dispose = () => {
      controller.abort();
      window.clearTimeout(timeout);
      stopInput();
    };
    disposeRef.current = dispose;
    function fail(message: string) {
      if (controller.signal.aborted) return;
      transition('error');
      setError(message);
      if (disposeRef.current === dispose) {
        disposeRef.current = null;
      }
      dispose();
      setMicLevel(0);
    }
    try {
      try {
        await ensureElectronMicrophonePermission();
      } catch {
        throw new Error(s.microphoneDenied);
      }
      controller.signal.throwIfAborted();
      stream = await requestPreferredMicrophoneStream(controller.signal);
      if (controller.signal.aborted) { stopInput(); return; }
      client = await VoiceSessionClient.connect({
        purpose: 'dictation',
        signal: controller.signal,
        onEvent: (event) => {
          if (controller.signal.aborted) return;
          if (event.type === 'session.error') fail(s.testFailed);
          if (phaseRef.current !== 'listening') return;
          if (event.type === 'input.transcript.delta') setTranscript(event.payload.text);
          if (event.type === 'input.transcript.final' && event.payload.text.trim()) {
            setTranscript(event.payload.text.trim());
            transition('passed');
            onVerified?.({ input: true });
            stopMic();
          }
        },
        onClose: () => {
          if (phaseRef.current === 'listening' || phaseRef.current === 'connecting') fail(s.testFailed);
        },
      });
      if (controller.signal.aborted) { stopInput(); return; }
      let encoder: PcmStreamEncoder | undefined;
      capture = await PcmFrameCapture.start(stream, {
        onSamples: (samples) => {
          if (encoder && !controller.signal.aborted) client?.sendAudio(encoder.push(samples));
        },
        onAudioLevel: ({ level }) => {
          if (!controller.signal.aborted) setMicLevel(Math.min(1, level * 8));
        },
      });
      if (controller.signal.aborted) { stopInput(); return; }
      encoder = new PcmStreamEncoder(capture.sampleRate, client.session.inputFormat.sampleRate);
      transition('listening');
    } catch (err) {
      if (controller.signal.aborted) { stopInput(); return; }
      fail(err instanceof Error ? err.message : s.testFailed);
    }
  }

  async function runSpeakerTest() {
    stopSpeaker();
    const controller = new AbortController();
    speakerAbortRef.current = controller;
    setSpeakerPhase('playing');
    setSpeakerMessage('');
    try {
      const outcome = await playSpeakerTestChime(speakerId, controller.signal);
      if (controller.signal.aborted) return;
      setSpeakerPhase('passed');
      if (outcome.usedSelectedDevice) {
        setSpeakerMessage(d.speakerPassedDevice);
      } else if (outcome.sinkUnsupported && speakerId) {
        setSpeakerMessage(d.speakerFallbackNote);
      } else {
        setSpeakerMessage(d.speakerPassed);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setSpeakerPhase('error');
      setSpeakerMessage(err instanceof Error && err.message ? err.message : d.speakerFailed);
    } finally {
      if (speakerAbortRef.current === controller) speakerAbortRef.current = null;
    }
  }

  async function runAecCheck() {
    stopAec();
    stopMic();
    setAecError('');
    setAecResult(null);
    setAecPhase('running');

    const controller = new AbortController();
    const leaseOwner = Symbol('voice-diagnostics-aec');
    let leaseAcquired = false;
    let stream: MediaStream | undefined;
    let context: AudioContextWithSinkId | undefined;
    let oscillator: OscillatorNode | undefined;
    let sourceNode: MediaStreamAudioSourceNode | undefined;
    let analyser: AnalyserNode | undefined;
    let probeGain: GainNode | undefined;

    const cleanup = () => {
      if (leaseAcquired) {
        leaseAcquired = false;
        releaseMicrophoneLease(leaseOwner);
      }
      if (oscillator) {
        const osc = oscillator;
        oscillator = undefined;
        try { osc.stop(); } catch { /* ignore */ }
        try { osc.disconnect(); } catch { /* ignore */ }
      }
      if (probeGain) {
        const gain = probeGain;
        probeGain = undefined;
        try { gain.disconnect(); } catch { /* ignore */ }
      }
      if (sourceNode) {
        const src = sourceNode;
        sourceNode = undefined;
        try { src.disconnect(); } catch { /* ignore */ }
      }
      if (analyser) {
        const node = analyser;
        analyser = undefined;
        try { node.disconnect(); } catch { /* ignore */ }
      }
      if (stream) {
        const sRef = stream;
        stream = undefined;
        sRef.getTracks().forEach((track) => track.stop());
      }
      if (context) {
        const ctx = context;
        context = undefined;
        if (ctx.state !== 'closed') {
          void ctx.close().catch(() => {});
        }
      }
    };

    if (!acquireMicrophoneLease(leaseOwner)) {
      setAecPhase('error');
      setAecError(d.aecFailed);
      return;
    }
    leaseAcquired = true;

    const dispose = () => {
      controller.abort();
      cleanup();
    };
    aecDisposeRef.current = dispose;

    try {
      if (typeof AudioContext === 'undefined') {
        throw new Error(d.aecFailed);
      }
      try {
        await ensureElectronMicrophonePermission();
      } catch {
        throw new Error(s.microphoneDenied);
      }
      controller.signal.throwIfAborted();
      stream = await requestPreferredMicrophoneStream(controller.signal);
      if (controller.signal.aborted) { cleanup(); return; }

      const track = stream.getAudioTracks?.()[0] ?? stream.getTracks()[0];
      const trackAecSetting = track?.getSettings?.().echoCancellation;
      const echoCancellation = typeof trackAecSetting === 'boolean' ? trackAecSetting : null;

      context = new AudioContext();
      if (typeof context.resume === 'function') {
        await context.resume();
      }
      await applyAudioContextSinkId(context, speakerId);
      controller.signal.throwIfAborted();

      sourceNode = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      sourceNode.connect(analyser);

      // Measure brief ambient baseline before tone starts.
      const baselineSamples: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        await waitMs(40, controller.signal);
        baselineSamples.push(sampleAnalyserRms(analyser));
      }
      const baselineRms =
        baselineSamples.reduce((sum, val) => sum + val, 0) / Math.max(1, baselineSamples.length);

      // Emit brief 520 Hz reference probe tone while sampling mic RMS.
      oscillator = context.createOscillator();
      probeGain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = 520;
      const now = context.currentTime;
      probeGain.gain.setValueAtTime(0, now);
      probeGain.gain.linearRampToValueAtTime(0.22, now + 0.025);
      probeGain.gain.setValueAtTime(0.22, now + 0.38);
      probeGain.gain.linearRampToValueAtTime(0, now + 0.44);
      oscillator.connect(probeGain);
      probeGain.connect(context.destination);
      oscillator.start(now);
      oscillator.stop(now + 0.45);

      const probeSamples: number[] = [];
      for (let i = 0; i < 8; i += 1) {
        await waitMs(50, controller.signal);
        probeSamples.push(sampleAnalyserRms(analyser));
      }
      const probeRms = probeSamples.reduce((max, val) => Math.max(max, val), 0);

      if (controller.signal.aborted) { cleanup(); return; }
      const assessment = assessEchoLeak({ baselineRms, probeRms, echoCancellation });
      setAecResult(assessment);
      setAecPhase('done');
    } catch (err) {
      if (controller.signal.aborted) { cleanup(); return; }
      setAecPhase('error');
      setAecError(err instanceof Error && err.message ? err.message : d.aecFailed);
    } finally {
      cleanup();
      if (aecDisposeRef.current === dispose) aecDisposeRef.current = null;
    }
  }

  async function runReadinessProbe() {
    stopProbe();
    const controller = new AbortController();
    probeAbortRef.current = controller;
    setProbePhase('running');
    setProbeError('');
    setProbeResult(null);

    const startedAt = performance.now();
    try {
      const status = await fetchRealtimeVoiceStatus(controller.signal);
      if (controller.signal.aborted) return;
      let preflightOk: boolean | null = null;
      const probePurpose: 'conversation' | 'dictation' | null = status.capabilities.natural.available
        ? 'conversation'
        : status.capabilities.dictation.available
          ? 'dictation'
          : null;
      if (probePurpose && typeof VoiceSessionClient.preflight === 'function') {
        try {
          await VoiceSessionClient.preflight({ purpose: probePurpose, signal: controller.signal });
          preflightOk = true;
        } catch {
          if (controller.signal.aborted) return;
          preflightOk = false;
        }
      }
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      const transport = resolveTransportReadiness(status);
      setProbeResult({ latencyMs, status, transport, preflightOk });
      setProbePhase('done');
    } catch (err) {
      if (controller.signal.aborted) return;
      setProbePhase('error');
      setProbeError(err instanceof Error && err.message ? err.message : d.probeFailed);
    } finally {
      if (probeAbortRef.current === controller) probeAbortRef.current = null;
    }
  }

  const micBusy = phase === 'connecting' || phase === 'listening';
  const aecBusy = aecPhase === 'running';
  const speakerBusy = speakerPhase === 'playing';
  const probeBusy = probePhase === 'running';

  const probeHints = probeResult
    ? [
        !probeResult.status.enabled ? d.probeHintEnable : null,
        !probeResult.status.capabilities.natural.available && !probeResult.status.capabilities.dictation.available
          ? d.probeHintProvider
          : null,
        probeResult.preflightOk === false ? d.probeHintPreflightFailed : null,
        probeResult.transport.preferredTransport === 'webrtc-opus'
          ? d.probeHintWebRtcReady
          : !probeResult.transport.browserSupportsWebRtc
            ? d.probeHintBrowserNoWebRtc
            : d.probeHintWebRtcFallback,
      ].filter((hint): hint is string => Boolean(hint))
    : [];

  return (
    <div className="space-y-3 rounded-xl bg-surface-base/45 p-4" data-voice-diagnostics="">
      <div className="text-xs font-medium text-fg">{d.workbenchTitle}</div>

      {/* 1. Microphone & Dictation Check */}
      <div className="space-y-2.5 rounded-lg border border-edge-subtle bg-surface-panel/70 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-fg">{d.micSectionTitle}</span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              disabled={callActive || disabled || !canListen || micBusy || aecBusy}
              onClick={() => void runMicTest()}
            >
              {micBusy ? <Loader2 className="size-4 animate-spin" /> : <Mic className="size-4" />}
              {s.testInput}
            </Button>
            {micBusy ? (
              <Button type="button" variant="ghost" onClick={() => { stopMic(); transition('idle'); }}>
                <Square className="size-4" />
                {v.tts.test.stop}
              </Button>
            ) : null}
          </div>
        </div>
        {phase === 'listening' ? (
          <div className="space-y-1" aria-label={d.micLevelLabel}>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-inset">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-75"
                style={{ width: `${Math.max(4, Math.round(micLevel * 100))}%` }}
              />
            </div>
          </div>
        ) : null}
        <div role="status" aria-live="polite" className="space-y-2 text-xs text-fg-muted">
          {phase === 'idle' ? (
            <p>{callActive ? v.experience.endCallBeforeTest : disabled ? s.saveBeforeTest : s.microphoneHint}</p>
          ) : null}
          {phase === 'connecting' ? <p>{s.connecting}</p> : null}
          {phase === 'listening' ? <p>{s.speakNow}</p> : null}
          {transcript ? <p className="rounded-lg bg-surface-base p-3 text-sm text-fg">{transcript}</p> : null}
          {phase === 'passed' ? <p>{s.inputPassed}</p> : null}
          {phase === 'error' ? <p role="alert" className="text-red-600 dark:text-red-400">{error}</p> : null}
        </div>
      </div>

      {/* 2. Speaker Playback Test */}
      <div className="space-y-2 rounded-lg border border-edge-subtle bg-surface-panel/70 p-3" data-diagnostic-section="speaker">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-fg">{d.speakerSectionTitle}</span>
          <Button
            type="button"
            variant="secondary"
            disabled={callActive || speakerBusy || aecBusy}
            onClick={() => void runSpeakerTest()}
          >
            {speakerBusy ? <Loader2 className="size-4 animate-spin" /> : <Volume2 className="size-4" />}
            {d.speakerTestButton}
          </Button>
        </div>
        <div role="status" aria-live="polite" className="text-xs text-fg-muted">
          {speakerPhase === 'playing' ? <p>{d.speakerPlaying}</p> : null}
          {speakerPhase === 'passed' ? (
            <p className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="size-3.5 shrink-0" />
              {speakerMessage}
            </p>
          ) : null}
          {speakerPhase === 'error' ? (
            <p role="alert" className="text-red-600 dark:text-red-400">{speakerMessage}</p>
          ) : null}
        </div>
      </div>

      {/* 3. Acoustic Echo Leak / AEC Check */}
      <div className="space-y-2 rounded-lg border border-edge-subtle bg-surface-panel/70 p-3" data-diagnostic-section="aec">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-fg">{d.aecSectionTitle}</span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={callActive || aecBusy || micBusy || speakerBusy}
              onClick={() => void runAecCheck()}
            >
              {aecBusy ? <Loader2 className="size-4 animate-spin" /> : <Waves className="size-4" />}
              {d.aecTestButton}
            </Button>
            {aecBusy ? (
              <Button type="button" variant="ghost" onClick={() => { stopAec(); setAecPhase('idle'); }}>
                <Square className="size-4" />
                {v.tts.test.stop}
              </Button>
            ) : null}
          </div>
        </div>
        <div role="status" aria-live="polite" className="space-y-1 text-xs text-fg-muted">
          {aecPhase === 'running' ? <p>{d.aecRunning}</p> : null}
          {aecPhase === 'done' && aecResult ? (
            <>
              <p
                className={cn(
                  aecResult.rating === 'good'
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : aecResult.rating === 'warning'
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-red-600 dark:text-red-400',
                )}
                data-aec-rating={aecResult.rating}
              >
                {aecResult.rating === 'good'
                  ? d.aecGood
                  : aecResult.rating === 'warning'
                    ? d.aecWarning
                    : d.aecCheckHeadset}
              </p>
              <p className="tabular-nums text-fg-subtle">
                {formatTemplate(d.aecMetrics, {
                  probe: aecResult.probeRms.toFixed(3),
                  baseline: aecResult.baselineRms.toFixed(3),
                  aec:
                    aecResult.echoCancellation === true
                      ? d.aecEnabled
                      : aecResult.echoCancellation === false
                        ? d.aecDisabled
                        : d.aecUnknown,
                })}
              </p>
            </>
          ) : null}
          {aecPhase === 'error' ? (
            <p role="alert" className="text-red-600 dark:text-red-400">{aecError}</p>
          ) : null}
        </div>
      </div>

      {/* 4. Realtime Voice Readiness & Latency Probe */}
      <div className="space-y-2 rounded-lg border border-edge-subtle bg-surface-panel/70 p-3" data-diagnostic-section="probe">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-fg">{d.probeSectionTitle}</span>
          <Button
            type="button"
            variant="secondary"
            disabled={probeBusy}
            onClick={() => void runReadinessProbe()}
          >
            {probeBusy ? <Loader2 className="size-4 animate-spin" /> : <Activity className="size-4" />}
            {d.probeButton}
          </Button>
        </div>
        <div role="status" aria-live="polite" className="space-y-2 text-xs text-fg-muted">
          {probePhase === 'running' ? (
            <div className="space-y-1.5">
              <p>{d.probeRunning}</p>
              <Skeleton className="h-10 w-full" />
            </div>
          ) : null}
          {probePhase === 'done' && probeResult ? (
            <div
              className="space-y-2"
              data-probe-transport={probeResult.transport.preferredTransport}
              data-probe-preflight={probeResult.preflightOk === null ? 'skipped' : probeResult.preflightOk ? 'ok' : 'failed'}
            >
              <p
                className={cn(
                  'font-medium',
                  probeResult.status.enabled &&
                    probeResult.preflightOk !== false &&
                    (probeResult.status.capabilities.natural.available ||
                      probeResult.status.capabilities.dictation.available)
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-amber-700 dark:text-amber-300',
                )}
              >
                {probeResult.status.enabled &&
                probeResult.preflightOk !== false &&
                (probeResult.status.capabilities.natural.available ||
                  probeResult.status.capabilities.dictation.available)
                  ? d.probeReady
                  : d.probePartial}
              </p>
              <dl className="grid gap-2 rounded-md border border-edge-subtle bg-surface-base/60 p-2.5 sm:grid-cols-4">
                <div>
                  <dt className="text-[11px] text-fg-subtle">{d.probeLatency}</dt>
                  <dd className="mt-0.5 font-mono text-xs tabular-nums text-fg">{probeResult.latencyMs} ms</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-fg-subtle">{d.probeTransport}</dt>
                  <dd className="mt-0.5 flex items-center gap-1 font-mono text-xs text-fg">
                    <Radio className="size-3 text-accent" />
                    {probeResult.transport.preferredTransport}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-fg-subtle">{d.probeProtocol}</dt>
                  <dd className="mt-0.5 font-mono text-xs text-fg">v{probeResult.transport.protocolVersion}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-fg-subtle">{d.probePreflight}</dt>
                  <dd
                    className={cn(
                      'mt-0.5 font-mono text-xs',
                      probeResult.preflightOk === true
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : probeResult.preflightOk === false
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-fg-muted',
                    )}
                  >
                    {probeResult.preflightOk === true
                      ? d.probePreflightPassed
                      : probeResult.preflightOk === false
                        ? d.probePreflightFailed
                        : d.probePreflightSkipped}
                  </dd>
                </div>
              </dl>
              {probeHints.length > 0 ? (
                <ul className="space-y-1 text-fg-muted">
                  {probeHints.map((hint) => (
                    <li key={hint}>• {hint}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {probePhase === 'error' ? (
            <p role="alert" className="text-red-600 dark:text-red-400">{probeError}</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
