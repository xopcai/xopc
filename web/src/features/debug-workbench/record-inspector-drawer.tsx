import {
  AlertTriangle,
  ArrowUpRight,
  Brain,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Cpu,
  GitBranch,
  RefreshCw,
  Settings2,
  Sparkles,
  User,
  Wrench,
  WrapText,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { MarkdownView } from '@/components/markdown/markdown-view';
import { PageTabs, type PageTabItem } from '@/components/ui/page-tabs';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { ContextXRayPanel } from './context-xray-panel';
import { JsonTree } from './json-tree';
import { MemoryAuditPanel } from './memory-audit-panel';
import { SystemPromptInspector } from './system-prompt-inspector';
import { TurnDiffPanel } from './turn-diff-panel';
import type { ExecutionContextAudit } from './workbench-api';
import {
  extractCleanUserPrompt,
  findToolSchemaInBlobs,
  formatBytes,
  formatDuration,
  formatTokens,
  type LedgerRow,
  type PairedToolCall,
  type ProjectedModelStep,
} from './workbench-projection';

export type InspectorSelection =
  | { kind: 'request'; step: ProjectedModelStep; requestNumber: number }
  | { kind: 'row'; row: LedgerRow };

type DetailTabId =
  | 'overview'
  | 'usage'
  | 'context'
  | 'timing'
  | 'options'
  | 'update'
  | 'system-prompt'
  | 'tools'
  | 'rendered'
  | 'raw'
  | 'input'
  | 'output'
  | 'schema'
  | 'memory';

function extractToolTextResult(result: unknown): string | undefined {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return undefined;
  const rec = result as Record<string, unknown>;
  if (Array.isArray(rec.content)) {
    const texts = rec.content
      .filter((b): b is { type: string; text: string } => Boolean(b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string'))
      .map((b) => b.text);
    if (texts.length) return texts.join('\n');
  }
  if (typeof rec.error === 'string') return rec.error;
  return undefined;
}

function extractCodeArgument(tool: PairedToolCall): { code: string; language?: string } | undefined {
  if (!tool.arguments || typeof tool.arguments !== 'object') return undefined;
  const rec = tool.arguments as Record<string, unknown>;
  if (typeof rec.code === 'string' && rec.code.trim()) {
    return { code: rec.code, language: typeof rec.language === 'string' ? rec.language : undefined };
  }
  if (typeof rec.command === 'string' && rec.command.includes('\n')) {
    return { code: rec.command, language: 'bash' };
  }
  if (typeof rec.cmd === 'string' && rec.cmd.includes('\n')) {
    return { code: rec.cmd, language: 'bash' };
  }
  return undefined;
}

function CodeSourceView({ code, title, rawArgs }: { code: string; title: string; rawArgs: unknown }) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const [showRawJson, setShowRawJson] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);

  if (showRawJson) {
    return (
      <div className="space-y-2">
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setShowRawJson(false)}
            className="rounded-md bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg"
          >
            {zh ? '返回代码视图' : 'Back to code'}
          </button>
        </div>
        <JsonTree data={rawArgs} label={zh ? '原始 JSON 参数' : 'Raw JSON Arguments'} defaultExpandDepth={3} />
      </div>
    );
  }

  const lines = code.split('\n');
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-edge-subtle bg-surface-grouped/70">
      <div className="flex items-center justify-between gap-2 border-b border-edge-subtle/70 bg-surface-panel/70 px-2.5 py-1 text-[11px] text-fg-subtle">
        <span className="truncate font-medium">{title}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setWrap((v) => !v)}
            className={cn(
              'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors',
              wrap ? 'bg-accent-soft text-accent-fg' : 'hover:bg-surface-hover hover:text-fg',
            )}
          >
            <WrapText className="size-3" aria-hidden />
            <span>{zh ? '换行' : 'Wrap'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowRawJson(true)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors hover:bg-surface-hover hover:text-fg"
            title={zh ? '查看原始 JSON 参数' : 'View raw JSON arguments'}
          >
            {'{}'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors hover:bg-surface-hover hover:text-fg"
          >
            {copied ? <Check className="size-3 text-success-fg" aria-hidden /> : <Copy className="size-3" aria-hidden />}
            <span>{copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}</span>
          </button>
        </div>
      </div>
      <div className="max-h-[28rem] overflow-auto p-3 font-mono text-[11px] leading-5">
        {lines.map((line, i) => (
          <div key={i} className="flex gap-3">
            <span className="w-7 shrink-0 select-none text-right text-fg-subtle/70">{i + 1}</span>
            <span className={cn('min-w-0 flex-1 text-fg', wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre')}>
              {line || ' '}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function UsageBreakdownList({
  title,
  tokens,
  reasoningTokens,
  zh,
}: {
  title: string;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; totalInput: number; cacheHitRate: number };
  reasoningTokens?: number;
  zh: boolean;
}) {
  const contentOutput = reasoningTokens !== undefined ? Math.max(0, tokens.output - reasoningTokens) : undefined;
  return (
    <section className="space-y-1.5 rounded-xl border border-edge-subtle bg-surface-panel p-3">
      <div className="flex items-center justify-between text-[11px] font-semibold text-fg">
        <span>{title}</span>
        {tokens.cacheRead > 0 && (
          <span className="inline-flex items-center gap-0.5 font-mono text-success-fg">
            <Zap className="size-3" aria-hidden />
            KV {tokens.cacheHitRate}%
          </span>
        )}
      </div>
      <dl className="divide-y divide-edge-subtle/60 font-mono text-[11px]">
        <div className="flex items-center justify-between py-1">
          <dt className="font-sans text-fg-muted">{zh ? '输入总计' : 'Input total'}</dt>
          <dd className="font-semibold text-fg">{formatTokens(tokens.totalInput)} tok</dd>
        </div>
        <div className="flex items-center justify-between py-1 pl-3 text-[10px]">
          <dt className="font-sans text-success-fg">{zh ? '缓存读取 (Cached)' : 'Cached read'}</dt>
          <dd className="text-success-fg">{formatTokens(tokens.cacheRead)} tok</dd>
        </div>
        <div className="flex items-center justify-between py-1 pl-3 text-[10px]">
          <dt className="font-sans text-accent-fg">{zh ? '缓存写入 (CacheWrite)' : 'Cache write'}</dt>
          <dd className="text-accent-fg">{formatTokens(tokens.cacheWrite)} tok</dd>
        </div>
        <div className="flex items-center justify-between py-1 pl-3 text-[10px]">
          <dt className="font-sans text-fg-subtle">{zh ? '未缓存输入 (Other)' : 'Uncached input'}</dt>
          <dd className="text-fg-muted">{formatTokens(tokens.input)} tok</dd>
        </div>
        <div className="flex items-center justify-between py-1">
          <dt className="font-sans text-fg-muted">{zh ? '输出总计' : 'Output total'}</dt>
          <dd className="font-semibold text-fg">{formatTokens(tokens.output)} tok</dd>
        </div>
        {reasoningTokens !== undefined && (
          <div className="flex items-center justify-between py-1 pl-3 text-[10px]">
            <dt className="font-sans text-fg-subtle">{zh ? '推理 (Reasoning)' : 'Reasoning'}</dt>
            <dd className="text-fg-muted">{formatTokens(reasoningTokens)} tok</dd>
          </div>
        )}
        {contentOutput !== undefined && (
          <div className="flex items-center justify-between py-1 pl-3 text-[10px]">
            <dt className="font-sans text-fg-subtle">{zh ? '正文 (Content)' : 'Content'}</dt>
            <dd className="text-fg-muted">{formatTokens(contentOutput)} tok</dd>
          </div>
        )}
      </dl>
    </section>
  );
}

function TimingMetricsList({ step, zh }: { step: ProjectedModelStep; zh: boolean }) {
  return (
    <section className="rounded-xl border border-edge-subtle bg-surface-panel p-3">
      <dl className="divide-y divide-edge-subtle/60 font-mono text-[11px]">
        <div className="flex items-center justify-between py-1.5">
          <dt className="font-sans text-fg-muted">{zh ? '开始时间' : 'Started at'}</dt>
          <dd className="text-fg">{new Date(step.startedAt).toLocaleTimeString(undefined, { hour12: false, fractionalSecondDigits: 3 })}</dd>
        </div>
        <div className="flex items-center justify-between py-1.5">
          <dt className="font-sans text-fg-muted">{zh ? '总时长' : 'Total duration'}</dt>
          <dd className="font-semibold text-fg">{formatDuration(step.durationMs)}</dd>
        </div>
        <div className="flex items-center justify-between py-1.5">
          <dt className="font-sans text-fg-muted">{zh ? '首 token 延迟 (TTFT)' : 'TTFT'}</dt>
          <dd className="text-fg">{step.ttftMs !== undefined ? formatDuration(step.ttftMs) : '—'}</dd>
        </div>
        <div className="flex items-center justify-between py-1.5">
          <dt className="font-sans text-fg-muted">{zh ? '解码生成时长' : 'Decoding'}</dt>
          <dd className="text-fg">{step.decodingMs !== undefined ? formatDuration(step.decodingMs) : '—'}</dd>
        </div>
        <div className="flex items-center justify-between py-1.5">
          <dt className="font-sans text-fg-muted">{zh ? '吞吐量' : 'Throughput'}</dt>
          <dd className="font-semibold text-accent-fg">{step.tokensPerSec !== undefined ? `${step.tokensPerSec} tok/s` : '—'}</dd>
        </div>
      </dl>
    </section>
  );
}

export function RecordInspectorDrawer({
  selection,
  allSteps,
  blobs,
  audits,
  rawUserPrompt,
  onClose,
  onEnsureBlobs,
  onSelectRequest,
  onSelectRowId,
  onInspectSubagent,
}: {
  selection: InspectorSelection;
  allSteps: ProjectedModelStep[];
  blobs: Record<string, string>;
  audits: ExecutionContextAudit[];
  rawUserPrompt?: string;
  onClose: () => void;
  onEnsureBlobs: (hashes: string[]) => Promise<void>;
  onSelectRequest: (stepId: string) => void;
  onSelectRowId: (rowId: string) => void;
  onInspectSubagent: (groupId: string) => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = (en: string, cn: string) => (zh ? cn : en);

  const selectionKey = selection.kind === 'request'
    ? `req:${selection.step.id}`
    : `row:${selection.row.id}`;

  const tabs: PageTabItem<DetailTabId>[] = useMemo(() => {
    if (selection.kind === 'request') {
      return [
        { id: 'overview', label: t('Summary', '概述') },
        { id: 'usage', label: t('Usage & KV', '用量与缓存') },
        { id: 'context', label: t('Context', '上下文') },
        { id: 'timing', label: t('Timing', '计时') },
        { id: 'options', label: t('Options', '选项') },
      ];
    }
    const { row } = selection;
    if (row.kind === 'system') {
      return [
        ...(!row.isInitialSystem ? [{ id: 'update' as const, label: t('Update', '更新') }] : []),
        { id: 'system-prompt', label: t('System Prompt', '系统提示词') },
        { id: 'tools', label: t('Tools', '工具目录'), count: row.step?.toolCount || undefined },
      ];
    }
    if (row.kind === 'context') {
      return [{ id: 'memory', label: t('Memory Audit', '记忆归因'), count: audits.length || undefined }];
    }
    if (row.kind === 'compacted') {
      return [
        { id: 'overview', label: t('Summary', '概述') },
        { id: 'raw', label: t('Raw Data', '原始数据') },
      ];
    }
    if (row.kind === 'user') {
      return [
        { id: 'overview', label: t('Summary', '概述') },
        { id: 'raw', label: t('Raw Envelope', '原始内容') },
      ];
    }
    if (row.kind === 'message') {
      return [
        { id: 'overview', label: t('Summary', '概述') },
        { id: 'rendered', label: t('Preview', '预览') },
        { id: 'raw', label: t('Raw', '原始内容') },
      ];
    }
    // tool / subtool
    const isCode = row.tool ? Boolean(extractCodeArgument(row.tool)) : false;
    return [
      { id: 'overview', label: t('Summary', '概述') },
      { id: 'input', label: isCode ? t('Code', '代码') : t('Arguments', '参数') },
      { id: 'output', label: t('Result', '结果') },
      { id: 'schema', label: 'Schema' },
      { id: 'timing', label: t('Timing', '计时') },
    ];
  }, [selection, audits.length, zh]);

  const [activeTab, setActiveTab] = useState<DetailTabId>(() => tabs[0]?.id ?? 'overview');

  useEffect(() => {
    if (!tabs.some((item) => item.id === activeTab)) {
      setActiveTab(tabs[0]?.id ?? 'overview');
    }
  }, [selectionKey, tabs, activeTab]);

  // Lazy-fetch tools blob when inspecting tool Schema or system Tools catalog
  const toolsHash = selection.kind === 'row' ? selection.row.step?.blobRefs?.toolsHash : selection.step.blobRefs?.toolsHash;
  useEffect(() => {
    if ((activeTab === 'schema' || activeTab === 'tools') && toolsHash && !blobs[toolsHash]) {
      void onEnsureBlobs([toolsHash]);
    }
  }, [activeTab, toolsHash, blobs, onEnsureBlobs]);

  const parsedToolsCatalog = useMemo(() => {
    if (!toolsHash || !blobs[toolsHash]) return [];
    try {
      const parsed = JSON.parse(blobs[toolsHash]);
      return Array.isArray(parsed) ? parsed as Array<{ name: string; description?: string; parameters?: unknown }> : [];
    } catch {
      return [];
    }
  }, [toolsHash, blobs]);

  const [toolCatalogSearch, setToolCatalogSearch] = useState('');
  const filteredToolsCatalog = useMemo(() => {
    const q = toolCatalogSearch.trim().toLowerCase();
    if (!q) return parsedToolsCatalog;
    return parsedToolsCatalog.filter(
      (item) => item.name.toLowerCase().includes(q) || (item.description ?? '').toLowerCase().includes(q),
    );
  }, [parsedToolsCatalog, toolCatalogSearch]);

  // Header presentation
  const headerInfo = useMemo(() => {
    if (selection.kind === 'request') {
      return {
        icon: <Cpu className="size-3.5 text-accent-fg" aria-hidden />,
        title: t(`Request #${selection.requestNumber}`, `请求 #${selection.requestNumber}`),
        subtitle: selection.step.modelRef,
      };
    }
    const { row } = selection;
    switch (row.kind) {
      case 'system':
        return {
          icon: <Settings2 className="size-3.5 text-fg-muted" aria-hidden />,
          title: row.isInitialSystem ? t('Initial System Prompt', '初始系统提示词') : t('System / Tools Updated', '系统提示词 / 工具更新'),
          subtitle: row.step ? `#${row.step.stepIndex}` : undefined,
        };
      case 'user':
        return { icon: <User className="size-3.5 text-accent-fg" aria-hidden />, title: t('User Input', '用户输入') };
      case 'context':
        return { icon: <Brain className="size-3.5 text-success-fg" aria-hidden />, title: t('Context Recall', '准备与记忆召回') };
      case 'compacted':
        return { icon: <RefreshCw className="size-3.5 text-warning-fg" aria-hidden />, title: row.title };
      case 'message':
        return {
          icon: <Sparkles className="size-3.5 text-accent-fg" aria-hidden />,
          title: row.title,
          subtitle: row.step?.modelRef,
        };
      default:
        return {
          icon: <Wrench className="size-3.5 text-warning-fg" aria-hidden />,
          title: row.tool?.toolName ?? row.title,
          subtitle: row.step ? `#${row.step.stepIndex}` : undefined,
        };
    }
  }, [selection, zh]);

  const cleanUser = useMemo(() => extractCleanUserPrompt(rawUserPrompt), [rawUserPrompt]);

  return (
    <aside
      aria-label={t('Event details', '事件详情')}
      className="flex h-full min-h-0 flex-col overflow-hidden bg-surface-grouped"
    >
      {/* Header */}
      <div className="shrink-0 border-b border-edge-subtle bg-surface-panel px-3.5 pt-2.5 pb-1.5">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {headerInfo.icon}
            <h3 className="truncate text-xs font-semibold text-fg">{headerInfo.title}</h3>
            {headerInfo.subtitle && (
              <span className="truncate rounded bg-surface-grouped px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
                {headerInfo.subtitle}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            title={t('Close inspector', '关闭详情')}
            aria-label={t('Close inspector', '关闭详情')}
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>

        <PageTabs<DetailTabId>
          ariaLabel={t('Detail tabs', '详情标签')}
          items={tabs}
          activeTab={activeTab}
          onChange={setActiveTab}
          scrollActiveIntoView
          className="mx-0 px-0 pb-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          buttonClassName="px-2 py-1 text-xs gap-1"
          countClassName="px-1 py-0 text-[10px]"
        />
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
        {/* === REQUEST SELECTION === */}
        {selection.kind === 'request' && (
          <div className="space-y-3">
            {activeTab === 'overview' && (
              <>
                <section className="rounded-xl border border-edge-subtle bg-surface-panel p-3 text-xs">
                  <dl className="divide-y divide-edge-subtle/60">
                    <div className="flex items-center justify-between py-1.5">
                      <dt className="text-fg-muted">{t('Status', '状态')}</dt>
                      <dd className={cn('font-medium', selection.step.status === 'error' ? 'text-danger-fg' : 'text-success-fg')}>
                        {selection.step.status}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-1.5">
                      <dt className="text-fg-muted">{t('Model', '模型')}</dt>
                      <dd className="font-mono text-fg">{selection.step.modelRef}</dd>
                    </div>
                    <div className="flex items-center justify-between py-1.5">
                      <dt className="text-fg-muted">{t('Duration', '耗时')}</dt>
                      <dd className="font-mono text-fg">
                        {formatDuration(selection.step.durationMs)}
                        {selection.step.tokensPerSec ? ` · ${selection.step.tokensPerSec} tok/s` : ''}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-1.5">
                      <dt className="text-fg-muted">{t('Assistant Output', '助手消息')}</dt>
                      <dd>
                        <button
                          type="button"
                          onClick={() => onSelectRowId(`msg:${selection.step.id}`)}
                          className="inline-flex items-center gap-0.5 font-medium text-accent-fg hover:underline"
                        >
                          <span>{t(`Step #${selection.step.actorStepIndex}`, `第 ${selection.step.actorStepIndex} 步`)}</span>
                          <ChevronRight className="size-3" />
                        </button>
                      </dd>
                    </div>
                  </dl>
                </section>

                {selection.step.promptCache && selection.step.promptCache.changes.length > 0 && (
                  <div className="flex items-start gap-2 rounded-xl bg-warning-soft/80 px-3 py-2 text-xs text-warning-fg">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <div>
                      <div className="font-medium">{t('KV Cache invalidated', 'KV Cache 失效原因')}</div>
                      <code className="font-mono text-[11px]">{selection.step.promptCache.changes.join(', ')}</code>
                    </div>
                  </div>
                )}

                <UsageBreakdownList
                  title={t('This Request', '本次请求用量')}
                  tokens={selection.step.tokens}
                  reasoningTokens={selection.step.reasoningTokens}
                  zh={zh}
                />
              </>
            )}

            {activeTab === 'usage' && (
              <div className="space-y-3">
                <UsageBreakdownList
                  title={t('This Request', '本次请求')}
                  tokens={selection.step.tokens}
                  reasoningTokens={selection.step.reasoningTokens}
                  zh={zh}
                />
                <UsageBreakdownList
                  title={t('Run Cumulative', '本次运行累计')}
                  tokens={selection.step.cumulativeTokens}
                  zh={zh}
                />
              </div>
            )}

            {activeTab === 'context' && (
              <ContextXRayPanel
                step={selection.step}
                allSteps={allSteps}
                blobs={blobs}
                onEnsureBlobs={onEnsureBlobs}
              />
            )}

            {activeTab === 'timing' && <TimingMetricsList step={selection.step} zh={zh} />}

            {activeTab === 'options' && (
              selection.step.requestOptions && Object.keys(selection.step.requestOptions).length > 0 ? (
                <JsonTree data={selection.step.requestOptions} label={t('Request Options', '请求选项')} defaultExpandDepth={3} />
              ) : (
                <div className="rounded-xl border border-edge-subtle bg-surface-panel p-6 text-center text-xs text-fg-subtle">
                  {t('No explicit request options recorded for this call.', '本次请求未记录额外参数选项。')}
                </div>
              )
            )}
          </div>
        )}

        {/* === ROW SELECTION: SYSTEM === */}
        {selection.kind === 'row' && selection.row.kind === 'system' && selection.row.step && (
          <div className="space-y-3">
            {activeTab === 'update' && (
              <TurnDiffPanel steps={allSteps} currentStep={selection.row.step} blobs={blobs} />
            )}
            {activeTab === 'system-prompt' && (
              <SystemPromptInspector
                step={selection.row.step}
                blobs={blobs}
                onJumpToDiff={!selection.row.isInitialSystem ? () => setActiveTab('update') : undefined}
              />
            )}
            {activeTab === 'tools' && (
              <div className="space-y-2.5">
                <input
                  type="text"
                  value={toolCatalogSearch}
                  onChange={(e) => setToolCatalogSearch(e.target.value)}
                  placeholder={t('Filter tools…', '搜索工具名称或描述…')}
                  className="w-full rounded-lg border border-edge-subtle bg-surface-panel px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-1 focus:ring-accent"
                />
                {filteredToolsCatalog.length === 0 ? (
                  <p className="rounded-xl border border-edge-subtle bg-surface-panel p-6 text-center text-xs text-fg-subtle">
                    {t('No tools captured for this request.', '本次请求未捕获工具目录。')}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {filteredToolsCatalog.map((tool) => (
                      <details key={tool.name} className="rounded-xl border border-edge-subtle bg-surface-panel px-3 py-2 text-xs">
                        <summary className="cursor-pointer font-mono font-semibold text-fg">
                          {tool.name}
                          {tool.description && (
                            <span className="ml-2 font-sans font-normal text-fg-muted">
                              {tool.description.slice(0, 80)}
                            </span>
                          )}
                        </summary>
                        <div className="mt-2">
                          <JsonTree data={tool.parameters ?? tool} label={`${tool.name} Schema`} defaultExpandDepth={2} />
                        </div>
                      </details>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* === ROW SELECTION: USER === */}
        {selection.kind === 'row' && selection.row.kind === 'user' && (
          <div className="space-y-3">
            {activeTab === 'overview' && (
              <section className="rounded-xl border border-edge-subtle bg-surface-panel p-3.5 text-sm leading-relaxed text-fg">
                <p className="whitespace-pre-wrap break-words">{cleanUser.cleanText || selection.row.summary}</p>
              </section>
            )}
            {activeTab === 'raw' && (
              <pre className="overflow-auto whitespace-pre-wrap break-words rounded-xl border border-edge-subtle bg-surface-panel p-3 font-mono text-xs leading-5 text-fg-muted">
                {rawUserPrompt || selection.row.summary}
              </pre>
            )}
          </div>
        )}

        {/* === ROW SELECTION: CONTEXT (MEMORY AUDIT) === */}
        {selection.kind === 'row' && selection.row.kind === 'context' && (
          <MemoryAuditPanel audits={audits} />
        )}

        {/* === ROW SELECTION: COMPACTED === */}
        {selection.kind === 'row' && selection.row.kind === 'compacted' && (
          <div className="space-y-3">
            {activeTab === 'overview' && (
              <section className="space-y-2 rounded-xl border border-edge-subtle bg-surface-panel p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-warning-fg">{selection.row.title}</span>
                  <span className="font-mono text-fg-subtle">{formatDuration(selection.row.durationMs)}</span>
                </div>
                <p className="leading-relaxed text-fg-muted">{selection.row.summary}</p>
              </section>
            )}
            {activeTab === 'raw' && (
              <JsonTree data={selection.row.span?.attributes ?? selection.row} label={t('Span Attributes', '原始事件属性')} defaultExpandDepth={3} />
            )}
          </div>
        )}

        {/* === ROW SELECTION: MESSAGE (ASSISTANT STEP) === */}
        {selection.kind === 'row' && selection.row.kind === 'message' && selection.row.step && (
          <div className="space-y-3">
            {activeTab === 'overview' && (
              <>
                <section className="rounded-xl border border-edge-subtle bg-surface-panel p-3 text-xs">
                  <dl className="divide-y divide-edge-subtle/60">
                    {selection.row.requestBoundary && (
                      <div className="flex items-center justify-between py-1.5">
                        <dt className="text-fg-muted">{t('Source', '所属请求')}</dt>
                        <dd>
                          <button
                            type="button"
                            onClick={() => onSelectRequest(selection.row.step!.id)}
                            className="inline-flex items-center gap-0.5 font-medium text-accent-fg hover:underline"
                          >
                            <span>{t(`Request #${selection.row.requestBoundary.requestNumber}`, `请求 #${selection.row.requestBoundary.requestNumber}`)}</span>
                            <ChevronRight className="size-3" />
                          </button>
                        </dd>
                      </div>
                    )}
                    <div className="flex items-center justify-between py-1.5">
                      <dt className="text-fg-muted">{t('Status', '状态')}</dt>
                      <dd className={cn('font-medium', selection.row.isError ? 'text-danger-fg' : 'text-success-fg')}>
                        {selection.row.status}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-1.5">
                      <dt className="text-fg-muted">{t('Tokens', 'Token')}</dt>
                      <dd className="font-mono text-fg">
                        {formatTokens(selection.row.step.tokens.totalInput)} in → {formatTokens(selection.row.step.tokens.output)} out
                        {selection.row.step.tokens.cacheRead > 0 && (
                          <span className="ml-1.5 text-success-fg">⚡{selection.row.step.tokens.cacheHitRate}%</span>
                        )}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-1.5">
                      <dt className="text-fg-muted">{t('Timing', '计时')}</dt>
                      <dd className="font-mono text-fg">
                        {formatDuration(selection.row.step.durationMs)}
                        {selection.row.step.ttftMs !== undefined && ` · TTFT ${formatDuration(selection.row.step.ttftMs)}`}
                        {selection.row.step.tokensPerSec !== undefined && ` · ${selection.row.step.tokensPerSec} tok/s`}
                      </dd>
                    </div>
                  </dl>
                </section>

                {selection.row.step.thinkingText && (
                  <details open className="rounded-xl border border-edge-subtle bg-surface-panel p-3">
                    <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-accent-fg">
                      <Sparkles className="size-3.5" aria-hidden />
                      <span>{t('Thinking', '思考')}</span>
                      <span className="font-mono text-[10px] font-normal text-fg-subtle">
                        ~{formatTokens(selection.row.step.reasoningTokens ?? Math.ceil(selection.row.step.thinkingText.length / 4))} tok
                      </span>
                    </summary>
                    <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface-grouped p-2.5 font-mono text-[11px] leading-5 text-fg-muted">
                      {selection.row.step.thinkingText}
                    </pre>
                  </details>
                )}

                {selection.row.step.pairedTools.length > 0 && (
                  <section className="space-y-1.5 rounded-xl border border-edge-subtle bg-surface-panel p-3">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-fg-muted">
                      <Wrench className="size-3" aria-hidden />
                      <span>{t('Tool Calls', '本步工具调用')} ({selection.row.step.pairedTools.length})</span>
                    </div>
                    <div className="space-y-1">
                      {selection.row.step.pairedTools.map((tool) => (
                        <button
                          key={tool.toolCallId}
                          type="button"
                          onClick={() => onSelectRowId(`tool:${tool.toolCallId}`)}
                          className="flex w-full items-center justify-between gap-2 rounded-lg bg-surface-grouped/75 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-surface-hover"
                        >
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            {tool.status === 'error'
                              ? <XCircle className="size-3.5 shrink-0 text-danger-fg" />
                              : <CheckCircle2 className="size-3.5 shrink-0 text-success-fg" />}
                            <span className="truncate font-mono font-medium text-fg">{tool.toolName}</span>
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-fg-subtle">
                            {formatDuration(tool.durationMs)}
                            <ChevronRight className="size-3" />
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {selection.row.step.assistantText && (
                  <section className="rounded-xl border border-edge-subtle bg-surface-panel p-3.5">
                    <div className="mb-1.5 text-[11px] font-medium text-fg-subtle">{t('Output', '输出正文')}</div>
                    <div className="max-h-96 overflow-auto text-sm text-fg">
                      <MarkdownView content={selection.row.step.assistantText} compact breaks />
                    </div>
                  </section>
                )}
              </>
            )}

            {activeTab === 'rendered' && (
              <section className="rounded-xl border border-edge-subtle bg-surface-panel p-3.5 text-sm text-fg">
                {selection.row.step.assistantText ? (
                  <MarkdownView content={selection.row.step.assistantText} compact breaks />
                ) : (
                  <p className="text-xs text-fg-subtle">{t('No assistant text (tool calls only).', '无正文输出（仅工具调用）。')}</p>
                )}
              </section>
            )}

            {activeTab === 'raw' && (
              <JsonTree data={selection.row.step.outputBlocks} label={t('Raw Output Blocks', '原始输出块')} defaultExpandDepth={3} />
            )}
          </div>
        )}

        {/* === ROW SELECTION: TOOL / SUBTOOL === */}
        {selection.kind === 'row' && (selection.row.kind === 'tool' || selection.row.kind === 'subtool') && selection.row.tool && (
          <div className="space-y-3">
            {activeTab === 'overview' && (
              <>
                <section className="rounded-xl border border-edge-subtle bg-surface-panel p-3 text-xs">
                  <dl className="divide-y divide-edge-subtle/60">
                    {selection.row.step && (
                      <div className="flex items-center justify-between py-1.5">
                        <dt className="text-fg-muted">{t('Hierarchy', '层级')}</dt>
                        <dd className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectRowId(`msg:${selection.row.step!.id}`)}
                            className="inline-flex items-center gap-0.5 font-medium text-accent-fg hover:underline"
                          >
                            <span>{t('Assistant message', '助手消息')}</span>
                            <ChevronRight className="size-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectRequest(selection.row.step!.id)}
                            className="inline-flex items-center gap-0.5 text-fg-muted hover:text-fg hover:underline"
                          >
                            <span>{t(`Request #${selection.row.step.stepIndex}`, `请求 #${selection.row.step.stepIndex}`)}</span>
                            <ChevronRight className="size-3" />
                          </button>
                        </dd>
                      </div>
                    )}
                    <div className="flex items-center justify-between py-1.5">
                      <dt className="text-fg-muted">{t('Status', '状态')}</dt>
                      <dd className={cn('font-medium', selection.row.tool.status === 'error' ? 'text-danger-fg' : 'text-success-fg')}>
                        {selection.row.tool.status}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-1.5">
                      <dt className="text-fg-muted">{t('Duration', '耗时')}</dt>
                      <dd className="font-mono text-fg">{formatDuration(selection.row.tool.durationMs)}</dd>
                    </div>
                    {selection.row.tool.subagentGroupId && (
                      <div className="flex items-center justify-between py-1.5">
                        <dt className="text-fg-muted">{t('Subagent', '子 Agent')}</dt>
                        <dd>
                          <button
                            type="button"
                            onClick={() => onInspectSubagent(selection.row.tool!.subagentGroupId!)}
                            className="inline-flex items-center gap-1 font-medium text-accent-fg hover:underline"
                          >
                            <GitBranch className="size-3" />
                            <span>{t('Inspect subagent', '查看子 Agent 链路')}</span>
                            <ArrowUpRight className="size-3" />
                          </button>
                        </dd>
                      </div>
                    )}
                  </dl>
                </section>

                {/* Quick previews of Arguments & Result */}
                {(() => {
                  const codeArg = extractCodeArgument(selection.row.tool!);
                  return codeArg ? (
                    <CodeSourceView code={codeArg.code} title={t('Code', '代码')} rawArgs={selection.row.tool!.arguments} />
                  ) : (
                    <JsonTree data={selection.row.tool!.arguments ?? {}} label={t('Arguments', '调用参数')} defaultExpandDepth={2} />
                  );
                })()}

                {selection.row.tool.result !== undefined && (
                  (() => {
                    const textRes = extractToolTextResult(selection.row.tool!.result);
                    return textRes !== undefined ? (
                      <section className="overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel">
                        <div className="flex items-center justify-between border-b border-edge-subtle/70 px-3 py-1.5 text-[11px] font-medium text-fg-subtle">
                          <span>{t('Result', '返回结果')}</span>
                          {selection.row.tool!.resultRawBytes !== undefined && (
                            <span className="font-mono text-[10px]">{formatBytes(selection.row.tool!.resultRawBytes)}</span>
                          )}
                        </div>
                        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[11px] leading-5 text-fg">
                          {textRes}
                        </pre>
                      </section>
                    ) : (
                      <JsonTree data={selection.row.tool!.result} label={t('Result', '返回结果')} defaultExpandDepth={2} />
                    );
                  })()
                )}
              </>
            )}

            {activeTab === 'input' && (
              (() => {
                const codeArg = extractCodeArgument(selection.row.tool!);
                return codeArg ? (
                  <CodeSourceView code={codeArg.code} title={t('Source Code', '源码')} rawArgs={selection.row.tool!.arguments} />
                ) : (
                  <JsonTree data={selection.row.tool!.arguments ?? {}} label={t('Arguments JSON', '参数 JSON')} defaultExpandDepth={3} />
                );
              })()
            )}

            {activeTab === 'output' && (
              <div className="space-y-3">
                {(() => {
                  const textRes = extractToolTextResult(selection.row.tool!.result);
                  return (
                    <>
                      {textRes !== undefined && (
                        <section className="overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel">
                          <div className="border-b border-edge-subtle/70 px-3 py-1.5 text-[11px] font-medium text-fg-subtle">
                            {t('Rendered Result', '渲染结果')}
                          </div>
                          <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[11px] leading-5 text-fg">
                            {textRes}
                          </pre>
                        </section>
                      )}
                      <JsonTree data={selection.row.tool!.result ?? null} label={t('Raw Result JSON', '原始结果 JSON')} defaultExpandDepth={3} />
                    </>
                  );
                })()}
              </div>
            )}

            {activeTab === 'schema' && (
              (() => {
                const schema = findToolSchemaInBlobs(selection.row.step, selection.row.tool!.toolName, blobs);
                return schema ? (
                  <JsonTree data={schema} label={`${selection.row.tool!.toolName} Schema`} defaultExpandDepth={3} />
                ) : (
                  <div className="rounded-xl border border-edge-subtle bg-surface-panel p-6 text-center text-xs text-fg-subtle">
                    {t('Tool schema not captured for this step.', '该步骤未捕获此工具的 Schema。')}
                  </div>
                );
              })()
            )}

            {activeTab === 'timing' && (
              <section className="rounded-xl border border-edge-subtle bg-surface-panel p-3">
                <dl className="divide-y divide-edge-subtle/60 font-mono text-[11px]">
                  <div className="flex items-center justify-between py-1.5">
                    <dt className="font-sans text-fg-muted">{t('Started at', '开始时间')}</dt>
                    <dd className="text-fg">
                      {selection.row.tool.startedAt
                        ? new Date(selection.row.tool.startedAt).toLocaleTimeString(undefined, { hour12: false, fractionalSecondDigits: 3 })
                        : '—'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-1.5">
                    <dt className="font-sans text-fg-muted">{t('Duration', '耗时')}</dt>
                    <dd className="font-semibold text-fg">{formatDuration(selection.row.tool.durationMs)}</dd>
                  </div>
                  <div className="flex items-center justify-between py-1.5">
                    <dt className="font-sans text-fg-muted">{t('Input / Output bytes', '输入 / 输出字节')}</dt>
                    <dd className="text-fg">
                      {formatBytes(selection.row.tool.inputRawBytes)} / {formatBytes(selection.row.tool.resultRawBytes)}
                    </dd>
                  </div>
                </dl>
              </section>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
