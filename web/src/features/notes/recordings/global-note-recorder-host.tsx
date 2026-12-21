import {
  Download,
  FileText,
  GripVertical,
  Loader2,
  Maximize2,
  Mic,
  Minimize2,
  MonitorSpeaker,
  PanelBottom,
  Pause,
  Play,
  RotateCcw,
  Settings,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router-dom';

import { APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { useComposerSafeFloatingLayout } from '@/features/chat/composer/use-composer-safe-floating-layout';
import { isElectron } from '@/lib/electron-env';
import { useLocaleStore } from '@/stores/locale-store';
import { isSystemAudioMixSupported } from './audio-capture-mixer';
import { formatClipClock } from './note-recordings-bar';
import {
  formatInterimList,
  useNoteRecorderStore,
} from './note-recorder-store';

const STORAGE_KEY = 'xopc:note-recording-floating-position:v1';
const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, [role="button"]';

type Point = { x: number; y: number };

function savedPosition(): Point | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
    return value && Number.isFinite(value.x) && Number.isFinite(value.y) ? value : null;
  } catch {
    return null;
  }
}

function openScreenPrivacySettings(): void {
  void window.electronAPI?.system?.openPrivacy?.('screen');
}

export function GlobalNoteRecorderHost() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';

  const noteId = useNoteRecorderStore((s) => s.noteId);
  const noteTitle = useNoteRecorderStore((s) => s.noteTitle);
  const activeRecording = useNoteRecorderStore((s) => s.activeRecording);
  const phase = useNoteRecorderStore((s) => s.phase);
  const audioMode = useNoteRecorderStore((s) => s.audioMode);
  const switchingAudioMode = useNoteRecorderStore((s) => s.switchingAudioMode);
  const elapsedMs = useNoteRecorderStore((s) => s.elapsedMs);
  const liveSegments = useNoteRecorderStore((s) => s.liveSegments);
  const interimByTrack = useNoteRecorderStore((s) => s.interimByTrack);
  const streamingAvailable = useNoteRecorderStore((s) => s.streamingAvailable);
  const error = useNoteRecorderStore((s) => s.error);
  const errorCode = useNoteRecorderStore((s) => s.errorCode);
  const errorNoteId = useNoteRecorderStore((s) => s.errorNoteId);
  const audioSourceHint = useNoteRecorderStore((s) => s.audioSourceHint);
  const audioSourceHintCode = useNoteRecorderStore((s) => s.audioSourceHintCode);
  const dockMode = useNoteRecorderStore((s) => s.dockMode);
  const compact = useNoteRecorderStore((s) => s.compact);
  const hasPendingFinishRetry = useNoteRecorderStore((s) => s.hasPendingFinishRetry);
  const hasPendingAudioBackup = useNoteRecorderStore((s) => s.hasPendingAudioBackup);
  const retryingFinish = useNoteRecorderStore((s) => s.retryingFinish);

  const switchAudioMode = useNoteRecorderStore((s) => s.switchAudioMode);
  const pause = useNoteRecorderStore((s) => s.pause);
  const resume = useNoteRecorderStore((s) => s.resume);
  const finish = useNoteRecorderStore((s) => s.finish);
  const retryFinish = useNoteRecorderStore((s) => s.retryFinish);
  const downloadPendingAudio = useNoteRecorderStore((s) => s.downloadPendingAudio);
  const setDockMode = useNoteRecorderStore((s) => s.setDockMode);
  const setCompact = useNoteRecorderStore((s) => s.setCompact);
  const clearError = useNoteRecorderStore((s) => s.clearError);
  const clearAudioSourceHint = useNoteRecorderStore((s) => s.clearAudioSourceHint);

  const isActive = phase !== 'idle';

  // Warn before closing/reloading while recording is active or unsaved audio awaits retry.
  useEffect(() => {
    if (!isActive && !hasPendingFinishRetry) return undefined;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasPendingFinishRetry, isActive]);

  const routeNoteMatch = matchPath('/notes/:noteId', pathname);
  const routeNoteId = routeNoteMatch?.params.noteId
    ? decodeURIComponent(routeNoteMatch.params.noteId)
    : null;
  const isViewingRecordingNote = Boolean(noteId && routeNoteId && routeNoteId === noteId);

  // Show the floating card whenever:
  // 1) A recording is active and either we are NOT viewing its note OR the user popped it out to floating.
  // 2) A global/floating start errored while idle and the errored note is not currently open.
  const showFloatingActive = isActive && (!isViewingRecordingNote || dockMode === 'floating');
  const showFloatingIdleError =
    !isActive && Boolean(error) && (!routeNoteId || (errorNoteId !== null && errorNoteId !== routeNoteId));
  const visible = showFloatingActive || showFloatingIdleError;

  const rootRef = useRef<HTMLElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<Point | null>(savedPosition);
  const [moving, setMoving] = useState(false);
  const [positionMenuOpen, setPositionMenuOpen] = useState(false);

  const layout = useComposerSafeFloatingLayout(rootRef, visible, position);
  const dragRef = useRef<{
    id: number;
    start: Point;
    origin: Point;
    moved: boolean;
    fromHandle: boolean;
    captureTarget: HTMLElement;
  } | null>(null);
  const suppressHandleClickRef = useRef(false);

  const move = (point: Point) => {
    const next = layout.clamp(point);
    setPosition(next);
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* optional UI preference */
    }
  };

  const interimItems = useMemo(() => formatInterimList(interimByTrack), [interimByTrack]);
  const latestSegments = useMemo(() => liveSegments.slice(-2), [liveSegments]);

  if (!visible) return null;

  const isPaused = phase === 'paused';
  const isFinishing = phase === 'finishing';
  const isStarting = phase === 'starting';
  const systemMixSupported = isSystemAudioMixSupported();
  const desktopApp = isElectron();
  const clipLabel = activeRecording
    ? (zh ? `录音 ${activeRecording.clipIndex}` : `Clip ${activeRecording.clipIndex}`)
    : (zh ? '实时录音' : 'Recording');
  const displayTitle = noteTitle?.trim() || (zh ? '未命名语音笔记' : 'Untitled voice note');

  if (showFloatingIdleError) {
    return (
      <aside
        ref={rootRef}
        role="alert"
        aria-label={zh ? '录音提示' : 'Recording alert'}
        data-note-recording-window="error"
        className={`fixed z-[125] flex flex-col gap-2 rounded-2xl border border-danger/30 bg-surface-overlay/95 p-3 text-xs text-fg shadow-elevated backdrop-blur-md ${APP_CHROME_NO_DRAG_CLASS}`}
        style={{ ...layout.style, width: 'min(340px, calc(100vw - 24px))' }}
      >
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 flex-1 leading-5 text-danger">{error}</p>
          <button
            type="button"
            onClick={clearError}
            aria-label={zh ? '关闭提示' : 'Dismiss'}
            className="shrink-0 rounded-md p-1 text-fg-muted hover:bg-surface-hover hover:text-fg"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
        {hasPendingFinishRetry ? (
          <div className="flex flex-wrap justify-end gap-1.5">
            <button
              type="button"
              disabled={retryingFinish}
              onClick={() => void retryFinish()}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
            >
              {retryingFinish ? (
                <Loader2 className="size-3.5 animate-spin text-fg-muted" aria-hidden />
              ) : (
                <RotateCcw className="size-3.5 text-fg-muted" aria-hidden />
              )}
              <span>{zh ? '重试保存' : 'Retry save'}</span>
            </button>
            {hasPendingAudioBackup ? (
              <button
                type="button"
                onClick={() => downloadPendingAudio()}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover"
              >
                <Download className="size-3.5 text-fg-muted" aria-hidden />
                <span>{zh ? '下载备份' : 'Download backup'}</span>
              </button>
            ) : null}
          </div>
        ) : null}
        {errorCode === 'screen_permission_required' && desktopApp ? (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={openScreenPrivacySettings}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover"
            >
              <Settings className="size-3.5 text-fg-muted" aria-hidden />
              <span>{zh ? '打开系统设置' : 'Open System Settings'}</span>
            </button>
          </div>
        ) : null}
      </aside>
    );
  }

  return (
    <aside
      ref={rootRef}
      aria-label={zh ? '全局录音浮窗' : 'Global recording window'}
      data-note-recording-window={compact ? 'compact' : 'expanded'}
      className={`fixed z-[125] flex flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay/95 text-fg shadow-elevated backdrop-blur-md ${APP_CHROME_NO_DRAG_CLASS}`}
      style={{
        ...layout.style,
        width: compact ? 'min(312px, calc(100vw - 24px))' : 'min(364px, calc(100vw - 24px))',
        cursor: moving ? 'grabbing' : undefined,
      }}
    >
      {/* Draggable Header */}
      <header
        className={`flex shrink-0 touch-none select-none items-center gap-1.5 ${moving ? 'cursor-grabbing' : 'cursor-grab'} ${compact ? 'px-2.5 py-2' : 'border-b border-edge-subtle px-2.5 py-2'}`}
        onDragStart={(e) => e.preventDefault()}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          const target =
            event.target instanceof Element
              ? event.target
              : event.target instanceof Node
                ? event.target.parentElement
                : null;
          const fromHandle = Boolean(handleRef.current && target && handleRef.current.contains(target));
          if (!fromHandle && target?.closest(INTERACTIVE_SELECTOR)) return;
          const rect = rootRef.current?.getBoundingClientRect();
          if (!rect) return;
          if (fromHandle) suppressHandleClickRef.current = false;
          const captureTarget = fromHandle && handleRef.current ? handleRef.current : event.currentTarget;
          dragRef.current = {
            id: event.pointerId,
            start: { x: event.clientX, y: event.clientY },
            origin: { x: rect.left, y: rect.top },
            moved: false,
            fromHandle,
            captureTarget,
          };
          captureTarget.setPointerCapture?.(event.pointerId);
        }}
        onPointerMove={(event) => {
          const current = dragRef.current;
          if (!current || current.id !== event.pointerId) return;
          const dx = event.clientX - current.start.x;
          const dy = event.clientY - current.start.y;
          if (!current.moved && Math.hypot(dx, dy) < 4) return;
          current.moved = true;
          setPositionMenuOpen(false);
          setMoving(true);
          move({ x: current.origin.x + dx, y: current.origin.y + dy });
        }}
        onPointerUp={(event) => {
          const current = dragRef.current;
          if (!current || current.id !== event.pointerId) return;
          if (current.fromHandle) suppressHandleClickRef.current = current.moved;
          dragRef.current = null;
          setMoving(false);
          if (current.captureTarget.hasPointerCapture?.(event.pointerId)) {
            current.captureTarget.releasePointerCapture(event.pointerId);
          }
        }}
        onPointerCancel={() => {
          if (dragRef.current?.fromHandle) suppressHandleClickRef.current = true;
          dragRef.current = null;
          setMoving(false);
        }}
        onLostPointerCapture={() => {
          dragRef.current = null;
          setMoving(false);
        }}
      >
        <button
          ref={handleRef}
          type="button"
          aria-label={zh ? '移动录音浮窗' : 'Move recording window'}
          title={zh ? '拖动移动，也可点击选择停靠角落' : 'Drag to move, or click to pick a corner'}
          aria-expanded={positionMenuOpen}
          className={`flex size-7 shrink-0 touch-none items-center justify-center rounded-lg text-fg-subtle outline-none hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-accent ${moving ? 'cursor-grabbing' : 'cursor-grab active:cursor-grabbing'}`}
          onClick={() => {
            if (suppressHandleClickRef.current) {
              suppressHandleClickRef.current = false;
              return;
            }
            setPositionMenuOpen((v) => !v);
          }}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 48 : 16;
            const rect = rootRef.current?.getBoundingClientRect();
            if (!rect) return;
            const delta = {
              ArrowLeft: [-step, 0],
              ArrowRight: [step, 0],
              ArrowUp: [0, -step],
              ArrowDown: [0, step],
            }[event.key];
            if (delta) {
              event.preventDefault();
              move({ x: rect.left + delta[0], y: rect.top + delta[1] });
            }
            if (event.key === 'Escape') setPositionMenuOpen(false);
            if (event.key === 'Home') {
              event.preventDefault();
              move({ x: layout.area.right, y: layout.area.bottom });
            }
          }}
        >
          <GripVertical className="size-4" aria-hidden />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className={`size-2 shrink-0 rounded-full ${isPaused ? 'bg-warning-solid' : 'animate-pulse bg-danger-solid'}`}
              aria-hidden
            />
            <span className="font-mono text-sm font-semibold tabular-nums text-fg">
              {formatClipClock(elapsedMs)}
            </span>
            {compact ? (
              <span className="inline-flex items-center gap-1 truncate rounded-md bg-surface-inset px-1.5 py-0.5 text-[11px] text-fg-muted">
                {audioMode === 'system_mix' ? (
                  <MonitorSpeaker className="size-3 shrink-0 text-accent-fg" aria-hidden />
                ) : (
                  <Mic className="size-3 shrink-0" aria-hidden />
                )}
              </span>
            ) : (
              <span className="truncate text-[11px] text-fg-muted">{clipLabel}</span>
            )}
          </div>
          {!compact ? (
            <div className="truncate text-[11px] text-fg-subtle" title={displayTitle}>
              {displayTitle}
            </div>
          ) : null}
        </div>

        {/* Compact quick actions */}
        {compact ? (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={isStarting || isFinishing}
              onClick={isPaused ? resume : pause}
              aria-label={isPaused ? (zh ? '继续录音' : 'Resume recording') : (zh ? '暂停录音' : 'Pause recording')}
              className="inline-flex size-7 items-center justify-center rounded-lg border border-edge bg-surface-panel text-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
            >
              {isPaused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
            </button>
            <button
              type="button"
              disabled={isStarting || isFinishing}
              onClick={() => void finish()}
              aria-label={zh ? '结束录音' : 'Finish recording'}
              className="inline-flex size-7 items-center justify-center rounded-lg bg-accent text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-50"
            >
              {isFinishing ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <Square className="size-3" aria-hidden />
              )}
            </button>
          </div>
        ) : null}

        {isViewingRecordingNote ? (
          <button
            type="button"
            onClick={() => setDockMode('docked')}
            title={zh ? '停靠到笔记底部' : 'Dock to note bottom'}
            aria-label={zh ? '停靠到笔记底部' : 'Dock to note bottom'}
            className="flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <PanelBottom className="size-3.5" aria-hidden />
          </button>
        ) : null}

        <button
          type="button"
          aria-label={compact ? (zh ? '展开录音浮窗' : 'Expand recording window') : (zh ? '收起录音浮窗' : 'Minimize recording window')}
          aria-expanded={!compact}
          onClick={() => {
            setCompact(!compact);
            setPositionMenuOpen(false);
          }}
          className="flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {compact ? <Maximize2 className="size-3.5" aria-hidden /> : <Minimize2 className="size-3.5" aria-hidden />}
        </button>
      </header>

      {/* Corner Picker Menu */}
      {positionMenuOpen ? (
        <div
          className="grid shrink-0 grid-cols-2 gap-1 border-b border-edge-subtle p-2"
          aria-label={zh ? '选择浮窗位置' : 'Choose window position'}
        >
          {[
            [false, false],
            [true, false],
            [false, true],
            [true, true],
          ].map(([right, bottom], index) => (
            <button
              key={index}
              type="button"
              className="min-h-8 rounded-lg px-2.5 text-xs text-fg hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
              onClick={() => {
                move({
                  x: right ? layout.area.right : layout.area.left,
                  y: bottom ? layout.area.bottom : layout.area.top,
                });
                setPositionMenuOpen(false);
              }}
            >
              {(zh ? ['左上角', '右上角', '左下角', '右下角'] : ['Top left', 'Top right', 'Bottom left', 'Bottom right'])[index]}
            </button>
          ))}
        </div>
      ) : null}

      {/* Expanded Body */}
      {!compact ? (
        <div className="space-y-2.5 p-3 text-xs">
          {/* 2-Segment Audio Source Control (Mic Only vs System + Mic) */}
          {systemMixSupported && (phase === 'recording' || phase === 'paused') ? (
            <div
              role="radiogroup"
              aria-label={zh ? '录音音源' : 'Audio source'}
              className="grid grid-cols-2 gap-1 rounded-xl bg-surface-inset p-1"
            >
              <button
                type="button"
                role="radio"
                aria-checked={audioMode === 'microphone'}
                disabled={switchingAudioMode || isFinishing}
                onClick={() => void switchAudioMode('microphone')}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 ${
                  audioMode === 'microphone'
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
                aria-checked={audioMode === 'system_mix'}
                disabled={switchingAudioMode || isFinishing}
                title={
                  !desktopApp
                    ? (zh ? '选择会议标签页并勾选分享音频' : 'Share a browser tab with audio')
                    : undefined
                }
                onClick={() => void switchAudioMode('system_mix')}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 ${
                  audioMode === 'system_mix'
                    ? 'bg-surface-panel font-medium text-accent-fg shadow-xs'
                    : 'text-fg-muted hover:text-fg'
                }`}
              >
                {switchingAudioMode && audioMode !== 'system_mix' ? (
                  <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
                ) : (
                  <MonitorSpeaker className="size-3.5 shrink-0" aria-hidden />
                )}
                <span className="truncate">
                  {desktopApp
                    ? (zh ? '电脑声 + 麦克风' : 'System + Mic')
                    : (zh ? '标签页音频 + 麦' : 'Tab audio + Mic')}
                </span>
              </button>
            </div>
          ) : null}

          {/* Non-fatal source hint / permission guidance */}
          {audioSourceHint ? (
            <div className="space-y-1.5 rounded-lg border border-edge-subtle bg-surface-inset px-2.5 py-2 text-[11px] leading-4 text-fg-muted">
              <div className="flex items-start justify-between gap-2">
                <span className="min-w-0 flex-1 break-words">{audioSourceHint}</span>
                <button
                  type="button"
                  aria-label={zh ? '关闭提示' : 'Dismiss'}
                  onClick={clearAudioSourceHint}
                  className="shrink-0 rounded p-0.5 text-fg-subtle hover:text-fg"
                >
                  <X className="size-3" aria-hidden />
                </button>
              </div>
              {audioSourceHintCode === 'screen_permission_required' && desktopApp ? (
                <button
                  type="button"
                  onClick={openScreenPrivacySettings}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-edge bg-surface-panel px-2 text-[11px] font-medium text-fg transition-colors hover:bg-surface-hover"
                >
                  <Settings className="size-3 text-fg-muted" aria-hidden />
                  <span>{zh ? '打开系统设置' : 'Open System Settings'}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Rolling live caption preview */}
          <div className="rounded-xl border border-edge-subtle bg-surface-panel px-3 py-2">
            <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-fg-subtle">
              <span>{zh ? '实时原话' : 'Live transcript'}</span>
              {noteId && !isViewingRecordingNote ? (
                <button
                  type="button"
                  onClick={() => navigate(`/notes/${encodeURIComponent(noteId)}`)}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-accent-fg transition-colors hover:bg-surface-hover"
                >
                  <FileText className="size-3" aria-hidden />
                  <span>{zh ? '打开笔记' : 'Open note'}</span>
                </button>
              ) : null}
            </div>
            {streamingAvailable && (latestSegments.length > 0 || interimItems.length > 0) ? (
              <div className="max-h-20 space-y-1 overflow-y-auto leading-5 text-fg">
                {latestSegments.map((seg) => (
                  <p key={seg.sequence} className="line-clamp-2 break-words">
                    {seg.speakerLabel ? (
                      <span className="mr-1 font-medium text-accent-fg">{seg.speakerLabel}:</span>
                    ) : null}
                    <span>{seg.text}</span>
                  </p>
                ))}
                {interimItems.map((item) => (
                  <p key={item.track} className="line-clamp-2 break-words text-fg-muted">
                    {item.speakerLabel ? (
                      <span className="mr-1 font-medium text-accent-fg">{item.speakerLabel}:</span>
                    ) : null}
                    <span>{item.text}</span>
                  </p>
                ))}
              </div>
            ) : (
              <p className="leading-5 text-fg-muted">
                {isStarting
                  ? (zh ? '正在准备录音音源…' : 'Preparing audio input…')
                  : isFinishing
                    ? (zh ? '正在保存并整理录音…' : 'Saving recording…')
                    : isPaused
                      ? (zh ? '录音已暂停，点击「继续」恢复录制。' : 'Recording paused. Click Resume to continue.')
                      : streamingAvailable
                        ? (zh ? '正在倾听，说话后文字会实时出现在这里…' : 'Listening… live transcript will appear here…')
                        : (zh ? '实时转写不可用，录音将继续，结束后会尝试补转。' : 'Live transcription unavailable. Recording continues. We’ll retry after saving.')}
              </p>
            )}
          </div>

          {/* Primary actions */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={isStarting || isFinishing}
              onClick={isPaused ? resume : pause}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
            >
              {isPaused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
              <span>{isPaused ? (zh ? '继续' : 'Resume') : (zh ? '暂停' : 'Pause')}</span>
            </button>
            <button
              type="button"
              disabled={isStarting || isFinishing}
              onClick={() => void finish()}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-50"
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
      ) : null}
    </aside>
  );
}
