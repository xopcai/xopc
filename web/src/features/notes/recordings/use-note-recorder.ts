import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { NoteRecording } from '@xopcai/gateway-contract';

import type { NoteAudioCaptureMode } from './audio-capture-mixer';
import {
  formatInterimList,
  formatInterimText,
  useNoteRecorderStore,
  type NoteRecorderPhase,
} from './note-recorder-store';

export interface UseNoteRecorderOptions {
  noteId: string;
  noteTitle?: string | null;
  language?: string;
  onFinished?: (recording: NoteRecording) => void;
}

export function useNoteRecorder({ noteId, noteTitle, language, onFinished }: UseNoteRecorderOptions) {
  const storeNoteId = useNoteRecorderStore((s) => s.noteId);
  const storeActiveRecording = useNoteRecorderStore((s) => s.activeRecording);
  const storePhase = useNoteRecorderStore((s) => s.phase);
  const storeAudioMode = useNoteRecorderStore((s) => s.audioMode);
  const switchingAudioMode = useNoteRecorderStore((s) => s.switchingAudioMode);
  const storeElapsedMs = useNoteRecorderStore((s) => s.elapsedMs);
  const storeLiveSegments = useNoteRecorderStore((s) => s.liveSegments);
  const storeInterimByTrack = useNoteRecorderStore((s) => s.interimByTrack);
  const streamingAvailable = useNoteRecorderStore((s) => s.streamingAvailable);
  const storeError = useNoteRecorderStore((s) => s.error);
  const storeErrorCode = useNoteRecorderStore((s) => s.errorCode);
  const storeErrorNoteId = useNoteRecorderStore((s) => s.errorNoteId);
  const storeHint = useNoteRecorderStore((s) => s.audioSourceHint);
  const storeHintCode = useNoteRecorderStore((s) => s.audioSourceHintCode);
  const dockMode = useNoteRecorderStore((s) => s.dockMode);
  const storeHasPendingFinishRetry = useNoteRecorderStore((s) => s.hasPendingFinishRetry);
  const storeHasPendingAudioBackup = useNoteRecorderStore((s) => s.hasPendingAudioBackup);
  const storeRetryingFinish = useNoteRecorderStore((s) => s.retryingFinish);
  const lastFinished = useNoteRecorderStore((s) => s.lastFinished);

  const startStore = useNoteRecorderStore((s) => s.start);
  const switchAudioModeStore = useNoteRecorderStore((s) => s.switchAudioMode);
  const pauseStore = useNoteRecorderStore((s) => s.pause);
  const resumeStore = useNoteRecorderStore((s) => s.resume);
  const finishStore = useNoteRecorderStore((s) => s.finish);
  const retryFinishStore = useNoteRecorderStore((s) => s.retryFinish);
  const downloadPendingAudioStore = useNoteRecorderStore((s) => s.downloadPendingAudio);
  const setNoteTitleStore = useNoteRecorderStore((s) => s.setNoteTitle);
  const setDockModeStore = useNoteRecorderStore((s) => s.setDockMode);
  const clearErrorStore = useNoteRecorderStore((s) => s.clearError);
  const clearHintStore = useNoteRecorderStore((s) => s.clearAudioSourceHint);
  const clearLastFinishedStore = useNoteRecorderStore((s) => s.clearLastFinished);

  const isForThisNote = storePhase !== 'idle' && storeNoteId === noteId;
  const isActiveElsewhere = storePhase !== 'idle' && storeNoteId !== null && storeNoteId !== noteId;
  const phase: NoteRecorderPhase = isForThisNote ? storePhase : 'idle';

  // Keep the global floating card's title synchronized while editing this note.
  useEffect(() => {
    if (isForThisNote) {
      setNoteTitleStore(noteId, noteTitle ?? null);
    }
  }, [isForThisNote, noteId, noteTitle, setNoteTitleStore]);

  // Notify NoteDetailPanel once when a recording belonging to this note finishes
  // (whether finished from the docked bar OR from the global floating card).
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;
  const handledFinishedIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!lastFinished || lastFinished.noteId !== noteId) return;
    if (handledFinishedIdRef.current === lastFinished.recording.id) return;
    handledFinishedIdRef.current = lastFinished.recording.id;
    onFinishedRef.current?.(lastFinished.recording);
    clearLastFinishedStore(lastFinished.recording.id);
  }, [clearLastFinishedStore, lastFinished, noteId]);

  const start = useCallback(
    (mode: NoteAudioCaptureMode = 'microphone') =>
      startStore({
        noteId,
        noteTitle,
        mode,
        language,
        dockMode: 'docked',
      }),
    [language, noteId, noteTitle, startStore],
  );

  const switchAudioMode = useCallback(
    (mode: NoteAudioCaptureMode) => {
      if (!isForThisNote) return Promise.resolve(false);
      return switchAudioModeStore(mode);
    },
    [isForThisNote, switchAudioModeStore],
  );

  const pause = useCallback(() => {
    if (isForThisNote) pauseStore();
  }, [isForThisNote, pauseStore]);

  const resume = useCallback(() => {
    if (isForThisNote) resumeStore();
  }, [isForThisNote, resumeStore]);

  const finish = useCallback(() => {
    if (!isForThisNote) return Promise.resolve(null);
    return finishStore();
  }, [finishStore, isForThisNote]);

  const popOutFloating = useCallback(() => {
    if (isForThisNote) setDockModeStore('floating');
  }, [isForThisNote, setDockModeStore]);

  const interimItems = useMemo(
    () => (isForThisNote ? formatInterimList(storeInterimByTrack) : []),
    [isForThisNote, storeInterimByTrack],
  );

  const interimText = useMemo(
    () => (isForThisNote ? formatInterimText(storeInterimByTrack) : ''),
    [isForThisNote, storeInterimByTrack],
  );

  const errorMatchesNote = Boolean(storeError) && (storeErrorNoteId === null || storeErrorNoteId === noteId);

  return {
    activeRecording: isForThisNote ? storeActiveRecording : null,
    phase,
    isActive: isForThisNote,
    isActiveElsewhere,
    activeElsewhereNoteId: isActiveElsewhere ? storeNoteId : null,
    showDockedBar: isForThisNote && dockMode === 'docked',
    audioMode: isForThisNote ? storeAudioMode : 'microphone',
    switchingAudioMode: isForThisNote ? switchingAudioMode : false,
    elapsedMs: isForThisNote ? storeElapsedMs : 0,
    liveSegments: isForThisNote ? storeLiveSegments : [],
    interimItems,
    interimText,
    streamingAvailable: isForThisNote ? streamingAvailable : true,
    error: errorMatchesNote ? storeError : null,
    errorCode: errorMatchesNote ? storeErrorCode : null,
    hasPendingFinishRetry: errorMatchesNote && storeHasPendingFinishRetry,
    hasPendingAudioBackup: errorMatchesNote && storeHasPendingAudioBackup,
    retryingFinish: errorMatchesNote && storeRetryingFinish,
    audioSourceHint: isForThisNote ? storeHint : null,
    audioSourceHintCode: isForThisNote ? storeHintCode : null,
    clearError: clearErrorStore,
    clearAudioSourceHint: clearHintStore,
    start,
    switchAudioMode,
    pause,
    resume,
    finish,
    retryFinish: retryFinishStore,
    downloadPendingAudio: downloadPendingAudioStore,
    popOutFloating,
  };
}
