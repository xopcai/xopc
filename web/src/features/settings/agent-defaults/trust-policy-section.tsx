import { useEffect, useState } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

type UserTrustLevel = 'observe' | 'suggest' | 'confirm' | 'auto';
type ApprovalTier = 'ask' | 'auto' | 'full';

interface TrustPolicyPayload {
  defaultActionLevel: UserTrustLevel;
  defaultApprovalTier: ApprovalTier;
  nativeSandboxAvailable?: boolean;
}

const TRUST_LEVEL_OPTIONS: ReadonlyArray<{
  id: UserTrustLevel;
  zhLabel: string;
  enLabel: string;
  zhHint: string;
  enHint: string;
}> = [
  { id: 'observe', zhLabel: '仅观察', enLabel: 'Observe', zhHint: '仅观察上下文，不主动操作。', enHint: 'Observe context only without initiating actions.' },
  { id: 'suggest', zhLabel: '仅建议', enLabel: 'Suggest', zhHint: '仅提供建议，由你决定执行。', enHint: 'Suggest actions and let you decide.' },
  { id: 'confirm', zhLabel: '执行前确认', enLabel: 'Confirm', zhHint: '涉及变更或外部操作前先确认。', enHint: 'Ask before mutating or external actions.' },
  { id: 'auto', zhLabel: '边界内自动', enLabel: 'Auto', zhHint: '在已授权范围内自动执行。', enHint: 'Act automatically within authorized boundaries.' },
];

const APPROVAL_TIER_OPTIONS: ReadonlyArray<{
  id: ApprovalTier;
  zhLabel: string;
  enLabel: string;
  zhHint: string;
  enHint: string;
}> = [
  { id: 'ask', zhLabel: '谨慎确认', enLabel: 'Ask for approval', zhHint: '高风险命令或修改工作区外内容前询问。', enHint: 'Ask before risky commands or edits outside the workspace.' },
  { id: 'auto', zhLabel: '替我审批', enLabel: 'Approve for me', zhHint: '常规操作自动放行，高风险或外部写入时询问。', enHint: 'Auto-allow routine actions; ask on high-risk or external writes.' },
  { id: 'full', zhLabel: '完全放行', enLabel: 'Full access', zhHint: '策略允许时跳过审批提示。', enHint: 'Skip approval prompts when tool policy permits.' },
];

const STICKY_TIER_STORAGE_KEY = 'xopc:last-approval-tier';

function syncStickyApprovalTier(tier?: ApprovalTier): void {
  if (!tier) return;
  try {
    window.localStorage.setItem(STICKY_TIER_STORAGE_KEY, tier);
  } catch {
    // Ignore storage unavailability.
  }
}

export function TrustPolicySection({ zh }: { zh: boolean }) {
  const [policy, setPolicy] = useState<TrustPolicyPayload | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void fetchJson<{ ok: boolean; payload?: TrustPolicyPayload }>(apiUrl('/api/settings/trust-policy'))
        .then((res) => {
          if (!cancelled && res.ok && res.payload) {
            setPolicy(res.payload);
            syncStickyApprovalTier(res.payload.defaultApprovalTier);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setPolicy((prev) => prev ?? { defaultActionLevel: 'confirm', defaultApprovalTier: 'auto' });
          }
        });
    };
    load();
    window.addEventListener('trust-policy-updated', load);
    return () => {
      cancelled = true;
      window.removeEventListener('trust-policy-updated', load);
    };
  }, []);

  const updatePolicy = async (patch: Partial<TrustPolicyPayload>) => {
    if (!policy || saving) return;
    setSaving(true);
    setError(null);
    const previous = policy;
    setPolicy({ ...policy, ...patch });
    try {
      const res = await fetchJson<{ ok: boolean; payload?: TrustPolicyPayload }>(
        apiUrl('/api/settings/trust-policy'),
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        },
      );
      if (res.ok && res.payload) {
        setPolicy(res.payload);
        syncStickyApprovalTier(res.payload.defaultApprovalTier);
      }
    } catch (err) {
      setPolicy(previous);
      setError(err instanceof Error ? err.message : (zh ? '保存失败，请重试' : 'Failed to save policy'));
    } finally {
      setSaving(false);
    }
  };

  if (!policy) {
    return (
      <section className="rounded-xl bg-surface-hover/20 p-5" aria-busy="true">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="mt-1.5 h-4 w-64 max-w-full" />
        <div className="mt-4 divide-y divide-edge-subtle">
          <div className="flex flex-col gap-2.5 py-3 first:pt-0 md:flex-row md:items-center md:justify-between">
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-3.5 w-52 max-w-full" />
            </div>
            <Skeleton className="h-8 w-56 rounded-lg" />
          </div>
          <div className="flex flex-col gap-2.5 py-3 last:pb-0 md:flex-row md:items-center md:justify-between">
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-3.5 w-48 max-w-full" />
            </div>
            <Skeleton className="h-8 w-72 rounded-lg" />
          </div>
        </div>
      </section>
    );
  }

  const activeTierMeta = APPROVAL_TIER_OPTIONS.find((item) => item.id === policy.defaultApprovalTier) ?? APPROVAL_TIER_OPTIONS[1];
  const activeTrustMeta = TRUST_LEVEL_OPTIONS.find((item) => item.id === policy.defaultActionLevel) ?? TRUST_LEVEL_OPTIONS[2];

  return (
    <section className="rounded-xl bg-surface-hover/20 p-5">
      <div>
        <h2 className="text-base font-semibold text-fg">
          {zh ? '默认授权' : 'Default authorization'}
        </h2>
        <p className="mt-1 text-sm text-fg-muted">
          {zh
            ? '控制对话审批与主动任务的默认权限。'
            : 'Control default permissions for chats and proactive tasks.'}
        </p>
      </div>

      <div className="mt-4 divide-y divide-edge-subtle">
        <div className="flex flex-col gap-2.5 py-3 first:pt-0 md:flex-row md:items-center md:justify-between md:gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-fg">
              {zh ? '对话审批' : 'Chat approval'}
            </p>
            <p className="mt-0.5 text-xs text-fg-subtle">
              {zh ? activeTierMeta.zhHint : activeTierMeta.enHint}
            </p>
          </div>
          <SlidingTabList
            className="inline-flex w-fit max-w-full shrink-0 flex-wrap gap-0.5 rounded-lg bg-surface-base p-1"
            role="group"
            aria-label={zh ? '对话审批' : 'Chat approval'}
            indicatorClassName="rounded-md bg-surface-panel shadow-surface"
          >
            {APPROVAL_TIER_OPTIONS.map((option) => {
              const selected = policy.defaultApprovalTier === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={saving}
                  onClick={() => void updatePolicy({ defaultApprovalTier: option.id })}
                  className={cn(
                    'whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                    selected
                      ? option.id === 'full'
                        ? 'bg-surface-panel text-warning-fg shadow-surface'
                        : 'bg-surface-panel text-fg shadow-surface'
                      : 'text-fg-muted hover:text-fg',
                  )}
                >
                  {zh ? option.zhLabel : option.enLabel}
                </button>
              );
            })}
          </SlidingTabList>
        </div>

        <div className="flex flex-col gap-2.5 py-3 last:pb-0 md:flex-row md:items-center md:justify-between md:gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-fg">
              {zh ? '主动任务' : 'Proactive tasks'}
            </p>
            <p className="mt-0.5 text-xs text-fg-subtle">
              {zh ? activeTrustMeta.zhHint : activeTrustMeta.enHint}
            </p>
          </div>
          <SlidingTabList
            className="inline-flex w-fit max-w-full shrink-0 flex-wrap gap-0.5 rounded-lg bg-surface-base p-1"
            role="group"
            aria-label={zh ? '主动任务' : 'Proactive tasks'}
            indicatorClassName="rounded-md bg-surface-panel shadow-surface"
          >
            {TRUST_LEVEL_OPTIONS.map((option) => {
              const selected = policy.defaultActionLevel === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={saving}
                  onClick={() => void updatePolicy({ defaultActionLevel: option.id })}
                  className={cn(
                    'whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                    selected ? 'bg-surface-panel text-fg shadow-surface' : 'text-fg-muted hover:text-fg',
                  )}
                >
                  {zh ? option.zhLabel : option.enLabel}
                </button>
              );
            })}
          </SlidingTabList>
        </div>
      </div>

      {error ? (
        <div role="alert" className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg">
          {error}
        </div>
      ) : null}
    </section>
  );
}
