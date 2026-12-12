import { ChevronDown, Loader2, Search } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

import { debugMemoryRecall, type MemoryRecallDebugResult } from './memory-api';

export function MemoryRecallDebugger({ zh }: { zh: boolean }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [projectSlug, setProjectSlug] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MemoryRecallDebugResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runDebug = async () => {
    if (!query.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await debugMemoryRecall({
        query: query.trim(),
        ...(projectSlug.trim() ? { projectSlug: projectSlug.trim() } : {}),
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Debug recall failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-hover"
        aria-expanded={open}
      >
        <div>
          <p className="text-sm font-medium text-fg">
            {zh ? '召回测试沙盒（Recall Debugger）' : 'Recall Debugger'}
          </p>
          <p className="mt-0.5 text-xs text-fg-muted">
            {zh
              ? '输入一句模拟提问，实时预览会注入的常驻画像、命中的文档条目与 BM25 / 时效评分。'
              : 'Test any query to inspect Tier 0 profile, FTS5 hits, and ranking breakdown.'}
          </p>
        </div>
        <ChevronDown
          className={cn('size-4 shrink-0 text-fg-subtle transition-transform', open && 'rotate-180')}
          aria-hidden
        />
      </button>

      {open ? (
        <div className="space-y-4 border-t border-edge-subtle px-4 py-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void runDebug(); }}
              placeholder={zh ? '例如：发布分支有什么要求？或 pnpm 规范是什么？' : 'Ask a sample question...'}
              className="h-9 flex-1 rounded-lg border border-edge bg-surface-base px-3 text-sm text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
            />
            <input
              type="text"
              value={projectSlug}
              onChange={(e) => setProjectSlug(e.target.value)}
              placeholder={zh ? '项目标识（可选，如 xopc）' : 'Project slug (optional)'}
              className="h-9 w-full rounded-lg border border-edge bg-surface-base px-3 text-sm text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none sm:w-48"
            />
            <Button type="button" className="h-9 px-3 text-xs" onClick={() => void runDebug()} disabled={busy || !query.trim()}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
              <span>{zh ? '测试召回' : 'Test'}</span>
            </Button>
          </div>

          {error ? <p className="text-xs text-danger">{error}</p> : null}

          {result ? (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2 text-xs text-fg-muted">
                <span className="rounded-md bg-surface-base px-2 py-1">
                  {zh
                    ? `Tier 0 常驻：${result.tier0.profileChars} 字 · 索引 ${result.tier0.indexLines} 行`
                    : `Tier 0 Always-On: ${result.tier0.profileChars} chars · ${result.tier0.indexLines} index lines`}
                </span>
                <span className="rounded-md bg-surface-base px-2 py-1">
                  {zh
                    ? `Tier 1 动态命中：${result.tier1Items.length} 条`
                    : `Tier 1 Dynamic Recall: ${result.tier1Items.length} items`}
                </span>
                <span className="rounded-md bg-surface-base px-2 py-1">
                  {zh
                    ? `总注入约 ${Math.ceil(result.totalChars / 4)} tokens`
                    : `~${Math.ceil(result.totalChars / 4)} tokens injected`}
                </span>
              </div>

              {result.searchHits.length > 0 ? (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-fg-subtle">
                    {zh ? 'FTS5 候选打分明细' : 'FTS5 Ranked Candidates'}
                  </p>
                  <div className="divide-y divide-edge-subtle rounded-lg border border-edge-subtle bg-surface-base">
                    {result.searchHits.map((hit) => (
                      <div key={hit.entryKey} className="space-y-1 px-3 py-2.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-fg">
                            {hit.docTitle} · {hit.sectionTitle}
                          </span>
                          <span className="font-mono text-[11px] text-accent-fg">
                            {zh
                              ? `Score ${hit.finalScore.toFixed(2)} (BM25 ${hit.bm25Score.toFixed(2)} · 时效 ${hit.recencyScore.toFixed(2)} · 频次 ${hit.recallCount})`
                              : `Score ${hit.finalScore.toFixed(2)} (BM25 ${hit.bm25Score.toFixed(2)} · Recency ${hit.recencyScore.toFixed(2)} · Recalls ${hit.recallCount})`}
                          </span>
                        </div>
                        <p className="text-xs text-fg-muted">{hit.cleanText}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-fg-subtle">
                  {zh ? '无直接 FTS5 词法命中（LLM 仍可通过 Tier 0 的 INDEX.md 目录语义路由按需读取相关主题文档）。' : 'No lexical FTS5 matches; LLM can still route semantically via INDEX.md.'}
                </p>
              )}

              {result.renderedDynamicContext ? (
                <details className="rounded-lg border border-edge-subtle bg-surface-base p-3">
                  <summary className="cursor-pointer text-xs font-medium text-fg-muted">
                    {zh ? '查看本轮动态注入预览' : 'Preview injected dynamic context'}
                  </summary>
                  <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap font-mono text-xs text-fg-muted">
                    {result.renderedDynamicContext}
                  </pre>
                </details>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
