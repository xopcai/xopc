import { AlertTriangle, Check, ChevronDown, ChevronRight, Copy, Lock, Search, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { SlidingSegmented } from '@/components/ui/sliding-segmented';
import { useLocaleStore } from '@/stores/locale-store';
import { formatTokens, type ProjectedModelStep } from './workbench-projection';

export function SystemPromptInspector({
  step,
  blobs,
  onJumpToDiff,
}: {
  step: ProjectedModelStep;
  blobs: Record<string, string>;
  onJumpToDiff?: () => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'anatomy' | 'full'>('anatomy');
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);

  const stableText = step.blobRefs?.stablePromptHash ? (blobs[step.blobRefs.stablePromptHash] ?? '') : '';
  const dynamicText = step.blobRefs?.dynamicPromptHash ? (blobs[step.blobRefs.dynamicPromptHash] ?? '') : '';
  const fullText = [stableText, dynamicText].filter(Boolean).join('\n\n<!-- XOPC_CACHE_BOUNDARY -->\n\n');
  const totalChars = Math.max(1, step.stablePromptChars + step.dynamicPromptChars);

  const filteredSections = useMemo(() => {
    const q = search.trim().toLowerCase();
    return step.promptSections.map((section) => {
      const zoneText = section.zone === 'stable' ? stableText : dynamicText;
      const content = zoneText ? zoneText.slice(section.startOffset, section.endOffset).trim() : '';
      const matches = !q || section.title.toLowerCase().includes(q) || content.toLowerCase().includes(q);
      return { ...section, content, matches };
    }).filter((s) => s.matches);
  }, [step.promptSections, stableText, dynamicText, search]);

  const stableSections = filteredSections.filter((s) => s.zone === 'stable');
  const dynamicSections = filteredSections.filter((s) => s.zone === 'dynamic');

  const toggleSection = (id: string) => {
    setExpandedSections((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopy = async () => {
    if (!fullText) return;
    try {
      await navigator.clipboard.writeText(fullText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  if (!stableText && !dynamicText && step.promptSections.length === 0) {
    return (
      <div className="rounded-2xl bg-surface-panel p-8 text-center text-sm text-fg-subtle shadow-surface">
        {t(
          'Full System Prompt snapshot was not captured for this run.',
          '该次运行未捕获完整 System Prompt 快照（例如独立后台调用或开启无损采集前的历史记录）。',
        )}
      </div>
    );
  }

  const cacheChanges = step.promptCache?.changes ?? [];

  return (
    <div className="space-y-4">
      {/* Summary & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-panel p-4 shadow-surface">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-fg">
              <Lock className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden />
              {t('Stable Prefix', '稳定缓存区')}
              <span className="font-mono text-fg-muted">
                ~{formatTokens(Math.ceil(step.stablePromptChars / 4))} tok ({Math.round((step.stablePromptChars / totalChars) * 100)}%)
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5 font-medium text-fg">
              <Zap className="size-3.5 text-accent-fg" aria-hidden />
              {t('Dynamic Suffix', '动态每轮区')}
              <span className="font-mono text-fg-muted">
                ~{formatTokens(Math.ceil(step.dynamicPromptChars / 4))} tok ({Math.round((step.dynamicPromptChars / totalChars) * 100)}%)
              </span>
            </span>
            {step.tokens.cacheRead > 0 && (
              <span className="font-mono text-emerald-600 dark:text-emerald-400">
                KV Read {formatTokens(step.tokens.cacheRead)} ({step.tokens.cacheHitRate}%)
              </span>
            )}
          </div>
          {cacheChanges.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
              <span>
                {t('Cache invalidated:', '缓存失效原因：')} <code className="font-mono">{cacheChanges.join(', ')}</code>
              </span>
              {onJumpToDiff && (
                <button type="button" onClick={onJumpToDiff} className="font-medium underline hover:opacity-80">
                  {t('Inspect diff', '查看差异')}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <SlidingSegmented<'anatomy' | 'full'>
            aria-label={t('Prompt view mode', 'Prompt 视图')}
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: 'anatomy', label: t('Sections', '结构解剖') },
              { value: 'full', label: t('Full Text', '完整原文') },
            ]}
          />
          <Button variant="ghost" onClick={() => void handleCopy()} className="h-8 rounded-lg px-2.5 py-0 text-xs">
            {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
            {copied ? t('Copied', '已复制') : t('Copy', '复制')}
          </Button>
        </div>
      </div>

      {/* Search Bar */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('Filter sections or search inside system prompt…', '筛选模块或搜索 System Prompt 内容…')}
          className="w-full rounded-xl bg-surface-panel py-2 pl-9 pr-3.5 text-xs text-fg shadow-surface placeholder:text-fg-subtle focus:outline-none focus:ring-2 focus:ring-accent"
        />
      </div>

      {viewMode === 'anatomy' ? (
        <div className="space-y-4">
          <section className="space-y-2">
            <div className="flex items-center justify-between px-1 text-xs font-medium text-fg-muted">
              <span className="inline-flex items-center gap-1.5">
                <Lock className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden />
                {t('Stable Prefix (KV-Cached Across Turns)', '稳定缓存区（跨轮复用 KV Cache）')}
              </span>
              <span className="font-mono text-[11px] text-fg-subtle">
                {stableSections.length} {t('sections', '个模块')} · {step.stablePromptChars.toLocaleString()} chars
              </span>
            </div>
            <div className="space-y-1.5">
              {stableSections.map((sec) => {
                const isOpen = Boolean(expandedSections[sec.id] || search.trim());
                const pct = Math.max(1, Math.round((sec.chars / totalChars) * 100));
                return (
                  <div key={sec.id} className="overflow-hidden rounded-xl bg-surface-panel shadow-surface">
                    <button
                      type="button"
                      onClick={() => toggleSection(sec.id)}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-surface-hover"
                    >
                      {isOpen ? <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" /> : <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" />}
                      <span className="min-w-0 flex-1 truncate font-medium text-fg">{sec.title}</span>
                      <div className="hidden h-1.5 w-24 overflow-hidden rounded-full bg-surface-inset sm:block">
                        <div className="h-full rounded-full bg-emerald-500/75" style={{ width: `${Math.min(100, pct)}%` }} />
                      </div>
                      <span className="w-24 shrink-0 text-right font-mono text-[11px] text-fg-subtle">
                        ~{formatTokens(sec.estimatedTokens)} ({pct}%)
                      </span>
                    </button>
                    {isOpen && sec.content && (
                      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words border-t border-edge-subtle bg-surface-grouped/50 p-3.5 font-mono text-xs leading-5 text-fg">
                        {sec.content}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {step.hasCacheBoundary && (
            <div className="flex items-center gap-3 py-1">
              <div className="h-px flex-1 border-t border-dashed border-edge" />
              <span className="rounded-full bg-accent-soft px-3 py-0.5 font-mono text-[10px] font-medium text-accent-fg">
                XOPC_CACHE_BOUNDARY
              </span>
              <div className="h-px flex-1 border-t border-dashed border-edge" />
            </div>
          )}

          {dynamicSections.length > 0 && (
            <section className="space-y-2">
              <div className="flex items-center justify-between px-1 text-xs font-medium text-fg-muted">
                <span className="inline-flex items-center gap-1.5">
                  <Zap className="size-3.5 text-accent-fg" aria-hidden />
                  {t('Dynamic Suffix (Per-Turn Context)', '动态每轮区（随回合变化）')}
                </span>
                <span className="font-mono text-[11px] text-fg-subtle">
                  {dynamicSections.length} {t('sections', '个模块')} · {step.dynamicPromptChars.toLocaleString()} chars
                </span>
              </div>
              <div className="space-y-1.5">
                {dynamicSections.map((sec) => {
                  const isOpen = Boolean(expandedSections[sec.id] ?? true);
                  const pct = Math.max(1, Math.round((sec.chars / totalChars) * 100));
                  return (
                    <div key={sec.id} className="overflow-hidden rounded-xl bg-surface-panel shadow-surface">
                      <button
                        type="button"
                        onClick={() => toggleSection(sec.id)}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-surface-hover"
                      >
                        {isOpen ? <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" /> : <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" />}
                        <span className="min-w-0 flex-1 truncate font-medium text-fg">{sec.title}</span>
                        <span className="shrink-0 font-mono text-[11px] text-fg-subtle">
                          ~{formatTokens(sec.estimatedTokens)} ({pct}%)
                        </span>
                      </button>
                      {isOpen && sec.content && (
                        <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words border-t border-edge-subtle bg-surface-grouped/50 p-3.5 font-mono text-xs leading-5 text-fg">
                          {sec.content}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      ) : (
        <pre className="max-h-[40rem] overflow-auto whitespace-pre-wrap break-words rounded-2xl bg-surface-panel p-4 font-mono text-xs leading-5 text-fg shadow-surface">
          {search.trim()
            ? fullText.split('\n').filter((line) => line.toLowerCase().includes(search.trim().toLowerCase())).join('\n') || t('No matching lines.', '无匹配行。')
            : fullText}
        </pre>
      )}
    </div>
  );
}
