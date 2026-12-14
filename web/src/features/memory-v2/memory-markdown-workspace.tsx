import { Code2, Eye, Loader2, Save } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyBinding } from '@codemirror/view';

import { MarkdownView } from '@/components/markdown/markdown-view';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { useThemeStore } from '@/stores/theme-store';

import {
  replaceMemoryMarkdownBody,
  splitMemoryMarkdownFrontMatter,
} from './memory-markdown';

const loadBlockEditor = () => import('@/components/block-editor');
const loadMarkdownEditor = () => import('@/components/markdown/markdown-editor');
const BlockEditor = lazy(() => loadBlockEditor().then((module) => ({ default: module.BlockEditor })));
const MarkdownEditor = lazy(() => loadMarkdownEditor().then((module) => ({ default: module.MarkdownEditor })));

type SourceSubMode = 'source' | 'preview';

function EditorFallback() {
  return (
    <div className="space-y-3 p-5" aria-busy="true">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  );
}

export function MemoryMarkdownWorkspace({
  docId,
  contentHash,
  relPath,
  mode,
  draft,
  dirty,
  saving,
  zh,
  onChangeDraft,
  onSave,
}: {
  docId: string;
  contentHash: string;
  relPath: string;
  mode: 'visual' | 'markdown';
  draft: string;
  dirty: boolean;
  saving: boolean;
  zh: boolean;
  onChangeDraft: (updater: string | ((current: string) => string)) => void;
  onSave: () => Promise<void>;
}) {
  const isDark = useThemeStore((state) => state.resolved === 'dark');
  const [sourceSubMode, setSourceSubMode] = useState<SourceSubMode>('source');
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  useEffect(() => {
    setSourceSubMode('source');
  }, [docId, mode]);

  const saveKeyBindings = useMemo<readonly KeyBinding[]>(() => [
    {
      key: 'Mod-s',
      run: () => {
        void onSaveRef.current();
        return true;
      },
    },
  ], []);

  const visualBody = splitMemoryMarkdownFrontMatter(draft).body;

  return (
    <section className="overflow-hidden rounded-2xl border border-edge bg-surface-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge-subtle px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-xs text-fg-subtle">{relPath}</span>
          {mode === 'visual' ? (
            <span className="hidden rounded-full bg-surface-base px-2 py-0.5 text-[11px] text-fg-subtle sm:inline">
              {zh ? '自动保留元数据' : 'Frontmatter preserved'}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          {mode === 'markdown' ? (
            <div
              role="group"
              aria-label={zh ? '源码显示方式' : 'Markdown view'}
              className="inline-flex rounded-lg border border-edge-subtle bg-surface-base p-0.5"
            >
              <button
                type="button"
                aria-pressed={sourceSubMode === 'source'}
                onClick={() => setSourceSubMode('source')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors',
                  sourceSubMode === 'source'
                    ? 'bg-surface-panel text-fg shadow-xs'
                    : 'text-fg-muted hover:text-fg',
                )}
              >
                <Code2 className="size-3.5" aria-hidden />
                <span>{zh ? '源码' : 'Source'}</span>
              </button>
              <button
                type="button"
                aria-pressed={sourceSubMode === 'preview'}
                onClick={() => setSourceSubMode('preview')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors',
                  sourceSubMode === 'preview'
                    ? 'bg-surface-panel text-fg shadow-xs'
                    : 'text-fg-muted hover:text-fg',
                )}
              >
                <Eye className="size-3.5" aria-hidden />
                <span>{zh ? '预览' : 'Preview'}</span>
              </button>
            </div>
          ) : null}

          {dirty ? (
            <span className="text-xs text-amber-600 dark:text-amber-400">
              {zh ? '有未保存更改' : 'Unsaved changes'}
            </span>
          ) : null}

          <Button
            type="button"
            className="h-7 gap-1 px-2.5 text-xs"
            disabled={!dirty || saving}
            onClick={() => void onSave()}
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            <span>{zh ? '保存 (⌘S)' : 'Save'}</span>
          </Button>
        </div>
      </div>

      <div className="flex h-[min(68vh,40rem)] min-h-96 flex-col overflow-hidden bg-surface-base">
        {mode === 'visual' ? (
          <Suspense fallback={<EditorFallback />}>
            <BlockEditor
              key={`${docId}:${contentHash}:visual`}
              initialContent={visualBody}
              onChange={(body) => onChangeDraft((current) => replaceMemoryMarkdownBody(current, body))}
              placeholder={zh ? '直接输入内容，或输入 / 使用快捷命令…' : 'Start writing, or type / for commands…'}
              className="min-h-0 flex-1"
            />
          </Suspense>
        ) : sourceSubMode === 'source' ? (
          <Suspense fallback={<EditorFallback />}>
            <MarkdownEditor
              key={`${docId}:${contentHash}:source`}
              initialContent={draft}
              onChange={(content) => onChangeDraft(content)}
              isDark={isDark}
              lineWrap
              keyBindings={saveKeyBindings}
              className="min-h-0 flex-1"
            />
          </Suspense>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-7 sm:py-5">
            {visualBody.trim() ? (
              <MarkdownView content={visualBody} />
            ) : (
              <p className="text-sm italic text-fg-muted">
                {zh ? '暂无内容。' : 'No content yet.'}
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
