import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { RecordingOutcomeCard, recordingOutcomeInput } from './recording-outcome-card';
import { LiveTranscriptView } from './live-transcript-view';
import { DiscussionLiveStreamClient, type LiveNetworkTier } from './live-stream-client';
import { useLiveCaptureStore } from './live-capture-store';
import { NetworkTierPill } from './network-tier-pill';
import { Bookmark, FileText, Mic, MonitorSpeaker, Pause, Play, Square, Unlink, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { isElectron } from '@/lib/electron-env';
import { messages } from '@/i18n/messages';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

import {
  acknowledgeDiscussionConsent,
  createDiscussion,
  getDiscussion,
  retryDiscussion,
  getDiscussionCaptureSettings,
  getDiscussionRecordingPreflight,
  getDiscussionTranscript,
  unlinkDiscussionProject,
  uploadDiscussionSegment,
} from './discussion-api';
import {
  deleteDiscussionLiveSegment,
  listDiscussionLiveSegments,
  listDiscussionDrafts,
  saveDiscussionLiveSegment,
} from './discussion-draft-store';
import { forgetDiscussionConsent, readDiscussionConsent, rememberDiscussionConsent } from './discussion-consent-cache';
import { OPEN_DISCUSSION_CAPTURE_EVENT } from './discussion-events';
import {
  acquireDiscussionAudioStream,
  clearLegacyPreferredAudioMode,
  isSystemAudioMixSupported,
  type AcquiredDiscussionAudio,
  type DiscussionAudioCaptureMode,
} from './audio-capture-mixer';
import { drainDiscussionSegmentUploadQueue } from './discussion-segment-upload-queue';
import type { DiscussionDetail, DiscussionDraft, DiscussionTranscript } from './discussion-types';
import { projectRecordingStatus, verifiedSavedThrough, type RecordingSyncStage } from './recording-status';
import { RecordingFloatingPanel } from './recording-floating-panel';
import { RecordingStatusPanel } from './recording-status-panel';
import { syncDiscussionAnnotations } from './discussion-annotation-sync';
import { acquireRecordingLease } from './recording-lease';
import { exportLocalRecording } from './recording-local-export';
import { uploadDraftRecording } from './recording-upload';
import { useDiscussionRecorder } from './use-discussion-recorder';

const PREFLIGHT_CACHE_KEY = 'xopc:discussion-preflight-ok:v1';

function hasCachedRecordingPreflight(gatewayUrl: string | undefined): boolean {
  try {
    const raw = globalThis.localStorage?.getItem(PREFLIGHT_CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { gatewayUrl?: string; ok?: boolean };
    return parsed.ok === true && (parsed.gatewayUrl ?? '') === (gatewayUrl ?? '');
  } catch {
    return false;
  }
}

function rememberRecordingPreflight(gatewayUrl: string | undefined): void {
  try {
    globalThis.localStorage?.setItem(
      PREFLIGHT_CACHE_KEY,
      JSON.stringify({ gatewayUrl: gatewayUrl ?? '', ok: true, at: Date.now() }),
    );
  } catch {
    /* Optional cache for offline start. */
  }
}

function isConsentError(error: unknown): boolean {
  return error instanceof Error && /Recording consent (must be acknowledged first|policy changed)/.test(error.message);
}

function formatDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1_000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

type RecordingStart = { projectId?: string; audioMode?: DiscussionAudioCaptureMode };

export function GlobalDiscussionCaptureHost() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const token = useGatewayStore((state) => state.conversationId);
  const gatewayUrl = useGatewayStore(state => state.baseUrl);
  const [annotationSyncFailed, setAnnotationSyncFailed] = useState(false);
  const [outcomeBusy, setOutcomeBusy] = useState(false);
  const [switchingAudioMode, setSwitchingAudioMode] = useState(false);
  const [audioSourceHint, setAudioSourceHint] = useState<string | null>(null);
  const [captureTab, setCaptureTab] = useState<'transcript' | 'notes' | null>('transcript');
  const [showRecoveries, setShowRecoveries] = useState(false);

  useEffect(() => {
    clearLegacyPreferredAudioMode();
  }, []);
  const language = useLocaleStore((state) => state.language);
  const copy = messages(language).notes.discussionCapture;
  const preparingTitle = language === 'zh' ? '准备录音' : 'Preparing to record';
  const recorder = useDiscussionRecorder();
  const openedResultNote = useRef(false);
  const startInFlight = useRef(false);
  const [preparing, setPreparing] = useState(false);
  const [startIssue, setStartIssue] = useState<(RecordingStart & { message: string }) | null>(null);
  const [sharedAudioStart, setSharedAudioStart] = useState<{ projectId?: string; policyVersion: number } | null>(null);
  const [compact, setCompact] = useState(false);
  const [visible, setVisible] = useState(false);
  const [consentVersion, setConsentVersion] = useState<number | null>(null);
  const [pendingRecovery, setPendingRecovery] = useState<DiscussionDraft | null>(null);
  const [pendingProjectId, setPendingProjectId] = useState<string | undefined>();
  const [pendingAudioMode, setPendingAudioMode] = useState<DiscussionAudioCaptureMode | undefined>();
  const [liveOutline, setLiveOutline] = useState('');
  const liveOutlineDirtyRef = useRef(false);
  const liveOutlineRef = useRef('');
  liveOutlineRef.current = liveOutline;
  const [detail, setDetail] = useState<DiscussionDetail | null>(null);
  const [transcript, setTranscript] = useState<DiscussionTranscript | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [backgroundUploading, setBackgroundUploading] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [pendingSegmentCount, setPendingSegmentCount] = useState(0);
  const [captureSyncError, setCaptureSyncError] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [syncStage, setSyncStage] = useState<RecordingSyncStage>('pending');
  const [localReleased, setLocalReleased] = useState(false);
  const [locallyFinalized, setLocallyFinalized] = useState<DiscussionDraft | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update); window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  const status = projectRecordingStatus({ phase: recorder.phase, draft: localReleased ? null : recorder.draft, locallyFinalized: localReleased ? null : locallyFinalized, online, syncStage,
    detail, transcript, pendingText: pendingSegmentCount, liveAvailable: recorder.liveTranscriptionAvailable });
  const activeRecording = ['recording', 'waiting_for_audio', 'requesting_permission', 'paused', 'stopping'].includes(recorder.phase);
  const busyRecovery = useRef(false);
  const originalUploadRef = useRef<Promise<unknown> | null>(null);
  const finishInFlightRef = useRef(false);
  const recordingSessionRef = useRef(false);
  const createPromiseRef = useRef<Promise<DiscussionDetail> | null>(null);
  const segmentQueueTargetRef = useRef<{ draftId: string; discussionId: string } | null>(null);
  const segmentQueueAbortRef = useRef<AbortController | null>(null);
  const segmentQueuePromiseRef = useRef<Promise<void> | null>(null);
  const restartSegmentQueueRef = useRef<() => void>(() => {});
  const liveStreamClientRef = useRef<DiscussionLiveStreamClient | null>(null);
  const [networkTier, setNetworkTier] = useState<LiveNetworkTier>('tier2_degraded');
  const liveStoreWaveform = useLiveCaptureStore((s) => s.waveformHistory);
  const liveStoreInterims = useLiveCaptureStore((s) => s.interimByTrack);

  const ensureSegmentQueueDrain = useCallback((): Promise<void> => {
    const existing = segmentQueuePromiseRef.current;
    if (existing) return existing;
    const target = segmentQueueTargetRef.current;
    if (!target) return Promise.resolve();
    const controller = new AbortController();
    segmentQueueAbortRef.current = controller;
    const running = drainDiscussionSegmentUploadQueue(target, {
      list: listDiscussionLiveSegments,
      upload: (discussionId, segment) => uploadDiscussionSegment(discussionId, segment.sequence, segment),
      remove: (draftId, segment) => deleteDiscussionLiveSegment(draftId, segment.sequence),
      onTranscript: setTranscript,
      onPendingCount: setPendingSegmentCount,
    }, controller.signal, { liveFirst: true }).finally(() => {
      if (segmentQueuePromiseRef.current !== running) return;
      segmentQueuePromiseRef.current = null;
      if (segmentQueueAbortRef.current === controller) segmentQueueAbortRef.current = null;
    });
    segmentQueuePromiseRef.current = running;
    void running.then(() => {
      window.setTimeout(() => restartSegmentQueueRef.current(), 0);
    }).catch((error) => {
      if (!controller.signal.aborted) {
        setCaptureSyncError(error instanceof Error ? error.message : copy.saveFailed);
      }
    });
    return running;
  }, []);
  restartSegmentQueueRef.current = () => {
    const target = segmentQueueTargetRef.current;
    if (!target || segmentQueuePromiseRef.current) return;
    void listDiscussionLiveSegments(target.draftId).then((segments) => {
      setPendingSegmentCount(segments.length);
      if (segments.length > 0) void ensureSegmentQueueDrain();
    });
  };

  const connectSegmentQueue = useCallback((draftId: string, discussionId: string): Promise<void> => {
    const current = segmentQueueTargetRef.current;
    if (current && (current.draftId !== draftId || current.discussionId !== discussionId)) {
      segmentQueueAbortRef.current?.abort();
      segmentQueuePromiseRef.current = null;
    }
    segmentQueueTargetRef.current = { draftId, discussionId };
    return ensureSegmentQueueDrain();
  }, [ensureSegmentQueueDrain]);

  const uploadLiveSegment = useCallback(async (
    draftId: string,
    segment: { sequence: number; blob: Blob; startedAtMs: number; endedAtMs: number; sha256: string },
  ) => {
    // When Tier 1 WS live streaming is active, avoid duplicating batch WAV uploads and competing for bandwidth.
    if (liveStreamClientRef.current?.isStreamingActive) return;
    await saveDiscussionLiveSegment({ draftId, ...segment, createdAt: Date.now() });
    setPendingSegmentCount((count) => count + 1);
    void ensureSegmentQueueDrain();
  }, [ensureSegmentQueueDrain]);

  const flushLiveOutline = useCallback(async (noteId: string | undefined) => {
    if (!noteId || !liveOutlineDirtyRef.current) return;
    const text = liveOutlineRef.current;
    liveOutlineDirtyRef.current = false;
    try {
      await fetchJson(apiUrl(`/api/notes/${encodeURIComponent(noteId)}`), {
        method: 'PATCH',
        body: JSON.stringify({ markdown: text }),
      });
    } catch {
      liveOutlineDirtyRef.current = true;
    }
  }, []);

  const requireRecordingDecoder = useCallback(async () => {
    let result: { available: boolean; platform: string } | undefined;
    try {
      result = await getDiscussionRecordingPreflight();
    } catch {
      if (hasCachedRecordingPreflight(gatewayUrl)) return;
      throw new Error(copy.preflight.unreachable);
    }
    if (result.available === true) {
      rememberRecordingPreflight(gatewayUrl);
      return;
    }
    const platform = result.platform;
    const guidance = platform === 'darwin' ? copy.preflight.macos
      : platform === 'win32' ? copy.preflight.windows
        : platform === 'linux' ? copy.preflight.linux : copy.preflight.other;
    throw new Error(`${copy.preflight.unavailable} ${guidance}`);
  }, [copy.preflight, gatewayUrl]);

  const beginRecording = useCallback(async (projectId: string | undefined, policyVersion: number, acquiredAudio?: AcquiredDiscussionAudio) => {
    openedResultNote.current = false; setCaptureSyncError(null);
    setCompact(false);
    setConsentVersion(null);
    setPendingProjectId(undefined);
    setPendingAudioMode(undefined);
    setLiveOutline('');
    liveOutlineDirtyRef.current = false;
    setVisible(true);
    setOperationError(null);
    setAudioSourceHint(null);
    setTranscript(null);
    setDetail(null);
    setUploadProgress(0);
    setLocalReleased(false); setAnnotationSyncFailed(false); setLocallyFinalized(null); setSyncStage('pending');
    const draft = await recorder.start({
      ...(projectId ? { projectId } : {}),
      ...(acquiredAudio ? { audioMode: acquiredAudio.mode, acquiredAudio } : {}),
      consentPolicyVersion: policyVersion,
      gatewayUrl,
      onLiveSegment: uploadLiveSegment,
    });
    if (!draft) return;
    recordingSessionRef.current = true;
    const creation = createDiscussion({
      clientRequestId: draft.id,
      ...(projectId ? { contextProjectId: projectId } : {}),
      consentPolicyVersion: policyVersion,
      source: isElectron() ? 'electron' : 'web',
      recordedAt: draft.startedAt,
    });
    createPromiseRef.current = creation;
    try {
      const created = await creation;
      setDetail(created);
      await recorder.setServerDiscussionId(created.discussion.id);
      void connectSegmentQueue(draft.id, created.discussion.id);
      if (liveOutlineDirtyRef.current) void flushLiveOutline(created.note.id);
    } catch (error) {
      setSyncStage('failed');
      if (isConsentError(error)) forgetDiscussionConsent();
      setCaptureSyncError(isConsentError(error)
        ? (language === 'zh' ? '录音授权需要重新确认。结束录音后可确认并同步，本机录音会保留。' : 'Recording consent needs confirmation. Stop recording to confirm and sync; local audio is retained.')
        : error instanceof Error ? error.message : copy.saveFailed);
    }
  }, [connectSegmentQueue, copy.saveFailed, flushLiveOutline, recorder, uploadLiveSegment, gatewayUrl, language]);

  const startCheckedRecording = useCallback(async (projectId: string | undefined, policyVersion: number, audioMode?: DiscussionAudioCaptureMode) => {
    try {
      await requireRecordingDecoder();
      if (audioMode === 'meeting_mix') {
        // The browser's share picker needs a user gesture after the network request.
        setSharedAudioStart({ projectId, policyVersion });
        return;
      }
      await beginRecording(projectId, policyVersion);
    } catch (error) {
      setStartIssue({ projectId, audioMode, message: error instanceof Error ? error.message : copy.saveFailed });
    }
  }, [beginRecording, copy.saveFailed, requireRecordingDecoder]);

  const startSharedAudio = async () => {
    if (!sharedAudioStart || startInFlight.current) return;
    startInFlight.current = true; setPreparing(true); setSharedAudioStart(null);
    const { projectId, policyVersion } = sharedAudioStart;
    try {
      const acquiredAudio = await acquireDiscussionAudioStream('meeting_mix');
      await beginRecording(projectId, policyVersion, acquiredAudio);
    } catch (error) {
      setStartIssue({ projectId, audioMode: 'meeting_mix', message: error instanceof Error ? error.message : copy.saveFailed });
    } finally { startInFlight.current = false; setPreparing(false); }
  };

  useEffect(() => () => {
    segmentQueueAbortRef.current?.abort();
    liveStreamClientRef.current?.cancel();
    liveStreamClientRef.current = null;
  }, []);

  // Push live audio input level samples into the shared rolling waveform store.
  useEffect(() => {
    if (recorder.phase === 'recording' && recorder.inputLevel != null) {
      useLiveCaptureStore.getState().pushWaveformLevel(recorder.inputLevel);
    }
  }, [recorder.phase, recorder.inputLevel]);

  // Attach Tier 1 WebSocket live streaming (with automatic fallback to Tier 2/3) once discussion & streams exist.
  useEffect(() => {
    const discussionId = detail?.discussion.id;
    const isLivePhase = ['recording', 'waiting_for_audio', 'paused'].includes(recorder.phase);
    if (!discussionId || !isLivePhase) {
      if (liveStreamClientRef.current) {
        liveStreamClientRef.current.cancel();
        liveStreamClientRef.current = null;
      }
      return;
    }
    const streams = recorder.getActiveStreams?.();
    if (!streams) return;
    const client = new DiscussionLiveStreamClient({
      discussionId,
      stream: streams.stream,
      micStream: streams.micStream,
      systemStream: streams.systemStream,
      language,
      initialSequence: Math.max(0, (recorder.draft?.lastSequence ?? -1) + 1),
      timelineOffsetMs: recorder.draft?.durationMs ?? 0,
      onTierChange: (tier) => {
        setNetworkTier(tier);
        useLiveCaptureStore.getState().syncSnapshot({ networkTier: tier });
      },
      onInterim: (utterance) => {
        useLiveCaptureStore.getState().upsertInterim(utterance);
      },
      onFinal: (evt) => {
        useLiveCaptureStore.getState().clearInterimForTrack(evt.track);
        const seg = {
          discussionId,
          sequence: evt.sequence,
          audioSha256: '',
          startedAtMs: evt.startedAtMs,
          endedAtMs: evt.endedAtMs,
          status: 'confirmed' as const,
          rawText: evt.text,
          displayText: evt.text,
          speakerLabel: evt.speakerLabel,
          track: evt.track,
          revision: 1,
          correctedByUser: false,
          attemptCount: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        useLiveCaptureStore.getState().appendFinalSegment(seg);
        setTranscript((prev) => {
          const nextSegments = [
            ...(prev?.segments ?? []).filter((s) => s.sequence !== seg.sequence),
            seg,
          ].sort((a, b) => a.sequence - b.sequence);
          return {
            discussionId,
            revision: Math.max(prev?.revision ?? 0, evt.transcriptRevision),
            segments: nextSegments,
            text: nextSegments.map((s) => s.displayText ?? s.rawText ?? '').filter(Boolean).join('\n'),
            stats: {
              ...(prev?.stats ?? { uploaded: 0, transcribing: 0, confirmed: 0, failed: 0 }),
              confirmed: nextSegments.length,
            },
          };
        });
      },
      onRollingChapter: (chapter) => {
        useLiveCaptureStore.getState().addRollingChapter(chapter);
      },
    });
    liveStreamClientRef.current = client;
    void client.start();
    return () => {
      if (liveStreamClientRef.current === client) liveStreamClientRef.current = null;
      client.cancel();
    };
  }, [detail?.discussion.id, recorder.audioMode, language]);

  // Keep Tier 1 stream paused/resumed in sync with recorder phase.
  useEffect(() => {
    if (recorder.phase === 'paused') liveStreamClientRef.current?.pause();
    else if (recorder.phase === 'recording') liveStreamClientRef.current?.resume(recorder.elapsedMs);
  }, [recorder.phase]);

  // Sync online/offline into networkTier when WS client is not active.
  useEffect(() => {
    if (!online) {
      setNetworkTier('tier3_offline');
      useLiveCaptureStore.getState().syncSnapshot({ networkTier: 'tier3_offline' });
    } else if (networkTier === 'tier3_offline') {
      const next: LiveNetworkTier = liveStreamClientRef.current?.isStreamingActive ? 'tier1_streaming' : 'tier2_degraded';
      setNetworkTier(next);
      useLiveCaptureStore.getState().syncSnapshot({ networkTier: next });
    }
  }, [online]);

  // Mirror active recording state into the shared live-capture store for the in-note RecordingWorkbench.
  useEffect(() => {
    const store = useLiveCaptureStore.getState();
    const isActivelyCapturing = ['recording', 'waiting_for_audio', 'paused'].includes(recorder.phase);
    if (!isActivelyCapturing) {
      if (store.active) store.resetLive();
      return;
    }
    store.syncSnapshot({
      active: true,
      discussionId: detail?.discussion.id ?? null,
      noteId: detail?.note.id ?? null,
      phase: recorder.phase,
      elapsedMs: recorder.elapsedMs,
      audioMode: recorder.audioMode ?? 'microphone',
      networkTier,
      pendingSegments: pendingSegmentCount,
      ...(transcript?.segments ? { segments: transcript.segments, liveText: transcript.text } : {}),
    });
  }, [
    recorder.phase,
    recorder.elapsedMs,
    recorder.audioMode,
    detail?.discussion.id,
    detail?.note.id,
    networkTier,
    pendingSegmentCount,
    transcript,
  ]);

  useEffect(() => {
    const noteId = detail?.note.id;
    if (!noteId || !liveOutlineDirtyRef.current) return;
    const timer = window.setTimeout(() => {
      void flushLiveOutline(noteId);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [detail?.note.id, flushLiveOutline, liveOutline]);

  const prepareStart = useCallback(async (projectId?: string, audioMode?: DiscussionAudioCaptureMode) => {
    if (!token || startInFlight.current || busyRecovery.current || finishing) return;
    if (['recording', 'waiting_for_audio', 'requesting_permission', 'paused', 'stopping'].includes(recorder.phase)) { setVisible(true); setCompact(false); return; }
    startInFlight.current = true; setPreparing(true);
    setVisible(true);
    setCompact(false);
    setStartIssue(null);
    setSharedAudioStart(null);
    setOperationError(null);
    try {
      const settings = readDiscussionConsent() ?? await getDiscussionCaptureSettings();
      rememberDiscussionConsent(settings);
      if (settings.consentAcknowledgedAt == null) {
        setPendingProjectId(projectId);
        setPendingAudioMode(audioMode);
        setConsentVersion(settings.consentPolicyVersion);
        return;
      }
      await startCheckedRecording(projectId, settings.consentPolicyVersion, audioMode);
    } catch (error) {
      setStartIssue({ projectId, audioMode, message: error instanceof Error ? error.message : copy.saveFailed });
    } finally { startInFlight.current = false; setPreparing(false); }
  }, [startCheckedRecording, copy.saveFailed, finishing, recorder.phase, token]);

  useEffect(() => {
    const handler = (event: Event) => {
      const eventDetail = (event as CustomEvent<{ projectId?: string; audioMode?: DiscussionAudioCaptureMode }>).detail;
      void prepareStart(eventDetail?.projectId, eventDetail?.audioMode);
    };
    window.addEventListener(OPEN_DISCUSSION_CAPTURE_EVENT, handler);
    return () => window.removeEventListener(OPEN_DISCUSSION_CAPTURE_EVENT, handler);
  }, [prepareStart]);

  useEffect(() => {
    const draft = recorder.draft;
    if (!draft || detail || !online || !activeRecording || consentVersion != null) return;
    if (syncStage !== 'failed') return;
    let cancelled = false;
    let attempt = 0;
    let timer: number | undefined;
    const schedule = () => {
      const delay = Math.min(20_000, 3_000 * 2 ** Math.min(attempt, 3));
      timer = window.setTimeout(() => {
        if (cancelled) return;
        attempt += 1;
        const creation = createDiscussion({
          clientRequestId: draft.id,
          ...(draft.projectId ? { contextProjectId: draft.projectId } : {}),
          consentPolicyVersion: draft.consentPolicyVersion ?? 1,
          source: isElectron() ? 'electron' : 'web',
          recordedAt: draft.startedAt,
        });
        createPromiseRef.current = creation;
        void creation.then(async (created) => {
          if (cancelled) return;
          setDetail(created);
          setSyncStage('pending');
          setCaptureSyncError(null);
          await recorder.setServerDiscussionId(created.discussion.id);
          void connectSegmentQueue(draft.id, created.discussion.id);
          if (liveOutlineDirtyRef.current) void flushLiveOutline(created.note.id);
        }).catch((error) => {
          if (cancelled) return;
          if (isConsentError(error)) {
            forgetDiscussionConsent();
            return;
          }
          schedule();
        });
      }, delay);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeRecording, connectSegmentQueue, consentVersion, detail, flushLiveOutline, online, recorder, syncStage]);

  useEffect(() => {
    const draft = recorder.draft;
    const id = detail?.discussion.id;
    if (!draft || !id || !draft.chunkCount || finishing || originalUploadRef.current || !['recording', 'waiting_for_audio', 'paused'].includes(recorder.phase)) return;
    const upload = uploadDraftRecording(draft, id, setUploadProgress, false, setSyncStage)
      .catch((error) => { setSyncStage('failed'); setCaptureSyncError(error instanceof Error ? error.message : copy.saveFailed); })
      .finally(() => { originalUploadRef.current = null; });
    originalUploadRef.current = upload;
  }, [recorder.draft, recorder.phase, detail?.discussion.id, finishing, copy.saveFailed]);

  const refreshServerState = useCallback(async () => {
    const id = detail?.discussion.id;
    if (!id) return;
    const [nextDetail, nextTranscript] = await Promise.all([
      getDiscussion(id),
      getDiscussionTranscript(id),
    ]);
    setDetail(nextDetail);
    setTranscript(nextTranscript);
  }, [detail?.discussion.id]);

  useEffect(() => {
    const handler = () => void refreshServerState().catch(() => undefined);
    window.addEventListener('discussion-segment-updated', handler);
    window.addEventListener('discussion-updated', handler);
    return () => {
      window.removeEventListener('discussion-segment-updated', handler);
      window.removeEventListener('discussion-updated', handler);
    };
  }, [refreshServerState]);

  useEffect(() => {
    if (!detail || (!['stopping', 'sealing', 'organizing'].includes(detail.discussion.status) && !['queued','running'].includes(detail.recordingJob?.state ?? ''))) return;
    const timer = window.setInterval(() => void refreshServerState().catch(() => undefined), 3_000);
    return () => window.clearInterval(timer);
  }, [detail, refreshServerState]);

  const confirmConsent = async () => {
    if (consentVersion == null || startInFlight.current) return;
    startInFlight.current = true; setPreparing(true);
    try {
      rememberDiscussionConsent(await acknowledgeDiscussionConsent(consentVersion));
      setConsentVersion(null);
      if (pendingRecovery) {
        const candidate = { ...pendingRecovery, consentPolicyVersion: consentVersion };
        setPendingRecovery(null);
        await recoverDraft(candidate);
      } else {
        await startCheckedRecording(pendingProjectId, consentVersion, pendingAudioMode);
      }
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : copy.saveFailed);
    } finally { startInFlight.current = false; setPreparing(false); }
  };

  const finish = async () => {
    if (finishInFlightRef.current) return;
    finishInFlightRef.current = true;
    recordingSessionRef.current = false;
    setFinishing(true);
    setOperationError(null);
    let releaseLease: (() => void) | undefined;
    let stoppedDraftId: string | undefined;
    try {
      const streamClient = liveStreamClientRef.current;
      liveStreamClientRef.current = null;
      const committedStreamSeq = streamClient ? await streamClient.commitAndStop().catch(() => -1) : -1;
      const stoppedRaw = await recorder.stop();
      if (!stoppedRaw) throw new Error(copy.emptyRecording);
      const stopped = committedStreamSeq > stoppedRaw.lastSequence
        ? { ...stoppedRaw, lastSequence: committedStreamSeq }
        : stoppedRaw;
      stoppedDraftId = stopped.id;
      setLocalReleased(false); setLocallyFinalized(stopped);
      releaseLease = await acquireRecordingLease(stopped.id);
      let created = await createPromiseRef.current?.catch(() => null);
      if (!created) {
        const settings = await getDiscussionCaptureSettings();
        rememberDiscussionConsent(settings);
        if (settings.consentAcknowledgedAt == null || stopped.consentPolicyVersion !== settings.consentPolicyVersion) {
          setPendingRecovery(stopped);
          setConsentVersion(settings.consentPolicyVersion);
          return;
        }
        created = await createDiscussion({
          clientRequestId: stopped.id,
          ...(stopped.projectId ? { contextProjectId: stopped.projectId } : {}),
          consentPolicyVersion: settings.consentPolicyVersion,
          source: isElectron() ? 'electron' : 'web',
          recordedAt: stopped.startedAt,
        });
      }
      createPromiseRef.current = Promise.resolve(created);
      setDetail(created);
      await flushLiveOutline(created.note.id);
      await recorder.setServerDiscussionId(created.discussion.id);
      setBackgroundUploading(true);
      await originalUploadRef.current;
      const uploaded = await uploadDraftRecording(stopped, created.discussion.id, setUploadProgress, true, setSyncStage);
      // The original recording repairs failed live text; a live outage must not block saving.
      segmentQueueAbortRef.current?.abort();
      if (!uploaded?.discussion.audioAttachmentId || uploaded.discussion.audioDeletedAt) throw new Error('Original audio attachment is not confirmed');
      setDetail(uploaded);
      try { await syncDiscussionAnnotations(stopped.id,created.discussion.id); setAnnotationSyncFailed(false); await recorder.discard(stopped.id); setLocalReleased(true); }
      catch { setAnnotationSyncFailed(true); }
      segmentQueueTargetRef.current = null;
      setPendingSegmentCount(0);

    } catch (error) {
      setSyncStage('failed');
      await recorder.markUploadFailed(stoppedDraftId).catch(() => undefined);
      await Promise.resolve(recorder.refreshRecoverableDrafts?.()).catch(() => undefined);
      setOperationError(error instanceof Error ? error.message : copy.saveFailed);
      setVisible(true);
    } finally {
      releaseLease?.();
      finishInFlightRef.current = false;
      setFinishing(false);
      setBackgroundUploading(false);
    }
  };

  useEffect(() => {
    if (recorder.phase === 'stopped' && recorder.draft?.saveOutcome === 'complete' && recordingSessionRef.current) void finish();
  });

  useEffect(() => {
    if ((openedResultNote.current || pathname === `/notes/${encodeURIComponent(detail?.note.id ?? '')}`) && !annotationSyncFailed && detail?.discussion.audioAttachmentId && !detail.discussion.audioDeletedAt
      && !['recording','paused','waiting_for_audio','requesting_permission'].includes(recorder.phase)) setVisible(false);
  },[detail,recorder.phase,annotationSyncFailed,pathname]);

  const openNote = () => {
    if (!detail) return;
    openedResultNote.current = !['recording','paused','waiting_for_audio','requesting_permission'].includes(recorder.phase);
    setCompact(true);
    if (openedResultNote.current && detail.discussion.audioAttachmentId && !detail.discussion.audioDeletedAt && !annotationSyncFailed) setVisible(false);
    navigate(`/notes/${encodeURIComponent(detail.note.id)}`);
  };

  const unlinkProject = async () => {
    if (!detail) return;
    try {
      setDetail(await unlinkDiscussionProject(detail.discussion.id));
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : copy.saveFailed);
    }
  };

  const selectAudioMode = async (nextMode: DiscussionAudioCaptureMode) => {
    const currentMode = recorder.audioMode ?? 'microphone';
    if (switchingAudioMode || finishing || recovering || nextMode === currentMode) return;
    if (!['recording', 'waiting_for_audio', 'paused'].includes(recorder.phase)) return;
    setSwitchingAudioMode(true);
    setOperationError(null);
    setAudioSourceHint(null);

    // Pre-acquire the display/tab audio stream FIRST within the synchronous user click
    // before stopping the active microphone session. If the user cancels the browser picker
    // or macOS denies screen/audio permission, the live microphone recording stays 100% intact.
    let preAcquired: AcquiredDiscussionAudio | undefined;
    if (nextMode === 'meeting_mix') {
      try {
        preAcquired = await acquireDiscussionAudioStream('meeting_mix');
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        const cancelledOrDenied =
          (caught instanceof DOMException && (caught.name === 'NotAllowedError' || caught.name === 'AbortError')) ||
          /Permission denied|cancelled|canceled/i.test(message);
        const missingAudioTrack = /No system or tab audio/i.test(message);
        if (cancelledOrDenied || missingAudioTrack) {
          setAudioSourceHint(
            missingAudioTrack
              ? (language === 'zh' ? '未检测到共享音频，请勾选「同时分享标签页音频」。已继续仅麦克风录音。' : 'No shared audio track selected. Kept microphone recording.')
              : isElectron()
                ? (language === 'zh' ? '需在系统设置 → 录屏与系统录音中授权后，才能同时录电脑声音。' : 'Grant Screen & System Audio permission in System Settings to include computer audio.')
                : (language === 'zh' ? '已保持仅麦克风录音（浏览器可分享含声音的标签页；录整机声音请用桌面端或在系统设置中授权浏览器）。' : 'Kept microphone recording. Share a browser tab with audio, or grant OS permission.'),
          );
        } else {
          setOperationError(message);
        }
        setSwitchingAudioMode(false);
        return;
      }
    }

    const wasSession = recordingSessionRef.current;
    recordingSessionRef.current = false;
    try {
      const committed = await recorder.stop().catch(() => recorder.draft);
      const baseDraft = committed && committed.chunkCount > 0 ? committed : undefined;
      const resumed = await recorder.start({
        ...(baseDraft ? { continuation: baseDraft } : {}),
        ...(detail?.discussion.projectId ? { projectId: detail.discussion.projectId } : {}),
        consentPolicyVersion: baseDraft?.consentPolicyVersion ?? 1,
        gatewayUrl,
        audioMode: nextMode,
        ...(preAcquired ? { acquiredAudio: preAcquired } : {}),
        onLiveSegment: uploadLiveSegment,
      });
      if (!resumed) {
        preAcquired?.cleanup();
        const fallback = await recorder.start({
          ...(baseDraft ? { continuation: baseDraft } : {}),
          ...(detail?.discussion.projectId ? { projectId: detail.discussion.projectId } : {}),
          consentPolicyVersion: baseDraft?.consentPolicyVersion ?? 1,
          gatewayUrl,
          audioMode: currentMode,
          onLiveSegment: uploadLiveSegment,
        });
        if (fallback && detail?.discussion.id) {
          await recorder.setServerDiscussionId(detail.discussion.id);
        }
        recordingSessionRef.current = Boolean(fallback) && wasSession;
        return;
      }
      if (detail?.discussion.id) {
        await recorder.setServerDiscussionId(detail.discussion.id);
        void connectSegmentQueue(resumed.id, detail.discussion.id);
      }
      recordingSessionRef.current = wasSession;
    } catch (error) {
      preAcquired?.cleanup();
      setOperationError(error instanceof Error ? error.message : copy.saveFailed);
    } finally {
      setSwitchingAudioMode(false);
    }
  };

  const recoverDraft = async (selected?: DiscussionDraft): Promise<boolean> => {
    let candidate = selected ?? recorder.recoverableDrafts[0];
    if (!candidate || recovering || busyRecovery.current || finishInFlightRef.current || activeRecording) return false;
    busyRecovery.current = true;
    recordingSessionRef.current = false;
    setRecovering(true);
    setVisible(true);
    setOperationError(null);
    setCaptureSyncError(null);
    setUploadProgress(0);
    let releaseLease: (() => void) | undefined;
    try {
      releaseLease = await acquireRecordingLease(candidate.id);
      if (candidate.gatewayUrl !== gatewayUrl) throw new Error(language === 'zh' ? '请切回录制时的 Gateway 后恢复' : 'Return to the original Gateway to recover');
      const consentPolicyVersion = candidate.consentPolicyVersion;
      candidate = { ...await recorder.restore(candidate), consentPolicyVersion };
      setLocalReleased(false); setLocallyFinalized(candidate);
      const settings = await getDiscussionCaptureSettings();
      rememberDiscussionConsent(settings);
      if (settings.consentAcknowledgedAt == null || candidate.consentPolicyVersion !== settings.consentPolicyVersion) {
        setPendingRecovery(candidate);
        setConsentVersion(settings.consentPolicyVersion);
        return true;
      }
      let created = candidate.serverDiscussionId
        ? await getDiscussion(candidate.serverDiscussionId)
        : null;
      if (!created) {
        created = await createDiscussion({
          clientRequestId: candidate.id,
          ...(candidate.projectId ? { contextProjectId: candidate.projectId } : {}),
          consentPolicyVersion: settings.consentPolicyVersion,
          source: isElectron() ? 'electron' : 'web',
          recordedAt: candidate.startedAt,
        });
      }
      createPromiseRef.current = Promise.resolve(created);
      setDetail(created);
      await flushLiveOutline(created.note.id);
      await recorder.setServerDiscussionId(created.discussion.id);
      let annotationsSynced = false;
      try { await syncDiscussionAnnotations(candidate.id,created.discussion.id); annotationsSynced = true; setAnnotationSyncFailed(false); }
      catch { setAnnotationSyncFailed(true); }
      if (created.discussion.audioDeletedAt) throw new Error('Original recording was deleted');
      if (created.discussion.audioAttachmentId && ['sealing', 'organizing', 'completed'].includes(created.discussion.status)) {
        if (annotationsSynced) { await recorder.discard(candidate.id); setLocalReleased(true); }
        return true;
      }
      if (created.discussion.status === 'cancelled') throw new Error('This recording was cancelled');
      if (!created.discussion.audioAttachmentId) await uploadDraftRecording(candidate, created.discussion.id, setUploadProgress, true, setSyncStage);
      segmentQueueAbortRef.current?.abort();
      const current = await getDiscussion(created.discussion.id);
      if (!current.discussion.audioAttachmentId || current.discussion.audioDeletedAt) throw new Error('Original audio attachment is not confirmed');
      if (current.discussion.status === 'needs_attention') {
        setDetail(await retryDiscussion(created.discussion.id));
      } else {
        setDetail(current);
      }
      if (annotationsSynced) { await recorder.discard(candidate.id); setLocalReleased(true); }
      return true;
    } catch (error) {
      await recorder.markUploadFailed(candidate.id).catch(() => undefined);
      setSyncStage('failed');
      setOperationError(error instanceof Error ? error.message : copy.saveFailed);
      return false;
    } finally {
      releaseLease?.();
      busyRecovery.current = false; setRecovering(false);
    }
  };

  const continueDraft = async (candidate: DiscussionDraft) => {
    if (startInFlight.current || busyRecovery.current || finishInFlightRef.current || activeRecording) return;
    busyRecovery.current = true; setRecovering(true); setOperationError(null);
    try {
      if (candidate.gatewayUrl !== gatewayUrl) throw new Error('Return to the original Gateway before continuing.');
      // A seal request may have committed even when its HTTP response was lost.
      if (candidate.sealRequested) throw new Error('Recover and sync this submitted recording first.');
      const existing = candidate.serverDiscussionId ? await getDiscussion(candidate.serverDiscussionId) : null;
      if (existing && (existing.discussion.audioAttachmentId || existing.recordingJob || !['recording', 'needs_attention'].includes(existing.discussion.status))) throw new Error('Recover and sync this submitted recording first.');
      await requireRecordingDecoder();
      const resumed = await recorder.start({ continuation: candidate, gatewayUrl, onLiveSegment: uploadLiveSegment });
      if (!resumed) return;
      createPromiseRef.current = existing ? Promise.resolve(existing) : null;
      setDetail(existing); setTranscript(null); setLocalReleased(false); setAnnotationSyncFailed(false); setLocallyFinalized(null); setSyncStage('pending');
      setStartIssue(null); setSharedAudioStart(null);
      setShowRecoveries(false); setVisible(true); recordingSessionRef.current = true;
    } catch (error) { setOperationError(error instanceof Error ? error.message : copy.saveFailed); }
    finally { busyRecovery.current = false; setRecovering(false); }
  };
  const discardRecoveredDraft = async (selected?: DiscussionDraft) => {
    if (finishInFlightRef.current || recovering || activeRecording) return;
    const candidate = selected ?? recorder.recoverableDrafts[0];
    if (!candidate) return;
    setOperationError(null);
    let releaseLease: (() => void) | undefined;
    try { releaseLease = await acquireRecordingLease(candidate.id); await recorder.discard(candidate.id); } catch (error) { setOperationError(error instanceof Error ? error.message : copy.saveFailed); }
    finally { releaseLease?.(); }
  };
  const exportDraft = async (candidate: DiscussionDraft) => {
    if (busyRecovery.current || finishInFlightRef.current || activeRecording) return;
    busyRecovery.current = true; setRecovering(true); setOperationError(null);
    let releaseLease: (() => void) | undefined;
    try {
      releaseLease = await acquireRecordingLease(candidate.id);
      const current = (await listDiscussionDrafts()).find(draft => draft.id === candidate.id);
      if (!current) throw new Error('Recording is no longer available on this device.');
      await exportLocalRecording(current);
    }
    catch (error) { if (!(error instanceof DOMException && error.name === 'AbortError')) setOperationError(error instanceof Error ? error.message : copy.saveFailed); }
    finally { releaseLease?.(); busyRecovery.current = false; setRecovering(false); }
  };
  useEffect(() => {
    const open = () => { setOperationError(null); void recorder.refreshRecoverableDrafts(); setShowRecoveries(true); };
    window.addEventListener('open-recording-recoveries', open);
    return () => window.removeEventListener('open-recording-recoveries', open);
  }, [recorder.refreshRecoverableDrafts]);
  // Register live controls bridge so RecordingWorkbench inside the note page can drive the active recording.
  const controlsRef = useRef({
    pause: recorder.pause,
    resume: recorder.resume,
    stop: () => { void finish(); },
    mark: () => { void recorder.mark(); },
    selectAudioMode: (mode: DiscussionAudioCaptureMode) => { void selectAudioMode(mode); },
  });
  controlsRef.current = {
    pause: recorder.pause,
    resume: recorder.resume,
    stop: () => { void finish(); },
    mark: () => { void recorder.mark(); },
    selectAudioMode: (mode: DiscussionAudioCaptureMode) => { void selectAudioMode(mode); },
  };
  useEffect(() => {
    useLiveCaptureStore.getState().syncSnapshot({
      controls: {
        pause: () => controlsRef.current.pause(),
        resume: () => controlsRef.current.resume(),
        stop: () => controlsRef.current.stop(),
        mark: () => controlsRef.current.mark(),
        selectAudioMode: (mode) => controlsRef.current.selectAudioMode(mode),
      },
    });
  }, []);
  if (showRecoveries) return <div className="fixed inset-0 z-[135] flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true" aria-label={copy.recoveredTitle}>
    <section className="flex h-[min(40rem,85vh)] w-[min(40rem,95vw)] flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay">
      <header className="flex items-center justify-between border-b border-edge p-4"><h2>{copy.recoveredTitle}</h2><Button onClick={() => { setOperationError(null); setShowRecoveries(false); }}>{copy.close}</Button></header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {operationError ? <p role="alert" className="mb-3 text-danger">{operationError}</p> : null}
        {!recorder.recoverableDrafts.length ? <p>{language === 'zh' ? '没有待恢复录音' : 'No recordings to recover'}</p> : null}
        {recorder.recoverableDrafts.map(candidate => <article key={candidate.id} className="mb-3 rounded-lg border border-edge p-3">
          <p>{new Date(candidate.startedAt).toLocaleString()} · {candidate.id.slice(0, 8)}</p>
          <p className="text-xs text-fg-muted">{candidate.gatewayUrl} · {candidate.state === 'upload_failed' ? copy.status.failed : candidate.sealRequested ? copy.status.verifying : copy.status.pending}</p>
          <p className="text-sm">{language === 'zh' ? '本机已保存' : 'Saved locally'} · {verifiedSavedThrough(candidate) !== null ? formatDuration(verifiedSavedThrough(candidate)!) : language === 'zh' ? '时长待核实' : 'duration unverified'} · {formatDuration(candidate.durationMs)} {language === 'zh' ? '录制时长（中断处可能缺失）' : 'capture duration (may contain interruptions)'}</p>
          {candidate.epochs?.slice(1).map(epoch => <p key={epoch.firstChunk} className="text-xs text-fg-muted">{language === 'zh' ? '中断后续录' : 'Resumed after interruption'} · {new Date(epoch.previousEndedAt ?? epoch.startedAt).toLocaleString()} → {new Date(epoch.startedAt).toLocaleString()}</p>)}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button disabled={recovering || finishing || activeRecording} onClick={() => void recoverDraft(candidate).then((ok) => { if (ok) setShowRecoveries(false); })}>{copy.recover}</Button>
            <Button disabled={recovering || finishing || activeRecording || candidate.sealRequested} onClick={() => void continueDraft(candidate)}>{language === 'zh' ? '继续录制' : 'Continue recording'}</Button>
            <Button disabled={recovering || finishing || activeRecording} onClick={() => void exportDraft(candidate)}>{language === 'zh' ? '导出原音包' : 'Export originals'}</Button>
            <Button disabled={recovering || finishing || activeRecording} onClick={() => void discardRecoveredDraft(candidate)}>{language === 'zh' ? '丢弃本机副本' : 'Discard local copy'}</Button>
          </div>
        </article>)}
      </div>
    </section>
  </div>;

  if (!visible) {
    if (backgroundUploading || locallyFinalized) return null;
    const candidate = recorder.recoverableDrafts[0];
    if (!candidate) return null;
    return (
      <aside className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] right-4 z-[125] w-[min(24rem,calc(100vw-2rem))] rounded-xl border border-edge bg-surface-overlay p-4 shadow-elevated md:bottom-5 md:right-5">
        <button className="text-sm font-medium text-fg" onClick={() => { setOperationError(null); setShowRecoveries(true); }}>{copy.recoveredTitle} ({recorder.recoverableDrafts.length})</button>
        <p className="mt-1 text-xs leading-5 text-fg-muted">{copy.recoveredDescription}</p>
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="ghost" disabled={recovering || finishing || activeRecording} onClick={() => void discardRecoveredDraft()}>
            {copy.discard}
          </Button>
          <Button variant="primary" disabled={recovering || finishing || activeRecording} onClick={() => void recoverDraft()}>
            {recovering ? copy.recovering : copy.recover}
          </Button>
        </div>
      </aside>
    );
  }

  if (consentVersion != null) {
    return (
      <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true">
        <div className="w-[min(28rem,calc(100vw-2rem))] rounded-xl border border-edge bg-surface-overlay p-5 shadow-elevated">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-fg">{copy.consentTitle}</h2>
              <p className="mt-2 text-sm leading-6 text-fg-muted">{copy.consent}</p>
            </div>
            <button type="button" className="rounded-lg p-2 text-fg-muted hover:bg-surface-hover" onClick={() => { setConsentVersion(null); setPendingRecovery(null); setVisible(false); }}>
              <X className="size-4" aria-hidden />
            </button>
          </div>
          {operationError ? <p className="mt-3 text-sm text-danger">{operationError}</p> : null}
          <Button variant="primary" className="mt-5 w-full" disabled={preparing} onClick={() => void confirmConsent()}>
            <Mic className="size-4" aria-hidden />
            {pendingRecovery ? (language === 'zh' ? '确认并同步已有录音' : 'Confirm and sync recording') : copy.consentAction}
          </Button>
        </div>
      </div>
    );
  }

  if (preparing && !['recording','paused','waiting_for_audio','requesting_permission'].includes(recorder.phase)) return <RecordingFloatingPanel compact={compact} onCompactChange={setCompact} language={language} title={preparingTitle}>
    <div className="space-y-3 p-4" role="status"><Skeleton className="h-7 w-24" /><Skeleton className="h-3 w-3/4" /></div>
  </RecordingFloatingPanel>;

  if (startIssue || sharedAudioStart) return <RecordingFloatingPanel compact={compact} onCompactChange={setCompact} language={language}
    title={startIssue ? copy.preflight.blocked : preparingTitle}>
    <div className="space-y-3 p-4">
      {startIssue ? <p role="alert" className="text-sm text-fg">{startIssue.message}</p> : null}
      <div className="flex justify-end gap-2">
        <Button onClick={() => { setStartIssue(null); setSharedAudioStart(null); setVisible(false); }}>{copy.close}</Button>
        {startIssue && startIssue.message === copy.preflight.unreachable ? (
          <Button onClick={() => {
            const issue = startIssue;
            setStartIssue(null);
            const cached = readDiscussionConsent();
            void beginRecording(issue.projectId, cached?.consentPolicyVersion ?? 1);
          }}>
            {language === 'zh' ? '离线先开始录音' : 'Record offline'}
          </Button>
        ) : null}
        {startIssue ? <Button variant="primary" onClick={() => void prepareStart(startIssue.projectId, startIssue.audioMode)}>{copy.preflight.retry}</Button>
          : <Button variant="primary" onClick={() => void startSharedAudio()}>{copy.preflight.shareAudio}</Button>}
      </div>
    </div>
  </RecordingFloatingPanel>;

  const active = ['recording', 'paused', 'requesting_permission', 'waiting_for_audio'].includes(recorder.phase);
  // When the user is already inside this recording's immersive Note workbench, hide the redundant floating panel.
  const viewingActiveNoteWorkbench = active && Boolean(detail?.note.id) && pathname === `/notes/${encodeURIComponent(detail?.note.id ?? '')}`;
  if (viewingActiveNoteWorkbench) return null;
  if (!active && (finishing || locallyFinalized || recorder.phase === 'stopping' || recorder.phase === 'error')) {
    const input = recordingOutcomeInput(detail, status.localComplete ? 'complete' : localReleased ? 'unknown' : recorder.phase === 'stopping' ? 'saving' : (recorder.draft ?? locallyFinalized)?.chunkCount ? 'partial' : 'failed', status.sync);
    const retryOutcome = async (mode: string) => {
      if (outcomeBusy || finishing || recovering) return;
      setOutcomeBusy(true); setOperationError(null);
      try {
        if (mode === 'sync' || mode === 'recover') await recoverDraft(recorder.draft ?? locallyFinalized ?? undefined);
        else if (detail) setDetail(mode === 'analyze' ? await fetchJson<DiscussionDetail>(apiUrl(`/api/discussions/${encodeURIComponent(detail.discussion.id)}/organize`),{ method: 'POST',body: '{}' }) : await retryDiscussion(detail.discussion.id, mode === 'regenerate' ? 'from_audio' : 'resume'));
      } catch (error) { setOperationError(String(error)); }
      finally { setOutcomeBusy(false); }
    };
    return <RecordingFloatingPanel compact={compact} onCompactChange={setCompact} language={language} title={language === 'zh' ? '录音已结束' : 'Recording ended'} subtitle={formatDuration(detail?.discussion.durationMs ?? locallyFinalized?.durationMs ?? recorder.elapsedMs)}>
      <div className="p-3"><RecordingOutcomeCard input={input} zh={language === 'zh'} compact={compact} busy={outcomeBusy || finishing || recovering} onRetry={mode => void retryOutcome(mode)}>
        {annotationSyncFailed ? <div className="text-xs text-fg-muted"><p>{language === 'zh' ? '重点同步未完成，原音和笔记处理不受影响。' : 'Highlights are not synced yet. Audio and note processing are unaffected.'}</p><Button disabled={outcomeBusy || finishing || recovering} onClick={() => void (async () => {
          if (!detail || !locallyFinalized || outcomeBusy) return;
          setOutcomeBusy(true);
          try { await syncDiscussionAnnotations(locallyFinalized.id,detail.discussion.id); setAnnotationSyncFailed(false); if (detail.discussion.audioAttachmentId && !detail.discussion.audioDeletedAt) { await recorder.discard(locallyFinalized.id); setLocalReleased(true); } }
          catch (error) { setOperationError(String(error)); } finally { setOutcomeBusy(false); }
        })()}>{language === 'zh' ? '重试重点同步' : 'Retry highlights'}</Button></div> : null}
        {operationError ? <details className="text-xs text-danger"><summary>{language === 'zh' ? '操作未完成，查看详情' : 'Action incomplete. View details'}</summary>{operationError}</details> : null}
        <div className="flex flex-wrap gap-2">
          {!localReleased && recorder.draft && recorder.draft.saveOutcome !== 'complete' && !recorder.draft.sealRequested && !finishing ? <Button disabled={recovering || outcomeBusy} onClick={() => void continueDraft(recorder.draft!)}>{language === 'zh' ? '继续录制' : 'Continue recording'}</Button> : null}
          {detail ? <Button onClick={openNote}>{copy.openNote}</Button> : null}
          {!localReleased && !!recorder.draft?.chunkCount && !finishing ? <Button onClick={() => void exportDraft(recorder.draft!)}>{language === 'zh' ? '导出已录内容' : 'Export saved audio'}</Button> : null}
          {status.localComplete || input.audioAvailable || input.localSave === 'failed' ? <Button onClick={() => setVisible(false)}>{input.localSave === 'failed' ? copy.close : language === 'zh' ? '稍后查看' : 'View later'}</Button> : null}
        </div>
      </RecordingOutcomeCard></div>
    </RecordingFloatingPanel>;
  }
  const inferredProject = detail?.discussion.projectId && detail.discussion.projectInferenceSource !== 'context';
  const zh = language === 'zh';
  const title = detail?.note.title && !/^Discussion [·•]/.test(detail.note.title) ? detail.note.title : (zh ? '录音笔记' : 'Voice note');
  const dotColor = status.capture === 'recording' ? 'bg-danger animate-pulse' : recorder.phase === 'paused' ? 'bg-warning' : 'bg-accent';
  const controls = (small: boolean) => <>
    {recorder.phase === 'recording' ? <Button className={small ? 'size-8 shrink-0 rounded-full px-0 shadow-none' : 'h-9 min-w-0 rounded-xl whitespace-nowrap shadow-none'} title={zh ? '标重点' : 'Highlight'} aria-label={zh ? '标重点' : 'Highlight'} onClick={() => void recorder.mark()}><Bookmark className="size-3.5 shrink-0" aria-hidden />{!small ? (zh ? '标重点' : 'Highlight') : null}</Button> : null}
    {recorder.phase === 'recording' || recorder.phase === 'waiting_for_audio' ? <Button className={small ? 'size-8 shrink-0 rounded-full px-0 shadow-none' : 'h-9 min-w-0 rounded-xl whitespace-nowrap shadow-none'} aria-label={copy.pause} title={copy.pause} onClick={recorder.pause}><Pause className="size-3.5 shrink-0" aria-hidden />{!small ? copy.pause : null}</Button> : null}
    {recorder.phase === 'paused' ? <Button className={small ? 'size-8 shrink-0 rounded-full px-0 shadow-none' : 'h-9 min-w-0 rounded-xl whitespace-nowrap shadow-none'} aria-label={copy.resume} title={copy.resume} onClick={recorder.resume}><Play className="size-3.5 shrink-0" aria-hidden />{!small ? copy.resume : null}</Button> : null}
    {['recording','waiting_for_audio','paused'].includes(recorder.phase) ? <Button variant="primary" className={small ? 'size-8 shrink-0 rounded-full px-0' : 'h-9 min-w-0 rounded-xl whitespace-nowrap'} aria-label={copy.stop} title={copy.stop} disabled={finishing} onClick={() => void finish()}><Square className="size-3.5 shrink-0" aria-hidden />{!small ? copy.stop : null}</Button> : null}
  </>;
  const warning = operationError ?? recorder.error ?? recorder.markerError ?? (online && status.sync === 'failed' ? captureSyncError : null);
  const warningLabel = status.capture === 'interrupted' ? (zh ? '录音已中断，请展开查看已保存内容。' : 'Recording interrupted. Review the saved content.')
    : recorder.markerError ? (zh ? '重点未能保存，请稍后重试。' : 'Highlight could not be saved. Try again.')
    : status.sync === 'failed' ? (zh ? '暂时无法同步，请稍后重试。' : 'Sync is unavailable. Please try again later.')
    : (zh ? '操作未完成，请查看详情。' : 'Could not complete this action. View details.');
  const waveWeights = [0.28, 0.5, 0.78, 1, 0.62, 0.9, 0.84, 0.56, 0.95, 0.68, 0.44, 0.26];
  const level = status.capture === 'recording' ? (recorder.inputLevel ?? 0.08) : 0;
  const activeMode = recorder.audioMode ?? 'microphone';

  const panelFooter = (
    <footer className="space-y-2 border-t border-edge-subtle px-4 py-2.5">
      <div className="grid grid-flow-col auto-cols-fr gap-2">{controls(false)}</div>
      {(recorder.phase === 'error' || recorder.phase === 'stopped') && recorder.draft && !finishing ? (
        <div className="flex flex-wrap gap-2">
          <Button disabled={recovering || finishing || activeRecording} onClick={() => void recoverDraft(recorder.draft!)}>{copy.recover}</Button>
          <Button disabled={recovering || finishing || activeRecording || recorder.draft.sealRequested} onClick={() => void continueDraft(recorder.draft!)}>{zh ? '继续录制' : 'Continue recording'}</Button>
          <Button disabled={recovering || finishing || activeRecording} onClick={() => void exportDraft(recorder.draft!)}>{zh ? '导出原音包' : 'Export originals'}</Button>
        </div>
      ) : null}
      {recorder.elapsedMs >= 105 * 60_000 || (!active && (!finishing || status.localComplete)) ? (
        <div className="flex items-center justify-between gap-2 text-[11px] text-fg-muted">
          <span>{recorder.elapsedMs >= 105 * 60_000 ? copy.maxDuration : ''}</span>
          {!active && (!finishing || status.localComplete) ? (
            <button type="button" className="rounded px-2 py-1 hover:bg-surface-hover" aria-label={copy.close} onClick={() => setVisible(false)}>
              {copy.close}
            </button>
          ) : null}
        </div>
      ) : null}
    </footer>
  );

  return <RecordingFloatingPanel compact={compact} onCompactChange={setCompact} language={language}
    title={compact
      ? <span className="inline-flex items-center gap-2 font-mono text-sm font-semibold"><span className={`size-2 shrink-0 rounded-full ${dotColor}`} aria-hidden />{formatDuration(recorder.elapsedMs)}</span>
      : <span className="inline-flex items-center gap-2 truncate text-xs font-medium text-fg"><span className={`size-2 shrink-0 rounded-full ${dotColor}`} aria-hidden /><span className="truncate">{title}</span></span>}
    compactActions={<div className="flex items-center gap-1">{controls(true)}</div>}
    footer={panelFooter}>
    {compact ? <>
      <RecordingStatusPanel status={status} language={language} compact />
      {status.capture === 'interrupted' || warning ? <p role="alert" className="px-3 pb-2 text-xs text-danger">{warningLabel}</p> : null}
      {recorder.markerMessage ? <p role="status" className="px-3 pb-2 text-xs text-accent-fg">{zh ? '已标重点' : 'Highlighted'}</p> : null}
    </> : <>
      <div className="space-y-3 px-4 pb-3 pt-3.5">
        {/* Hero Timer + Real Rolling Waveform + Network Tier Pill */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-baseline gap-2">
              <p className="font-mono text-[2.125rem] font-semibold leading-none tracking-tight tabular-nums text-fg">
                {formatDuration(recorder.elapsedMs)}
              </p>
              {recorder.phase === 'paused' ? (
                <span className="rounded-md bg-surface-inset px-1.5 py-0.5 text-[11px] font-medium text-fg-muted">
                  {zh ? '已暂停' : 'Paused'}
                </span>
              ) : null}
            </div>
            <div
              role="meter"
              aria-label={copy.status.level}
              aria-valuemin={0}
              aria-valuemax={1}
              aria-valuenow={recorder.inputLevel ?? 0}
              className="flex h-7 items-center gap-[3px]"
            >
              {(liveStoreWaveform.length >= 12 ? liveStoreWaveform.slice(-12) : waveWeights.map((w) => Math.min(1, level * 3.2) * w)).map((sample, index) => {
                const barHeight = Math.round(4 + Math.min(1, sample) * 20);
                const lit = status.capture === 'recording' && sample > 0.16;
                return (
                  <span
                    key={index}
                    className={`w-[3px] rounded-full transition-[height,background-color] duration-150 ${
                      lit ? 'bg-accent' : 'bg-surface-active'
                    }`}
                    style={{ height: barHeight }}
                  />
                );
              })}
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <NetworkTierPill tier={networkTier} zh={zh} compact />
            {detail ? (
              <button
                type="button"
                onClick={openNote}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-accent-fg hover:bg-surface-hover"
              >
                <FileText className="size-3" aria-hidden />
                <span>{zh ? '进入工作台' : 'Workbench'}</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* Obvious 2-Segment Audio Source Control (Mic Only vs System + Mic) */}
        {isSystemAudioMixSupported() && ['recording', 'waiting_for_audio', 'paused'].includes(recorder.phase) ? (
          <div
            role="radiogroup"
            aria-label={zh ? '录音音源' : 'Audio source'}
            className="grid grid-cols-2 gap-1 rounded-xl bg-surface-inset p-1"
          >
            <button
              type="button"
              role="radio"
              aria-checked={activeMode === 'microphone'}
              disabled={switchingAudioMode || finishing}
              onClick={() => void selectAudioMode('microphone')}
              className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 ${
                activeMode === 'microphone'
                  ? 'bg-surface-panel font-medium text-fg shadow-xs'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              <Mic className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{zh ? '仅麦克风' : 'Mic only'}</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={activeMode === 'meeting_mix'}
              disabled={switchingAudioMode || finishing}
              title={!isElectron() ? (zh ? '在浏览器中选择在线会议标签页并勾选分享音频' : 'Share a browser tab with audio') : undefined}
              onClick={() => void selectAudioMode('meeting_mix')}
              className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 ${
                activeMode === 'meeting_mix'
                  ? 'bg-surface-panel font-medium text-accent-fg shadow-xs'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              <MonitorSpeaker className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">
                {isElectron()
                  ? (zh ? '电脑声 + 麦克风' : 'System + Mic')
                  : (zh ? '共享标签页音频' : 'Tab audio + Mic')}
              </span>
            </button>
          </div>
        ) : null}

        {audioSourceHint ? (
          <div className="flex items-start justify-between gap-2 rounded-lg bg-surface-inset px-2.5 py-1.5 text-[11px] leading-4 text-fg-muted">
            <span>{audioSourceHint}</span>
            <button
              type="button"
              aria-label={copy.close}
              onClick={() => setAudioSourceHint(null)}
              className="shrink-0 rounded p-0.5 text-fg-subtle hover:text-fg"
            >
              <X className="size-3" aria-hidden />
            </button>
          </div>
        ) : null}

        <RecordingStatusPanel status={status} language={language} />

        {/* Clean Interactive Workspace Switcher (Live Text vs Jot Notes) */}
        <div className="rounded-xl border border-edge-subtle bg-surface-inset/65 p-2.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 rounded-lg bg-surface-inset p-0.5">
              <button
                type="button"
                aria-pressed={captureTab === 'transcript'}
                onClick={() => setCaptureTab(prev => prev === 'transcript' ? null : 'transcript')}
                className={`rounded-md px-2.5 py-1 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  captureTab === 'transcript'
                    ? 'bg-surface-panel font-medium text-fg shadow-2xs'
                    : 'text-fg-muted hover:text-fg'
                }`}
              >
                {zh ? '实时文字' : 'Transcript'}
              </button>
              <button
                type="button"
                aria-pressed={captureTab === 'notes'}
                onClick={() => setCaptureTab(prev => prev === 'notes' ? null : 'notes')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  captureTab === 'notes'
                    ? 'bg-surface-panel font-medium text-fg shadow-2xs'
                    : 'text-fg-muted hover:text-fg'
                }`}
              >
                <span>{zh ? '随手记' : 'Notes'}</span>
                {liveOutline.trim() ? <span className="size-1.5 rounded-full bg-accent" aria-hidden /> : null}
              </button>
            </div>
            {detail ? (
              <button
                type="button"
                onClick={openNote}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-accent-fg hover:bg-surface-hover"
              >
                <FileText className="size-3" aria-hidden />
                <span>{copy.openNote}</span>
              </button>
            ) : null}
          </div>

          {captureTab === 'transcript' ? (
            <LiveTranscriptView
              text={transcript?.text ?? ''}
              interimUtterances={Object.values(liveStoreInterims)}
              placeholder={recorder.liveTranscriptionAvailable ? copy.waitingTranscript : copy.liveUnavailable}
              zh={zh}
            />
          ) : captureTab === 'notes' ? (
            <textarea
              rows={3}
              value={liveOutline}
              onChange={(event) => {
                liveOutlineDirtyRef.current = true;
                setLiveOutline(event.target.value);
              }}
              placeholder={zh ? '记下重点结论或待办，结束后自动融合…' : 'Jot key points — auto-fused when finished…'}
              aria-label={zh ? '随手记' : 'Quick notes'}
              className="w-full resize-none rounded-lg border border-edge bg-surface-panel p-2 text-base leading-5 text-fg outline-none focus:border-accent sm:text-xs"
            />
          ) : null}
        </div>

        {inferredProject ? (
          <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
            <span className="truncate">{copy.projectLinked}</span>
            <button type="button" className="inline-flex shrink-0 items-center gap-1 text-accent-fg hover:underline" onClick={() => void unlinkProject()}>
              <Unlink className="size-3" aria-hidden />
              {copy.undo}
            </button>
          </div>
        ) : null}
        {finishing && uploadProgress > 0 ? (
          <div role="progressbar" aria-label={zh ? '备份录音' : 'Recording backup'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(uploadProgress)} className="h-1.5 overflow-hidden rounded-full bg-surface-hover">
            <div className="h-full bg-accent motion-safe:transition-[width]" style={{ width: `${uploadProgress}%` }} />
          </div>
        ) : null}
        {recorder.markerMessage ? <p role="status" className="text-xs text-accent-fg">{zh ? '✓ 已标记重点' : '✓ Highlight saved'}</p> : null}
        {warning ? (
          <div role="alert">
            <details className="text-xs leading-5 text-danger">
              <summary className="cursor-pointer">{warningLabel}</summary>
              <p className="mt-1 break-words text-fg-muted">{warning}</p>
            </details>
          </div>
        ) : null}
      </div>
    </>}
  </RecordingFloatingPanel>;
}
