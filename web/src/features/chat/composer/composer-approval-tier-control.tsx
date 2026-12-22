import * as Popover from '@radix-ui/react-popover';
import { Check, Eye, Hand, Play, ShieldAlert, ShieldCheck, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { useListKeyboardNavigation } from '@/lib/use-list-keyboard-navigation';
import { useLocaleStore } from '@/stores/locale-store';

export type ApprovalTier = 'ask' | 'auto' | 'full';

export interface SessionApprovalGrantItem {
  id: string;
  signature: string;
  label: string;
  grantedAt: number;
  toolName?: string;
}

interface InteractionPolicyResponse {
  ok: boolean;
  payload?: {
    policy?: {
      mode?: 'default' | 'plan';
    };
    approvalTier: ApprovalTier;
    usesAgentDefault?: boolean;
    nativeSandboxAvailable?: boolean;
    grants?: SessionApprovalGrantItem[];
  };
}

interface TrustPolicyResponse {
  ok: boolean;
  payload?: {
    defaultApprovalTier?: ApprovalTier;
  };
}

export interface PreparedApprovalPolicy {
  approvalTier?: ApprovalTier;
  defaultApprovalTier?: ApprovalTier;
  mode: 'default' | 'plan';
  onChange: (patch: { approvalTier?: ApprovalTier; mode?: 'default' | 'plan' }) => void;
}

const STORAGE_KEY = 'xopc:last-approval-tier';

export function readStickyApprovalTier(): ApprovalTier {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'ask' || raw === 'auto' || raw === 'full') return raw;
  } catch {
    // Ignore storage unavailability.
  }
  return 'auto';
}

export function writeStickyApprovalTier(tier: ApprovalTier): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, tier);
  } catch {
    // Ignore storage unavailability.
  }
}

const TIER_META: Record<
  ApprovalTier,
  {
    icon: typeof Hand;
    enLabel: string;
    zhLabel: string;
    enDesc: string;
    zhDesc: string;
    danger?: boolean;
  }
> = {
  ask: {
    icon: Hand,
    enLabel: 'Ask for approval',
    zhLabel: '谨慎确认',
    enDesc: 'Ask before higher-risk commands or changes outside the workspace',
    zhDesc: '执行较高风险命令或修改工作区外的内容前询问',
  },
  auto: {
    icon: ShieldCheck,
    enLabel: 'Approve for me',
    zhLabel: '替我审批',
    enDesc: 'Only ask for actions detected as potentially unsafe or external writes',
    zhDesc: '常规操作自动放行，仅在检测到高风险或外部写入时询问',
  },
  full: {
    icon: ShieldAlert,
    enLabel: 'Full access',
    zhLabel: '完全放行',
    enDesc: 'Skip session approval prompts where tool policies permit',
    zhDesc: '工具策略允许时跳过会话审批提示',
    danger: true,
  },
};

const TIER_ORDER: readonly ApprovalTier[] = ['ask', 'auto', 'full'];

export interface ComposerApprovalTierControlProps {
  conversationId?: string;
  preparedPolicy?: PreparedApprovalPolicy;
  disabled?: boolean;
  runBusy?: boolean;
  onApprovePlan?: () => void | Promise<void>;
}

export function ComposerApprovalTierControl({
  conversationId,
  preparedPolicy,
  disabled = false,
  runBusy = false,
  onApprovePlan,
}: ComposerApprovalTierControlProps) {
  const zh = useLocaleStore((state) => state.language) === 'zh';
  const [open, setOpen] = useState(false);
  const [tier, setTier] = useState<ApprovalTier>(readStickyApprovalTier);
  const [mode, setMode] = useState<'default' | 'plan'>('default');
  const [grants, setGrants] = useState<SessionApprovalGrantItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeConversationRef = useRef(conversationId);
  activeConversationRef.current = conversationId;

  const loadPolicy = useCallback(async () => {
    if (!conversationId) {
      try {
        const res = await fetchJson<TrustPolicyResponse>(apiUrl('/api/settings/trust-policy'));
        if (activeConversationRef.current) return;
        const defaultTier = res.payload?.defaultApprovalTier;
        if (res.ok && (defaultTier === 'ask' || defaultTier === 'auto' || defaultTier === 'full')) {
          setTier(defaultTier);
          writeStickyApprovalTier(defaultTier);
        }
      } catch {
        // Keep sticky local tier on transient fetch failure.
      }
      return;
    }
    const requestedId = conversationId;
    try {
      const res = await fetchJson<InteractionPolicyResponse>(
        apiUrl(`/api/sessions/${encodeURIComponent(requestedId)}/interaction-policy`),
      );
      if (activeConversationRef.current !== requestedId) return;
      if (activeConversationRef.current === conversationId && res.ok && res.payload) {
        setTier(res.payload.approvalTier);
        setMode(res.payload.policy?.mode === 'plan' ? 'plan' : 'default');
        if (!res.payload.usesAgentDefault) {
          writeStickyApprovalTier(res.payload.approvalTier);
        }
        setGrants(res.payload.grants ?? []);
      }
    } catch {
      // Keep sticky local tier on transient fetch failure or unmaterialized draft.
    }
  }, [conversationId]);

  useEffect(() => {
    setError(null);
    setMode('default');
    setGrants([]);
    setTier(readStickyApprovalTier());
    void loadPolicy();
  }, [loadPolicy]);

  useEffect(() => {
    const onPolicyUpdated = (event: Event) => {
      if (!conversationId) return;
      const detail = (event as CustomEvent<{ conversationId?: string; approvalTier?: ApprovalTier }>).detail;
      if (detail?.conversationId && detail.conversationId !== conversationId) return;
      if (detail?.approvalTier) {
        setTier(detail.approvalTier);
        writeStickyApprovalTier(detail.approvalTier);
      }
      void loadPolicy();
    };
    const onApprovalsUpdated = (event: Event) => {
      if (!conversationId) return;
      const detail = (event as CustomEvent<{ conversationId?: string }>).detail;
      if (detail?.conversationId && detail.conversationId !== conversationId) return;
      void loadPolicy();
    };
    const onTrustPolicyUpdated = (event: Event) => {
      if (conversationId) return;
      const detail = (event as CustomEvent<{ defaultApprovalTier?: ApprovalTier }>).detail;
      if (detail?.defaultApprovalTier) {
        setTier(detail.defaultApprovalTier);
        writeStickyApprovalTier(detail.defaultApprovalTier);
      } else {
        void loadPolicy();
      }
    };
    window.addEventListener('session-interaction-policy-updated', onPolicyUpdated);
    window.addEventListener('session-approvals-updated', onApprovalsUpdated);
    window.addEventListener('trust-policy-updated', onTrustPolicyUpdated);
    return () => {
      window.removeEventListener('session-interaction-policy-updated', onPolicyUpdated);
      window.removeEventListener('session-approvals-updated', onApprovalsUpdated);
      window.removeEventListener('trust-policy-updated', onTrustPolicyUpdated);
    };
  }, [conversationId, loadPolicy]);

  const effectiveTier = !conversationId
    ? (preparedPolicy?.approvalTier ?? preparedPolicy?.defaultApprovalTier ?? tier)
    : tier;
  const effectiveMode = !conversationId && preparedPolicy ? preparedPolicy.mode : mode;

  const selectTier = async (nextTier: ApprovalTier) => {
    if (saving || disabled) return;
    if (runBusy) {
      setError(zh ? '请先停止当前任务再切换审批模式' : 'Stop the active run before changing approval mode.');
      return;
    }
    if (!conversationId) {
      if (nextTier === effectiveTier && preparedPolicy?.approvalTier === undefined) {
        setOpen(false);
        return;
      }
      preparedPolicy?.onChange({ approvalTier: nextTier });
      setOpen(false);
      return;
    }
    if (nextTier === tier) {
      setOpen(false);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetchJson<InteractionPolicyResponse>(
        apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/interaction-policy`),
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ approvalTier: nextTier }),
        },
      );
      if (activeConversationRef.current === conversationId && res.ok && res.payload) {
        setTier(res.payload.approvalTier);
        setMode(res.payload.policy?.mode === 'plan' ? 'plan' : 'default');
        writeStickyApprovalTier(res.payload.approvalTier);
        setGrants(res.payload.grants ?? []);
        setOpen(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '切换审批模式失败' : 'Failed to update approval mode'));
    } finally {
      setSaving(false);
    }
  };

  const togglePlanMode = async (nextMode: 'default' | 'plan', runAfterApprove = false) => {
    if (saving || disabled) return;
    if (runBusy) {
      setError(zh ? '请先停止当前任务再切换模式' : 'Stop the active run before changing mode.');
      return;
    }
    if (!conversationId) {
      preparedPolicy?.onChange({ mode: nextMode });
      setOpen(false);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetchJson<InteractionPolicyResponse>(
        apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/interaction-policy`),
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: nextMode }),
        },
      );
      if (activeConversationRef.current === conversationId && res.ok && res.payload) {
        setMode(res.payload.policy?.mode === 'plan' ? 'plan' : nextMode);
        setTier(res.payload.approvalTier);
        setGrants(res.payload.grants ?? []);
        setOpen(false);
        if (runAfterApprove && nextMode === 'default') {
          await onApprovePlan?.();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '切换规划模式失败' : 'Failed to switch Plan mode'));
    } finally {
      setSaving(false);
    }
  };

  const revokeGrant = async (grantId: string) => {
    if (saving || !conversationId) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetchJson<{ ok: boolean; payload?: { grants?: SessionApprovalGrantItem[] } }>(
        apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/approvals/${encodeURIComponent(grantId)}`),
        { method: 'DELETE' },
      );
      if (res.ok && res.payload) {
        setGrants(res.payload.grants ?? []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '撤销授权失败' : 'Failed to revoke approval'));
    } finally {
      setSaving(false);
    }
  };

  const activeMeta = TIER_META[effectiveTier];
  const ActiveIcon = effectiveMode === 'plan' ? Eye : activeMeta.icon;
  const activeLabel = effectiveMode === 'plan'
    ? (zh ? '只读规划' : 'Plan')
    : (zh ? activeMeta.zhLabel : activeMeta.enLabel);
  const contentRef = useRef<HTMLDivElement>(null);

  const selectedTierIndex = TIER_ORDER.indexOf(effectiveTier);
  const {
    activeIndex: activeTierIndex,
    registerItem: registerTierItem,
    handleKeyDown: handleTierKeyDown,
    handleOptionPointerHover: handleTierPointerHover,
  } = useListKeyboardNavigation({
    items: TIER_ORDER,
    isOpen: open,
    selectedIndex: selectedTierIndex,
    isDisabled: () => saving,
    onSelect: (candidate) => {
      void selectTier(candidate);
    },
  });

  return (
    <div className="flex shrink-0 items-center gap-1 @max-[30rem]/composer:gap-0.5">
      <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); if (next) setError(null); }}>
        <Popover.Trigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={zh ? `操作审批模式：${activeLabel}` : `Action approval mode: ${activeLabel}`}
            title={effectiveMode === 'plan'
              ? (zh ? '只读规划模式：仅分析与制定计划，不执行修改' : 'Plan mode: read-only analysis and planning without mutations')
              : (zh ? `${activeLabel}：${activeMeta.zhDesc}` : `${activeLabel}: ${activeMeta.enDesc}`)}
            className={cn(
              'inline-flex h-8 max-w-44 shrink-0 items-center gap-1.5 rounded-lg border border-transparent px-2 text-xs font-medium',
              grants.length > 0
                ? '@max-[30rem]/composer:gap-1 @max-[30rem]/composer:px-1.5 @max-[22rem]/composer:h-7'
                : '@max-[30rem]/composer:w-8 @max-[30rem]/composer:justify-center @max-[30rem]/composer:px-0 @max-[22rem]/composer:size-7',
              interaction.transition,
              interaction.press,
              interaction.focusRingPanel,
              effectiveMode === 'plan'
                ? 'bg-accent/10 text-accent hover:bg-accent/15'
                : activeMeta.danger
                  ? 'text-amber-600 hover:bg-amber-500/10 dark:text-amber-400'
                  : 'text-fg-subtle hover:bg-surface-hover hover:text-fg',
              'disabled:cursor-not-allowed disabled:opacity-50',
            )}
          >
            <ActiveIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 stroke-[1.9] @max-[30rem]/composer:size-4 @max-[30rem]/composer:stroke-[1.75]"
            />
            <span className="truncate @max-[30rem]/composer:hidden">{activeLabel}</span>
            {grants.length > 0 ? (
              <span
                className="rounded-full bg-surface-inset px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-fg-muted"
                title={zh ? `本会话已记住 ${grants.length} 项授权` : `${grants.length} remembered session approvals`}
              >
                {grants.length}
              </span>
            ) : null}
          </button>
        </Popover.Trigger>

        <Popover.Portal>
          <Popover.Content
            ref={contentRef}
            tabIndex={-1}
            side="top"
            align="start"
            sideOffset={8}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              contentRef.current?.focus();
            }}
            onKeyDown={handleTierKeyDown}
            className="z-50 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-edge bg-surface-overlay p-1.5 text-sm text-fg shadow-elevated outline-none"
          >
            <div className="flex items-center justify-between px-2.5 py-2">
              <span className="text-xs font-medium text-fg-muted">
                {zh ? '操作如何审批？' : 'How should actions be approved?'}
              </span>
              <a
                href="#/settings/agent-defaults?panel=tools"
                onClick={() => setOpen(false)}
                className="text-xs text-fg-subtle underline decoration-edge underline-offset-2 hover:text-fg"
              >
                {zh ? '高级设置' : 'Settings'}
              </a>
            </div>

            <div className="space-y-0.5" role="radiogroup" aria-label={zh ? '操作审批模式' : 'Action approval mode'}>
              {TIER_ORDER.map((candidate, tierIndex) => {
                const meta = TIER_META[candidate];
                const Icon = meta.icon;
                const selected = candidate === effectiveTier;
                const isActive = tierIndex === activeTierIndex;
                return (
                  <button
                    key={candidate}
                    ref={registerTierItem(tierIndex)}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-list-option="true"
                    data-active={isActive ? 'true' : undefined}
                    disabled={saving}
                    onMouseMove={() => handleTierPointerHover(tierIndex)}
                    onClick={() => void selectTier(candidate)}
                    className={cn(
                      'flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                      selected ? 'bg-surface-hover/80' : 'hover:bg-surface-hover/50',
                      isActive && 'bg-surface-hover ring-1 ring-inset ring-accent/45',
                    )}
                  >
                    <Icon
                      aria-hidden="true"
                      className={cn(
                        'mt-0.5 size-4 shrink-0 stroke-[1.85]',
                        meta.danger ? 'text-amber-600 dark:text-amber-400' : 'text-fg-muted',
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <div
                        className={cn(
                          'text-[13px] font-medium leading-snug',
                          meta.danger ? 'text-amber-600 dark:text-amber-400' : 'text-fg',
                        )}
                      >
                        {zh ? meta.zhLabel : meta.enLabel}
                      </div>
                      <p
                        className={cn(
                          'mt-0.5 text-xs leading-relaxed',
                          meta.danger ? 'text-amber-600/80 dark:text-amber-400/80' : 'text-fg-muted',
                        )}
                      >
                        {zh ? meta.zhDesc : meta.enDesc}
                      </p>
                    </div>
                    {selected ? (
                      <Check
                        aria-hidden="true"
                        className={cn(
                          'mt-0.5 size-4 shrink-0',
                          meta.danger ? 'text-amber-600 dark:text-amber-400' : 'text-accent',
                        )}
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="mt-1.5 border-t border-edge-subtle pt-1.5">
              <button
                type="button"
                role="switch"
                aria-checked={effectiveMode === 'plan'}
                disabled={saving}
                onClick={() => void togglePlanMode(effectiveMode === 'plan' ? 'default' : 'plan')}
                className="flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-surface-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <Eye aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', effectiveMode === 'plan' ? 'text-accent' : 'text-fg-muted')} />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-fg">
                      {zh ? '只读规划模式 (Plan)' : 'Plan mode (read-only)'}
                    </div>
                    <p className="mt-0.5 text-xs text-fg-muted">
                      {zh ? '只检查与出方案，不改文件或执行写入' : 'Inspect and propose a plan without editing files'}
                    </p>
                  </div>
                </div>
                <span className={cn('flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors', effectiveMode === 'plan' ? 'bg-accent' : 'bg-fg-muted/30')}>
                  <span className={cn('size-4 rounded-full bg-white transition-transform', effectiveMode === 'plan' ? 'translate-x-4' : 'translate-x-0')} />
                </span>
              </button>
            </div>

            {error ? (
              <div role="alert" className="mx-2 mt-1.5 rounded-lg bg-danger-soft px-2.5 py-1.5 text-xs text-danger">
                {error}
              </div>
            ) : null}

            {grants.length > 0 ? (
              <div className="mt-1.5 border-t border-edge-subtle pt-1.5">
                <div className="flex items-center justify-between px-2.5 py-1">
                  <span className="text-[11px] font-medium text-fg-subtle">
                    {zh ? `本会话已记住的授权 (${grants.length})` : `Remembered this session (${grants.length})`}
                  </span>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void revokeGrant('all')}
                    className="inline-flex items-center gap-1 text-[11px] text-fg-subtle hover:text-danger"
                  >
                    <Trash2 aria-hidden="true" className="size-3" />
                    {zh ? '全部撤销' : 'Clear all'}
                  </button>
                </div>
                <div className="max-h-32 space-y-0.5 overflow-y-auto px-1">
                  {grants.map((grant) => (
                    <div
                      key={grant.id}
                      className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs hover:bg-surface-hover/50"
                    >
                      <span className="min-w-0 flex-1 truncate text-fg-muted" title={grant.label}>
                        {grant.label}
                      </span>
                      <button
                        type="button"
                        disabled={saving}
                        aria-label={zh ? `撤销 ${grant.label}` : `Revoke ${grant.label}`}
                        onClick={() => void revokeGrant(grant.id)}
                        className="shrink-0 rounded p-0.5 text-fg-subtle hover:bg-danger-soft hover:text-danger"
                      >
                        <X aria-hidden="true" className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      {conversationId && effectiveMode === 'plan' && !runBusy && onApprovePlan ? (
        <button
          type="button"
          disabled={disabled || saving}
          onClick={() => void togglePlanMode('default', true)}
          className={cn(
            'inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-accent px-2.5 text-xs font-medium text-on-accent @max-[22rem]/composer:h-7 @max-[22rem]/composer:px-2',
            interaction.transition,
            interaction.press,
            interaction.focusRingPanel,
            'hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50',
          )}
        >
          <Play aria-hidden="true" className="size-3 fill-current" />
          <span>{zh ? '批准并执行' : 'Approve & run'}</span>
        </button>
      ) : null}
    </div>
  );
}
