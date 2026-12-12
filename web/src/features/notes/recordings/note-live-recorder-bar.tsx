import { Loader2, Mic, MonitorSpeaker, Pause, Play, Square } from 'lucide-react';
import type { NoteRecording, NoteRecordingSegment } from '@xopcai/gateway-contract';

import { isElectron } from '@/lib/electron-env';
import type { NoteAudioCaptureMode } from './audio-capture-mixer';
import { formatClipClock } from './note-recordings-bar';

export function NoteLiveRecorderBar({
  recording,
  phase,
  elapsedMs,
  audioMode,
  liveSegments,
  interimText,
  streamingAvailable,
  zh,
  onPause,
  onResume,
  onFinish,
  onOpenTranscript,
}: {
  recording: NoteRecording | null;
  phase: 'starting' | 'recording' | 'paused' | 'finishing';
  elapsedMs: number;
  audioMode: NoteAudioCaptureMode;
  liveSegments: NoteRecordingSegment[];
  interimText: string;
  streamingAvailable: boolean;
  zh: boolean;
  onPause: () => void;
  onResume: () => void;
  onFinish: () => void;
  onOpenTranscript: () => void;
}) {
  const isPaused = phase === 'paused';
  const isFinishing = phase === 'finishing';
  const isStarting = phase === 'starting';

  const latestConfirmed = liveSegments.slice(-2).map((s) => s.text).join(' ');
  const previewText = [latestConfirmed, interimText.trim()].filter(Boolean).join(' ').trim();
  const clipLabel = recording
    ? (zh ? `录音 ${recording.clipIndex}` : `Clip ${recording.clipIndex}`)
    : (zh ? '实时录音' : 'Recording');

  return (
    <div className="shrink-0 border-t border-edge-subtle bg-surface-grouped/90 px-4 py-3 sm:px-8">
      <div className="mx-auto max-w-3xl space-y-2">
        {/* 2-line calm rolling live caption strip */}
        <div className="flex items-start justify-between gap-3 rounded-xl border border-edge-subtle bg-surface-panel px-3.5 py-2 text-xs">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-2 text-fg-subtle">
              <span>{clipLabel} · {zh ? '实时原话' : 'Live transcript'}</span>
            </div>
            <p className="line-clamp-2 leading-5 text-fg">
              {previewText || (
                <span className="text-fg-muted">
                  {streamingAvailable
                    ? (zh ? '正在倾听，说话后文字会实时出现在这里…' : 'Listening… live transcript will appear here…')
                    : (zh ? '正在录制音频，结束后自动生成原话…' : 'Recording audio; transcript will be generated on finish…')}
                </span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenTranscript}
            className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            {zh ? '展开原话' : 'Expand'}
          </button>
        </div>

        {/* Minimal controls */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 text-xs">
            <span
              className={`size-2 rounded-full ${isPaused ? 'bg-warning-solid' : 'animate-pulse bg-danger-solid'}`}
              aria-hidden
            />
            <span className="font-mono font-semibold tabular-nums text-fg">
              {formatClipClock(elapsedMs)}
            </span>
            <span className="inline-flex items-center gap-1 rounded-md border border-edge-subtle bg-surface-panel px-2 py-0.5 text-fg-muted">
              {audioMode === 'system_mix' ? (
                <>
                  <MonitorSpeaker className="size-3" aria-hidden />
                  <span>{isElectron() ? (zh ? '电脑声+麦' : 'Sys+Mic') : (zh ? '标签页+麦' : 'Tab+Mic')}</span>
                </>
              ) : (
                <>
                  <Mic className="size-3" aria-hidden />
                  <span>{zh ? '麦克风' : 'Mic'}</span>
                </>
              )}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isStarting || isFinishing}
              onClick={isPaused ? onResume : onPause}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
            >
              {isPaused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
              <span>{isPaused ? (zh ? '继续' : 'Resume') : (zh ? '暂停' : 'Pause')}</span>
            </button>
            <button
              type="button"
              disabled={isStarting || isFinishing}
              onClick={onFinish}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-xs font-medium text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-50"
            >
              {isFinishing ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <Square className="size-3" aria-hidden />
              )}
              <span>{isFinishing ? (zh ? '保存中…' : 'Saving…') : (zh ? '结束录音' : 'Finish')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
