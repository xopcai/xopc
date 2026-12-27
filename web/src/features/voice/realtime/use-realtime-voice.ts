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
import { useVoicePreferencesStore } from '@/stores/voice-preferences-store';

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

export type VoiceArtifactKind =
  | 'card'
  | 'table'
  | 'code'
  | 'file'
  | 'link'
  | 'summary'
  | 'markdown'
  | 'task';

export interface VoiceArtifactItem {
  taskId: string;
  artifactId: string;
  kind: VoiceArtifactKind;
  title: string;
  preview: string;
  openUri?: string;
}

export interface VoiceTranscriptEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
}

export interface VoiceSentAttachment {
  attachmentId: string;
  mimeType: string;
  kind: 'image' | 'screen';
  previewUrl: string;
  caption?: string;
  sentAt: number;
}

export type VoiceAttachmentInput =
  | {
      attachmentId?: string;
      mimeType: string;
      kind?: 'image' | 'screen';
      dataBase64: string;
      caption?: string;
    }
  | {
      attachmentId?: string;
      mimeType: string;
      kind?: 'image' | 'screen';
      urlOrBase64Ref: string;
      caption?: string;
    };

export interface VoiceApprovalCard {
  requestId: string;
  taskId?: string;
  responseId?: string;
  kind: 'approval' | 'input';
  title: string;
  summary: string;
  operation: string;
  target?: string;
  impact?: string;
  riskLevel: 'low' | 'medium' | 'high';
  allowVoiceConfirm: boolean;
  choices?: Array<{ id: string; label: string; description?: string }>;
  recommendedChoiceId?: string;
  version: number;
  createdAt: number;
  expiresAt?: number;
}

export interface UseRealtimeVoiceReturn {
  phase: VoiceInputPhase;
  voiceActive: boolean;
  reconnecting: boolean;
  elapsedLabel: string;
  audioLevel: number;
  partialTranscript: string;
  finalTranscript: string;
  responseText: string;
  transcriptHistory: VoiceTranscriptEntry[];
  sentAttachments: VoiceSentAttachment[];
  activeTaskIds: string[];
  cancelTask: (taskId: string) => void;
  activities: Array<{ toolCallId: string; toolName: string; status: 'running' | 'completed' | 'failed' }>;
  artifacts: VoiceArtifactItem[];
  pendingApproval: VoiceApprovalCard | null;
  approveAction: (requestId: string, decision: 'approve' | 'reject', source?: 'tap' | 'voice') => void;
  setOutputDevice: (deviceId: string) => Promise<boolean>;
  sendAttachment: (input: VoiceAttachmentInput) => void;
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
  setMuted: (muted: boolean) => void;
  toggleMute: () => void;
  cancelVoiceInput: () => void;
  retryVoiceInput: () => void;
}

export function useRealtimeVoice(options: UseRealtimeVoiceOptions): UseRealtimeVoiceReturn {
  const { disabled, chat: m } = options;
  const [phase, setPhase] = useState<VoiceInputPhase>('idle');
  const [reconnecting, setReconnecting] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [partialTranscript, setPartialTranscript] = useState('');
  const [finalTranscript, setFinalTranscript] = useState('');
  const [responseText, setResponseText] = useState('');
  const [transcriptHistory, setTranscriptHistory] = useState<VoiceTranscriptEntry[]>([]);
  const [sentAttachments, setSentAttachments] = useState<VoiceSentAttachment[]>([]);
  const [activities, setActivities] = useState<UseRealtimeVoiceReturn['activities']>([]);
  const [artifacts, setArtifacts] = useState<VoiceArtifactItem[]>([]);
  const [pendingApproval, setPendingApproval] = useState<VoiceApprovalCard | null>(null);
  const [clarification, setClarification] = useState<UseRealtimeVoiceReturn['clarification']>(null);
  const [responsePhase, setResponsePhase] = useState<VoiceResponsePhase>('idle');
  const [callConnectionStage, setCallConnectionStage] = useState<CallConnectionStage>(null);
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(false);
  const speakerId = useVoicePreferencesStore((state) => state.speakerId);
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
  const responseTextRef = useRef('');
  const recordedAssistantResponsesRef = useRef(new Set<string>());
  const activeResponseIdRef = useRef<string | null>(null);
  const runningTaskIdsRef = useRef(new Set<string>());
  const [activeTaskIds, setActiveTaskIds] = useState<string[]>([]);
  const responseTextDoneRef = useRef(false);
  const responseDoneRef = useRef(false);
  const drainingResponsesRef = useRef(
    new Map<string, { playedBytes: number; lastAckedBytes: number; lastAckAt: number; sampleRate: number }>(),
  );
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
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
    const remoteAudio = remoteAudioRef.current;
    if (remoteAudio) {
      remoteAudio.pause();
      remoteAudio.srcObject = null;
      remoteAudioRef.current = null;
    }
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
    responseTextRef.current = '';
    recordedAssistantResponsesRef.current.clear();
    setTranscriptHistory([]);
    setSentAttachments([]);
    setResponsePhase('idle');
    setCallConnectionStage(null);
    setReconnecting(false);
    setActivities([]);
    setArtifacts([]);
    setPendingApproval(null);
    setClarification(null);
    speechStoppedAtRef.current = null;
    speakingUtterancesRef.current.clear();
    mutedRef.current = false;
    setMuted(false);
    setSettingsRequired(false);
    transcriptRevisionsRef.current.clear();
    activeResponseIdRef.current = null;
    responseTextDoneRef.current = false;
    responseDoneRef.current = false;
    drainingResponsesRef.current.clear();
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
    responseTextRef.current = '';
    recordedAssistantResponsesRef.current.clear();
    setTranscriptHistory([]);
    setSentAttachments([]);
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
      const preferredSpeakerId = useVoicePreferencesStore.getState().speakerId;
      if (preferredSpeakerId && typeof player.setSinkId === 'function') {
        void player.setSinkId(preferredSpeakerId).catch(() => false);
      }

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
      const localOnsetEnabled = stream.getAudioTracks()[0]?.getSettings?.().echoCancellation === true;
      const clientCapabilities = {
        hardwareAec: localOnsetEnabled,
        localBargeInFade: true,
        richCards: true,
        multimodalInput: 'snapshot' as const,
        platform: typeof window !== 'undefined' && 'electronAPI' in window ? ('electron' as const) : ('web' as const),
      };
      const client = await wait(VoiceSessionClient.connect({
        timingMetrics,
        language: getLanguage(),
        purpose: 'conversation',
        signal: controller.signal,
        clientCapabilities,
        mediaStream: stream,
        onRemoteAudioStream: (remoteStream) => {
          if (!isCurrent() || typeof Audio === 'undefined') return;
          const prev = remoteAudioRef.current;
          if (prev) {
            prev.pause();
            prev.srcObject = null;
          }
          const audioEl = new Audio();
          audioEl.autoplay = true;
          audioEl.srcObject = remoteStream;
          const activeSpeaker = useVoicePreferencesStore.getState().speakerId;
          const sinkAudio = audioEl as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
          if (activeSpeaker && typeof sinkAudio.setSinkId === 'function') {
            void sinkAudio.setSinkId(activeSpeaker).catch(() => {});
          }
          remoteAudioRef.current = audioEl;
          void audioEl.play().catch(() => {});
        },
        ...callTarget,
        onReconnecting: () => { if (isCurrent()) setReconnecting(true); },
        onResumed: () => { if (isCurrent()) setReconnecting(false); },
        onEvent: (event) => {
          if (!isCurrent()) return;
          const commitAssistantTranscript = (responseId: string) => {
            const text = responseTextRef.current.trim();
            if (!text || recordedAssistantResponsesRef.current.has(responseId)) return;
            recordedAssistantResponsesRef.current.add(responseId);
            setTranscriptHistory((current): VoiceTranscriptEntry[] => [
              ...current,
              { id: `assistant:${responseId}`, role: 'assistant' as const, text, timestamp: Date.now() },
            ].slice(-100));
          };
          if (event.type === 'input.transcript.delta' || event.type === 'input.transcript.final') {
            if (!acceptTranscriptRevision(transcriptRevisionsRef.current, event.payload.utteranceId,
              event.payload.revision, event.type === 'input.transcript.final')) return;
          }
          if (event.type === 'input.transcript.delta') setPartialTranscript(event.payload.text);
          if (event.type === 'input.transcript.final') {
            const text = event.payload.text.trim();
            setPartialTranscript('');
            setFinalTranscript(text);
            if (text) {
              const entryId = `user:${event.payload.utteranceId}`;
              setTranscriptHistory((current) => {
                const entry: VoiceTranscriptEntry = {
                  id: entryId,
                  role: 'user',
                  text,
                  timestamp: Date.now(),
                };
                const existingIndex = current.findIndex((item) => item.id === entryId);
                if (existingIndex >= 0) {
                  const next = [...current];
                  next[existingIndex] = entry;
                  return next;
                }
                return [...current, entry].slice(-100);
              });
            }
          }
          const bargeInEnabled = clientRef.current
            ? (clientRef.current.bargeInEnabled ?? clientRef.current.session.bargeIn.enabled)
            : false;
          if (event.type === 'input.speech_started' && !mutedRef.current && bargeInEnabled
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
              if (activeResponseIdRef.current === event.payload.responseId) return;
              if (!responseTextDoneRef.current && !responseDoneRef.current) {
                clientRef.current?.cancelResponse(event.payload.responseId);
                return;
              }
              const drainingId = activeResponseIdRef.current;
              commitAssistantTranscript(drainingId);
              drainingResponsesRef.current.set(drainingId, {
                playedBytes: playedBytesRef.current,
                lastAckedBytes: lastAckedBytesRef.current,
                lastAckAt: lastAudioAckAtRef.current,
                sampleRate: responseAudioSampleRateRef.current,
              });
            }
            activeResponseIdRef.current = event.payload.responseId;
            speakingUtterancesRef.current.clear();
            playerRef.current?.duck(false);
            responseTextDoneRef.current = false;
            responseDoneRef.current = false;
            firstAudioRef.current = false;
            playedBytesRef.current = 0;
            lastAckedBytesRef.current = 0;
            lastAudioAckAtRef.current = 0;
            responseAudioSampleRateRef.current = 24_000;
            responseTextRef.current = '';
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
          if (event.type === 'approval.requested') {
            setPendingApproval(event.payload);
          }
          if (event.type === 'approval.resolved') {
            setPendingApproval((current) => current?.requestId === event.payload.requestId ? null : current);
            setClarification((current) => current?.requestId === event.payload.requestId ? null : current);
          }
          if (event.type === 'agent.artifact') {
            setArtifacts((current) => [...current.filter((a) => a.artifactId !== event.payload.artifactId), event.payload].slice(-32));
          }
          if (event.type === 'response.clarification') setClarification(event.payload);
          if (event.type === 'response.text.delta' && activeResponseIdRef.current === event.payload.responseId) {
            setResponsePhase('speaking');
            responseTextRef.current += event.payload.delta;
            setResponseText(responseTextRef.current);
          }
          if (event.type === 'response.text.done' && activeResponseIdRef.current === event.payload.responseId) {
            responseTextDoneRef.current = true;
            commitAssistantTranscript(event.payload.responseId);
          }
          if (event.type === 'response.audio.started' && activeResponseIdRef.current === event.payload.responseId) {
            responseAudioSampleRateRef.current = event.payload.format?.sampleRate ?? 24_000;
            setResponsePhase('speaking');
          }
          if (event.type === 'response.done') {
            if (drainingResponsesRef.current.has(event.payload.responseId)) {
              drainingResponsesRef.current.delete(event.payload.responseId);
            } else if (activeResponseIdRef.current === event.payload.responseId) {
              commitAssistantTranscript(event.payload.responseId);
              responseTextDoneRef.current = true;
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
                responseTextDoneRef.current = false;
                setResponsePhase('idle');
              }
            }
          }
          if (event.type === 'response.cancelled') {
            if (drainingResponsesRef.current.has(event.payload.responseId)) {
              drainingResponsesRef.current.delete(event.payload.responseId);
            } else if (activeResponseIdRef.current === event.payload.responseId) {
              commitAssistantTranscript(event.payload.responseId);
              speakingUtterancesRef.current.clear();
              activeResponseIdRef.current = null;
              responseTextDoneRef.current = false;
              setResponsePhase('idle');
              playerRef.current?.clear();
            }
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
            const draining = drainingResponsesRef.current.get(responseId);
            if (draining) {
              draining.playedBytes += audio.byteLength;
              const now = performance.now();
              if (!playerRef.current?.hasPendingAudio || now - draining.lastAckAt >= 250) {
                draining.lastAckAt = now;
                draining.lastAckedBytes = draining.playedBytes;
                clientRef.current?.acknowledgeAudio(responseId, draining.playedBytes, draining.sampleRate);
              }
              return;
            }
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
              responseTextDoneRef.current = false;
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
          const clientBargeInEnabled = client.bargeInEnabled ?? client.session.bargeIn.enabled;
          const clientBargeInMode = client.bargeInMode ?? client.session.bargeIn.mode;
          if (!localOnsetEnabled || !clientBargeInEnabled) return;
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
              if (clientBargeInMode === 'acoustic_instant') {
                const responseId = activeResponseIdRef.current;
                const fadeMs = client.localBargeInFadeMs ?? 15;
                const partialText = responseTextRef.current.trim();
                if (partialText && !recordedAssistantResponsesRef.current.has(responseId)) {
                  recordedAssistantResponsesRef.current.add(responseId);
                  setTranscriptHistory((current): VoiceTranscriptEntry[] => [
                    ...current,
                    { id: `assistant:${responseId}`, role: 'assistant' as const, text: partialText, timestamp: Date.now() },
                  ].slice(-100));
                }
                playerRef.current.fadeOutAndClear(fadeMs);
                speakingUtterancesRef.current.clear();
                drainingResponsesRef.current.clear();
                activeResponseIdRef.current = null;
                responseTextDoneRef.current = false;
                setResponsePhase('idle');
                client.reportLocalBargeIn(responseId, playedBytesRef.current, responseAudioSampleRateRef.current, level);
                client.reportMetricsBatch([{ name: 'barge_in_fade_ms', valueMs: fadeMs, responseId, pathKind: 'websocket' }]);
              } else {
                playerRef.current.duckForVoiceOnset();
              }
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
      const activeSpeakerId = useVoicePreferencesStore.getState().speakerId;
      if (activeSpeakerId && typeof player.setSinkId === 'function') {
        void player.setSinkId(activeSpeakerId).catch(() => false);
      }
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

  useEffect(() => {
    const player = playerRef.current;
    if (player && typeof player.setSinkId === 'function') {
      void player.setSinkId(speakerId).catch(() => false);
    }
    const remoteAudio = remoteAudioRef.current;
    if (remoteAudio && typeof remoteAudio.setSinkId === 'function') {
      void remoteAudio.setSinkId(speakerId).catch(() => false);
    }
  }, [speakerId]);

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
    drainingResponsesRef.current.clear();
    activeResponseIdRef.current = null;
    responseTextDoneRef.current = false;
    setResponsePhase('idle');
    if (responseId) {
      const text = responseTextRef.current.trim();
      if (text && !recordedAssistantResponsesRef.current.has(responseId)) {
        recordedAssistantResponsesRef.current.add(responseId);
        setTranscriptHistory((current): VoiceTranscriptEntry[] => [
          ...current,
          { id: `assistant:${responseId}`, role: 'assistant' as const, text, timestamp: Date.now() },
        ].slice(-100));
      }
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
  const setInputMuted = useCallback((next: boolean) => {
    if (mutedRef.current === next) return;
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
  const toggleMute = useCallback(() => {
    setInputMuted(!mutedRef.current);
  }, [setInputMuted]);
  const setOutputDevice = useCallback((deviceId: string) => {
    useVoicePreferencesStore.getState().setSpeakerId(deviceId);
    const player = playerRef.current;
    if (!player || typeof player.setSinkId !== 'function') return Promise.resolve(false);
    return player.setSinkId(deviceId);
  }, []);

  const approveAction = useCallback((requestId: string, decision: 'approve' | 'reject', source: 'tap' | 'voice' = 'tap') => {
    clientRef.current?.submitApprovalDecision(requestId, decision, source);
  }, []);

  const sendAttachment = useCallback((input: VoiceAttachmentInput) => {
    const attachmentId = input.attachmentId ?? crypto.randomUUID();
    const kind = input.kind ?? 'image';
    const urlOrBase64Ref = 'urlOrBase64Ref' in input
      ? input.urlOrBase64Ref
      : input.dataBase64.startsWith('data:')
        ? input.dataBase64
        : `data:${input.mimeType};base64,${input.dataBase64}`;
    clientRef.current?.sendMultimodalAttachment({
      attachmentId,
      mimeType: input.mimeType,
      kind,
      urlOrBase64Ref,
      ...(input.caption ? { caption: input.caption } : {}),
    });
    setSentAttachments((current) => [
      ...current,
      {
        attachmentId,
        mimeType: input.mimeType,
        kind,
        previewUrl: urlOrBase64Ref,
        caption: input.caption,
        sentAt: Date.now(),
      },
    ].slice(-20));
  }, []);

  return {
    phase,
    voiceActive: phase !== 'idle',
    reconnecting,
    elapsedLabel: formatElapsed(elapsedSec),
    audioLevel,
    partialTranscript,
    finalTranscript,
    responseText,
    transcriptHistory,
    sentAttachments,
    activeTaskIds,
    cancelTask: (taskId) => { if (runningTaskIdsRef.current.has(taskId)) clientRef.current?.cancelTask(taskId); },
    activities,
    artifacts,
    pendingApproval,
    approveAction,
    setOutputDevice,
    sendAttachment,
    clarification,
    dismissClarification: (requestId) => {
      setClarification((current) => current?.requestId === requestId ? null : current);
      setPendingApproval((current) => current?.requestId === requestId ? null : current);
    },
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
    setMuted: setInputMuted,
    toggleMute,
    cancelVoiceInput,
    retryVoiceInput,
  };
}
