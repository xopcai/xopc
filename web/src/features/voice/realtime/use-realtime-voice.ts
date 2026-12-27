import type { ClarificationPresentation } from '@xopcai/gateway-contract';
import type { HiggsVoice } from '@xopcai/realtime-protocol/voice';
import {
  PcmFrameCapture,
  PcmStreamEncoder,
  preparePcmAudioContext,
  type PreparedPcmAudioContext,
} from '@xopcai/composer-core/pcm-wav-recorder';
import { useCallback, useEffect, useRef, useState } from 'react';

import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import type { VoiceInputPhase } from '@/features/voice/dictation/use-voice-dictation';
import {
  ensureElectronMicrophonePermission,
  errorName,
  getMicrophonePermissionState,
  requestPreferredMicrophoneStream,
} from '@/features/voice/microphone-access';
import { acquireMicrophoneLease, releaseMicrophoneLease } from '@/features/voice/microphone-lease';
import { PcmPlayer } from '@/features/voice/realtime/pcm-player';
import { VoiceSessionClient } from '@/features/voice/realtime/voice-session-client';
import type { ChatMessages } from '@/i18n/messages';
import { getLanguage } from '@/lib/storage';

import { awaitVoiceStartupStep } from './startup-step';
import { acceptTranscriptRevision } from './transcript-revisions';

export type { VoiceInputPhase };
type VoiceCaptureStartStage = 'permission' | 'media' | 'session' | 'recorder';
type VoiceCaptureFailureKind = 'permission' | 'device' | 'session' | 'recorder';

function isVoiceConfigurationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const body = (error as Error & {
    body?: { error?: string | { code?: string } };
  }).body;
  const code = typeof body?.error === 'object' ? body.error.code : undefined;
  return code === 'VOICE_DISABLED' || code === 'PROVIDER_UNAVAILABLE';
}

export type VoiceResponsePhase = 'idle' | 'thinking' | 'speaking';
export type CallConnectionStage = 'preparing' | 'dialing' | 'slow' | null;

function formatElapsed(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec % 60);
  const m = Math.floor(sec / 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function isCapturePending(phase: VoiceInputPhase): boolean {
  return phase === 'requesting' || phase === 'connecting' || phase === 'starting';
}

export function classifyVoiceCaptureFailure(
  stage: VoiceCaptureStartStage,
  error: unknown,
): VoiceCaptureFailureKind {
  if (stage === 'permission') return 'permission';
  if (stage === 'recorder') return 'recorder';
  if (stage === 'session') return 'session';
  const name = errorName(error);
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'permission';
  return 'device';
}

export interface UseRealtimeVoiceOptions {
  disabled: boolean;
  chat: ChatMessages;
  onTranscript?: (text: string) => void;
  onTestAudioPlayed?: () => void;
}

export interface UseRealtimeVoiceReturn {
  phase: VoiceInputPhase;
  voiceActive: boolean;
  elapsedLabel: string;
  audioLevel: number;
  partialTranscript: string;
  finalTranscript: string;
  responseText: string;
  activeTaskIds: string[];
  cancelTask: (taskId: string) => void;
  activities: Array<{ toolCallId: string; toolName: string; status: 'running' | 'completed' | 'failed' }>;
  clarification: (ClarificationPresentation & {
    responseId: string;
    requestId: string;
    kind: 'input' | 'approval';
    question: string;
    version: number;
    createdAt: number;
    expiresAt?: number;
  }) | null;
  dismissClarification: (requestId: string) => void;
  responsePhase: VoiceResponsePhase;
  callConnectionStage: CallConnectionStage;
  muted: boolean;
  error: string | null;
  failureKind: VoiceCaptureFailureKind | null;
  settingsRequired: boolean;
  endedReason: string | null;
  startVoiceConversation: (conversationId: string) => Promise<void>;
  startHiggsTest: (voice: HiggsVoice) => Promise<void>;
  interruptResponse: () => void;
  toggleMute: () => void;
  cancelVoiceInput: () => void;
  retryVoiceInput: () => void;
}

export function useRealtimeVoice(options: UseRealtimeVoiceOptions): UseRealtimeVoiceReturn {
  const { disabled, chat: m } = options;
  const [phase, setPhase] = useState<VoiceInputPhase>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [partialTranscript, setPartialTranscript] = useState('');
  const [finalTranscript, setFinalTranscript] = useState('');
  const [responseText, setResponseText] = useState('');
  const [activities, setActivities] = useState<UseRealtimeVoiceReturn['activities']>([]);
  const [clarification, setClarification] = useState<UseRealtimeVoiceReturn['clarification']>(null);
  const [responsePhase, setResponsePhase] = useState<VoiceResponsePhase>('idle');
  const [callConnectionStage, setCallConnectionStage] = useState<CallConnectionStage>(null);
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [failureKind, setFailureKind] = useState<VoiceCaptureFailureKind | null>(null);
  const [settingsRequired, setSettingsRequired] = useState(false);
  const [endedReason, setEndedReason] = useState<string | null>(null);
  const callConversationIdRef = useRef<string | undefined>(undefined);
  const controllerRef = useRef<AbortController | null>(null);

  const ownerRef = useRef(Symbol('voice-conversation'));
  const phaseRef = useRef<VoiceInputPhase>('idle');
  const attemptRef = useRef(0);
  const preparedContextRef = useRef<PreparedPcmAudioContext | null>(null);
  const captureRef = useRef<PcmFrameCapture | null>(null);
  const encoderRef = useRef<PcmStreamEncoder | null>(null);
  const clientRef = useRef<VoiceSessionClient | null>(null);
  const testHiggsVoiceRef = useRef<HiggsVoice | undefined>(undefined);
  const playerRef = useRef<PcmPlayer | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordStartPerfRef = useRef<number | null>(null);
  const transcriptRevisionsRef = useRef(new Map<string, { revision: number; final: boolean }>());
  const activeResponseIdRef = useRef<string | null>(null);
  const runningTaskIdsRef = useRef(new Set<string>());
  const [activeTaskIds, setActiveTaskIds] = useState<string[]>([]);
  const responseDoneRef = useRef(false);
  const speechStoppedAtRef = useRef<number | null>(null);
  const firstAudioRef = useRef(false);
  const speakingUtterancesRef = useRef(new Set<string>());
  const playedBytesRef = useRef(0);
  const lastAckedBytesRef = useRef(0);
  const lastAudioAckAtRef = useRef(0);
  const responseAudioSampleRateRef = useRef(24_000);
  const maxSessionMsRef = useRef(600_000);
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const slowConnectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onTestAudioPlayed = useRef(options.onTestAudioPlayed);
  onTestAudioPlayed.current = options.onTestAudioPlayed;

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
    if (slowConnectionTimerRef.current !== null) clearTimeout(slowConnectionTimerRef.current);
    slowConnectionTimerRef.current = null;
    playerRef.current?.stopRingback();
    stopMedia();
    captureRef.current?.cancel();
    captureRef.current = null;
    encoderRef.current = null;
    clientRef.current = null;
    const player = playerRef.current;
    playerRef.current = null;
    void player?.close();
    recordStartPerfRef.current = null;
    setElapsedSec(0);
    setAudioLevel(0);
    setPartialTranscript('');
    setFinalTranscript('');
    setResponseText('');
    setResponsePhase('idle');
    setCallConnectionStage(null);
    setActivities([]);
    setClarification(null);
    speechStoppedAtRef.current = null;
    speakingUtterancesRef.current.clear();
    mutedRef.current = false;
    setMuted(false);
    setSettingsRequired(false);
    transcriptRevisionsRef.current.clear();
    activeResponseIdRef.current = null;
    playedBytesRef.current = 0;
    lastAckedBytesRef.current = 0;
    lastAudioAckAtRef.current = 0;
    responseAudioSampleRateRef.current = 24_000;
    runningTaskIdsRef.current.clear();
    setActiveTaskIds([]);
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
    setEndedReason(null);
  }, [finishIdle]);

  const handleSessionClose = useCallback((reason: string) => {
    setEndedReason(reason);
    const current = phaseRef.current;
    if (current === 'idle' || current === 'error') return;
    finishIdle();
  }, [finishIdle]);

  const startTimer = useCallback(() => {
    stopTimer();
    timerIntervalRef.current = setInterval(() => {
      const startedAt = recordStartPerfRef.current;
      if (startedAt === null) return;
      const elapsedMs = performance.now() - startedAt;
      setElapsedSec(Math.max(0, elapsedMs / 1_000));
      if (elapsedMs >= maxSessionMsRef.current && phaseRef.current === 'recording') {
        setEndedReason('session_limit');
        clientRef.current?.stop('user_finished');
        finishIdle();
      }
    }, 200);
  }, [finishIdle, stopTimer]);

  const beginConversation = useCallback(async (conversationKey?: string, testHiggsVoice?: HiggsVoice) => {
    if (disabled || phaseRef.current !== 'idle') return;
    if (!conversationKey && !testHiggsVoice) return;
    if (!acquireMicrophoneLease(ownerRef.current)) {
      setError(m.callCaptureBusy);
      return;
    }
    callConversationIdRef.current = conversationKey;
    testHiggsVoiceRef.current = testHiggsVoice;
    const controller = new AbortController();
    controllerRef.current = controller;
    setError(null);
    setFailureKind(null);
    setEndedReason(null);
    const attempt = ++attemptRef.current;
    const isCurrent = () => attempt === attemptRef.current;
    setCallConnectionStage('preparing');
    setResponseText('');
    updatePhase('connecting');
    const startedAt = performance.now();
    const wait = <T,>(pending: Promise<T>, timeoutMs: number, onLateResult?: (value: T) => void) =>
      awaitVoiceStartupStep(pending, controller.signal, timeoutMs, onLateResult);
    let stage: VoiceCaptureStartStage = 'recorder';
    try {
      const player = new PcmPlayer();
      playerRef.current = player;
      await wait(player.start(), 10_000);
      if (!isCurrent()) { void player.close(); return; }

      stage = 'session';
      const callTarget = {
        ...(testHiggsVoice ? { testHiggsVoice } : {}),
        conversationId: conversationKey,
      };
      const timingMetrics = await wait(VoiceSessionClient.preflight({ purpose: 'conversation', ...callTarget, signal: controller.signal }), 20_000);
      let testAudioPlayed = false;
      if (!isCurrent()) return;

      stage = 'permission';
      const permissionState = await wait(getMicrophonePermissionState(), 5_000);
      if (!isCurrent() || !isCapturePending(phaseRef.current)) return;
      await wait(
        ensureElectronMicrophonePermission({
          permissionState,
          onRequesting: () => { if (isCurrent()) updatePhase('requesting'); },
        }),
        60_000,
      );
      if (!isCurrent() || !isCapturePending(phaseRef.current)) return;

      updatePhase('starting');
      window.dispatchEvent(new Event('xopc-voice-recording-start'));
      const preparedContext = typeof preparePcmAudioContext === 'function' ? preparePcmAudioContext() : undefined;
      preparedContextRef.current = preparedContext ?? null;

      stage = 'media';
      const stream = await wait(
        requestPreferredMicrophoneStream(controller.signal),
        15_000,
        (lateStream) => lateStream.getTracks().forEach((track) => track.stop()),
      );
      if (!isCurrent() || !isCapturePending(phaseRef.current)) {
        stream.getTracks().forEach((track) => track.stop());
        preparedContext?.cancel();
        return;
      }
      mediaStreamRef.current = stream;

      setCallConnectionStage('dialing');
      playerRef.current?.startRingback();
      slowConnectionTimerRef.current = setTimeout(() => {
        if (!isCurrent()) return;
        playerRef.current?.stopRingback();
        setCallConnectionStage('slow');
        slowConnectionTimerRef.current = null;
      }, 12_000);

      stage = 'session';
      updatePhase('connecting');
      const client = await wait(VoiceSessionClient.connect({
        timingMetrics,
        language: getLanguage(),
        purpose: 'conversation',
        signal: controller.signal,
        ...callTarget,
        onEvent: (event) => {
          if (!isCurrent()) return;
          if (event.type === 'input.transcript.delta' || event.type === 'input.transcript.final') {
            if (!acceptTranscriptRevision(transcriptRevisionsRef.current, event.payload.utteranceId,
              event.payload.revision, event.type === 'input.transcript.final')) return;
          }
          if (event.type === 'input.transcript.delta') setPartialTranscript(event.payload.text);
          if (event.type === 'input.transcript.final') {
            const text = event.payload.text.trim();
            setPartialTranscript('');
            setFinalTranscript(text);
          }
          if (event.type === 'input.speech_started' && !mutedRef.current && clientRef.current?.session.bargeIn
            && activeResponseIdRef.current && firstAudioRef.current) {
            if (speakingUtterancesRef.current.size < 32) speakingUtterancesRef.current.add(event.payload.utteranceId);
            playerRef.current?.duck(true);
          }
          if (event.type === 'input.speech_stopped') {
            speechStoppedAtRef.current = performance.now();
            if (speakingUtterancesRef.current.delete(event.payload.utteranceId) && speakingUtterancesRef.current.size === 0) {
              playerRef.current?.duck(false);
            }
          }
          if (event.type === 'response.created') {
            if (activeResponseIdRef.current) {
              if (activeResponseIdRef.current !== event.payload.responseId) clientRef.current?.cancelResponse(event.payload.responseId);
              return;
            }
            activeResponseIdRef.current = event.payload.responseId;
            speakingUtterancesRef.current.clear();
            playerRef.current?.duck(false);
            responseDoneRef.current = false;
            firstAudioRef.current = false;
            playedBytesRef.current = 0;
            lastAckedBytesRef.current = 0;
            lastAudioAckAtRef.current = 0;
            responseAudioSampleRateRef.current = 24_000;
            setResponseText('');
            if (!runningTaskIdsRef.current.size) {
              setActivities([]);
              setClarification(null);
            }
            setResponsePhase('thinking');
          }
          if (event.type === 'task.created') {
            runningTaskIdsRef.current.add(event.payload.taskId);
            setActiveTaskIds([...runningTaskIdsRef.current]);
          }
          if (event.type === 'task.activity' && runningTaskIdsRef.current.has(event.payload.taskId)) {
            const activity = { toolCallId: event.payload.toolCallId, toolName: event.payload.toolName, status: event.payload.status };
            setActivities((current) => [...current.filter((value) => value.toolCallId !== activity.toolCallId), activity].slice(-8));
          }
          if (event.type === 'task.done') {
            runningTaskIdsRef.current.delete(event.payload.taskId);
            setActiveTaskIds([...runningTaskIdsRef.current]);
            if (!runningTaskIdsRef.current.size) setActivities([]);
          }
          if (event.type === 'response.clarification') setClarification(event.payload);
          if (event.type === 'response.text.delta' && activeResponseIdRef.current === event.payload.responseId) {
            setResponsePhase('speaking');
            setResponseText((current) => current + event.payload.delta);
          }
          if (event.type === 'response.audio.started' && activeResponseIdRef.current === event.payload.responseId) {
            responseAudioSampleRateRef.current = event.payload.format?.sampleRate ?? 24_000;
            setResponsePhase('speaking');
          }
          if (event.type === 'response.done' && activeResponseIdRef.current === event.payload.responseId) {
            responseDoneRef.current = true;
            if (!playerRef.current?.hasPendingAudio) {
              if (playedBytesRef.current > lastAckedBytesRef.current) {
                lastAckedBytesRef.current = playedBytesRef.current;
                clientRef.current?.acknowledgeAudio(
                  event.payload.responseId,
                  playedBytesRef.current,
                  responseAudioSampleRateRef.current,
                );
              }
              playerRef.current?.resetTurn();
              activeResponseIdRef.current = null;
              setResponsePhase('idle');
            }
          }
          if (event.type === 'response.cancelled' && activeResponseIdRef.current === event.payload.responseId) {
            speakingUtterancesRef.current.clear();
            activeResponseIdRef.current = null;
            setResponsePhase('idle');
            playerRef.current?.clear();
          }
          if (event.type === 'session.error' && event.payload.recoverable && event.payload.code === 'RESPONSE_FAILED') {
            showComposerNotification('warning', m.voiceResponseFailed);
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
            setError(message);
            setFailureKind('session');
            setSettingsRequired(needsSettings);
            clientRef.current?.stop('surface_closed');
            reset();
            updatePhase('error');
          }
        },
        onAudio: (audio, frameResponseId) => {
          if (!isCurrent()) return;
          const responseId = activeResponseIdRef.current;
          if (!responseId || frameResponseId !== responseId) return;
          const firstAudio = !firstAudioRef.current;
          const speechStoppedAt = speechStoppedAtRef.current;
          if (firstAudio) {
            firstAudioRef.current = true;
            lastAudioAckAtRef.current = performance.now();
            if (speechStoppedAtRef.current !== null) clientRef.current?.reportMetric(responseId, 'speech_end_to_audio_received', performance.now() - speechStoppedAtRef.current);
            speechStoppedAtRef.current = null;
          }
          const sampleRate = responseAudioSampleRateRef.current;
          const schedulingDelayMs = playerRef.current?.enqueue(audio, () => {
            if (activeResponseIdRef.current !== responseId) return;
            playedBytesRef.current += audio.byteLength;
            const drained = !playerRef.current?.hasPendingAudio;
            const completed = responseDoneRef.current && drained;
            const now = performance.now();
            if (completed || drained || now - lastAudioAckAtRef.current >= 250) {
              lastAudioAckAtRef.current = now;
              lastAckedBytesRef.current = playedBytesRef.current;
              clientRef.current?.acknowledgeAudio(responseId, playedBytesRef.current, sampleRate);
            }
            if (testHiggsVoice && !testAudioPlayed && new Int16Array(audio).some(sample => Math.abs(sample) > 96)) {
              testAudioPlayed = true;
              onTestAudioPlayed.current?.();
            }
            if (completed) {
              playerRef.current?.resetTurn();
              activeResponseIdRef.current = null;
              setResponsePhase('idle');
            }
          }, sampleRate);
          if (firstAudio && speechStoppedAt !== null && schedulingDelayMs !== undefined) {
            clientRef.current?.reportMetric(responseId, 'speech_end_to_audio_scheduled',
              performance.now() - speechStoppedAt + schedulingDelayMs);
          }
        },
        onClose: (reason) => { if (isCurrent()) handleSessionClose(reason); },
      }), 20_000, (lateClient) => lateClient.stop('surface_closed'));
      if (!isCurrent()) { client.stop('surface_closed'); return; }
      playerRef.current?.stopRingback();
      if (slowConnectionTimerRef.current !== null) clearTimeout(slowConnectionTimerRef.current);
      slowConnectionTimerRef.current = null;
      clientRef.current = client;
      maxSessionMsRef.current = client.session.limits.maxSessionMs;

      stage = 'recorder';
      updatePhase('starting');
      let encoder: PcmStreamEncoder | undefined;
      const pendingSamples: Float32Array[] = [];
      const localOnsetEnabled = stream.getAudioTracks()[0]?.getSettings?.().echoCancellation === true;
      let noiseFloor = 0.005;
      let loudFrames = 0;
      let quietFrames = 0;
      let onsetDetected = false;
      let meterFrame = 0;
      const capture = await wait(PcmFrameCapture.start(stream, {
        frameDurationMs: 20,
        ...(preparedContext ? { preparedContext } : {}),
        onSamples: (samples) => {
          if (!isCurrent() || mutedRef.current) return;
          if (!encoder) {
            pendingSamples.push(samples);
            return;
          }
          const encoded = (encoderRef.current ?? encoder).push(samples);
          if (encoded) client.sendAudio(encoded);
        },
        onAudioLevel: ({ level }) => {
          if (!isCurrent()) return;
          if (mutedRef.current) {
            loudFrames = quietFrames = 0;
            onsetDetected = false;
            return;
          }
          if (meterFrame++ % 2 === 0) setAudioLevel(Math.min(1, level * 8));
          if (!localOnsetEnabled || !client.session.bargeIn) return;
          if (!activeResponseIdRef.current || !firstAudioRef.current || !playerRef.current?.hasPendingAudio) {
            if (level < 0.02) noiseFloor += (level - noiseFloor) * 0.05;
            loudFrames = quietFrames = 0;
            onsetDetected = false;
            return;
          }
          if (level >= Math.max(0.022, noiseFloor * 3)) {
            quietFrames = 0;
            if (!onsetDetected && ++loudFrames >= 3) {
              onsetDetected = true;
              playerRef.current.duckForVoiceOnset();
            }
          } else {
            loudFrames = 0;
            if (++quietFrames >= 6) onsetDetected = false;
          }
        },
      }), 15_000, (lateCapture) => lateCapture.cancel());
      preparedContextRef.current = null;
      if (!isCurrent() || !isCapturePending(phaseRef.current)) {
        capture.cancel();
        client.stop('surface_closed');
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      captureRef.current = capture;
      // Starting microphone capture can interrupt output or switch the audio route; reconfirm playback.
      await wait(player.start(), 10_000);
      if (!isCurrent()) return;
      encoder = new PcmStreamEncoder(capture.sampleRate, client.session.inputFormat.sampleRate);
      encoderRef.current = encoder;
      for (const samples of pendingSamples) client.sendAudio(encoder.push(samples));
      recordStartPerfRef.current = performance.now();
      setElapsedSec(0);
      updatePhase('recording');
      setCallConnectionStage(null);
      startTimer();
    } catch (error) {
      if (!isCurrent()) return;
      const kind = classifyVoiceCaptureFailure(stage, error);
      console.error('[chat:voice] realtime capture start failed', {
        stage,
        durationMs: Math.round(performance.now() - startedAt),
        kind,
        errorName: errorName(error),
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      clientRef.current?.stop('surface_closed');
      reset();
      updatePhase(kind === 'session' ? 'error' : 'idle');
      const needsSettings = kind === 'session' && isVoiceConfigurationError(error);
      const message = errorName(error) === 'TimeoutError'
        ? stage === 'session' ? m.voiceConnectionTimeout : m.voiceMicrophoneTimeout
        : kind === 'permission'
          ? m.voiceMicDenied
          : kind === 'device'
            ? m.voiceMicUnavailable
            : kind === 'recorder'
              ? m.voiceRecorderFailed
              : needsSettings
                ? m.voiceSttNotConfigured
                : error instanceof Error ? error.message : m.voiceSttNotConfigured;
      setError(message);
      setFailureKind(kind);
      setSettingsRequired(needsSettings);
    }
  }, [disabled, handleSessionClose, m, reset, startTimer, updatePhase]);

  useEffect(() => () => {
    releaseMicrophoneLease(ownerRef.current);
    attemptRef.current += 1;
    controllerRef.current?.abort();
    preparedContextRef.current?.cancel();
    captureRef.current?.cancel();
    clientRef.current?.stop('surface_closed');
    void playerRef.current?.close();
    if (slowConnectionTimerRef.current !== null) clearTimeout(slowConnectionTimerRef.current);
    stopMedia();
    stopTimer();
  }, [stopMedia, stopTimer]);

  const retryVoiceInput = useCallback(() => {
    if (phaseRef.current !== 'error') return;
    reset();
    updatePhase('idle');
    void beginConversation(callConversationIdRef.current, testHiggsVoiceRef.current);
  }, [beginConversation, reset, updatePhase]);

  const startVoiceConversation = useCallback((key: string) => beginConversation(key), [beginConversation]);
  const startHiggsTest = useCallback((voice: HiggsVoice) => beginConversation(undefined, voice), [beginConversation]);
  const interruptResponse = useCallback(() => {
    const startedAt = performance.now();
    const responseId = activeResponseIdRef.current;
    playerRef.current?.clear();
    speakingUtterancesRef.current.clear();
    activeResponseIdRef.current = null;
    setResponsePhase('idle');
    if (responseId) {
      if (playedBytesRef.current > lastAckedBytesRef.current) {
        lastAckedBytesRef.current = playedBytesRef.current;
        clientRef.current?.acknowledgeAudio(
          responseId,
          playedBytesRef.current,
          responseAudioSampleRateRef.current,
        );
      }
      clientRef.current?.reportMetric(responseId, 'local_stop', performance.now() - startedAt);
      clientRef.current?.cancelResponse(responseId);
    }
  }, []);
  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    if (next) {
      speakingUtterancesRef.current.clear();
      playerRef.current?.duck(false);
    }
    mediaStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = !next; });
    const capture = captureRef.current;
    const client = clientRef.current;
    if (capture && client) {
      encoderRef.current = new PcmStreamEncoder(capture.sampleRate, client.session.inputFormat.sampleRate);
    }
    client?.setInputMuted(next);
    setPartialTranscript('');
    setAudioLevel(0);
    playerRef.current?.duck(false);
    setMuted(next);
  }, []);

  return {
    phase,
    voiceActive: phase !== 'idle',
    elapsedLabel: formatElapsed(elapsedSec),
    audioLevel,
    partialTranscript,
    finalTranscript,
    responseText,
    activeTaskIds,
    cancelTask: (taskId) => { if (runningTaskIdsRef.current.has(taskId)) clientRef.current?.cancelTask(taskId); },
    activities,
    clarification,
    dismissClarification: (requestId) => setClarification((current) => current?.requestId === requestId ? null : current),
    responsePhase,
    callConnectionStage,
    muted,
    error,
    failureKind,
    settingsRequired,
    endedReason,
    startVoiceConversation,
    startHiggsTest,
    interruptResponse,
    toggleMute,
    cancelVoiceInput,
    retryVoiceInput,
  };
}
