import { ShieldCheck } from 'lucide-react';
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
  { id: 'observe', zhLabel: '仅观察', enLabel: 'Observe', zhHint: '仅记录上下文，不主动发起操作。', enHint: 'Observe context only; do not propose or initiate actions.' },
  { id: 'suggest', zhLabel: '仅建议', enLabel: 'Suggest', zhHint: '给出建议与方案，由你决定是否执行。', enHint: 'Explain recommendations and let you decide.' },
  { id: 'confirm', zhLabel: '执行前确认', enLabel: 'Confirm', zhHint: '准备行动方案，涉及变更或外部操作前先请求确认。', enHint: 'Prepare actions and request confirmation before mutating or external steps.' },
  { id: 'auto', zhLabel: '边界内自动', enLabel: 'Auto', zhHint: '在已授权且可恢复的范围内自动执行。', enHint: 'Act automatically within already-authorized, recoverable boundaries.' },
];

const APPROVAL_TIER_OPTIONS: ReadonlyArray<{
  id: ApprovalTier;
  zhLabel: string;
  enLabel: string;
  zhHint: string;
  enHint: string;
}> = [
  { id: 'ask', zhLabel: '谨慎确认', enLabel: 'Ask for approval', zhHint: '执行较高风险命令或修改工作区外的内容前询问。', enHint: 'Ask before higher-risk commands or changes outside the workspace.' },
  { id: 'auto', zhLabel: '替我审批', enLabel: 'Approve for me', zhHint: '常规操作自动放行，仅在检测到高风险或外部写入时询问。', enHint: 'Only ask for actions detected as potentially unsafe or external writes.' },
  { id: 'full', zhLabel: '完全放行', enLabel: 'Full access', zhHint: '工具策略允许时跳过会话审批提示。', enHint: 'Skip session approval prompts where tool policies permit.' },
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
      setError(err instanceof Error ? err.message : (zh ? '保存默认授权策略失败' : 'Failed to save default authorization policy'));
    } finally {
      setSaving(false);
    }
  };

  if (!policy) {
    return (
      <section className="mb-4 rounded-xl bg-surface-hover/20 p-5" aria-busy="true">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="mt-2 h-4 w-80 max-w-full" />
        <Skeleton className="mt-4 h-10 w-full rounded-xl" />
      </section>
    );
  }

  const activeTierMeta = APPROVAL_TIER_OPTIONS.find((item) => item.id === policy.defaultApprovalTier) ?? APPROVAL_TIER_OPTIONS[1];
  const activeTrustMeta = TRUST_LEVEL_OPTIONS.find((item) => item.id === policy.defaultActionLevel) ?? TRUST_LEVEL_OPTIONS[2];

  return (
    <section className="mb-4 rounded-xl bg-surface-hover/20 p-5">
      <div className="flex items-start gap-2.5">
        <span aria-hidden="true" className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-panel text-fg-muted">
          <ShieldCheck className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-fg">
            {zh ? '默认授权与主动执行边界' : 'Default authorization & proactive trust'}
          </h2>
          <p className="mt-1 text-sm text-fg-muted">
            {zh
              ? '新建对话会自动继承上次选择的操作审批模式；下方也可统一配置默认档位与主动任务信任边界。'
              : 'New conversations inherit your last approval mode. Configure default approval behavior and proactive trust boundaries below.'}
          </p>
        </div>
      </div>

      <div className="mt-4 space-y-4">
        <div>
          <p className="text-xs font-medium text-fg-muted">
            {zh ? '默认对话审批模式' : 'Default conversation approval mode'}
          </p>
          <SlidingTabList
            className="mt-2 inline-flex flex-wrap gap-1 rounded-xl bg-surface-panel p-1"
            role="radiogroup"
            aria-label={zh ? '默认对话审批模式' : 'Default conversation approval mode'}
            indicatorClassName="rounded-lg bg-surface-base shadow-surface"
          >
            {APPROVAL_TIER_OPTIONS.map((option) => {
              const selected = policy.defaultApprovalTier === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={saving}
                  onClick={() => void updatePolicy({ defaultApprovalTier: option.id })}
                  className={cn(
                    'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                    selected
                      ? option.id === 'full'
                        ? 'bg-surface-base text-amber-600 shadow-surface dark:text-amber-400'
                        : 'bg-surface-base text-fg shadow-surface'
                      : 'text-fg-muted hover:text-fg',
                  )}
                >
                  {zh ? option.zhLabel : option.enLabel}
                </button>
              );
            })}
          </SlidingTabList>
          <p className="mt-1.5 text-xs text-fg-subtle">{zh ? activeTierMeta.zhHint : activeTierMeta.enHint}</p>
        </div>

        <div className="border-t border-edge-subtle pt-4">
          <p className="text-xs font-medium text-fg-muted">
            {zh ? '主动任务与自动化信任等级' : 'Proactive & automation trust level'}
          </p>
          <SlidingTabList
            className="mt-2 inline-flex flex-wrap gap-1 rounded-xl bg-surface-panel p-1"
            role="radiogroup"
            aria-label={zh ? '主动任务与自动化信任等级' : 'Proactive and automation trust level'}
            indicatorClassName="rounded-lg bg-surface-base shadow-surface"
          >
            {TRUST_LEVEL_OPTIONS.map((option) => {
              const selected = policy.defaultActionLevel === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={saving}
                  onClick={() => void updatePolicy({ defaultActionLevel: option.id })}
                  className={cn(
                    'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                    selected ? 'bg-surface-base text-fg shadow-surface' : 'text-fg-muted hover:text-fg',
                  )}
                >
                  {zh ? option.zhLabel : option.enLabel}
                </button>
              );
            })}
          </SlidingTabList>
          <p className="mt-1.5 text-xs text-fg-subtle">{zh ? activeTrustMeta.zhHint : activeTrustMeta.enHint}</p>
        </div>

        {error ? (
          <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">
            {error}
          </div>
        ) : null}
      </div>
    </section>
  );
}
