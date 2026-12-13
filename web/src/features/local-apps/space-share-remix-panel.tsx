import { Copy, Download, Link2, Loader2, Share2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import {
  createSpaceShare,
  exportSpaceBlueprint,
  listSpaceShares,
  revokeSpaceShare,
} from './api';

export function SpaceShareRemixPanel({
  appId,
  defaultCollection = 'items',
  zh,
}: {
  appId: string;
  defaultCollection?: string;
  zh: boolean;
}) {
  const { data, isLoading, mutate } = useSWR(['space-shares', appId], () => listSpaceShares(appId));
  const [busy, setBusy] = useState<string | null>(null);
  const [lastTokenUrl, setLastTokenUrl] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleExportBlueprint() {
    setBusy('export');
    setFeedback(null);
    try {
      const bp = await exportSpaceBlueprint(appId);
      const blob = new Blob([JSON.stringify(bp, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${bp.slug}.xopc-space.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setFeedback(zh ? '已导出脱敏蓝图（不含任何真实数据与凭据）' : 'Exported sanitized blueprint (zero personal records or secrets)');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function handleCreateShare(mode: 'readonly_live' | 'scoped_contribute') {
    setBusy(`create:${mode}`);
    setFeedback(null);
    try {
      const created = await createSpaceShare(appId, {
        mode,
        allowedCollections: [defaultCollection],
        fieldRedactions: {},
        contributeMode: 'pending',
        expiresInHours: 24 * 7,
      });
      const fullUrl = `${window.location.origin}/#/space-share/${encodeURIComponent(created.token)}`;
      setLastTokenUrl(fullUrl);
      await mutate();
      setFeedback(
        mode === 'readonly_live'
          ? (zh ? '已创建 7 天有效只读分享链接' : 'Created 7-day read-only live share link')
          : (zh ? '已创建 7 天有效受控协同链接（访客提交先入待审收件箱）' : 'Created 7-day scoped contribute link (guest rows enter pending inbox)'),
      );
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function handleRevoke(shareId: string) {
    setBusy(`revoke:${shareId}`);
    setFeedback(null);
    try {
      await revokeSpaceShare(appId, shareId);
      await mutate();
      setFeedback(zh ? '已撤销分享链接' : 'Share link revoked');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  const activeShares = (data?.shares ?? []).filter((s) => !s.revokedAtMs);

  return (
    <section className="space-y-3 border-t border-edge-subtle pt-4 text-xs">
      <div className="flex items-center gap-1.5 font-semibold text-fg">
        <Share2 className="size-3.5 text-accent-fg" aria-hidden />
        <span>{zh ? '脱敏蓝图 Remix 与轻量协同分享' : 'Sanitized Remix & Lightweight Share'}</span>
      </div>

      {feedback ? (
        <div className="rounded-lg border border-edge bg-surface-inset px-3 py-2 text-[11px] text-fg">
          {feedback}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          className="h-7 px-2.5 py-1 text-xs"
          disabled={busy === 'export'}
          onClick={() => void handleExportBlueprint()}
        >
          {busy === 'export' ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
          <span>{zh ? '导出 .xopc-space.json' : 'Export blueprint'}</span>
        </Button>
        <Button
          variant="secondary"
          className="h-7 px-2.5 py-1 text-xs"
          disabled={busy === 'create:readonly_live'}
          onClick={() => void handleCreateShare('readonly_live')}
        >
          {busy === 'create:readonly_live' ? <Loader2 className="size-3 animate-spin" /> : <Link2 className="size-3" />}
          <span>{zh ? '生成只读看板链接' : 'Read-only link'}</span>
        </Button>
        <Button
          variant="tonal"
          className="h-7 px-2.5 py-1 text-xs"
          disabled={busy === 'create:scoped_contribute'}
          onClick={() => void handleCreateShare('scoped_contribute')}
        >
          {busy === 'create:scoped_contribute' ? <Loader2 className="size-3 animate-spin" /> : <Share2 className="size-3" />}
          <span>{zh ? '生成协同收集链接' : 'Contribute link'}</span>
        </Button>
      </div>

      {lastTokenUrl ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-accent/30 bg-accent-soft/40 px-3 py-2">
          <code className="truncate text-[11px] text-fg">{lastTokenUrl}</code>
          <Button
            variant="ghost"
            className="h-7 shrink-0 px-2 py-1 text-xs"
            onClick={() => {
              void navigator.clipboard?.writeText(lastTokenUrl);
              setFeedback(zh ? '链接已复制到剪贴板' : 'Link copied');
            }}
          >
            <Copy className="size-3" />
          </Button>
        </div>
      ) : null}

      {isLoading ? (
        <Skeleton className="h-14 w-full rounded-xl" />
      ) : activeShares.length > 0 ? (
        <div className="space-y-1.5">
          {activeShares.map((share) => (
            <div key={share.id} className="flex items-center justify-between gap-2 rounded-xl border border-edge-subtle bg-surface-card px-3 py-2">
              <div className="min-w-0">
                <div className="truncate font-medium text-fg">{share.title}</div>
                <div className="text-[11px] text-fg-muted">
                  {share.mode === 'readonly_live' ? (zh ? '实时只读' : 'Read-only') : (zh ? '受控协同' : 'Contribute')}
                  {' · '}
                  {share.allowedCollections.join(', ')}
                </div>
              </div>
              <Button
                variant="ghost"
                className="h-7 px-2 py-1 text-xs"
                disabled={busy === `revoke:${share.id}`}
                onClick={() => void handleRevoke(share.id)}
              >
                <Trash2 className="size-3" />
                <span>{zh ? '撤销' : 'Revoke'}</span>
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
