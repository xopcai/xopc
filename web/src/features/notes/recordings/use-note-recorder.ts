import { useCallback, useEffect, useRef, useState } from 'react';
import type { NoteRecording, NoteRecordingSegment } from '@xopcai/gateway-contract';

import { isElectron } from '@/lib/electron-env';
import {
  acquireNoteAudioStream,
  type AcquiredNoteAudio,
  type NoteAudioCaptureMode,
} from './audio-capture-mixer';
import { NoteRecordingLiveStreamClient } from './live-stream-client';
import { finishNoteRecording, startNoteRecording } from './note-recordings-api';

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  return candidates.find((mime) => MediaRecorder.isTypeSupported(mime)) ?? '';
}

function extensionForMime(mimeType: string): string {
  if (mimeType.includes('mp4')) return 'm4a';
  if (mimeType.includes('ogg')) return 'ogg';
  return 'webm';
}

export interface UseNoteRecorderOptions {
  noteId: string;
  language?: string;
  onFinished?: (recording: NoteRecording) => void;
}

export function useNoteRecorder({ noteId, language, onFinished }: UseNoteRecorderOptions) {
  const [activeRecording, setActiveRecording] = useState<NoteRecording | null>(null);
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'paused' | 'finishing'>('idle');
  const [audioMode, setAudioMode] = useState<NoteAudioCaptureMode>('microphone');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [liveSegments, setLiveSegments] = useState<NoteRecordingSegment[]>([]);
  const [interimText, setInterimText] = useState('');
  const [streamingAvailable, setStreamingAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const acquiredRef = useRef<AcquiredNoteAudio | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const liveClientRef = useRef<NoteRecordingLiveStreamClient | null>(null);
  const recordingRef = useRef<NoteRecording | null>(null);
  const elapsedRef = useRef(0);
  const lastTickRef = useRef<number | null>(null);
  const liveSegmentsRef = useRef<NoteRecordingSegment[]>([]);

  const cleanupMedia = useCallback(() => {
    try {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
    } catch { /* ignore */ }
    recorderRef.current = null;
    acquiredRef.current?.cleanup();
    acquiredRef.current = null;
  }, []);

  useEffect(() => {
    if (phase !== 'recording') {
      lastTickRef.current = null;
      return undefined;
    }
    lastTickRef.current = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const delta = lastTickRef.current !== null ? now - lastTickRef.current : 0;
      lastTickRef.current = now;
      elapsedRef.current += Math.max(0, delta);
      setElapsedMs(elapsedRef.current);
    }, 250);
    return () => window.clearInterval(timer);
  }, [phase]);

  const lifecycleTokenRef = useRef(0);

  // Cleanup if note changes or component unmounts while idle/recording
  useEffect(() => {
    const token = ++lifecycleTokenRef.current;
    return () => {
      if (lifecycleTokenRef.current === token) {
        lifecycleTokenRef.current += 1;
      }
      void liveClientRef.current?.stop();
      liveClientRef.current = null;
      cleanupMedia();
      recordingRef.current = null;
      elapsedRef.current = 0;
      liveSegmentsRef.current = [];
      chunksRef.current = [];
      setActiveRecording(null);
      setElapsedMs(0);
      setLiveSegments([]);
      setInterimText('');
      setPhase('idle');
    };
  }, [cleanupMedia, noteId]);

  const start = useCallback(async (mode: NoteAudioCaptureMode = audioMode) => {
    if (phase !== 'idle') return;
    const token = lifecycleTokenRef.current;
    setError(null);
    setPhase('starting');
    setAudioMode(mode);
    elapsedRef.current = 0;
    setElapsedMs(0);
    liveSegmentsRef.current = [];
    setLiveSegments([]);
    setInterimText('');
    chunksRef.current = [];

    try {
      // Acquire audio on first tick of user gesture so browser permissions succeed
      const acquired = await acquireNoteAudioStream(mode);
      if (lifecycleTokenRef.current !== token) {
        acquired.cleanup();
        return;
      }
      acquiredRef.current = acquired;

      const created = await startNoteRecording(noteId, {
        source: isElectron() ? 'electron' : 'web',
        ...(language ? { language } : {}),
        recordedAt: Date.now(),
      });
      if (lifecycleTokenRef.current !== token) {
        cleanupMedia();
        return;
      }
      recordingRef.current = created;
      setActiveRecording(created);

      const mimeType = pickRecorderMimeType();
      const recorder = mimeType
        ? new MediaRecorder(acquired.stream, { mimeType })
        : new MediaRecorder(acquired.stream);
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };
      recorder.start(1_000);
      recorderRef.current = recorder;

      const liveClient = new NoteRecordingLiveStreamClient({
        noteId,
        recordingId: created.id,
        stream: acquired.stream,
        micStream: acquired.micStream,
        systemStream: acquired.systemStream,
        language,
        onInterim: (evt) => {
          if (lifecycleTokenRef.current !== token) return;
          setInterimText(evt.text);
        },
        onSegment: (seg) => {
          if (lifecycleTokenRef.current !== token) return;
          setInterimText('');
          const next = [...liveSegmentsRef.current.filter((s) => s.sequence !== seg.sequence), seg]
            .sort((a, b) => a.sequence - b.sequence);
          liveSegmentsRef.current = next;
          setLiveSegments(next);
        },
        onStreamingAvailable: (available) => {
          if (lifecycleTokenRef.current !== token) return;
          setStreamingAvailable(available);
        },
      });
      liveClientRef.current = liveClient;
      setPhase('recording');
      void liveClient.start();
    } catch (err) {
      cleanupMedia();
      if (lifecycleTokenRef.current !== token) return;
      recordingRef.current = null;
      setActiveRecording(null);
      setPhase('idle');
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [audioMode, cleanupMedia, language, noteId, phase]);

  const pause = useCallback(() => {
    if (phase !== 'recording') return;
    try {
      if (recorderRef.current?.state === 'recording') recorderRef.current.pause();
    } catch { /* ignore */ }
    liveClientRef.current?.pause();
    setPhase('paused');
  }, [phase]);

  const resume = useCallback(() => {
    if (phase !== 'paused') return;
    try {
      if (recorderRef.current?.state === 'paused') recorderRef.current.resume();
    } catch { /* ignore */ }
    liveClientRef.current?.resume(elapsedRef.current);
    setPhase('recording');
  }, [phase]);

  const finish = useCallback(async () => {
    const rec = recordingRef.current;
    if (!rec || (phase !== 'recording' && phase !== 'paused')) return null;
    setPhase('finishing');
    setError(null);

    try {
      // Stop MediaRecorder cleanly and collect final audio blob
      const recorder = recorderRef.current;
      let mimeType = recorder?.mimeType || 'audio/webm';
      if (recorder && recorder.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, 2_000);
          recorder.addEventListener('stop', () => {
            window.clearTimeout(timer);
            resolve();
          }, { once: true });
          try { recorder.stop(); } catch { resolve(); }
        });
      }
      recorderRef.current = null;

      // Commit live stream so trailing words finalize cleanly
      if (liveClientRef.current) {
        await liveClientRef.current.stop();
        liveClientRef.current = null;
      }

      acquiredRef.current?.cleanup();
      acquiredRef.current = null;

      const audioBlob = chunksRef.current.length > 0
        ? new Blob(chunksRef.current, { type: mimeType })
        : null;
      chunksRef.current = [];
      if (audioBlob?.type) mimeType = audioBlob.type;

      const finalDurationMs = Math.max(1_000, elapsedRef.current);
      const finished = await finishNoteRecording(noteId, rec.id, {
        audioBlob,
        fileName: `note-recording-${rec.clipIndex}.${extensionForMime(mimeType)}`,
        durationMs: finalDurationMs,
        segments: liveSegmentsRef.current,
        ...(language ? { language } : {}),
      });

      recordingRef.current = null;
      setActiveRecording(null);
      setInterimText('');
      setPhase('idle');
      onFinished?.(finished);
      return finished;
    } catch (err) {
      cleanupMedia();
      recordingRef.current = null;
      setActiveRecording(null);
      setPhase('idle');
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [cleanupMedia, language, noteId, onFinished, phase]);

  return {
    activeRecording,
    phase,
    isActive: phase !== 'idle',
    audioMode,
    setAudioMode,
    elapsedMs,
    liveSegments,
    interimText,
    streamingAvailable,
    error,
    clearError: () => setError(null),
    start,
    pause,
    resume,
    finish,
  };
}
