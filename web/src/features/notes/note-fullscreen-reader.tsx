import * as Dialog from '@radix-ui/react-dialog';
import { Minimize2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { APP_CHROME_BAR_CLASS, APP_CHROME_DRAG_CLASS, APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { APP_CLOSE_ACTIVE_EVENT } from '@/lib/close-active-shortcut';
import { cn } from '@/lib/cn';
import {
  electronDarwinTitlebarLeftPad,
  electronPreviewViewportClass,
  isElectronDarwin,
} from '@/lib/electron-window-chrome';

import { NoteMarkdownView } from './note-markdown-view';
import { NoteOutlinePopover, useNoteOutline } from './note-outline';
import { NoteReadAloudControls } from './note-read-aloud-controls';
import { NoteBacklinksSection } from './note-tag-bar';
import type { NoteAttachment } from './notes-api';

type ReadAloudInput = Parameters<typeof NoteReadAloudControls>[0]['input'];
type ReadAloudLabels = Parameters<typeof NoteReadAloudControls>[0]['labels'];

export interface NoteFullscreenReaderProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  noteId: string;
  title: string;
  untitledLabel: string;
  time: string;
  tags?: string[];
  attachments?: NoteAttachment[];
  content: string;
  emptyPreviewLabel: string;
  outlineLabel: string;
  zh: boolean;
  onToggleTaskIndex?: (taskIndex: number, checked: boolean) => void;
  onOpenImage?: (src: string, alt: string) => void;
  readAloudInput: ReadAloudInput;
  readAloudLabels: ReadAloudLabels;
}

export function NoteFullscreenReader({
  open,
  onOpenChange,
  noteId,
  title,
  untitledLabel,
  time,
  tags,
  attachments,
  content,
  emptyPreviewLabel,
  outlineLabel,
  zh,
  onToggleTaskIndex,
  onOpenImage,
  readAloudInput,
  readAloudLabels,
}: NoteFullscreenReaderProps) {
  const [outlineRoot, setOutlineRoot] = useState<HTMLDivElement | null>(null);
  const { headings, current, goTo } = useNoteOutline(open ? outlineRoot : null);
  const darwin = isElectronDarwin();
  const darwinPad = electronDarwinTitlebarLeftPad();
  const previewViewportClass = electronPreviewViewportClass();
  const displayTitle = title.trim() || untitledLabel;

  useEffect(() => {
    if (!open) return undefined;
    const onCloseActive = (event: Event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      onOpenChange(false);
    };
    window.addEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
    return () => window.removeEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
  }, [onOpenChange, open]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[60] bg-scrim" />
        <Dialog.Content
          aria-describedby={undefined}
          data-note-fullscreen-reader=""
          className={cn(
            'xopc-dialog-content-fullscreen fixed inset-0 z-[61] flex h-[100dvh] w-full flex-col overflow-hidden bg-surface-panel text-fg outline-none',
            previewViewportClass,
          )}
        >
          <header
            className={cn(
              'flex shrink-0 items-center justify-between gap-3 border-b border-edge-subtle bg-surface-panel',
              APP_CHROME_BAR_CLASS,
              darwin && APP_CHROME_DRAG_CLASS,
              darwinPad ? `${darwinPad} pr-4 sm:pr-6` : 'px-4 sm:px-6',
            )}
          >
            <div className={cn('flex min-w-0 items-center gap-2.5', APP_CHROME_NO_DRAG_CLASS)}>
              <Dialog.Title className="truncate text-sm font-semibold text-fg">
                {displayTitle}
              </Dialog.Title>
              {time ? (
                <span className="hidden shrink-0 text-xs text-fg-subtle sm:inline">{time}</span>
              ) : null}
            </div>

            <div className={cn('flex shrink-0 items-center gap-1.5', APP_CHROME_NO_DRAG_CLASS)}>
              <NoteReadAloudControls
                input={readAloudInput}
                labels={readAloudLabels}
              />
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={zh ? '退出全屏阅读' : 'Exit fullscreen reading'}
                  title={zh ? '退出全屏阅读 (Esc)' : 'Exit fullscreen reading (Esc)'}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <Minimize2 className="size-3.5 text-fg-muted" aria-hidden />
                  <span className="hidden sm:inline">{zh ? '退出全屏' : 'Exit fullscreen'}</span>
                </button>
              </Dialog.Close>
            </div>
          </header>

          <div ref={setOutlineRoot} className="relative min-h-0 flex-1 overflow-hidden">
            {headings.length >= 2 ? (
              <NoteOutlinePopover
                label={outlineLabel}
                headings={headings}
                current={current}
                onSelect={goTo}
              />
            ) : null}

            <div
              data-note-outline-scroll
              className="h-full overflow-y-auto overscroll-contain px-5 py-8 sm:px-10 sm:py-12"
              onClick={(event) => {
                const target = event.target;
                if (!(target instanceof HTMLImageElement)) return;
                onOpenImage?.(target.currentSrc || target.src, target.alt);
              }}
            >
              <article className="mx-auto w-full max-w-3xl">
                <header className="mb-6 space-y-2.5">
                  <h1 className="text-[clamp(1.75rem,3.5vw,2.25rem)] font-semibold leading-tight tracking-tight text-fg">
                    {displayTitle}
                  </h1>
                  {(time || (tags && tags.length > 0)) ? (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-fg-subtle">
                      {time ? <span>{time}</span> : null}
                      {tags && tags.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {tags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center rounded-md bg-surface-grouped px-2 py-0.5 text-[11px] text-fg-muted"
                            >
                              #{tag}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </header>

                {content.trim() ? (
                  <div data-note-outline-content>
                    <NoteMarkdownView
                      noteId={noteId}
                      attachments={attachments}
                      content={content}
                      onToggleTaskIndex={onToggleTaskIndex}
                      className="[&_img]:cursor-zoom-in"
                    />
                  </div>
                ) : (
                  <p className="italic text-fg-muted">{emptyPreviewLabel}</p>
                )}

                <NoteBacklinksSection
                  noteId={noteId}
                  className="mt-10 border-t border-edge-subtle pt-4"
                />
              </article>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
