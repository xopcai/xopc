import { ChevronRight, Pause, Play, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NoteRecording } from '@xopcai/gateway-contract';

import { apiFetch } from '@/lib/fetch';
import { cn } from '@/lib/cn';
import { noteRecordingAudioUrl } from './note-recordings-api';

const SPEEDS = [1, 1.25, 1.5, 2] as const;

export function formatClipClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1_000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatClipRecordedTime(ts: number, zh: boolean): string {
  return new Date(ts).toLocaleTimeString(zh ? 'zh-CN' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export interface PlaybackSeekRequest {
  id: number;
  recordingId?: string;
  clipIndex?: number;
  atMs: number;
}

export function NoteRecordingsBar({
  noteId,
  recordings,
  zh,
  playbackRequest,
  onOpenTranscript,
  onDeleteRecording,
  onPlaybackChange,
}: {
  noteId: string;
  recordings: NoteRecording[];
  zh: boolean;
  playbackRequest?: PlaybackSeekRequest | null;
  onOpenTranscript: () => void;
  onDeleteRecording?: (recordingId: string) => void;
  onPlaybackChange?: (info: { recordingId: string; positionMs: number; playing: boolean }) => void;
}) {
  const readyRecordings = useMemo(
    () => recordings.filter((r) => r.status !== 'recording'),
    [recordings],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loadingAudio, setLoadingAudio] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pendingSeekRef = useRef<{ ms: number; autoPlay: boolean } | null>(null);
  const loadedKeyRef = useRef<string | null>(null);
  const lastHandledRequestIdRef = useRef<number | null>(null);
  const audioFetchAbortRef = useRef<AbortController | null>(null);
  const audioFetchSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const speedIdxRef = useRef(speedIdx);
  const blobUrlRef = useRef(blobUrl);
  speedIdxRef.current = speedIdx;
  blobUrlRef.current = blobUrl;

  const activeClip = useMemo(() => {
    if (!readyRecordings.length) return null;
    return readyRecordings.find((r) => r.id === selectedId) ?? readyRecordings[readyRecordings.length - 1];
  }, [readyRecordings, selectedId]);
  const activeClipRef = useRef(activeClip);
  activeClipRef.current = activeClip;

  const activeId = activeClip?.id ?? null;
  const activeHasAudio = Boolean(activeClip?.audioAttachmentId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      audioFetchSeqRef.current += 1;
      audioFetchAbortRef.current?.abort();
      audioFetchAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (activeClip) {
      setDurationMs(activeClip.durationMs);
    }
  }, [activeClip]);

  // Revoke previous object URL when switching clip or unmounting
  useEffect(() => {
    return () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [blobUrl]);

  const ensureAudioLoaded = useCallback(
    async (recordingId: string): Promise<string | null> => {
      const key = `${noteId}:${recordingId}`;
      if (loadedKeyRef.current === key && blobUrlRef.current) return blobUrlRef.current;
      audioFetchAbortRef.current?.abort();
      const controller = new AbortController();
      audioFetchAbortRef.current = controller;
      const seq = ++audioFetchSeqRef.current;
      setLoadingAudio(true);
      try {
        const res = await apiFetch(noteRecordingAudioUrl(noteId, recordingId), { signal: controller.signal });
        if (!res.ok || !mountedRef.current || audioFetchSeqRef.current !== seq) {
          if (audioFetchSeqRef.current === seq) pendingSeekRef.current = null;
          return null;
        }
        const blob = await res.blob();
        if (!mountedRef.current || audioFetchSeqRef.current !== seq) {
          return null;
        }
        const url = URL.createObjectURL(blob);
        loadedKeyRef.current = key;
        setBlobUrl(url);
        return url;
      } catch {
        if (audioFetchSeqRef.current === seq) {
          pendingSeekRef.current = null;
        }
        return null;
      } finally {
        if (mountedRef.current && audioFetchSeqRef.current === seq) {
          setLoadingAudio(false);
        }
      }
    },
    [noteId],
  );

  // Reset playback state when switching clips manually
  useEffect(() => {
    if (!activeId) return;
    if (loadedKeyRef.current !== `${noteId}:${activeId}`) {
      audioFetchSeqRef.current += 1;
      audioFetchAbortRef.current?.abort();
      audioFetchAbortRef.current = null;
      setLoadingAudio(false);
      audioRef.current?.pause();
      setPlaying(false);
      setPositionMs(0);
      setBlobUrl(null);
      loadedKeyRef.current = null;
    }
  }, [activeId, noteId]);

  // Handle imperative jump-to-clip-and-timestamp requests from AI chat or transcript drawer
  useEffect(() => {
    if (!playbackRequest || !readyRecordings.length) return;
    if (playbackRequest.id === lastHandledRequestIdRef.current) return;
    const target = playbackRequest.recordingId
      ? readyRecordings.find((r) => r.id === playbackRequest.recordingId)
      : playbackRequest.clipIndex !== undefined
        ? readyRecordings.find((r) => r.clipIndex === playbackRequest.clipIndex)
        : activeClipRef.current;
    if (!target) return;
    lastHandledRequestIdRef.current = playbackRequest.id;

    setSelectedId(target.id);
    if (!target.audioAttachmentId) return;

    const alreadyLoaded = loadedKeyRef.current === `${noteId}:${target.id}` && audioRef.current && blobUrlRef.current;
    if (alreadyLoaded && audioRef.current) {
      audioRef.current.currentTime = playbackRequest.atMs / 1000;
      audioRef.current.playbackRate = SPEEDS[speedIdxRef.current];
      void audioRef.current.play().catch(() => undefined);
    } else {
      pendingSeekRef.current = { ms: playbackRequest.atMs, autoPlay: true };
      void ensureAudioLoaded(target.id);
    }
  }, [ensureAudioLoaded, noteId, playbackRequest, readyRecordings]);

  const togglePlay = async () => {
    if (!activeClip || !activeHasAudio) return;
    const el = audioRef.current;
    if (!el) return;
    if (!blobUrl || loadedKeyRef.current !== `${noteId}:${activeClip.id}`) {
      pendingSeekRef.current = { ms: positionMs, autoPlay: true };
      await ensureAudioLoaded(activeClip.id);
      return;
    }
    if (el.paused) {
      el.playbackRate = SPEEDS[speedIdx];
      await el.play().catch(() => undefined);
    } else {
      el.pause();
    }
  };

  const handleScrub = (event: React.MouseEvent<HTMLDivElement>) => {
    const total = durationMs || activeClip?.durationMs || 0;
    if (!total || !activeClip) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const nextMs = Math.round(ratio * total);
    setPositionMs(nextMs);
    if (audioRef.current && blobUrl) {
      audioRef.current.currentTime = nextMs / 1000;
    }
  };

  const cycleSpeed = () => {
    const next = (speedIdx + 1) % SPEEDS.length;
    setSpeedIdx(next);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEEDS[next];
    }
  };

  if (!activeClip) return null;

  const effectiveDuration = Math.max(durationMs, activeClip.durationMs, 1);
  const progressPct = Math.min(100, Math.round((positionMs / effectiveDuration) * 100));

  return (
    <div className="rounded-xl border border-edge-subtle bg-surface-grouped/80 p-2.5 text-xs">
      <audio
        ref={audioRef}
        src={blobUrl ?? undefined}
        preload="metadata"
        onLoadedMetadata={(event) => {
          const el = event.currentTarget;
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDurationMs(Math.round(el.duration * 1000));
          }
          el.playbackRate = SPEEDS[speedIdx];
          if (pendingSeekRef.current) {
            const { ms, autoPlay } = pendingSeekRef.current;
            pendingSeekRef.current = null;
            el.currentTime = Math.min(el.duration || ms / 1000, ms / 1000);
            setPositionMs(ms);
            if (autoPlay) void el.play().catch(() => undefined);
          }
        }}
        onPlay={() => {
          setPlaying(true);
          onPlaybackChange?.({ recordingId: activeClip.id, positionMs, playing: true });
        }}
        onPause={() => {
          setPlaying(false);
          onPlaybackChange?.({ recordingId: activeClip.id, positionMs, playing: false });
        }}
        onEnded={() => {
          setPlaying(false);
          setPositionMs(0);
          onPlaybackChange?.({ recordingId: activeClip.id, positionMs: 0, playing: false });
        }}
        onTimeUpdate={(event) => {
          const ms = Math.round(event.currentTarget.currentTime * 1000);
          setPositionMs(ms);
          onPlaybackChange?.({ recordingId: activeClip.id, positionMs: ms, playing: !event.currentTarget.paused });
        }}
      />

      {/* Multi-clip switcher row when >= 2 clips (or single header row with transcript link) */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {readyRecordings.map((clip) => {
            const isSelected = clip.id === activeClip.id;
            return (
              <div key={clip.id} className="group inline-flex items-center">
                <button
                  type="button"
                  onClick={() => setSelectedId(clip.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs transition-colors',
                    isSelected
                      ? 'border-edge bg-surface-panel font-medium text-fg'
                      : 'border-transparent text-fg-muted hover:bg-surface-hover hover:text-fg',
                  )}
                >
                  <span>
                    {zh ? `录音 ${clip.clipIndex}` : `Clip ${clip.clipIndex}`}
                    {' · '}
                    {formatClipRecordedTime(clip.recordedAt, zh)}
                  </span>
                  <span className="font-mono tabular-nums text-fg-subtle">
                    ({formatClipClock(clip.durationMs)})
                  </span>
                </button>
                {isSelected && onDeleteRecording ? (
                  <button
                    type="button"
                    onClick={() => onDeleteRecording(clip.id)}
                    title={zh ? '删除此段录音' : 'Delete this clip'}
                    aria-label={zh ? `删除录音 ${clip.clipIndex}` : `Delete clip ${clip.clipIndex}`}
                    className="ml-0.5 inline-flex size-6 items-center justify-center rounded-md text-fg-subtle opacity-100 transition-opacity hover:bg-danger-soft hover:text-danger sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <Trash2 className="size-3" aria-hidden />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onOpenTranscript}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {activeClip?.transcriptionStatus === 'transcribing' ? (
            <span role="status">{zh ? '正在转写…' : 'Transcribing…'}</span>
          ) : activeClip?.transcriptionStatus === 'failed' || activeClip?.status === 'failed' ? (
            <span className="text-danger">{zh ? '转写未完成' : 'Transcript incomplete'}</span>
          ) : null}
          <span>
            {readyRecordings.length > 1
              ? (zh ? `查看全部原话 (${readyRecordings.length} 段)` : `Transcript (${readyRecordings.length} clips)`)
              : (zh ? '查看原话' : 'Transcript')}
          </span>
          <ChevronRight className="size-3.5" aria-hidden />
        </button>
      </div>

      {/* Minimal single-row player */}
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          disabled={!activeHasAudio || loadingAudio}
          onClick={() => void togglePlay()}
          aria-label={playing ? (zh ? '暂停' : 'Pause') : (zh ? '播放' : 'Play')}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-fg text-surface-panel transition-opacity hover:opacity-85 disabled:opacity-40"
        >
          {playing ? (
            <Pause className="size-3.5" aria-hidden />
          ) : (
            <Play className="size-3.5 translate-x-[0.5px]" aria-hidden />
          )}
        </button>
        <span className="shrink-0 font-mono text-xs tabular-nums text-fg-muted">
          {formatClipClock(positionMs)} / {formatClipClock(durationMs || activeClip.durationMs)}
        </span>
        <div
          role="slider"
          tabIndex={0}
          aria-label={zh ? '音频播放进度' : 'Audio progress'}
          aria-valuemin={0}
          aria-valuemax={effectiveDuration}
          aria-valuenow={positionMs}
          onClick={handleScrub}
          className="h-1.5 min-w-14 flex-1 cursor-pointer overflow-hidden rounded-full bg-surface-active"
        >
          <div
            className="h-full rounded-full bg-fg transition-[width]"
            style={{ width: `${progressPct}%` }}
          />
        </div>
        <button
          type="button"
          onClick={cycleSpeed}
          className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {SPEEDS[speedIdx]}x
        </button>
      </div>
    </div>
  );
}
