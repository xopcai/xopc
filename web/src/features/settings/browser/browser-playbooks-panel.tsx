import { AlertTriangle, BookOpen, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';

import {
  deleteBrowserPlaybook,
  fetchBrowserPlaybooks,
  type SitePlaybookSummary,
} from './browser-control-api';
import { BrowserSettingsDisclosure } from './browser-settings-disclosure';

export function BrowserPlaybooksPanel({ zh, embedded = false }: { zh: boolean; embedded?: boolean }) {
  const { data, error, isLoading, isValidating, mutate } = useSWR(
    'browser-site-playbooks',
    () => fetchBrowserPlaybooks(),
    { revalidateOnFocus: false },
  );
  const [pendingDelete, setPendingDelete] = useState<SitePlaybookSummary | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const playbooks = data?.payload.playbooks ?? [];
  const driftedCount = playbooks.filter((p) => p.drifted).length;

  const summary = isLoading
    ? (zh ? '加载中' : 'Loading')
    : playbooks.length === 0
      ? (zh ? '暂无站点配方' : 'No playbooks yet')
      : driftedCount > 0
        ? (zh ? `${playbooks.length} 个站点配方 · ${driftedCount} 个待自愈` : `${playbooks.length} playbooks · ${driftedCount} drifted`)
        : (zh ? `${playbooks.length} 个站点配方` : `${playbooks.length} playbook${playbooks.length === 1 ? '' : 's'}`);

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setPendingDelete(null);
    setDeletingId(target.id);
    setActionError(null);
    try {
      await deleteBrowserPlaybook(target.id);
      await mutate();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  };

  const content = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs leading-5 text-fg-muted">
          {zh
            ? '记录高频网站的已验证步骤与经验提示，下次访问自动召回复用；页面改版漂移后会自动通过视觉重新学习（严禁保存密码或 Token）。'
            : 'Stores verified site tips and repeatable workflows for instant recall on future visits; automatically self-heals when a site UI changes (passwords and tokens are never stored).'}
        </p>
        <Button
          type="button"
          variant="ghost"
          className="h-8 shrink-0"
          disabled={isValidating}
          onClick={() => void mutate()}
        >
          <RefreshCw aria-hidden className={`size-3.5 ${isValidating ? 'animate-spin' : ''}`} />
          {zh ? '刷新' : 'Refresh'}
        </Button>
      </div>

      {isLoading ? (
        <div className="space-y-2" aria-label={zh ? '加载站点配方' : 'Loading playbooks'}>
          <Skeleton className="h-16 rounded-xl" />
          <Skeleton className="h-16 rounded-xl" />
        </div>
      ) : null}

      {error || actionError ? (
        <p className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
          {actionError ?? (error instanceof Error ? error.message : String(error))}
        </p>
      ) : null}

      {!isLoading && !error && playbooks.length === 0 ? (
        <p className="rounded-xl bg-surface-inset px-3.5 py-4 text-center text-xs text-fg-muted">
          {zh
            ? '暂未记录站点配方。当助手在网站上完成可复用流程后会自动沉淀到这里。'
            : 'No site playbooks saved yet. Repeatable workflows learned by the browser agent will appear here.'}
        </p>
      ) : null}

      {playbooks.length > 0 ? (
        <ul className="space-y-2">
          {playbooks.map((pb) => (
            <li
              key={pb.id}
              className="flex items-start justify-between gap-3 rounded-xl border border-edge-subtle bg-surface-panel px-3.5 py-3"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-medium text-fg">{pb.name}</span>
                  <span className="rounded-full bg-surface-inset px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                    v{pb.version}
                  </span>
                  {pb.drifted ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning">
                      <AlertTriangle className="size-3" aria-hidden />
                      {zh ? '已漂移' : 'Drifted'}
                    </span>
                  ) : pb.successCount > 0 ? (
                    <span className="rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-medium text-success">
                      {zh ? `成功 ${pb.successCount} 次` : `${pb.successCount} ok`}
                    </span>
                  ) : null}
                  {pb.hasRecipe ? (
                    <span className="rounded-full bg-surface-inset px-2 py-0.5 text-[11px] text-fg-subtle">
                      {zh ? '含脚本配方' : 'Recipe'}
                    </span>
                  ) : null}
                </div>
                <p className="truncate text-xs text-fg-subtle">{pb.origin}</p>
                {pb.description ? (
                  <p className="text-xs leading-5 text-fg-muted">{pb.description}</p>
                ) : null}
                {pb.hints.length > 0 ? (
                  <ul className="mt-1 space-y-0.5 text-xs text-fg-subtle">
                    {pb.hints.slice(0, 3).map((hint, idx) => (
                      <li key={idx} className="truncate">• {hint}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
              <Button
                type="button"
                variant="ghost"
                className="size-8 shrink-0 p-0 text-fg-muted hover:text-danger"
                aria-label={zh ? `删除 ${pb.name}` : `Delete ${pb.name}`}
                title={zh ? '删除站点配方' : 'Delete playbook'}
                disabled={deletingId === pb.id}
                onClick={() => setPendingDelete(pb)}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );

  const confirmDialog = (
    <ConfirmDialog
      open={Boolean(pendingDelete)}
      title={zh ? '删除站点配方' : 'Delete site playbook'}
      description={pendingDelete
        ? (zh
            ? `确认删除「${pendingDelete.name}」（${pendingDelete.origin}）？删除后下次访问该站点将重新观察学习。`
            : `Delete "${pendingDelete.name}" (${pendingDelete.origin})? The agent will re-learn this site on future visits.`)
        : ''}
      destructive
      confirmLabel={zh ? '删除' : 'Delete'}
      cancelLabel={zh ? '取消' : 'Cancel'}
      onCancel={() => setPendingDelete(null)}
      onConfirm={() => void handleConfirmDelete()}
    />
  );

  if (embedded) {
    return (
      <section className="rounded-2xl bg-surface-base p-4 sm:p-5" aria-label={zh ? '站点程序记忆' : 'Site Playbooks'}>
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-fg" aria-hidden>
              <BookOpen className="size-4.5" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-fg">{zh ? '站点程序记忆' : 'Site Playbooks'}</h2>
              <p className="mt-0.5 text-xs text-fg-subtle">{summary}</p>
            </div>
          </div>
        </div>
        {content}
        {confirmDialog}
      </section>
    );
  }

  return (
    <BrowserSettingsDisclosure
      name="playbooks"
      title={zh ? '站点程序记忆（Site Playbooks）' : 'Site Playbooks'}
      summary={summary}
      icon={<BookOpen className="size-5" />}
    >
      {content}
      {confirmDialog}
    </BrowserSettingsDisclosure>
  );
}
