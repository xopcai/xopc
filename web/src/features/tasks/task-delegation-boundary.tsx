import type { TaskContract, TaskForbiddenAction } from '@xopcai/gateway-contract';
import { Moon, ShieldCheck } from 'lucide-react';

import { formatMediumDateTime } from '@/lib/date-formatters';

function formatForbiddenAction(action: TaskForbiddenAction, zh: boolean): string {
  const map: Record<TaskForbiddenAction, [string, string]> = {
    send_message: ['不发群消息', 'No messages'],
    send_email: ['不发邮件', 'No emails'],
    write_external_doc: ['不改外部文档', 'No external doc edits'],
    git_push: ['不推送代码', 'No git push'],
    delete_files: ['不删除文件', 'No file deletion'],
    payment: ['不触发付款', 'No payments'],
  };
  return map[action][zh ? 0 : 1];
}

function formatBudgetLimit(
  budget: NonNullable<NonNullable<TaskContract['delegationPolicy']>['budget']>,
  zh: boolean,
): string | undefined {
  const parts: string[] = [];
  if (budget.maxCostMicrousd != null) {
    const usd = budget.maxCostMicrousd / 1_000_000;
    parts.push(`$${usd >= 1 ? usd.toFixed(usd % 1 === 0 ? 0 : 2) : usd.toFixed(2)}`);
  }
  if (budget.maxDurationMs != null) {
    const hours = budget.maxDurationMs / 3_600_000;
    const label = Number.isInteger(hours) ? `${hours}` : hours.toFixed(1);
    parts.push(zh ? `最长 ${label} 小时` : `Up to ${label}h`);
  }
  if (parts.length === 0) return undefined;
  const pct = Math.round((budget.handoffRatio ?? 0.8) * 100);
  return zh
    ? `${parts.join(' · ')}（达 ${pct}% 先交阶段稿，不超支）`
    : `${parts.join(' · ')} (hands off draft at ${pct}%)`;
}

export function TaskDelegationBoundary({
  contract,
  dueAt,
  language,
}: {
  contract?: TaskContract;
  dueAt?: number;
  language: 'zh' | 'en';
}) {
  const policy = contract?.delegationPolicy;
  if (!policy) return null;
  const isOvernight = policy.executionMode === 'overnight';
  const budgetText = policy.budget ? formatBudgetLimit(policy.budget, language === 'zh') : undefined;
  const forbidden = policy.forbidden ?? [];
  const stageAllExternal = policy.scope?.outboxPolicy === 'stage_all_external';
  if (!isOvernight && !budgetText && forbidden.length === 0 && !stageAllExternal) return null;

  const zh = language === 'zh';
  const redlines = [
    ...forbidden.map(item => formatForbiddenAction(item, zh)),
    ...(stageAllExternal ? [zh ? '外发内容先存待确认草稿' : 'External sends staged as drafts'] : []),
  ];

  return (
    <section
      data-task-section="delegation-boundary"
      className="space-y-3 rounded-2xl border border-edge bg-surface-panel p-4 sm:p-5"
    >
      <div className="flex items-center gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-fg" aria-hidden>
          {isOvernight ? <Moon className="size-4" /> : <ShieldCheck className="size-4" />}
        </span>
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-fg">
            {isOvernight ? (zh ? '过夜委托边界' : 'Overnight delegation') : (zh ? '委托执行边界' : 'Delegation boundaries')}
          </h2>
          <p className="mt-0.5 text-xs text-fg-muted">
            {isOvernight
              ? (zh ? '按以下边界自主推进，本机防睡眠保活' : 'Runs autonomously within these boundaries with sleep protection.')
              : (zh ? '系统在执行边界内推进，不越权操作' : 'Runs strictly within these boundaries.')}
          </p>
        </div>
      </div>

      <dl className="grid gap-2 rounded-xl border border-edge-subtle bg-surface-grouped px-3.5 py-3 text-xs">
        {dueAt != null ? (
          <div className="flex items-baseline justify-between gap-3">
            <dt className="shrink-0 text-fg-subtle">{zh ? '交付时间' : 'Due by'}</dt>
            <dd className="text-right font-medium text-fg">{formatMediumDateTime(dueAt, language)}</dd>
          </div>
        ) : null}
        {budgetText ? (
          <div className="flex items-baseline justify-between gap-3">
            <dt className="shrink-0 text-fg-subtle">{zh ? '预算上限' : 'Budget cap'}</dt>
            <dd className="text-right font-medium text-fg">{budgetText}</dd>
          </div>
        ) : null}
        {redlines.length > 0 ? (
          <div className="flex items-baseline justify-between gap-3">
            <dt className="shrink-0 text-fg-subtle">{zh ? '安全红线' : 'Safety rules'}</dt>
            <dd className="text-right font-medium text-fg">{redlines.join(zh ? '、' : ', ')}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}
