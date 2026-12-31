import * as Popover from '@radix-ui/react-popover';
import type { SessionContextSummary } from '@xopcai/gateway-contract';
import { AlertTriangle, Check, ChevronDown, Loader2, RefreshCw, Shuffle, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { UnifiedDiffView } from '@/components/ui/unified-diff-view';
import {
  applyWorktreeDeliveryApi,
  discardWorktreeDeliveryApi,
  fetchWorktreeDelivery,
} from '@/features/projects/api';
import { WorkspaceOpenLocationMenu } from '@/features/workspace/workspace-open-location-menu';
import { cn } from '@/lib/cn';
import { useResolvedPopoverPortalContainer } from '@/lib/settings-shell-layer-context';
import { useLocaleStore } from '@/stores/locale-store';

type SessionEnvironment = NonNullable<SessionContextSummary['environment']>;

export function WorktreeDeliveryControl({
  environment,
  conversationId,
  disabled,
  onEnvironmentChanged,
}: {
  environment: SessionEnvironment;
  conversationId: string;
  disabled?: boolean;
  onEnvironmentChanged?: () => void;
}) {
  const zh = useLocaleStore((state) => state.language) === 'zh';
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [triggerElement, setTriggerElement] = useState<HTMLButtonElement | null>(null);
  const portalContainer = useResolvedPopoverPortalContainer(triggerElement);
  const [applying, setApplying] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showDiff, setShowDiff] = useState(true);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const environmentId = environment.id;
  const { data: delivery, error, isLoading, isValidating, mutate } = useSWR(
    open && environmentId ? ['worktree-delivery', environmentId] : null,
    () => fetchWorktreeDelivery(environmentId!),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  if (!environmentId) {
    return (
      <span
        className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full bg-surface-hover px-2.5 text-sm text-fg"
        title={environment.rootPath}
      >
        <Shuffle className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
        Worktree
      </span>
    );
  }

  const fileCount = delivery?.files.length ?? 0;
  const alreadyApplied = delivery?.applyCheck?.alreadyApplied === true;
  const hasConflict = delivery?.applyCheck?.clean === false;
  const rootFileResourceId = delivery?.rootFileResourceId ?? environment.rootFileResourceId;

  async function handleApply() {
    if (!environmentId || applying || discarding) return;
    setApplying(true);
    setFeedback(null);
    try {
      // Bound session worktrees stay intact after apply so the conversation can continue cleanly.
      const result = await applyWorktreeDeliveryApi(environmentId, { cleanup: false });
      if (result.alreadyApplied) {
        setFeedback({
          tone: 'success',
          text: zh ? '改动已存在于主工作区，无需重复应用。' : 'Changes are already applied in the primary workspace.',
        });
        await mutate();
      } else if (!result.applied) {
        setFeedback({
          tone: 'danger',
          text: result.conflictDetail || (zh ? '没有可应用的文件改动。' : 'No changes to apply.'),
        });
        await mutate();
      } else {
        setFeedback({
          tone: 'success',
          text: zh
            ? `已将 ${result.changedFiles.length} 个文件应用到主工作区。`
            : `Applied ${result.changedFiles.length} file(s) to primary workspace.`,
        });
        await mutate();
        onEnvironmentChanged?.();
      }
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
      void mutate();
    } finally {
      setApplying(false);
    }
  }

  async function handleDiscard() {
    if (!environmentId || applying || discarding) return;
    setDiscarding(true);
    setFeedback(null);
    try {
      await discardWorktreeDeliveryApi(environmentId, { releaseConversationId: conversationId });
      setConfirmDiscard(false);
      setOpen(false);
      onEnvironmentChanged?.();
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDiscarding(false);
    }
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setTriggerElement(triggerRef.current);
        setOpen(next);
        if (!next) {
          setConfirmDiscard(false);
        }
      }}
    >
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          title={environment.rootPath}
          aria-label={zh ? '查看工作树改动与交付' : 'Inspect worktree changes and delivery'}
          className={cn(
            'inline-flex h-8 min-w-0 shrink-0 items-center gap-1.5 rounded-full bg-surface-hover px-2.5 text-sm text-fg transition-[background-color,transform]',
            'hover:bg-surface-active active:scale-95 disabled:pointer-events-none disabled:opacity-45',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
          )}
        >
          <Shuffle className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
          <span>Worktree</span>
          <ChevronDown className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
        </button>
      </Popover.Trigger>

      {triggerElement ? <Popover.Portal container={portalContainer ?? undefined}>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 w-[min(36rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-popover"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-edge-subtle px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <Shuffle className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="truncate text-sm font-semibold text-fg">
                {zh ? '隔离工作树交付' : 'Worktree delivery'}
              </span>
              {delivery ? (
                <span className="shrink-0 font-mono text-xs text-fg-subtle">
                  {delivery.files.length} {zh ? '个文件' : 'files'} ·{' '}
                  <span className="text-success-fg">+{delivery.added}</span>{' '}
                  <span className="text-danger-fg">−{delivery.removed}</span>
                </span>
              ) : null}
            </div>
            <button
              type="button"
              aria-label={zh ? '刷新工作树状态' : 'Refresh worktree status'}
              disabled={isValidating}
              onClick={() => void mutate()}
              className="inline-flex size-7 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <RefreshCw className={cn('size-3.5', isValidating && 'animate-spin motion-reduce:animate-none')} aria-hidden />
            </button>
          </div>

          {/* Body */}
          <div className="max-h-[min(28rem,60vh)] space-y-3 overflow-y-auto p-3.5">
            {isLoading ? (
              <div className="space-y-2" aria-busy="true">
                <Skeleton className="h-6 w-2/3" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : error ? (
              <p role="alert" className="text-xs text-danger-fg">
                {error instanceof Error ? error.message : String(error)}
              </p>
            ) : delivery ? (
              <>
                {delivery.applyCheck ? (
                  <div
                    className={cn(
                      'flex items-start gap-2 rounded-lg px-2.5 py-2 text-xs',
                      delivery.applyCheck.clean
                        ? 'bg-success-soft text-success-fg'
                        : 'bg-warning-soft text-warning-fg',
                    )}
                  >
                    {delivery.applyCheck.clean ? (
                      <Check className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    ) : (
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">
                        {delivery.applyCheck.clean
                          ? (alreadyApplied
                              ? (zh ? '已与主工作区同步（当前改动已应用）' : 'Synced with primary workspace (changes already applied)')
                              : fileCount > 0
                                ? (zh ? '预检通过，可干净应用到主工作区' : 'Cleanly applicable to primary workspace')
                                : (zh ? '当前工作树与基线一致，暂无未应用改动' : 'No unapplied changes against base'))
                          : (zh ? '与主工作区存在冲突（主工作区未被修改）' : 'Conflicts with primary workspace (unchanged)')}
                      </div>
                      {delivery.applyCheck.conflictDetail ? (
                        <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] opacity-90">
                          {delivery.applyCheck.conflictDetail}
                        </pre>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {feedback ? (
                  <p
                    role={feedback.tone === 'danger' ? 'alert' : 'status'}
                    className={cn(
                      'rounded-lg px-2.5 py-1.5 text-xs',
                      feedback.tone === 'success' ? 'bg-success-soft text-success-fg' : 'bg-danger-soft text-danger-fg',
                    )}
                  >
                    {feedback.text}
                  </p>
                ) : null}

                {fileCount > 0 ? (
                  <>
                    <div className="space-y-1 rounded-lg bg-surface-inset p-2">
                      {delivery.files.slice(0, 12).map((file) => (
                        <div key={file.path} className="flex min-w-0 items-center gap-2 text-xs">
                          <span
                            className={cn(
                              'w-4 shrink-0 text-center font-mono text-[11px] font-semibold',
                              file.status === 'added' && 'text-success-fg',
                              file.status === 'deleted' && 'text-danger-fg',
                              file.status === 'modified' && 'text-warning-fg',
                              file.status === 'renamed' && 'text-accent-fg',
                            )}
                          >
                            {file.status === 'added' ? 'A' : file.status === 'deleted' ? 'D' : file.status === 'renamed' ? 'R' : 'M'}
                          </span>
                          <code className="min-w-0 flex-1 truncate text-fg">{file.path}</code>
                          <span className="shrink-0 font-mono text-[11px] text-fg-subtle">
                            +{file.added}{file.removed ? ` −${file.removed}` : ''}
                          </span>
                        </div>
                      ))}
                      {delivery.files.length > 12 ? (
                        <div className="pt-1 text-[11px] text-fg-subtle">
                          {zh ? `另有 ${delivery.files.length - 12} 个文件` : `${delivery.files.length - 12} more files`}
                        </div>
                      ) : null}
                    </div>

                    {delivery.diff ? (
                      <div>
                        <button
                          type="button"
                          onClick={() => setShowDiff((prev) => !prev)}
                          className="mb-1.5 text-xs font-medium text-accent-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          {showDiff ? (zh ? '收起 Diff' : 'Hide diff') : (zh ? '查看 Diff' : 'Show diff')}
                        </button>
                        {showDiff ? (
                          <>
                            {delivery.truncated ? (
                              <p className="mb-1.5 text-[11px] text-warning-fg">
                                {zh ? '改动较大，仅展示前一部分。' : 'Diff truncated; showing initial portion.'}
                              </p>
                            ) : null}
                            <UnifiedDiffView diff={delivery.diff} maxHeightClassName="max-h-56" />
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
          </div>

          {/* Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge-subtle px-3.5 py-2.5">
            <div className="flex items-center gap-1.5">
              {confirmDiscard ? (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-7 rounded-md bg-danger-soft px-2.5 text-xs text-danger-fg hover:opacity-90"
                    disabled={discarding}
                    onClick={() => void handleDiscard()}
                  >
                    {discarding ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Trash2 className="size-3.5" aria-hidden />}
                    {zh ? '确认丢弃工作树' : 'Confirm discard'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-7 rounded-md px-2 text-xs"
                    disabled={discarding}
                    onClick={() => setConfirmDiscard(false)}
                  >
                    {zh ? '取消' : 'Cancel'}
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-7 rounded-md px-2 text-xs text-danger-fg hover:bg-danger-soft"
                  disabled={applying || discarding}
                  onClick={() => setConfirmDiscard(true)}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                  {zh ? '丢弃工作树' : 'Discard'}
                </Button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {rootFileResourceId ? (
                <WorkspaceOpenLocationMenu
                  resourceId={rootFileResourceId}
                  displayName={zh ? '打开目录' : 'Open'}
                />
              ) : null}
              <Button
                type="button"
                variant="primary"
                className="h-7 rounded-md px-3 text-xs"
                disabled={applying || discarding || fileCount === 0 || hasConflict || alreadyApplied}
                onClick={() => void handleApply()}
              >
                {applying ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                {alreadyApplied
                  ? (zh ? '已应用' : 'Applied')
                  : (zh ? '应用到主工作区' : 'Apply to primary')}
              </Button>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal> : null}
    </Popover.Root>
  );
}
