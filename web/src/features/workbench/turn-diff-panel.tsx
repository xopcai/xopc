import { AlertTriangle, ArrowRight, CheckCircle2, GitCompare } from 'lucide-react';
import { useMemo, useState } from 'react';

import { PopoverSelect } from '@/components/ui/popover-select';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { computeLineDiff, formatTokens, type ProjectedModelStep } from './workbench-projection';

export function TurnDiffPanel({
  steps,
  currentStep,
  blobs,
}: {
  steps: ProjectedModelStep[];
  currentStep: ProjectedModelStep;
  blobs: Record<string, string>;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = (en: string, cn: string) => (zh ? cn : en);

  const currentIdx = Math.max(0, steps.findIndex((s) => s.id === currentStep.id));
  const defaultFromId = steps[Math.max(0, currentIdx - 1)]?.id ?? steps[0]?.id ?? '';
  const [fromId, setFromId] = useState(defaultFromId);
  const [toId, setToId] = useState(currentStep.id);

  const fromStep = steps.find((s) => s.id === fromId) ?? steps[0];
  const toStep = steps.find((s) => s.id === toId) ?? currentStep;

  const stepOptions = steps.map((s) => ({
    value: s.id,
    label: `Step #${s.stepIndex} · ${formatTokens(s.tokens.totalInput)} in → ${formatTokens(s.tokens.output)} out`,
  }));

  const stableDiff = useMemo(() => {
    if (!fromStep || !toStep) return [];
    const hA = fromStep.blobRefs?.stablePromptHash;
    const hB = toStep.blobRefs?.stablePromptHash;
    if (!hA || !hB || hA === hB) return [];
    return computeLineDiff(blobs[hA] ?? '', blobs[hB] ?? '');
  }, [fromStep, toStep, blobs]);

  const dynamicDiff = useMemo(() => {
    if (!fromStep || !toStep) return [];
    const hA = fromStep.blobRefs?.dynamicPromptHash;
    const hB = toStep.blobRefs?.dynamicPromptHash;
    if (hA === hB) return [];
    return computeLineDiff(hA ? (blobs[hA] ?? '') : '', hB ? (blobs[hB] ?? '') : '');
  }, [fromStep, toStep, blobs]);

  if (steps.length < 2 || !fromStep || !toStep) {
    return (
      <div className="rounded-2xl bg-surface-panel p-8 text-center text-sm text-fg-subtle shadow-surface">
        <GitCompare className="mx-auto mb-2.5 size-6 opacity-60" aria-hidden />
        {t('At least 2 model steps are needed to compare step-to-step changes.', '至少需要 2 轮模型调用才能对比步骤间的 Prompt 与上下文差异。')}
      </div>
    );
  }

  const stableChanged = fromStep.blobRefs?.stablePromptHash !== toStep.blobRefs?.stablePromptHash;
  const dynamicChanged = fromStep.blobRefs?.dynamicPromptHash !== toStep.blobRefs?.dynamicPromptHash;
  const toolsChanged = fromStep.blobRefs?.toolsHash !== toStep.blobRefs?.toolsHash;
  const inputDelta = toStep.tokens.totalInput - fromStep.tokens.totalInput;

  const fromHashes = new Set((fromStep.blobRefs?.messages ?? []).map((m) => m.hash));
  const addedMessages = (toStep.blobRefs?.messages ?? []).filter((m) => !fromHashes.has(m.hash));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2.5 rounded-2xl bg-surface-panel p-3.5 shadow-surface">
        <div className="min-w-[14rem] flex-1">
          <PopoverSelect value={fromStep.id} onChange={setFromId} allowEmpty={false} placeholder="From step" options={stepOptions} />
        </div>
        <ArrowRight className="size-4 shrink-0 text-fg-subtle" aria-hidden />
        <div className="min-w-[14rem] flex-1">
          <PopoverSelect value={toStep.id} onChange={setToId} allowEmpty={false} placeholder="To step" options={stepOptions} />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <div className="rounded-2xl bg-surface-panel p-3.5 text-xs shadow-surface">
          <div className="text-fg-subtle">{t('Stable Prompt', '稳定区 Prompt')}</div>
          <div className={cn('mt-1.5 flex items-center gap-1.5 font-medium', stableChanged ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400')}>
            {stableChanged ? <AlertTriangle className="size-3.5" /> : <CheckCircle2 className="size-3.5" />}
            {stableChanged ? t('Changed', '有变化（缓存失效）') : t('Identical', '完全一致')}
          </div>
        </div>
        <div className="rounded-2xl bg-surface-panel p-3.5 text-xs shadow-surface">
          <div className="text-fg-subtle">{t('Dynamic Suffix', '动态区 Prompt')}</div>
          <div className={cn('mt-1.5 font-medium', dynamicChanged ? 'text-accent-fg' : 'text-emerald-600 dark:text-emerald-400')}>
            {dynamicChanged ? t('Updated', '有更新') : t('Unchanged', '无变化')}
          </div>
        </div>
        <div className="rounded-2xl bg-surface-panel p-3.5 text-xs shadow-surface">
          <div className="text-fg-subtle">{t('Tool Schemas', '工具定义集')}</div>
          <div className={cn('mt-1.5 font-medium', toolsChanged ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400')}>
            {toolsChanged ? t('Changed', '有变更') : t('Unchanged', '完全一致')}
          </div>
        </div>
        <div className="rounded-2xl bg-surface-panel p-3.5 text-xs shadow-surface">
          <div className="text-fg-subtle">{t('Input Token Delta', '输入 Token 增量')}</div>
          <div className="mt-1.5 font-mono font-semibold text-fg">
            {inputDelta >= 0 ? `+${formatTokens(inputDelta)}` : formatTokens(inputDelta)}
            <span className="ml-1.5 font-sans font-normal text-fg-subtle">({addedMessages.length} {t('msgs', '条')})</span>
          </div>
        </div>
      </div>

      {addedMessages.length > 0 && (
        <section className="space-y-2 rounded-2xl bg-surface-panel p-4 shadow-surface">
          <h3 className="text-xs font-semibold text-fg">
            {t('New Messages Added Between Steps', '两步之间新增的入模消息')} ({addedMessages.length})
          </h3>
          <div className="space-y-1.5">
            {addedMessages.map((msg) => (
              <div key={`${msg.index}-${msg.hash}`} className="flex items-center gap-2 rounded-xl bg-surface-grouped px-3 py-2 text-xs">
                <span className="shrink-0 rounded-md bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                  + {msg.role}{msg.toolName ? `:${msg.toolName}` : ''}
                </span>
                <span className="min-w-0 flex-1 truncate text-fg-muted">{msg.preview || '(structured)'}</span>
                <span className="shrink-0 font-mono text-[11px] text-fg-subtle">+{formatTokens(msg.estimatedTokens)}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {stableDiff.length > 0 && (
        <section className="space-y-1.5">
          <h3 className="px-1 text-xs font-medium text-amber-700 dark:text-amber-300">{t('Stable Prefix Line Diff', '稳定区 Prompt 行级差异')}</h3>
          <pre className="max-h-72 overflow-auto rounded-2xl bg-surface-panel p-3.5 font-mono text-xs leading-5 shadow-surface">
            {stableDiff.filter((line) => line.kind !== 'same').map((line, idx) => (
              <div key={idx} className={cn('rounded-sm px-1.5', line.kind === 'add' ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/12 text-rose-700 dark:text-rose-300')}>
                {line.kind === 'add' ? '+ ' : '- '}{line.text}
              </div>
            ))}
          </pre>
        </section>
      )}

      {dynamicDiff.length > 0 && (
        <section className="space-y-1.5">
          <h3 className="px-1 text-xs font-medium text-accent-fg">{t('Dynamic Suffix Line Diff', '动态区 Prompt 行级差异')}</h3>
          <pre className="max-h-72 overflow-auto rounded-2xl bg-surface-panel p-3.5 font-mono text-xs leading-5 shadow-surface">
            {dynamicDiff.filter((line) => line.kind !== 'same').map((line, idx) => (
              <div key={idx} className={cn('rounded-sm px-1.5', line.kind === 'add' ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/12 text-rose-700 dark:text-rose-300')}>
                {line.kind === 'add' ? '+ ' : '- '}{line.text}
              </div>
            ))}
          </pre>
        </section>
      )}
    </div>
  );
}
