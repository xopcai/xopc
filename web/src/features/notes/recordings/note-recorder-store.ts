import { create } from 'zustand';
import type { NoteRecording, NoteRecordingSegment } from '@xopcai/gateway-contract';

import { isElectron } from '@/lib/electron-env';
import { useLocaleStore } from '@/stores/locale-store';
import {
  createNoteAudioCaptureSession,
  SystemAudioPermissionError,
  type NoteAudioCaptureMode,
  type NoteAudioCaptureSession,
} from './audio-capture-mixer';
import {
  NoteRecordingLiveStreamClient,
  type LiveInterimEvent,
} from './live-stream-client';
import { finishNoteRecording, startNoteRecording } from './note-recordings-api';

export type NoteRecorderPhase = 'idle' | 'starting' | 'recording' | 'paused' | 'finishing';
export type NoteRecorderDockMode = 'docked' | 'floating';
export type NoteRecorderErrorCode = 'screen_permission_required' | null;

export interface StartNoteRecordingOptions {
  noteId: string;
  noteTitle?: string | null;
  mode?: NoteAudioCaptureMode;
  language?: string;
  dockMode?: NoteRecorderDockMode;
}

export interface FinishedNoteRecordingEvent {
  noteId: string;
  recording: NoteRecording;
  finishedAt: number;
}

export interface NoteRecorderStoreState {
  noteId: string | null;
  noteTitle: string | null;
  activeRecording: NoteRecording | null;
  phase: NoteRecorderPhase;
  audioMode: NoteAudioCaptureMode;
  switchingAudioMode: boolean;
  elapsedMs: number;
  liveSegments: NoteRecordingSegment[];
  interimByTrack: Record<string, LiveInterimEvent>;
  streamingAvailable: boolean;
  error: string | null;
  errorCode: NoteRecorderErrorCode;
  errorNoteId: string | null;
  audioSourceHint: string | null;
  audioSourceHintCode: NoteRecorderErrorCode;
  dockMode: NoteRecorderDockMode;
  compact: boolean;
  hasPendingFinishRetry: boolean;
  hasPendingAudioBackup: boolean;
  retryingFinish: boolean;
  lastFinished: FinishedNoteRecordingEvent | null;

  start: (options: StartNoteRecordingOptions) => Promise<boolean>;
  switchAudioMode: (nextMode: NoteAudioCaptureMode) => Promise<boolean>;
  pause: () => void;
  resume: () => void;
  finish: () => Promise<NoteRecording | null>;
  retryFinish: () => Promise<NoteRecording | null>;
  downloadPendingAudio: () => boolean;
  setNoteTitle: (noteId: string, title: string | null) => void;
  setDockMode: (dockMode: NoteRecorderDockMode) => void;
  setCompact: (compact: boolean) => void;
  clearError: () => void;
  clearAudioSourceHint: () => void;
  clearLastFinished: (recordingId?: string) => void;
  reset: () => void;
}

/**
 * Speech-optimized target bitrate (48 kbps). Keeps mixed meeting audio (mic + system) clear
 * for playback and STT while keeping 1-hour meetings around ~21 MB and 2-hour meetings ~43 MB.
 */
export const NOTE_RECORDING_AUDIO_BITS_PER_SECOND = 48_000;

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  return candidates.find((mime) => MediaRecorder.isTypeSupported(mime)) ?? '';
}

function createMediaRecorder(stream: MediaStream, mimeType: string): MediaRecorder {
  const options: MediaRecorderOptions = {
    ...(mimeType ? { mimeType } : {}),
    audioBitsPerSecond: NOTE_RECORDING_AUDIO_BITS_PER_SECOND,
  };
  try {
    return new MediaRecorder(stream, options);
  } catch {
    return mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  }
}

function extensionForMime(mimeType: string): string {
  if (mimeType.includes('mp4')) return 'm4a';
  if (mimeType.includes('ogg')) return 'ogg';
  return 'webm';
}

function isZhLocale(): boolean {
  return useLocaleStore.getState().language === 'zh';
}

function formatAudioError(err: unknown, mode: NoteAudioCaptureMode): {
  message: string;
  code: NoteRecorderErrorCode;
} {
  const zh = isZhLocale();
  if (err instanceof SystemAudioPermissionError) {
    return {
      code: 'screen_permission_required',
      message: zh
        ? '需要授予「屏幕与系统音频录制」权限才能录制电脑声音。请在系统设置中开启 xopc 后重试（首次授权后可能需要重启应用）。'
        : 'Screen & System Audio Recording permission is required to capture computer audio. Enable xopc in System Settings and try again (a restart may be needed).',
    };
  }
  const raw = err instanceof Error ? err.message : String(err);
  if (mode === 'system_mix' && /NotAllowedError|Permission denied|dismissed|cancelled|canceled/i.test(raw)) {
    return {
      code: null,
      message: isElectron()
        ? (zh ? '未能获取电脑声音权限，已保留当前录音状态。' : 'Could not access system audio; recording was not interrupted.')
        : (zh ? '已取消共享标签页音频，请重新选择并勾选「分享标签页音频」。' : 'Tab audio sharing was cancelled. Select a tab and enable "Share tab audio".'),
    };
  }
  return { code: null, message: raw };
}

export function formatInterimList(interimByTrack: Record<string, LiveInterimEvent>): LiveInterimEvent[] {
  return Object.values(interimByTrack)
    .filter((item) => item.text.trim().length > 0)
    .sort((a, b) => a.startedAtMs - b.startedAtMs);
}

export function formatInterimText(interimByTrack: Record<string, LiveInterimEvent>): string {
  const items = formatInterimList(interimByTrack);
  return items
    .map((item) => (item.speakerLabel ? `${item.speakerLabel}: ${item.text.trim()}` : item.text.trim()))
    .join(' ');
}

interface PendingFinishPayload {
  noteId: string;
  recordingId: string;
  audioBlob: Blob | null;
  fileName: string;
  durationMs: number;
  segments: NoteRecordingSegment[];
  liveInterrupted: boolean;
  language?: string;
}

// Module-level media runtime so recording survives route/note unmounts across AppShell.
let activeSession: NoteAudioCaptureSession | null = null;
let activeRecorder: MediaRecorder | null = null;
let recordedChunks: Blob[] = [];
let activeLiveClient: NoteRecordingLiveStreamClient | null = null;
let elapsedTimerId: number | null = null;
let lastTickAt: number | null = null;
let elapsedMsRef = 0;
let liveSegmentsRef: NoteRecordingSegment[] = [];
let languageRef: string | undefined;
let liveInterrupted = false;
let pendingFinish: PendingFinishPayload | null = null;
let runToken = 0;

function stopElapsedTimer(): void {
  if (elapsedTimerId !== null) {
    window.clearInterval(elapsedTimerId);
    elapsedTimerId = null;
  }
  lastTickAt = null;
}

function startElapsedTimer(set: (partial: Partial<NoteRecorderStoreState>) => void): void {
  stopElapsedTimer();
  lastTickAt = Date.now();
  elapsedTimerId = window.setInterval(() => {
    const now = Date.now();
    const delta = lastTickAt !== null ? now - lastTickAt : 0;
    lastTickAt = now;
    elapsedMsRef += Math.max(0, delta);
    set({ elapsedMs: elapsedMsRef });
  }, 250);
}

function cleanupMediaRuntime(): void {
  stopElapsedTimer();
  try {
    if (activeRecorder && activeRecorder.state !== 'inactive') {
      activeRecorder.stop();
    }
  } catch {
    /* ignore */
  }
  activeRecorder = null;
  activeSession?.cleanup();
  activeSession = null;
  recordedChunks = [];
}

function clearTrackInterim(
  prev: Record<string, LiveInterimEvent>,
  seg: NoteRecordingSegment,
): Record<string, LiveInterimEvent> {
  const next = { ...prev };
  if (seg.speakerLabel === '我' || seg.speakerLabel === 'Me') {
    delete next.mic;
  } else if (seg.speakerLabel === '对方' || seg.speakerLabel === 'Remote') {
    delete next.system;
  } else {
    delete next.mix;
  }
  return next;
}

function nextLiveSequence(): number {
  if (liveSegmentsRef.length === 0) return 0;
  return liveSegmentsRef.reduce((max, s) => Math.max(max, s.sequence + 1), 0);
}

function createAndStartLiveClient(
  params: {
    token: number;
    noteId: string;
    recordingId: string;
    session: NoteAudioCaptureSession;
    language?: string;
    resumeFromAudioMs?: number;
    nextSequence?: number;
    startPaused?: boolean;
  },
  get: () => NoteRecorderStoreState,
  set: (
    partial:
      | Partial<NoteRecorderStoreState>
      | ((state: NoteRecorderStoreState) => Partial<NoteRecorderStoreState>),
  ) => void,
): NoteRecordingLiveStreamClient {
  const client = new NoteRecordingLiveStreamClient({
    noteId: params.noteId,
    recordingId: params.recordingId,
    stream: params.session.stream,
    micStream: params.session.mode === 'system_mix' ? params.session.micStream : undefined,
    systemStream: params.session.mode === 'system_mix' ? params.session.systemStream : undefined,
    language: params.language,
    resumeFromAudioMs: params.resumeFromAudioMs,
    nextSequence: params.nextSequence,
    onInterim: (evt) => {
      if (runToken !== params.token) return;
      set((state) => ({
        interimByTrack: {
          ...state.interimByTrack,
          [evt.track]: evt,
        },
      }));
    },
    onSegment: (seg) => {
      if (runToken !== params.token) return;
      const next = [...liveSegmentsRef.filter((s) => s.sequence !== seg.sequence), seg].sort(
        (a, b) => a.sequence - b.sequence,
      );
      liveSegmentsRef = next;
      set((state) => ({
        liveSegments: next,
        interimByTrack: clearTrackInterim(state.interimByTrack, seg),
      }));
    },
    onStreamingAvailable: (available) => {
      if (runToken !== params.token) return;
      if (activeLiveClient !== client) return;
      if (!available) liveInterrupted = true;
      set({ streamingAvailable: available });
    },
  });
  activeLiveClient = client;
  void client.start().then((started) => {
    if (started && params.startPaused && activeLiveClient === client && get().phase === 'paused') {
      client.pause();
    }
  });
  return client;
}

export const useNoteRecorderStore = create<NoteRecorderStoreState>((set, get) => ({
  noteId: null,
  noteTitle: null,
  activeRecording: null,
  phase: 'idle',
  audioMode: 'microphone',
  switchingAudioMode: false,
  elapsedMs: 0,
  liveSegments: [],
  interimByTrack: {},
  streamingAvailable: true,
  error: null,
  errorCode: null,
  errorNoteId: null,
  audioSourceHint: null,
  audioSourceHintCode: null,
  dockMode: 'docked',
  compact: false,
  hasPendingFinishRetry: false,
  hasPendingAudioBackup: false,
  retryingFinish: false,
  lastFinished: null,

  start: async ({ noteId, noteTitle, mode = 'microphone', language, dockMode = 'docked' }) => {
    const current = get();
    if (current.phase !== 'idle') {
      // Do not destroy an existing recording; surface the active floating card so the user sees it.
      if (current.noteId && current.noteId !== noteId) {
        const zh = isZhLocale();
        set({
          dockMode: 'floating',
          compact: false,
          audioSourceHint: zh
            ? '已有另一条笔记正在录音，请先结束当前录音后再开始新的录音。'
            : 'Another note is currently recording. Finish it before starting a new recording.',
          audioSourceHintCode: null,
        });
      }
      return false;
    }

    const token = ++runToken;
    elapsedMsRef = 0;
    liveSegmentsRef = [];
    recordedChunks = [];
    languageRef = language;
    liveInterrupted = false;
    pendingFinish = null;

    set({
      noteId,
      noteTitle: noteTitle ?? null,
      activeRecording: null,
      phase: 'starting',
      audioMode: mode,
      switchingAudioMode: false,
      elapsedMs: 0,
      liveSegments: [],
      interimByTrack: {},
      streamingAvailable: true,
      error: null,
      errorCode: null,
      errorNoteId: null,
      audioSourceHint: null,
      audioSourceHintCode: null,
      dockMode,
      compact: false,
      hasPendingFinishRetry: false,
      hasPendingAudioBackup: false,
      retryingFinish: false,
    });

    try {
      // Acquire audio immediately on user gesture tick so browser permissions succeed.
      const session = await createNoteAudioCaptureSession({
        mode,
        onSystemTrackEnded: () => {
          if (runToken !== token) return;
          const st = get();
          if (st.phase !== 'recording' && st.phase !== 'paused') return;
          const zh = isZhLocale();
          set({
            audioMode: 'microphone',
            compact: false,
            interimByTrack: {},
            audioSourceHint: zh
              ? '系统/标签页音频共享已停止，已自动切换为仅麦克风继续录音。'
              : 'System/tab audio sharing stopped; continuing with microphone only.',
            audioSourceHintCode: null,
          });
          // Restart live client on single mix track so transcription continues smoothly.
          const oldClient = activeLiveClient;
          activeLiveClient = null;
          const rec = st.activeRecording;
          const recNoteId = st.noteId;
          void (oldClient ? oldClient.stop().catch(() => undefined) : Promise.resolve()).then(() => {
            if (runToken !== token || !activeSession || !rec || !recNoteId) return;
            const latestPhase = get().phase;
            if (latestPhase !== 'recording' && latestPhase !== 'paused') return;
            createAndStartLiveClient(
              {
                token,
                noteId: recNoteId,
                recordingId: rec.id,
                session: activeSession,
                language: languageRef,
                resumeFromAudioMs: elapsedMsRef,
                nextSequence: nextLiveSequence(),
                startPaused: latestPhase === 'paused',
              },
              get,
              set,
            );
          });
        },
        onMicTrackEnded: () => {
          if (runToken !== token) return;
          const st = get();
          if (st.phase !== 'recording' && st.phase !== 'paused') return;
          const zh = isZhLocale();
          set({
            compact: false,
            audioSourceHint: zh
              ? '麦克风输入已断开，请检查麦克风设备或结束保存当前录音。'
              : 'Microphone input disconnected. Check your device or finish to save.',
            audioSourceHintCode: null,
          });
        },
      });

      if (runToken !== token) {
        session.cleanup();
        return false;
      }
      activeSession = session;

      const created = await startNoteRecording(noteId, {
        source: isElectron() ? 'electron' : 'web',
        ...(language ? { language } : {}),
        recordedAt: Date.now(),
      });

      if (runToken !== token) {
        cleanupMediaRuntime();
        return false;
      }

      const mimeType = pickRecorderMimeType();
      const recorder = createMediaRecorder(session.stream, mimeType);
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          recordedChunks.push(event.data);
        }
      };
      recorder.onerror = () => {
        if (runToken !== token) return;
        const zh = isZhLocale();
        set({
          compact: false,
          audioSourceHint: zh
            ? '录音编码发生异常，建议立即结束并保存已录内容。'
            : 'Audio recorder encountered an error. Finish now to save what was captured.',
          audioSourceHintCode: null,
        });
      };
      recorder.start(1_000);
      activeRecorder = recorder;

      set({
        activeRecording: created,
        audioMode: session.mode,
        phase: 'recording',
      });
      startElapsedTimer(set);

      createAndStartLiveClient(
        {
          token,
          noteId,
          recordingId: created.id,
          session,
          language,
        },
        get,
        set,
      );

      window.dispatchEvent(new CustomEvent('note-updated', { detail: { noteId } }));
      return true;
    } catch (err) {
      cleanupMediaRuntime();
      if (runToken !== token) return false;
      const formatted = formatAudioError(err, mode);
      set({
        noteId: null,
        noteTitle: null,
        activeRecording: null,
        phase: 'idle',
        error: formatted.message,
        errorCode: formatted.code,
        errorNoteId: noteId,
      });
      return false;
    }
  },

  switchAudioMode: async (nextMode) => {
    const state = get();
    if (
      (state.phase !== 'recording' && state.phase !== 'paused')
      || state.switchingAudioMode
      || !activeSession
      || !state.activeRecording
      || !state.noteId
    ) {
      return false;
    }
    if (nextMode === state.audioMode) return true;

    const token = runToken;
    const recordingId = state.activeRecording.id;
    const noteId = state.noteId;

    set({
      switchingAudioMode: true,
      audioSourceHint: null,
      audioSourceHintCode: null,
    });

    try {
      await activeSession.switchMode(nextMode);
      if (runToken !== token || !activeSession) return false;

      set({
        audioMode: activeSession.mode,
        interimByTrack: {},
      });

      // Commit previous live STT session and reconnect with the new track layout (mix vs mic+system).
      const oldClient = activeLiveClient;
      activeLiveClient = null;
      if (oldClient) {
        await oldClient.stop().catch(() => undefined);
      }
      if (runToken !== token || !activeSession) return false;

      const latestPhase = get().phase;
      if (latestPhase === 'recording' || latestPhase === 'paused') {
        createAndStartLiveClient(
          {
            token,
            noteId,
            recordingId,
            session: activeSession,
            language: languageRef,
            resumeFromAudioMs: elapsedMsRef,
            nextSequence: nextLiveSequence(),
            startPaused: latestPhase === 'paused',
          },
          get,
          set,
        );
      }

      set({ switchingAudioMode: false });
      return true;
    } catch (err) {
      if (runToken !== token) return false;
      const formatted = formatAudioError(err, nextMode);
      set({
        switchingAudioMode: false,
        audioSourceHint: formatted.message,
        audioSourceHintCode: formatted.code,
      });
      return false;
    }
  },

  pause: () => {
    const state = get();
    if (state.phase !== 'recording') return;
    stopElapsedTimer();
    try {
      if (activeRecorder?.state === 'recording') activeRecorder.pause();
    } catch {
      /* ignore */
    }
    activeLiveClient?.pause();
    set({ phase: 'paused' });
  },

  resume: () => {
    const state = get();
    if (state.phase !== 'paused') return;
    try {
      if (activeRecorder?.state === 'paused') activeRecorder.resume();
    } catch {
      /* ignore */
    }
    activeLiveClient?.resume(elapsedMsRef);
    startElapsedTimer(set);
    set({ phase: 'recording' });
  },

  finish: async () => {
    const state = get();
    const rec = state.activeRecording;
    const noteId = state.noteId;
    if (!rec || !noteId || (state.phase !== 'recording' && state.phase !== 'paused')) return null;

    const finishToken = ++runToken;
    stopElapsedTimer();
    set({
      phase: 'finishing',
      switchingAudioMode: false,
      error: null,
      errorCode: null,
      errorNoteId: null,
      audioSourceHint: null,
      audioSourceHintCode: null,
    });

    let capturedPayload: PendingFinishPayload | null = null;
    try {
      const recorder = activeRecorder;
      let mimeType = recorder?.mimeType || 'audio/webm';
      if (recorder && recorder.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, 2_000);
          recorder.addEventListener(
            'stop',
            () => {
              window.clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
          try {
            recorder.stop();
          } catch {
            resolve();
          }
        });
      }
      activeRecorder = null;

      if (activeLiveClient) {
        await activeLiveClient.stop().catch(() => undefined);
        activeLiveClient = null;
      }

      activeSession?.cleanup();
      activeSession = null;

      const audioBlob =
        recordedChunks.length > 0 ? new Blob(recordedChunks, { type: mimeType }) : null;
      recordedChunks = [];
      if (audioBlob?.type) mimeType = audioBlob.type;

      const finalDurationMs = Math.max(1_000, elapsedMsRef);
      capturedPayload = {
        noteId,
        recordingId: rec.id,
        audioBlob,
        fileName: `note-recording-${rec.clipIndex}.${extensionForMime(mimeType)}`,
        durationMs: finalDurationMs,
        segments: [...liveSegmentsRef],
        liveInterrupted,
        ...(languageRef ? { language: languageRef } : {}),
      };

      const finished = await finishNoteRecording(capturedPayload.noteId, capturedPayload.recordingId, {
        audioBlob: capturedPayload.audioBlob,
        fileName: capturedPayload.fileName,
        durationMs: capturedPayload.durationMs,
        segments: capturedPayload.segments,
        liveInterrupted: capturedPayload.liveInterrupted,
        ...(capturedPayload.language ? { language: capturedPayload.language } : {}),
      });

      if (runToken !== finishToken) return finished;

      pendingFinish = null;
      elapsedMsRef = 0;
      liveSegmentsRef = [];
      languageRef = undefined;

      set({
        noteId: null,
        noteTitle: null,
        activeRecording: null,
        phase: 'idle',
        switchingAudioMode: false,
        elapsedMs: 0,
        liveSegments: [],
        interimByTrack: {},
        compact: false,
        dockMode: 'docked',
        hasPendingFinishRetry: false,
        hasPendingAudioBackup: false,
        retryingFinish: false,
        lastFinished: { noteId, recording: finished, finishedAt: Date.now() },
      });

      window.dispatchEvent(new CustomEvent('note-updated', { detail: { noteId } }));
      return finished;
    } catch (err) {
      cleanupMediaRuntime();
      if (runToken !== finishToken) return null;
      elapsedMsRef = 0;
      liveSegmentsRef = [];
      languageRef = undefined;
      // Preserve captured audio/segments so a failed finish upload never discards meeting audio.
      pendingFinish = capturedPayload;
      const canRecover = Boolean(capturedPayload && (capturedPayload.audioBlob || capturedPayload.segments.length > 0));
      set({
        noteId: null,
        noteTitle: null,
        activeRecording: null,
        phase: 'idle',
        switchingAudioMode: false,
        elapsedMs: 0,
        liveSegments: [],
        interimByTrack: {},
        hasPendingFinishRetry: canRecover,
        hasPendingAudioBackup: Boolean(capturedPayload?.audioBlob),
        retryingFinish: false,
        error: err instanceof Error ? err.message : String(err),
        errorCode: null,
        errorNoteId: noteId,
      });
      return null;
    }
  },

  retryFinish: async () => {
    const payload = pendingFinish;
    const state = get();
    if (!payload || state.retryingFinish || state.phase !== 'idle') return null;
    const retryToken = ++runToken;
    set({ retryingFinish: true, error: null, errorCode: null });
    try {
      const finished = await finishNoteRecording(payload.noteId, payload.recordingId, {
        audioBlob: payload.audioBlob,
        fileName: payload.fileName,
        durationMs: payload.durationMs,
        segments: payload.segments,
        liveInterrupted: payload.liveInterrupted,
        ...(payload.language ? { language: payload.language } : {}),
      });
      if (pendingFinish === payload) pendingFinish = null;
      if (runToken !== retryToken) return finished;
      set({
        retryingFinish: false,
        hasPendingFinishRetry: false,
        hasPendingAudioBackup: false,
        error: null,
        errorCode: null,
        errorNoteId: null,
        lastFinished: { noteId: payload.noteId, recording: finished, finishedAt: Date.now() },
      });
      window.dispatchEvent(new CustomEvent('note-updated', { detail: { noteId: payload.noteId } }));
      return finished;
    } catch (err) {
      if (runToken !== retryToken) return null;
      set({
        retryingFinish: false,
        hasPendingFinishRetry: true,
        hasPendingAudioBackup: Boolean(payload.audioBlob),
        error: err instanceof Error ? err.message : String(err),
        errorCode: null,
        errorNoteId: payload.noteId,
      });
      return null;
    }
  },

  downloadPendingAudio: () => {
    const payload = pendingFinish;
    if (!payload?.audioBlob || typeof URL === 'undefined' || typeof document === 'undefined') {
      return false;
    }
    const url = URL.createObjectURL(payload.audioBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = payload.fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return true;
  },

  setNoteTitle: (noteId, title) => {
    if (get().noteId === noteId) {
      set({ noteTitle: title });
    }
  },

  setDockMode: (dockMode) => set({ dockMode }),
  setCompact: (compact) => set({ compact }),
  clearError: () => {
    pendingFinish = null;
    set({
      error: null,
      errorCode: null,
      errorNoteId: null,
      hasPendingFinishRetry: false,
      hasPendingAudioBackup: false,
      retryingFinish: false,
    });
  },
  clearAudioSourceHint: () => set({ audioSourceHint: null, audioSourceHintCode: null }),
  clearLastFinished: (recordingId) => {
    const cur = get().lastFinished;
    if (!cur) return;
    if (!recordingId || cur.recording.id === recordingId) {
      set({ lastFinished: null });
    }
  },

  reset: () => {
    runToken += 1;
    void activeLiveClient?.stop().catch(() => undefined);
    activeLiveClient = null;
    cleanupMediaRuntime();
    elapsedMsRef = 0;
    liveSegmentsRef = [];
    languageRef = undefined;
    pendingFinish = null;
    set({
      noteId: null,
      noteTitle: null,
      activeRecording: null,
      phase: 'idle',
      audioMode: 'microphone',
      switchingAudioMode: false,
      elapsedMs: 0,
      liveSegments: [],
      interimByTrack: {},
      streamingAvailable: true,
      error: null,
      errorCode: null,
      errorNoteId: null,
      audioSourceHint: null,
      audioSourceHintCode: null,
      dockMode: 'docked',
      compact: false,
      hasPendingFinishRetry: false,
      hasPendingAudioBackup: false,
      retryingFinish: false,
      lastFinished: null,
    });
  },
}));

export function resetNoteRecorderSession(): void {
  useNoteRecorderStore.getState().reset();
}
