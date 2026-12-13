import { AlertTriangle, ChevronDown, ChevronRight, Layers, MessageSquare, Search, Wrench } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { SlidingSegmented } from '@/components/ui/sliding-segmented';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { formatBytes, formatTokens, type ProjectedModelStep } from './workbench-projection';

interface ToolSchemaItem {
  name: string;
  description?: string;
  parameters?: unknown;
}

export function ContextXRayPanel({
  step,
  allSteps,
  blobs,
  onEnsureBlobs,
}: {
  step: ProjectedModelStep;
  allSteps: ProjectedModelStep[];
  blobs: Record<string, string>;
  onEnsureBlobs: (hashes: string[]) => Promise<void>;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [subTab, setSubTab] = useState<'messages' | 'tools'>('messages');
  const [toolSearch, setToolSearch] = useState('');
  const [expandedMsg, setExpandedMsg] = useState<Record<number, boolean>>({});
  const [expandedTool, setExpandedTool] = useState<Record<string, boolean>>({});
  const [loadingHash, setLoadingHash] = useState<Record<string, boolean>>({});

  const budget = step.contextBudget;
  const hardLimit = budget?.hardLimitTokens || 1;
  const segments = budget ? [
    { key: 'system', label: 'System Prompt', tokens: budget.systemPromptTokens, color: 'bg-accent/80' },
    { key: 'tools', label: t('Tool Schemas', '工具定义'), tokens: budget.toolSchemaTokens, color: 'bg-violet-500/75' },
    { key: 'history', label: t('Transcript', '历史对话'), tokens: budget.transcriptTokens, color: 'bg-amber-500/75' },
    { key: 'current', label: t('Current User', '本轮输入'), tokens: budget.currentUserTokens, color: 'bg-emerald-500/75' },
    { key: 'images', label: t('Images', '图片'), tokens: budget.imageTokens, color: 'bg-pink-500/75' },
  ].filter((s) => s.tokens > 0) : [];

  const parsedTools = useMemo<ToolSchemaItem[]>(() => {
    const hash = step.blobRefs?.toolsHash;
    if (!hash || !blobs[hash]) return [];
    try {
      const parsed = JSON.parse(blobs[hash]);
      return Array.isArray(parsed) ? parsed as ToolSchemaItem[] : [];
    } catch {
      return [];
    }
  }, [step.blobRefs?.toolsHash, blobs]);

  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    if (!q) return parsedTools;
    return parsedTools.filter((item) => item.name.toLowerCase().includes(q) || (item.description ?? '').toLowerCase().includes(q));
  }, [parsedTools, toolSearch]);

  useEffect(() => {
    const hash = step.blobRefs?.toolsHash;
    if (subTab === 'tools' && hash && !blobs[hash]) {
      void onEnsureBlobs([hash]);
    }
  }, [subTab, step.blobRefs?.toolsHash, blobs, onEnsureBlobs]);

  const toggleMessage = async (index: number, hash: string) => {
    const nextOpen = !expandedMsg[index];
    setExpandedMsg((prev) => ({ ...prev, [index]: nextOpen }));
    if (nextOpen && hash && !blobs[hash]) {
      setLoadingHash((prev) => ({ ...prev, [hash]: true }));
      try {
        await onEnsureBlobs([hash]);
      } finally {
        setLoadingHash((prev) => ({ ...prev, [hash]: false }));
      }
    }
  };

  const messages = step.blobRefs?.messages ?? [];

  return (
    <div className="space-y-4">
      {budget && (
        <section className="space-y-3 rounded-2xl bg-surface-panel p-4 shadow-surface">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg">
              <Layers className="size-3.5 text-accent-fg" aria-hidden />
              {t('Context Window Breakdown', '上下文窗口占比拆解')}
            </h3>
            <span className="font-mono text-xs text-fg">
              {formatTokens(budget.estimatedTokens)} / {formatTokens(budget.hardLimitTokens)} ({budget.usagePercent.toFixed(1)}%)
              <span className="ml-2 text-fg-subtle">· {t('Trigger', '压缩线')} {formatTokens(budget.triggerTokens)}</span>
            </span>
          </div>

          <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-surface-inset">
            <div className="flex h-full w-full">
              {segments.map((seg) => (
                <div
                  key={seg.key}
                  style={{ width: `${Math.min(100, (seg.tokens / hardLimit) * 100)}%` }}
                  className={cn('h-full transition-all', seg.color)}
                  title={`${seg.label}: ${formatTokens(seg.tokens)} tokens`}
                />
              ))}
            </div>
            {budget.triggerTokens > 0 && budget.triggerTokens < hardLimit && (
              <div
                style={{ left: `${(budget.triggerTokens / hardLimit) * 100}%` }}
                className="pointer-events-none absolute top-0 h-full w-0.5 bg-amber-500"
                title={t('Compaction trigger threshold', '上下文压缩触发线')}
              />
            )}
          </div>

          <div className="flex flex-wrap gap-3.5 text-xs">
            {segments.map((seg) => (
              <div key={seg.key} className="inline-flex items-center gap-1.5">
                <span className={cn('size-2 rounded-full', seg.color)} />
                <span className="text-fg-muted">{seg.label}</span>
                <span className="font-mono font-medium text-fg">{formatTokens(seg.tokens)}</span>
              </div>
            ))}
            {budget.reducibleToolResultTokens > 0 && (
              <div className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300">
                <AlertTriangle className="size-3" aria-hidden />
                {t('Reducible', '可裁剪')}: <span className="font-mono">{formatTokens(budget.reducibleToolResultTokens)}</span>
              </div>
            )}
          </div>

          {allSteps.length > 1 && (
            <div className="space-y-1.5 border-t border-edge-subtle pt-3">
              <div className="text-[11px] text-fg-subtle">{t('Context Growth Across Steps', '多轮上下文增长')}</div>
              <div className="flex h-14 items-end gap-1.5">
                {allSteps.map((s) => {
                  const est = s.contextBudget?.estimatedTokens ?? s.tokens.totalInput;
                  const maxEst = Math.max(...allSteps.map((item) => item.contextBudget?.estimatedTokens ?? item.tokens.totalInput), 1);
                  const hPct = Math.max(10, Math.round((est / maxEst) * 100));
                  const isCurrent = s.id === step.id;
                  return (
                    <div key={s.id} className="flex flex-1 flex-col items-center gap-1">
                      <div className="flex h-10 w-full items-end">
                        <div
                          style={{ height: `${hPct}%` }}
                          className={cn(
                            'w-full rounded-t-md transition-all',
                            isCurrent ? 'bg-accent' : 'bg-surface-inset',
                          )}
                          title={`Step #${s.stepIndex}: ${formatTokens(est)} tokens`}
                        />
                      </div>
                      <span className={cn('font-mono text-[10px]', isCurrent ? 'font-semibold text-accent-fg' : 'text-fg-subtle')}>
                        #{s.stepIndex}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {step.interventionLabels.length > 0 && (
        <div className="rounded-2xl bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
          <div className="font-semibold">{t('Runtime Interventions Before This Call', '本轮模型调用前的运行时干预')}</div>
          <ul className="mt-1 list-inside list-disc space-y-0.5">
            {step.interventionLabels.map((lbl) => <li key={lbl}>{lbl}</li>)}
          </ul>
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <SlidingSegmented<'messages' | 'tools'>
          aria-label={t('Context inspection view', '上下文检视切换')}
          value={subTab}
          onChange={setSubTab}
          options={[
            { value: 'messages', label: `${t('Messages', '入模消息')} (${messages.length})`, icon: MessageSquare },
            { value: 'tools', label: `${t('Tool Schemas', '工具定义')} (${step.toolCount || parsedTools.length})`, icon: Wrench },
          ]}
        />
      </div>

      {subTab === 'messages' ? (
        <div className="space-y-1.5">
          {messages.length === 0 && (
            <p className="rounded-2xl bg-surface-panel p-6 text-center text-xs text-fg-subtle shadow-surface">
              {t('No message payload references captured for this step.', '该步骤未记录入模消息引用。')}
            </p>
          )}
          {messages.map((msg) => {
            const isOpen = Boolean(expandedMsg[msg.index]);
            const rawBlob = msg.hash ? blobs[msg.hash] : undefined;
            const roleStyle = msg.role === 'user'
              ? 'bg-accent-soft text-accent-fg'
              : msg.role === 'assistant'
                ? 'bg-violet-500/12 text-violet-700 dark:text-violet-300'
                : msg.role === 'toolResult'
                  ? msg.isError
                    ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                    : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'bg-amber-500/12 text-amber-700 dark:text-amber-300';

            return (
              <div key={`${msg.index}-${msg.hash}`} className="overflow-hidden rounded-xl bg-surface-panel shadow-surface">
                <button
                  type="button"
                  onClick={() => void toggleMessage(msg.index, msg.hash)}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-surface-hover"
                >
                  {isOpen ? <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" /> : <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" />}
                  <span className="w-6 shrink-0 font-mono text-[10px] text-fg-subtle">#{msg.index + 1}</span>
                  <span className={cn('shrink-0 rounded-md px-2 py-0.5 font-mono text-[10px] font-medium', roleStyle)}>
                    {msg.role}
                    {msg.toolName ? `:${msg.toolName}` : ''}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-fg-muted">{msg.preview || t('(structured payload)', '（结构化内容）')}</span>
                  <span className="shrink-0 font-mono text-[11px] text-fg-subtle">
                    ~{formatTokens(msg.estimatedTokens)} · {formatBytes(msg.rawBytes)}
                  </span>
                </button>
                {isOpen && (
                  <div className="border-t border-edge-subtle bg-surface-grouped/50 p-3.5">
                    {loadingHash[msg.hash] ? (
                      <Skeleton className="h-16 rounded-xl" />
                    ) : rawBlob ? (
                      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-5 text-fg">
                        {(() => {
                          try { return JSON.stringify(JSON.parse(rawBlob), null, 2); } catch { return rawBlob; }
                        })()}
                      </pre>
                    ) : (
                      <p className="text-xs text-fg-subtle">{t('Blob evicted or unavailable.', '原始载荷已过期或不可用。')}</p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
            <input
              type="text"
              value={toolSearch}
              onChange={(e) => setToolSearch(e.target.value)}
              placeholder={t('Search exposed tool name or description…', '搜索挂载的工具名或说明…')}
              className="w-full rounded-xl bg-surface-panel py-2 pl-9 pr-3.5 text-xs text-fg shadow-surface placeholder:text-fg-subtle focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
          <div className="space-y-1.5">
            {filteredTools.map((tool) => {
              const isOpen = Boolean(expandedTool[tool.name]);
              const rawJson = JSON.stringify(tool, null, 2);
              const estTok = Math.ceil(rawJson.length / 4);
              return (
                <div key={tool.name} className="overflow-hidden rounded-xl bg-surface-panel shadow-surface">
                  <button
                    type="button"
                    onClick={() => setExpandedTool((prev) => ({ ...prev, [tool.name]: !prev[tool.name] }))}
                    className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-surface-hover"
                  >
                    {isOpen ? <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" /> : <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" />}
                    <span className="shrink-0 font-mono font-semibold text-fg">{tool.name}</span>
                    <span className="min-w-0 flex-1 truncate text-fg-muted">{tool.description}</span>
                    <span className="shrink-0 font-mono text-[11px] text-fg-subtle">~{formatTokens(estTok)} tok</span>
                  </button>
                  {isOpen && (
                    <pre className="max-h-80 overflow-auto border-t border-edge-subtle bg-surface-grouped/50 p-3.5 font-mono text-xs leading-5 text-fg">
                      {rawJson}
                    </pre>
                  )}
                </div>
              );
            })}
            {filteredTools.length === 0 && (
              <p className="rounded-2xl bg-surface-panel p-6 text-center text-xs text-fg-subtle shadow-surface">
                {t('No matching tool schemas.', '无匹配的工具定义。')}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
