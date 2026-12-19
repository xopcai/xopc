import {
  Loader2,
  Mic,
  MonitorSpeaker,
  Pause,
  PictureInPicture2,
  Play,
  Settings,
  Square,
  X,
} from 'lucide-react';
import type { NoteRecording, NoteRecordingSegment } from '@xopcai/gateway-contract';

import { isElectron } from '@/lib/electron-env';
import { isSystemAudioMixSupported, type NoteAudioCaptureMode } from './audio-capture-mixer';
import type { LiveInterimEvent } from './live-stream-client';
import { formatClipClock } from './note-recordings-bar';
import type { NoteRecorderErrorCode } from './note-recorder-store';

export function NoteLiveRecorderBar({
  recording,
  phase,
  elapsedMs,
  audioMode,
  switchingAudioMode = false,
  liveSegments,
  interimText,
  interimItems,
  streamingAvailable,
  audioSourceHint,
  audioSourceHintCode,
  zh,
  onSwitchAudioMode,
  onClearAudioSourceHint,
  onPopOutFloating,
  onPause,
  onResume,
  onFinish,
  onOpenTranscript,
}: {
  recording: NoteRecording | null;
  phase: 'starting' | 'recording' | 'paused' | 'finishing';
  elapsedMs: number;
  audioMode: NoteAudioCaptureMode;
  switchingAudioMode?: boolean;
  liveSegments: NoteRecordingSegment[];
  interimText: string;
  interimItems?: LiveInterimEvent[];
  streamingAvailable: boolean;
  audioSourceHint?: string | null;
  audioSourceHintCode?: NoteRecorderErrorCode;
  zh: boolean;
  onSwitchAudioMode?: (mode: NoteAudioCaptureMode) => void;
  onClearAudioSourceHint?: () => void;
  onPopOutFloating?: () => void;
  onPause: () => void;
  onResume: () => void;
  onFinish: () => void;
  onOpenTranscript: () => void;
}) {
  const isPaused = phase === 'paused';
  const isFinishing = phase === 'finishing';
  const isStarting = phase === 'starting';
  const systemMixSupported = isSystemAudioMixSupported();
  const desktopApp = isElectron();
  const canSwitchSource = Boolean(
    systemMixSupported
    && onSwitchAudioMode
    && (phase === 'recording' || phase === 'paused'),
  );

  const latestConfirmed = liveSegments.slice(-2);
  const activeInterims = interimItems && interimItems.length > 0
    ? interimItems
    : interimText.trim()
      ? [{ utteranceId: 'single', track: 'mix' as const, startedAtMs: 0, text: interimText.trim() }]
      : [];
  const hasPreview = latestConfirmed.length > 0 || activeInterims.length > 0;
  const clipLabel = recording
    ? (zh ? `录音 ${recording.clipIndex}` : `Clip ${recording.clipIndex}`)
    : (zh ? '实时录音' : 'Recording');

  return (
    <div className="shrink-0 border-t border-edge-subtle bg-surface-grouped/90 px-4 py-3 sm:px-8">
      <div className="mx-auto max-w-3xl space-y-2">
        {audioSourceHint ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge-subtle bg-surface-panel px-3 py-1.5 text-xs text-fg-muted">
            <span className="min-w-0 flex-1 break-words">{audioSourceHint}</span>
            <div className="flex shrink-0 items-center gap-1.5">
              {audioSourceHintCode === 'screen_permission_required' && desktopApp ? (
                <button
                  type="button"
                  onClick={() => void window.electronAPI?.system?.openPrivacy?.('screen')}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-edge bg-surface-grouped px-2 text-[11px] font-medium text-fg transition-colors hover:bg-surface-hover"
                >
                  <Settings className="size-3 text-fg-muted" aria-hidden />
                  <span>{zh ? '打开系统设置' : 'Open System Settings'}</span>
                </button>
              ) : null}
              {onClearAudioSourceHint ? (
                <button
                  type="button"
                  onClick={onClearAudioSourceHint}
                  aria-label={zh ? '关闭提示' : 'Dismiss'}
                  className="rounded p-0.5 text-fg-subtle hover:bg-surface-hover hover:text-fg"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* 2-line calm rolling live caption strip */}
        <div className="flex items-start justify-between gap-3 rounded-xl border border-edge-subtle bg-surface-panel px-3.5 py-2 text-xs">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-2 text-fg-subtle">
              <span>{clipLabel} · {zh ? '实时原话' : 'Live transcript'}</span>
            </div>
            {streamingAvailable && hasPreview ? (
              <div className="line-clamp-2 space-y-0.5 leading-5 text-fg">
                {latestConfirmed.map((seg) => (
                  <span key={seg.sequence} className="mr-1.5">
                    {seg.speakerLabel ? (
                      <span className="mr-1 font-medium text-accent-fg">{seg.speakerLabel}:</span>
                    ) : null}
                    <span>{seg.text}</span>
                  </span>
                ))}
                {activeInterims.map((item) => (
                  <span key={item.track} className="mr-1.5 text-fg-muted">
                    {item.speakerLabel ? (
                      <span className="mr-1 font-medium text-accent-fg">{item.speakerLabel}:</span>
                    ) : null}
                    <span>{item.text}</span>
                  </span>
                ))}
              </div>
            ) : (
              <p className="line-clamp-2 leading-5 text-fg-muted">
                {isStarting
                  ? (zh ? '正在准备录音音源…' : 'Preparing audio input…')
                  : isFinishing
                    ? (zh ? '正在保存并整理录音…' : 'Saving recording…')
                    : isPaused
                      ? (zh ? '录音已暂停，点击「继续」恢复录制。' : 'Recording paused. Click Resume to continue.')
                      : streamingAvailable
                        ? (zh ? '正在倾听，说话后文字会实时出现在这里…' : 'Listening… live transcript will appear here…')
                        : (zh ? '实时转写暂不可用，录音会继续安全保存，结束后自动整理文字。' : 'Live transcription is temporarily unavailable. Recording continues safely and will transcribe after saving.')}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {onPopOutFloating ? (
              <button
                type="button"
                onClick={onPopOutFloating}
                title={zh ? '悬浮小窗' : 'Pop out floating card'}
                aria-label={zh ? '悬浮小窗' : 'Pop out floating card'}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              >
                <PictureInPicture2 className="size-3.5" aria-hidden />
                <span className="hidden sm:inline">{zh ? '小窗' : 'Float'}</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={onOpenTranscript}
              className="rounded-md px-2 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            >
              {zh ? '展开原话' : 'Expand'}
            </button>
          </div>
        </div>

        {/* Controls & live audio source switch */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <span
              className={`size-2 rounded-full ${isPaused ? 'bg-warning-solid' : 'animate-pulse bg-danger-solid'}`}
              aria-hidden
            />
            <span className="font-mono font-semibold tabular-nums text-fg">
              {formatClipClock(elapsedMs)}
            </span>

            {canSwitchSource ? (
              <div
                role="radiogroup"
                aria-label={zh ? '录音音源' : 'Audio source'}
                className="inline-flex items-center gap-0.5 rounded-lg border border-edge-subtle bg-surface-inset p-0.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={audioMode === 'microphone'}
                  disabled={switchingAudioMode || isFinishing}
                  onClick={() => onSwitchAudioMode?.('microphone')}
                  className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 ${
                    audioMode === 'microphone'
                      ? 'bg-surface-panel font-medium text-fg shadow-2xs'
                      : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  <Mic className="size-3 shrink-0" aria-hidden />
                  <span>{zh ? '仅麦克风' : 'Mic only'}</span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={audioMode === 'system_mix'}
                  disabled={switchingAudioMode || isFinishing}
                  title={
                    !desktopApp
                      ? (zh ? '在浏览器中选择会议标签页并勾选分享音频' : 'Share a browser tab with audio')
                      : undefined
                  }
                  onClick={() => onSwitchAudioMode?.('system_mix')}
                  className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 ${
                    audioMode === 'system_mix'
                      ? 'bg-surface-panel font-medium text-accent-fg shadow-2xs'
                      : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  {switchingAudioMode && audioMode !== 'system_mix' ? (
                    <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
                  ) : (
                    <MonitorSpeaker className="size-3 shrink-0" aria-hidden />
                  )}
                  <span>
                    {desktopApp
                      ? (zh ? '电脑声 + 麦克风' : 'System + Mic')
                      : (zh ? '标签页音频 + 麦' : 'Tab + Mic')}
                  </span>
                </button>
              </div>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-md border border-edge-subtle bg-surface-panel px-2 py-0.5 text-fg-muted">
                {audioMode === 'system_mix' ? (
                  <>
                    <MonitorSpeaker className="size-3" aria-hidden />
                    <span>{desktopApp ? (zh ? '电脑声+麦' : 'Sys+Mic') : (zh ? '标签页+麦' : 'Tab+Mic')}</span>
                  </>
                ) : (
                  <>
                    <Mic className="size-3" aria-hidden />
                    <span>{zh ? '麦克风' : 'Mic'}</span>
                  </>
                )}
              </span>
            )}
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
