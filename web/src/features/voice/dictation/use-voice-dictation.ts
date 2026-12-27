import { useCallback, useEffect, useRef, useState } from 'react';
import {
  PcmFrameCapture,
  PcmStreamEncoder,
  PcmWavRecorder,
  preparePcmAudioContext,
  type PreparedPcmAudioContext,
} from '@xopcai/composer-core/pcm-wav-recorder';

import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import {
  fetchDictationRouteCached,
  getCachedDictationRoute,
  invalidateDictationRouteCache,
  transcribeVoiceBlob,
} from '@/features/chat/composer/voice-transcribe-api';
import {
  ensureElectronMicrophonePermission,
  errorName,
  getMicrophonePermissionState,
  requestPreferredMicrophoneStream,
} from '@/features/voice/microphone-access';
import { acquireMicrophoneLease, releaseMicrophoneLease } from '@/features/voice/microphone-lease';
import { awaitVoiceStartupStep } from '@/features/voice/realtime/startup-step';
import { acceptTranscriptRevision } from '@/features/voice/realtime/transcript-revisions';
import { VoiceSessionClient } from '@/features/voice/realtime/voice-session-client';
import type { ChatMessages } from '@/i18n/messages';
import { fetchJson } from '@/lib/fetch';
import { getLanguage } from '@/lib/storage';
import { apiUrl } from '@/lib/url';

export type VoiceInputPhase = 'idle' | 'requesting' | 'connecting' | 'starting' | 'recording' | 'transcribing' | 'error';
type VoiceCaptureStartStage = 'permission' | 'media' | 'session' | 'recorder';
type VoiceCaptureFailureKind = 'permission' | 'device' | 'session' | 'recorder';

/** At 20 ms per worklet frame, 750 frames buffers up to 15 s of speech while upstream ASR connects. */
const MAX_PRECONNECT_FRAMES = 750;

function isVoiceConfigurationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const body = (error as Error & {
    body?: { error?: string | { code?: string } };
  }).body;
  const code = typeof body?.error === 'object' ? body.error.code : undefined;
  return code === 'VOICE_DISABLED' || code === 'PROVIDER_UNAVAILABLE';
}

function formatElapsed(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec % 60);
  const m = Math.floor(sec / 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function isCapturePending(phase: VoiceInputPhase): boolean {
  return phase === 'requesting' || phase === 'connecting' || phase === 'starting';
}

function classifyFailure(stage: VoiceCaptureStartStage, error: unknown): VoiceCaptureFailureKind {
  if (stage === 'permission') return 'permission';
  if (stage === 'recorder') return 'recorder';
  if (stage === 'session') return 'session';
  const name = errorName(error);
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'permission';
  return 'device';
}

export interface UseVoiceDictationOptions {
  disabled: boolean;
  chat: ChatMessages;
  onTranscript: (text: string) => void;
}

export interface UseVoiceDictationReturn {
  phase: VoiceInputPhase;
  voiceActive: boolean;
  recordedDictation: boolean;
  elapsedLabel: string;
  audioLevel: number;
  partialTranscript: string;
  finalTranscript: string;
  error: string | null;
  failureKind: VoiceCaptureFailureKind | null;
  settingsRequired: boolean;
  startVoiceInput: () => Promise<void>;
  cancelVoiceInput: () => void;
  confirmVoiceInput: () => void;
  retryVoiceInput: () => void;
}

export function useVoiceDictation(options: UseVoiceDictationOptions): UseVoiceDictationReturn {
  const { disabled, chat: m, onTranscript } = options;
  const [phase, setPhase] = useState<VoiceInputPhase>('idle');
  const [recordedDictation, setRecordedDictation] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [partialTranscript, setPartialTranscript] = useState('');
  const [finalTranscript, setFinalTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failureKind, setFailureKind] = useState<VoiceCaptureFailureKind | null>(null);
  const [settingsRequired, setSettingsRequired] = useState(false);

  const ownerRef = useRef(Symbol('voice-dictation'));
  const phaseRef = useRef<VoiceInputPhase>('idle');
  const attemptRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const preparedContextRef = useRef<PreparedPcmAudioContext | null>(null);
  const recorderRef = useRef<PcmWavRecorder | null>(null);
  const recordedBlobRef = useRef<Blob | null>(null);
  const recordedProviderRef = useRef<string | undefined>(undefined);
  const captureRef = useRef<PcmFrameCapture | null>(null);
  const captureSampleRateRef = useRef<number | null>(null);
  const encoderRef = useRef<PcmStreamEncoder | null>(null);
  const preConnectSamplesRef = useRef<Float32Array[]>([]);
  const clientRef = useRef<VoiceSessionClient | null>(null);
  const commitPendingRef = useRef(false);
  const refinementEnabledRef = useRef(false);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordStartPerfRef = useRef<number | null>(null);
  const dictationRef = useRef(new Map<string, string>());
  const transcriptRevisionsRef = useRef(new Map<string, { revision: number; final: boolean }>());
  const finalizingRef = useRef(false);
  const maxSessionMsRef = useRef(600_000);
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const confirmRef = useRef<() => void>(() => {});
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  const updatePhase = useCallback((next: VoiceInputPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const stopTimer = useCallback(() => {
    if (timerIntervalRef.current != null) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
  }, []);

  const stopMedia = useCallback(() => {
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
  }, []);

  const reset = useCallback(() => {
    releaseMicrophoneLease(ownerRef.current);
    attemptRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    preparedContextRef.current?.cancel();
    preparedContextRef.current = null;
    stopTimer();
    stopMedia();
    recorderRef.current?.cancel();
    recorderRef.current = null;
    recordedBlobRef.current = null;
    recordedProviderRef.current = undefined;
    setRecordedDictation(false);
    captureRef.current?.cancel();
    captureRef.current = null;
    captureSampleRateRef.current = null;
    encoderRef.current = null;
    preConnectSamplesRef.current = [];
    clientRef.current = null;
    commitPendingRef.current = false;
    refinementEnabledRef.current = false;
    recordStartPerfRef.current = null;
    setElapsedSec(0);
    setAudioLevel(0);
    setPartialTranscript('');
    setFinalTranscript('');
    setSettingsRequired(false);
    transcriptRevisionsRef.current.clear();
    dictationRef.current.clear();
    finalizingRef.current = false;
  }, [stopMedia, stopTimer]);

  const finishIdle = useCallback(() => {
    reset();
    updatePhase('idle');
  }, [reset, updatePhase]);

  const cancelVoiceInput = useCallback(() => {
    clientRef.current?.stop('user_finished');
    finishIdle();
    setError(null);
    setFailureKind(null);
  }, [finishIdle]);

  const finishDictation = useCallback(async (recognizedText?: string, shouldRefine?: boolean) => {
    if (finalizingRef.current) return;
    finalizingRef.current = true;
    const attempt = attemptRef.current;
    const text = recognizedText ?? [...dictationRef.current.values()].join(' ').trim();
    releaseMicrophoneLease(ownerRef.current);
    stopMedia();
    stopTimer();
    captureRef.current?.cancel();
    captureRef.current = null;
    updatePhase('transcribing');
    if (!text) {
      showComposerNotification('warning', m.voiceTranscribeEmpty);
      finishIdle();
      return;
    }
    let result = text;
    const refine = shouldRefine ?? refinementEnabledRef.current;
    if (refine) {
      try {
        const timeoutSignal = AbortSignal.timeout(15_000);
        const signal = controllerRef.current
          ? AbortSignal.any([controllerRef.current.signal, timeoutSignal])
          : timeoutSignal;
        const refined = await fetchJson<{ payload: { text: string } }>(apiUrl('/api/voice/transcriptions/refine'), {
          method: 'POST',
          body: JSON.stringify({ text }),
          signal,
        });
        if (refined.payload.text.trim()) result = refined.payload.text;
      } catch {
        if (attempt !== attemptRef.current) return;
        showComposerNotification('warning', m.voiceRefinementFailed);
      }
    }
    if (attempt !== attemptRef.current) return;
    onTranscriptRef.current(result);
    finishIdle();
  }, [finishIdle, m.voiceRefinementFailed, m.voiceTranscribeEmpty, stopMedia, stopTimer, updatePhase]);

  const finishRecordedDictation = useCallback(async () => {
    if (finalizingRef.current) return;
    finalizingRef.current = true;
    const attempt = attemptRef.current;
    stopTimer();
    updatePhase('transcribing');
    try {
      const recorder = recorderRef.current;
      if (!recordedBlobRef.current && recorder) {
        const blob = await recorder.stop();
        if (attempt !== attemptRef.current) return;
        recordedBlobRef.current = blob;
      }
      recorderRef.current = null;
      stopMedia();
      releaseMicrophoneLease(ownerRef.current);
      if (attempt !== attemptRef.current) return;
      const audio = recordedBlobRef.current;
      if (!audio) throw new Error(m.voiceTranscribeEmpty);
      const timeoutSignal = AbortSignal.timeout(90_000);
      const signal = controllerRef.current
        ? AbortSignal.any([controllerRef.current.signal, timeoutSignal])
        : timeoutSignal;
      const result = await transcribeVoiceBlob(
        audio,
        audio.type,
        signal,
        recordedProviderRef.current,
      );
      if (attempt !== attemptRef.current) return;
      finalizingRef.current = false;
      await finishDictation(result.text.trim(), result.refinementAvailable === true);
    } catch (cause) {
      if (attempt !== attemptRef.current) return;
      stopMedia();
      releaseMicrophoneLease(ownerRef.current);
      finalizingRef.current = false;
      setError(cause instanceof Error ? cause.message : m.voiceTranscribeFailed);
      setFailureKind('session');
      updatePhase('error');
    }
  }, [finishDictation, m.voiceTranscribeEmpty, m.voiceTranscribeFailed, stopMedia, stopTimer, updatePhase]);

  const handleSessionClose = useCallback((reason: string) => {
    const current = phaseRef.current;
    if (current === 'idle' || current === 'error' || finalizingRef.current) return;
    if (current === 'transcribing' && reason === 'input_committed') {
      void finishDictation();
      return;
    }
    // Keep recognized text recoverable until the user chooses Finish or Cancel.
    releaseMicrophoneLease(ownerRef.current);
    preparedContextRef.current?.cancel();
    preparedContextRef.current = null;
    stopTimer();
    stopMedia();
    captureRef.current?.cancel();
    captureRef.current = null;
    clientRef.current = null;
    commitPendingRef.current = false;
    setError(m.voiceTranscribeFailed);
    setFailureKind('session');
    updatePhase('error');
  }, [finishDictation, m.voiceTranscribeFailed, stopMedia, stopTimer, updatePhase]);

  const startTimer = useCallback(() => {
    stopTimer();
    timerIntervalRef.current = setInterval(() => {
      const startedAt = recordStartPerfRef.current;
      if (startedAt === null) return;
      const elapsedMs = performance.now() - startedAt;
      setElapsedSec(Math.max(0, elapsedMs / 1_000));
      if (elapsedMs >= maxSessionMsRef.current && phaseRef.current === 'recording') {
        confirmRef.current();
      }
    }, 200);
  }, [stopTimer]);

  const flushBufferedAudioToClient = useCallback((client: VoiceSessionClient, sampleRate: number) => {
    const encoder = encoderRef.current ?? new PcmStreamEncoder(sampleRate, client.session.inputFormat.sampleRate);
    encoderRef.current = encoder;
    const buffered = preConnectSamplesRef.current;
    if (buffered.length > 0) {
      preConnectSamplesRef.current = [];
      for (const samples of buffered) {
        const encoded = encoder.push(samples);
        if (encoded.byteLength > 0) client.sendAudio(encoded);
      }
    }
    if (commitPendingRef.current) {
      commitPendingRef.current = false;
      const tail = encoder.flush();
      if (tail.byteLength > 0) client.sendAudio(tail);
      client.commit();
    }
  }, []);

  const reportFailure = useCallback((stage: VoiceCaptureStartStage, cause: unknown, startedAt: number) => {
    const kind = classifyFailure(stage, cause);
    console.error('[chat:voice] dictation start failed', {
      stage,
      durationMs: Math.round(performance.now() - startedAt),
      kind,
      errorName: errorName(cause),
      errorMessage: cause instanceof Error ? cause.message : String(cause),
    });
    if (kind === 'session') invalidateDictationRouteCache();
    clientRef.current?.stop('surface_closed');
    reset();
    updatePhase(kind === 'session' ? 'error' : 'idle');
    const needsSettings = kind === 'session' && isVoiceConfigurationError(cause);
    const message = errorName(cause) === 'TimeoutError'
      ? stage === 'session' ? m.voiceConnectionTimeout : m.voiceMicrophoneTimeout
      : kind === 'permission'
        ? m.voiceMicDenied
        : kind === 'device'
          ? m.voiceMicUnavailable
          : kind === 'recorder'
            ? m.voiceRecorderFailed
            : needsSettings
              ? m.voiceSttNotConfigured
              : cause instanceof Error ? cause.message : m.voiceSttNotConfigured;
    setError(message);
    setFailureKind(kind);
    setSettingsRequired(needsSettings);
    showComposerNotification(
      'error',
      message,
      undefined,
      needsSettings ? { href: '/settings/capabilities/models?configure=transcription' } : undefined,
    );
  }, [m, reset, updatePhase]);

  const startVoiceInput = useCallback(async () => {
    if (disabled || phaseRef.current !== 'idle') return;
    if (!acquireMicrophoneLease(ownerRef.current)) {
      setError(m.callCaptureBusy);
      showComposerNotification('error', m.callCaptureBusy);
      return;
    }

    const controller = new AbortController();
    controllerRef.current = controller;
    setError(null);
    setFailureKind(null);
    setSettingsRequired(false);
    const attempt = ++attemptRef.current;
    const isCurrent = () => attempt === attemptRef.current;
    const startedAt = performance.now();
    const wait = <T,>(pending: Promise<T>, timeoutMs: number, onLateResult?: (value: T) => void) =>
      awaitVoiceStartupStep(pending, controller.signal, timeoutMs, onLateResult);

    let stage: VoiceCaptureStartStage = 'session';
    try {
      let route = getCachedDictationRoute();
      if (!route) {
        updatePhase('connecting');
        route = await wait(fetchDictationRouteCached(controller.signal), 20_000);
        if (!isCurrent()) return;
      }
      if (route.mode === 'unavailable') {
        const unavailable = new Error(m.voiceSttNotConfigured);
        Object.assign(unavailable, { body: { error: { code: 'PROVIDER_UNAVAILABLE' } } });
        throw unavailable;
      }
      const recorded = route.mode === 'recorded';
      refinementEnabledRef.current = route.refinementEnabled === true;

      stage = 'permission';
      const permissionState = await wait(getMicrophonePermissionState(), 5_000);
      if (!isCurrent()) return;
      await wait(
        ensureElectronMicrophonePermission({
          permissionState,
          onRequesting: () => { if (isCurrent()) updatePhase('requesting'); },
        }),
        60_000,
      );
      if (!isCurrent()) return;

      updatePhase('starting');
      window.dispatchEvent(new Event('xopc-voice-recording-start'));

      // Overlap AudioWorklet module loading and streaming WS handshake with getUserMedia.
      const preparedContext = preparePcmAudioContext();
      preparedContextRef.current = preparedContext;
      dictationRef.current.clear();
      preConnectSamplesRef.current = [];
      commitPendingRef.current = false;

      if (!recorded) {
        void wait(
          VoiceSessionClient.connect({
            language: getLanguage(),
            purpose: 'dictation',
            signal: controller.signal,
            onEvent: (event) => {
              if (!isCurrent()) return;
              if (event.type === 'input.transcript.delta' || event.type === 'input.transcript.final') {
                if (!acceptTranscriptRevision(
                  transcriptRevisionsRef.current,
                  event.payload.utteranceId,
                  event.payload.revision,
                  event.type === 'input.transcript.final',
                )) return;
              }
              if (event.type === 'input.transcript.delta') {
                setPartialTranscript(event.payload.text);
              }
              if (event.type === 'input.transcript.final') {
                const text = event.payload.text.trim();
                setPartialTranscript('');
                if (text) {
                  dictationRef.current.set(event.payload.utteranceId, text);
                  const joined = [...dictationRef.current.values()].join(' ');
                  setFinalTranscript(joined);
                  if (joined.length >= 20_000 && phaseRef.current === 'recording') {
                    confirmRef.current();
                  }
                }
              }
              if (event.type === 'session.error' && event.payload.recoverable && event.payload.code === 'INPUT_DROPPED') {
                showComposerNotification('warning', m.voiceInputDropped);
              }
              if (event.type === 'session.error' && !event.payload.recoverable) {
                const needsSettings = event.payload.code === 'PROVIDER_UNAVAILABLE';
                const message = event.payload.code === 'CONTEXT_CHANGED'
                  ? m.voiceContextChanged
                  : needsSettings
                    ? m.voiceSttNotConfigured
                    : event.payload.message;
                if (needsSettings) invalidateDictationRouteCache();
                setError(message);
                setFailureKind('session');
                setSettingsRequired(needsSettings);
                showComposerNotification(
                  'error',
                  message,
                  undefined,
                  needsSettings ? { href: '/settings/capabilities/models?configure=transcription' } : undefined,
                );
                clientRef.current?.stop('surface_closed');
                releaseMicrophoneLease(ownerRef.current);
                preparedContextRef.current?.cancel();
                preparedContextRef.current = null;
                stopTimer();
                stopMedia();
                captureRef.current?.cancel();
                captureRef.current = null;
                clientRef.current = null;
                commitPendingRef.current = false;
                updatePhase('error');
              }
            },
            onClose: (reason) => {
              if (isCurrent()) handleSessionClose(reason);
            },
          }),
          20_000,
          (lateClient) => lateClient.stop('surface_closed'),
        ).then((client) => {
          if (!isCurrent() || phaseRef.current === 'idle' || phaseRef.current === 'error') {
            client.stop('surface_closed');
            return;
          }
          clientRef.current = client;
          maxSessionMsRef.current = client.session.limits.maxSessionMs;
          if (captureSampleRateRef.current !== null) {
            flushBufferedAudioToClient(client, captureSampleRateRef.current);
          }
        }).catch((connectError) => {
          if (!isCurrent() || finalizingRef.current) return;
          reportFailure('session', connectError, startedAt);
        });
      }

      stage = 'media';
      const stream = await wait(
        requestPreferredMicrophoneStream(controller.signal),
        15_000,
        (lateStream) => lateStream.getTracks().forEach((track) => track.stop()),
      );
      if (!isCurrent() || !isCapturePending(phaseRef.current)) {
        stream.getTracks().forEach((track) => track.stop());
        preparedContext.cancel();
        return;
      }
      mediaStreamRef.current = stream;

      stage = 'recorder';
      if (recorded) {
        const recorder = await wait(
          PcmWavRecorder.start(stream, {
            preparedContext,
            onAudioLevel: ({ level }) => { if (isCurrent()) setAudioLevel(Math.min(1, level * 8)); },
          }),
          15_000,
          (lateRecorder) => lateRecorder.cancel(),
        );
        preparedContextRef.current = null;
        if (!isCurrent() || !isCapturePending(phaseRef.current)) {
          recorder.cancel();
          return;
        }
        recorderRef.current = recorder;
        recordedProviderRef.current = route.provider;
        setRecordedDictation(true);
        maxSessionMsRef.current = 600_000;
        recordStartPerfRef.current = performance.now();
        setElapsedSec(0);
        updatePhase('recording');
        startTimer();
        return;
      }

      let meterFrame = 0;
      const capture = await wait(
        PcmFrameCapture.start(stream, {
          frameDurationMs: 20,
          preparedContext,
          onSamples: (samples) => {
            if (!isCurrent()) return;
            const activeClient = clientRef.current;
            const activeEncoder = encoderRef.current;
            if (activeClient && activeEncoder) {
              const encoded = activeEncoder.push(samples);
              if (encoded.byteLength > 0) activeClient.sendAudio(encoded);
              return;
            }
            const buffer = preConnectSamplesRef.current;
            if (buffer.length >= MAX_PRECONNECT_FRAMES) buffer.shift();
            buffer.push(samples);
          },
          onAudioLevel: ({ level }) => {
            if (!isCurrent()) return;
            if (meterFrame++ % 2 === 0) setAudioLevel(Math.min(1, level * 8));
          },
        }),
        15_000,
        (lateCapture) => lateCapture.cancel(),
      );
      preparedContextRef.current = null;
      if (!isCurrent() || !isCapturePending(phaseRef.current)) {
        capture.cancel();
        clientRef.current?.stop('surface_closed');
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      captureRef.current = capture;
      captureSampleRateRef.current = capture.sampleRate;
      if (clientRef.current) {
        flushBufferedAudioToClient(clientRef.current, capture.sampleRate);
      }
      recordStartPerfRef.current = performance.now();
      setElapsedSec(0);
      updatePhase('recording');
      startTimer();
    } catch (cause) {
      if (!isCurrent()) return;
      reportFailure(stage, cause, startedAt);
    }
  }, [
    disabled,
    flushBufferedAudioToClient,
    handleSessionClose,
    m.callCaptureBusy,
    m.voiceContextChanged,
    m.voiceInputDropped,
    m.voiceSttNotConfigured,
    reportFailure,
    startTimer,
    stopMedia,
    stopTimer,
    updatePhase,
  ]);

  const confirmVoiceInput = useCallback(() => {
    if (recorderRef.current || recordedBlobRef.current) {
      void finishRecordedDictation();
      return;
    }
    if (phaseRef.current === 'error' && dictationRef.current.size) {
      void finishDictation();
      return;
    }
    if (phaseRef.current !== 'recording') return;
    updatePhase('transcribing');
    stopTimer();
    stopMedia();
    releaseMicrophoneLease(ownerRef.current);
    const capture = captureRef.current;
    const attempt = attemptRef.current;
    captureRef.current = null;
    void (capture ? capture.stop() : Promise.resolve()).then(() => {
      if (attempt !== attemptRef.current) return;
      const client = clientRef.current;
      if (client) {
        if (captureSampleRateRef.current !== null && !encoderRef.current) {
          commitPendingRef.current = true;
          flushBufferedAudioToClient(client, captureSampleRateRef.current);
          return;
        }
        const finalAudio = encoderRef.current?.flush();
        if (finalAudio && finalAudio.byteLength > 0) client.sendAudio(finalAudio);
        client.commit();
      } else {
        // Streaming session is still finishing its handshake; flush and commit on ready.
        commitPendingRef.current = true;
      }
    }).catch(() => {
      if (attempt !== attemptRef.current) return;
      showComposerNotification('error', m.voiceTranscribeFailed);
      clientRef.current?.stop('surface_closed');
      reset();
      updatePhase('error');
    });
  }, [
    finishDictation,
    finishRecordedDictation,
    flushBufferedAudioToClient,
    m.voiceTranscribeFailed,
    reset,
    stopMedia,
    stopTimer,
    updatePhase,
  ]);
  confirmRef.current = confirmVoiceInput;

  const retryVoiceInput = useCallback(() => {
    if (phaseRef.current !== 'error') return;
    if (recordedBlobRef.current) {
      void finishRecordedDictation();
      return;
    }
    reset();
    updatePhase('idle');
    void startVoiceInput();
  }, [finishRecordedDictation, reset, startVoiceInput, updatePhase]);

  useEffect(() => () => {
    releaseMicrophoneLease(ownerRef.current);
    attemptRef.current += 1;
    controllerRef.current?.abort();
    preparedContextRef.current?.cancel();
    recorderRef.current?.cancel();
    recordedBlobRef.current = null;
    captureRef.current?.cancel();
    clientRef.current?.stop('surface_closed');
    stopMedia();
    stopTimer();
  }, [stopMedia, stopTimer]);

  return {
    phase,
    voiceActive: phase !== 'idle',
    recordedDictation,
    elapsedLabel: formatElapsed(elapsedSec),
    audioLevel,
    partialTranscript,
    finalTranscript,
    error,
    failureKind,
    settingsRequired,
    startVoiceInput,
    cancelVoiceInput,
    confirmVoiceInput,
    retryVoiceInput,
  };
}
