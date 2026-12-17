import { Play, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { NoteRecording, NoteRecordingSegment } from '@xopcai/gateway-contract';

import { cn } from '@/lib/cn';
import type { LiveInterimEvent } from './live-stream-client';
import { formatClipClock, formatClipRecordedTime } from './note-recordings-bar';

const failureMessages = {
  configuration: ['请检查语音识别设置和授权。', 'Check speech recognition settings and credentials.'],
  decoder: ['无法解码录音，请检查文件格式和 FFmpeg。', 'Check the audio format and FFmpeg installation.'],
  limit: ['音频超出转写服务限制。', 'Audio exceeds the transcription limit.'],
  timeout: ['转写超时，请稍后重试。', 'Transcription timed out. Try again later.'],
  provider: ['语音识别服务暂不可用，请稍后重试。', 'Speech recognition is unavailable. Try again later.'],
  no_speech: ['未识别到语音，请检查录音。', 'No speech detected. Check the recording.'],
  missing_audio: ['找不到录音文件。', 'Audio file not found.'],
} satisfies Record<NonNullable<NoteRecording['transcriptionError']>, [string, string]>;

function TranscriptStatus({ clip, zh, onRetry }: {
  clip: NoteRecording;
  zh: boolean;
  onRetry?: (recordingId: string) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  if (clip.transcriptionStatus === 'transcribing' || pending) {
    return <p role="status" className="px-2 py-1 text-fg-muted">{zh ? '录音已保存，正在转写…' : 'Audio saved. Transcribing…'}</p>;
  }
  const failed = clip.transcriptionStatus === 'failed' || clip.status === 'failed';
  if (!failed && (clip.segments.length || clip.transcriptText.trim())) return null;
  const retry = async () => {
    setPending(true);
    setError(false);
    try {
      await onRetry?.(clip.id);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  };
  const reason = clip.transcriptionError && failureMessages[clip.transcriptionError]?.[zh ? 0 : 1];
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 py-1 text-fg-muted">
      <span role="status">
        {error ? (zh ? '无法提交重试请求，请检查连接。' : 'Could not retry. Check your connection.')
          : failed
            ? (zh ? '转写未完成。' : 'Transcription incomplete. ') + (reason ?? '')
            : (zh ? '该段录音暂无转写文字。' : 'No transcript text for this clip.')}
      </span>
      {onRetry && clip.audioAttachmentId && clip.transcriptionError !== 'missing_audio' ? (
        <button type="button" onClick={() => void retry()} className="rounded-md border border-edge px-2 py-1 text-fg hover:bg-surface-hover">
          {zh ? '重试转写' : 'Retry transcription'}
        </button>
      ) : null}
    </div>
  );
}

export function NoteTranscriptDrawer({
  recordings,
  liveRecording,
  liveSegments,
  interimText,
  interimItems,
  activePlayback,
  zh,
  onJumpToSegment,
  onRetry,
  onClose,
}: {
  recordings: NoteRecording[];
  liveRecording?: NoteRecording | null;
  liveSegments?: NoteRecordingSegment[];
  interimText?: string;
  interimItems?: LiveInterimEvent[];
  activePlayback?: { recordingId: string; positionMs: number; playing: boolean } | null;
  zh: boolean;
  onRetry?: (recordingId: string) => Promise<void>;
  onJumpToSegment: (recordingId: string, startedAtMs: number) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();

  const mergedClips = useMemo(() => {
    const map = new Map<string, NoteRecording>();
    for (const rec of recordings) {
      map.set(rec.id, rec);
    }
    if (liveRecording) {
      const existing = map.get(liveRecording.id);
      map.set(liveRecording.id, {
        ...(existing ?? liveRecording),
        segments: liveSegments && liveSegments.length > 0 ? liveSegments : (existing?.segments ?? []),
      });
    }
    return [...map.values()].sort((a, b) => a.clipIndex - b.clipIndex);
  }, [liveRecording, liveSegments, recordings]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-4 py-2.5">
        <h2 className="text-sm font-medium text-fg">
          {zh ? `原话 (${mergedClips.length} 段)` : `Transcript (${mergedClips.length})`}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label={zh ? '关闭原话抽屉' : 'Close transcript'}
          className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          <X className="size-4" aria-hidden />
        </button>
      </header>

      <div className="shrink-0 border-b border-edge-subtle px-3 py-2">
        <label className="flex items-center gap-2 rounded-lg border border-edge-subtle bg-surface-grouped px-2.5 py-1.5 text-xs">
          <Search className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={zh ? '搜索全部录音原话…' : 'Search all transcripts…'}
            className="min-w-0 flex-1 bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={zh ? '清空搜索' : 'Clear search'}
              className="text-fg-subtle hover:text-fg"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </label>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3 text-xs">
        {mergedClips.length === 0 ? (
          <p className="py-10 text-center text-fg-muted">
            {zh ? '暂无录音原话。点击顶部麦克风即可开始实时记录。' : 'No recordings yet. Tap the mic to start.'}
          </p>
        ) : null}

        {mergedClips.map((clip) => {
          const isLive = liveRecording?.id === clip.id;
          const matchingSegments = clip.segments.filter(
            (seg) =>
              !needle
              || seg.text.toLowerCase().includes(needle)
              || (seg.speakerLabel?.toLowerCase().includes(needle) ?? false),
          );
          const fallbackTextMatches =
            clip.segments.length === 0
            && clip.transcriptText.trim()
            && (!needle || clip.transcriptText.toLowerCase().includes(needle));

          const liveInterims = isLive
            ? (interimItems && interimItems.length > 0
                ? interimItems.filter(
                    (item) =>
                      !needle
                      || item.text.toLowerCase().includes(needle)
                      || (item.speakerLabel?.toLowerCase().includes(needle) ?? false),
                  )
                : interimText?.trim() && (!needle || interimText.toLowerCase().includes(needle))
                  ? [{ utteranceId: 'single', track: 'mix' as const, startedAtMs: 0, text: interimText.trim() }]
                  : [])
            : [];

          if (needle && matchingSegments.length === 0 && !fallbackTextMatches && liveInterims.length === 0) {
            return null;
          }

          return (
            <section key={clip.id} className="space-y-1.5">
              <div className="flex items-center justify-between px-1 text-fg-subtle">
                <span className="font-medium">
                  {zh ? `录音 ${clip.clipIndex}` : `Clip ${clip.clipIndex}`}
                  {' · '}
                  {formatClipRecordedTime(clip.recordedAt, zh)}
                  {isLive ? (zh ? ' · 录音中' : ' · Live') : ''}
                </span>
                <span className="font-mono tabular-nums">{formatClipClock(clip.durationMs)}</span>
              </div>

              {!isLive && clip.status !== 'recording' ? (
                <TranscriptStatus clip={clip} zh={zh} onRetry={onRetry} />
              ) : null}
              {matchingSegments.length > 0 ? (
                <div className="space-y-1">
                  {matchingSegments.map((seg) => {
                    const isPlayingHere =
                      activePlayback?.recordingId === clip.id
                      && activePlayback.positionMs >= seg.startedAtMs
                      && activePlayback.positionMs <= Math.max(seg.endedAtMs, seg.startedAtMs + 2_000);
                    return (
                      <button
                        key={`${clip.id}:${seg.sequence}`}
                        type="button"
                        disabled={isLive || !clip.audioAttachmentId}
                        onClick={() => onJumpToSegment(clip.id, seg.startedAtMs)}
                        className={cn(
                          'w-full rounded-lg border p-2.5 text-left transition-colors disabled:cursor-default',
                          isPlayingHere
                            ? 'border-accent/50 bg-accent-soft/40'
                            : 'border-transparent hover:border-edge-subtle hover:bg-surface-hover/70',
                        )}
                      >
                        <div className="mb-1 flex items-center justify-between gap-2 text-fg-subtle">
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums text-accent-fg">
                            {!isLive && clip.audioAttachmentId ? <Play className="size-3" aria-hidden /> : null}
                            <span>{formatClipClock(seg.startedAtMs)}</span>
                          </span>
                          {seg.speakerLabel ? <span>{seg.speakerLabel}</span> : null}
                        </div>
                        <p className="whitespace-pre-wrap leading-5 text-fg">{seg.text}</p>
                      </button>
                    );
                  })}
                </div>
              ) : fallbackTextMatches ? (
                <div className="rounded-lg border border-edge-subtle bg-surface-panel p-2.5 leading-5 text-fg whitespace-pre-wrap">
                  {clip.transcriptText}
                </div>
              ) : null}

              {liveInterims.length > 0 ? (
                <div className="space-y-1">
                  {liveInterims.map((item) => (
                    <div
                      key={item.track}
                      className="rounded-lg border border-dashed border-edge bg-surface-panel/70 p-2.5 leading-5 text-fg-muted"
                    >
                      {item.speakerLabel ? (
                        <div className="mb-0.5 text-[11px] font-medium text-accent-fg">{item.speakerLabel}</div>
                      ) : null}
                      <p className="whitespace-pre-wrap">{item.text}</p>
                    </div>
                  ))}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}
