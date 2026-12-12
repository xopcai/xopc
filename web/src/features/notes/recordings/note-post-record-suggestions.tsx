import { Sparkles, X } from 'lucide-react';
import type { NoteRecording } from '@xopcai/gateway-contract';

export function NotePostRecordSuggestions({
  recording,
  totalClips,
  hasHandwrittenNotes,
  zh,
  onOrganizeIntoNote,
  onExtractTodos,
  onOpenChat,
  onDismiss,
}: {
  recording: NoteRecording;
  totalClips: number;
  hasHandwrittenNotes: boolean;
  zh: boolean;
  onOrganizeIntoNote: () => void;
  onExtractTodos: () => void;
  onOpenChat: () => void;
  onDismiss: () => void;
}) {
  const statusCopy = totalClips > 1
    ? (zh
        ? `录音 ${recording.clipIndex} 已追加保存 · 共 ${totalClips} 段原话均已就绪`
        : `Clip ${recording.clipIndex} appended · All ${totalClips} transcripts ready`)
    : (zh
        ? '录音已保存 · 实时原话已就绪'
        : 'Recording saved · Transcript ready');

  return (
    <div className="rounded-xl border border-edge-subtle bg-surface-grouped/90 p-3.5 text-xs">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="font-medium text-fg">{statusCopy}</span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={zh ? '收起建议条' : 'Dismiss suggestions'}
          className="inline-flex size-6 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onOrganizeIntoNote}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium text-on-accent transition-colors hover:bg-accent-hover"
        >
          <Sparkles className="size-3.5" aria-hidden />
          <span>
            {hasHandwrittenNotes
              ? (zh ? '结合我的手记，整理成完整笔记' : 'Fuse with my notes')
              : (zh ? '整理成笔记' : 'Organize into note')}
          </span>
        </button>
        <button
          type="button"
          onClick={onExtractTodos}
          className="inline-flex h-8 items-center rounded-lg border border-edge bg-surface-panel px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-hover"
        >
          {zh ? '提炼要点与待办' : 'Extract key points & tasks'}
        </button>
        <button
          type="button"
          onClick={onOpenChat}
          className="inline-flex h-8 items-center rounded-lg border border-edge bg-surface-panel px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-hover"
        >
          {zh ? '直接对话梳理' : 'Discuss with AI'}
        </button>
      </div>
    </div>
  );
}
