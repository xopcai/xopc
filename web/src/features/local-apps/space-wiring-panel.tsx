import { Check, Loader2, Play, RefreshCw, ShieldAlert, Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import {
  listSpaceDecisionPacks,
  listSpaceFeeds,
  listSpaceRecipes,
  patchSpaceFeed,
  patchSpaceRecipe,
  reviewSpaceDecisionPack,
  runSpaceRecipe,
  syncSpaceFeed,
} from './api';
import { SpaceShareRemixPanel } from './space-share-remix-panel';

export function SpaceWiringPanel({ appId, zh }: { appId: string; zh: boolean }) {
  const {
    data: feedsData,
    isLoading: feedsLoading,
    mutate: mutateFeeds,
  } = useSWR(['space-feeds', appId], () => listSpaceFeeds(appId));
  const {
    data: recipesData,
    isLoading: recipesLoading,
    mutate: mutateRecipes,
  } = useSWR(['space-recipes', appId], () => listSpaceRecipes(appId));
  const {
    data: decisionsData,
    isLoading: decisionsLoading,
    mutate: mutateDecisions,
  } = useSWR(['space-decisions', appId], () => listSpaceDecisionPacks(appId, 'pending'));

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  if (feedsLoading || recipesLoading || decisionsLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-20 w-full rounded-xl" />
      </div>
    );
  }

  const feeds = feedsData?.feeds ?? [];
  const declaredFeeds = feedsData?.declaredOnly ?? [];
  const recipes = recipesData?.recipes ?? [];
  const declaredRecipes = recipesData?.declaredOnly ?? [];
  const pendingPacks = decisionsData?.packs ?? [];

  async function withBusy(key: string, action: () => Promise<void>) {
    setBusyKey(key);
    setFeedback(null);
    try {
      await action();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-4 text-xs">
      <div className="rounded-xl border border-edge-subtle bg-surface-base p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-fg">{zh ? '活数据与行动链路' : 'Living Space Wiring'}</span>
          <span className="text-[11px] text-fg-muted">
            {zh
              ? `${feeds.filter((f) => f.enabled).length} 数据源 · ${recipes.filter((r) => r.enabled).length} 剧本 · ${pendingPacks.length} 待审批`
              : `${feeds.filter((f) => f.enabled).length} feeds · ${recipes.filter((r) => r.enabled).length} recipes · ${pendingPacks.length} pending`}
          </span>
        </div>
        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-fg-muted">
          <span className="rounded-md bg-surface-card px-2 py-0.5 border border-edge-subtle">{zh ? '外部源 Feeds' : 'Feeds'}</span>
          <span>→</span>
          <span className="rounded-md bg-surface-card px-2 py-0.5 border border-edge-subtle">{zh ? '数据表 Records' : 'Records'}</span>
          <span>→</span>
          <span className="rounded-md bg-surface-card px-2 py-0.5 border border-edge-subtle">{zh ? '剧本 Recipes' : 'Recipes'}</span>
          <span>→</span>
          <span className="rounded-md bg-surface-card px-2 py-0.5 border border-edge-subtle">{zh ? '审批卡' : 'Review'}</span>
        </div>
      </div>

      {feedback ? (
        <div className="rounded-lg border border-edge bg-surface-inset px-3 py-2 text-[11px] text-fg">
          {feedback}
        </div>
      ) : null}

      {/* Pending Decision Packs */}
      {pendingPacks.length > 0 ? (
        <section className="space-y-2">
          <div className="flex items-center gap-1.5 font-semibold text-fg">
            <ShieldAlert className="size-3.5 text-accent-fg" aria-hidden />
            <span>{zh ? `待审批决策卡 (${pendingPacks.length})` : `Pending Decision Packs (${pendingPacks.length})`}</span>
          </div>
          {pendingPacks.map((pack) => (
            <div key={pack.id} className="rounded-xl border border-accent/30 bg-accent-soft/40 p-3 space-y-2">
              <div className="font-medium text-fg">{pack.title}</div>
              <p className="text-[11px] text-fg-muted leading-relaxed">{pack.summary}</p>
              <div className="flex items-center gap-2 pt-1">
                <Button
                  variant="primary"
                  className="h-7 px-2.5 py-1 text-xs"
                  disabled={busyKey === `pack:${pack.id}`}
                  onClick={() => void withBusy(`pack:${pack.id}`, async () => {
                    await reviewSpaceDecisionPack(appId, pack.id, { decision: 'approve', digest: pack.digest });
                    await mutateDecisions();
                    setFeedback(zh ? '已批准决策卡' : 'Decision pack approved');
                  })}
                >
                  {busyKey === `pack:${pack.id}` ? <Loader2 className="size-3 animate-spin" /> : <Check className="size-3" />}
                  <span>{zh ? '批准执行' : 'Approve'}</span>
                </Button>
                <Button
                  variant="ghost"
                  className="h-7 px-2.5 py-1 text-xs"
                  disabled={busyKey === `pack:${pack.id}`}
                  onClick={() => void withBusy(`pack:${pack.id}`, async () => {
                    await reviewSpaceDecisionPack(appId, pack.id, { decision: 'reject', digest: pack.digest });
                    await mutateDecisions();
                    setFeedback(zh ? '已拒绝该建议' : 'Decision pack rejected');
                  })}
                >
                  <X className="size-3" />
                  <span>{zh ? '拒绝' : 'Reject'}</span>
                </Button>
              </div>
            </div>
          ))}
        </section>
      ) : null}

      {/* Feeds */}
      <section className="space-y-2">
        <div className="font-semibold text-fg">{zh ? '活数据来源 (Feeds)' : 'Live Feeds'}</div>
        {feeds.length === 0 && declaredFeeds.length === 0 ? (
          <p className="rounded-xl border border-dashed border-edge p-3 text-[11px] text-fg-muted">
            {zh ? '当前应用尚未声明外部数据源。可在对话中让助手添加邮件/网页盯盘 Feed。' : 'No feeds declared yet. Ask the assistant to wire a mail or web-watch feed.'}
          </p>
        ) : null}
        {feeds.map((feed) => (
          <div key={feed.feedId} className="rounded-xl border border-edge-subtle bg-surface-card p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-medium text-fg">{feed.title}</div>
                <div className="text-[11px] text-fg-muted">
                  {feed.sourceKind} → {feed.targetCollection} · {feed.autoAccept ? (zh ? '自动入库' : 'Auto-accept') : (zh ? '待确认收件箱' : 'Inbox review')}
                </div>
              </div>
              <Button
                variant={feed.enabled ? 'tonal' : 'secondary'}
                className="h-7 px-2.5 py-1 text-xs"
                disabled={busyKey === `feed-toggle:${feed.feedId}`}
                onClick={() => void withBusy(`feed-toggle:${feed.feedId}`, async () => {
                  await patchSpaceFeed(appId, feed.feedId, { enabled: !feed.enabled });
                  await mutateFeeds();
                })}
              >
                {feed.enabled ? (zh ? '已开启' : 'Enabled') : (zh ? '已暂停' : 'Paused')}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="ghost"
                className="h-7 px-2.5 py-1 text-xs"
                disabled={!feed.enabled || busyKey === `feed-sync:${feed.feedId}`}
                onClick={() => void withBusy(`feed-sync:${feed.feedId}`, async () => {
                  const res = await syncSpaceFeed(appId, feed.feedId);
                  await mutateFeeds();
                  setFeedback(
                    zh
                      ? `同步完成：新增 ${res.ingestedCount} 条，待确认 ${res.pendingCount} 条`
                      : `Synced: ${res.ingestedCount} new, ${res.pendingCount} pending`,
                  );
                })}
              >
                {busyKey === `feed-sync:${feed.feedId}` ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
                <span>{zh ? '立即同步' : 'Sync now'}</span>
              </Button>
              <Button
                variant="ghost"
                className="h-7 px-2.5 py-1 text-xs"
                disabled={busyKey === `feed-auto:${feed.feedId}`}
                onClick={() => void withBusy(`feed-auto:${feed.feedId}`, async () => {
                  await patchSpaceFeed(appId, feed.feedId, { autoAccept: !feed.autoAccept });
                  await mutateFeeds();
                })}
              >
                {feed.autoAccept ? (zh ? '改回收件箱确认' : 'Use inbox') : (zh ? '设为自动入库' : 'Auto-accept')}
              </Button>
            </div>
          </div>
        ))}
        {declaredFeeds.map((decl) => (
          <div key={decl.id} className="flex items-center justify-between gap-2 rounded-xl border border-dashed border-edge p-3">
            <div className="min-w-0">
              <div className="truncate font-medium text-fg">{decl.title}</div>
              <div className="text-[11px] text-fg-muted">{decl.sourceKind} → {decl.targetCollection}</div>
            </div>
            <Button
              variant="secondary"
              className="h-7 px-2.5 py-1 text-xs"
              disabled={busyKey === `feed-enable:${decl.id}`}
              onClick={() => void withBusy(`feed-enable:${decl.id}`, async () => {
                await patchSpaceFeed(appId, decl.id, { enabled: true });
                await mutateFeeds();
              })}
            >
              {zh ? '启用' : 'Enable'}
            </Button>
          </div>
        ))}
      </section>

      {/* Action Recipes */}
      <section className="space-y-2">
        <div className="flex items-center gap-1.5 font-semibold text-fg">
          <Sparkles className="size-3.5 text-accent-fg" aria-hidden />
          <span>{zh ? '受控行动剧本 (Recipes)' : 'Action Recipes'}</span>
        </div>
        {recipes.length === 0 && declaredRecipes.length === 0 ? (
          <p className="rounded-xl border border-dashed border-edge p-3 text-[11px] text-fg-muted">
            {zh ? '当前应用尚未配置行动剧本。' : 'No action recipes declared yet.'}
          </p>
        ) : null}
        {recipes.map((recipe) => (
          <div key={recipe.recipeId} className="rounded-xl border border-edge-subtle bg-surface-card p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-medium text-fg">{recipe.title}</div>
                <div className="text-[11px] text-fg-muted">{recipe.recipeKind}</div>
              </div>
              <Button
                variant={recipe.enabled ? 'tonal' : 'secondary'}
                className="h-7 px-2.5 py-1 text-xs"
                disabled={busyKey === `recipe-toggle:${recipe.recipeId}`}
                onClick={() => void withBusy(`recipe-toggle:${recipe.recipeId}`, async () => {
                  await patchSpaceRecipe(appId, recipe.recipeId, { enabled: !recipe.enabled });
                  await mutateRecipes();
                })}
              >
                {recipe.enabled ? (zh ? '已授权' : 'Authorized') : (zh ? '未授权' : 'Disabled')}
              </Button>
            </div>
            <Button
              variant="ghost"
              className="h-7 px-2.5 py-1 text-xs"
              disabled={!recipe.enabled || busyKey === `recipe-run:${recipe.recipeId}`}
              onClick={() => void withBusy(`recipe-run:${recipe.recipeId}`, async () => {
                const run = await runSpaceRecipe(appId, recipe.recipeId, { triggerKind: 'manual' });
                await mutateDecisions();
                setFeedback(run.summary ?? (zh ? `运行完成 (${run.status})` : `Run finished (${run.status})`));
              })}
            >
              {busyKey === `recipe-run:${recipe.recipeId}` ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
              <span>{zh ? '立即运行' : 'Run now'}</span>
            </Button>
          </div>
        ))}
        {declaredRecipes.map((decl) => (
          <div key={decl.id} className="flex items-center justify-between gap-2 rounded-xl border border-dashed border-edge p-3">
            <div className="min-w-0">
              <div className="truncate font-medium text-fg">{decl.title}</div>
              <div className="text-[11px] text-fg-muted">{decl.kind}</div>
            </div>
            <Button
              variant="secondary"
              className="h-7 px-2.5 py-1 text-xs"
              disabled={busyKey === `recipe-enable:${decl.id}`}
              onClick={() => void withBusy(`recipe-enable:${decl.id}`, async () => {
                await patchSpaceRecipe(appId, decl.id, { enabled: true });
                await mutateRecipes();
              })}
            >
              {zh ? '授权启用' : 'Authorize'}
            </Button>
          </div>
        ))}
      </section>
      <SpaceShareRemixPanel
        appId={appId}
        defaultCollection={feeds[0]?.targetCollection ?? declaredFeeds[0]?.targetCollection ?? 'items'}
        zh={zh}
      />
    </div>
  );
}
