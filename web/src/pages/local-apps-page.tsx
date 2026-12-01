import { ArrowRight, CalendarClock, Layers, Pin, Plus, Smartphone } from 'lucide-react';
import { useLayoutEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { getSpacesLayout, listLocalApps } from '@/features/local-apps/api';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

type SpacesHubFilter = 'all' | 'active' | 'drafts';

export function LocalAppsPage() {
  const zh = useLocaleStore((state) => state.language) === 'zh';
  const setPageHeader = usePageHeaderStore((state) => state.setPageHeader);
  const clearPageHeader = usePageHeaderStore((state) => state.clearPageHeader);
  const [filter, setFilter] = useState<SpacesHubFilter>('all');
  const { data, isLoading, error } = useSWR('local-apps-list', listLocalApps);
  const { data: layout } = useSWR('spaces-layout', getSpacesLayout);

  useLayoutEffect(() => {
    setPageHeader({
      startExtra: null,
      main: <h1 className="truncate text-base font-semibold tracking-tight text-fg">{zh ? '空间' : 'Spaces'}</h1>,
      end: (
        <Button asChild variant="primary" className="h-9">
          <Link to="/spaces/new"><Plus className="size-4" />{zh ? '新建空间' : 'New space'}</Link>
        </Button>
      ),
    });
    return () => clearPageHeader();
  }, [clearPageHeader, setPageHeader, zh]);

  const filtered = useMemo(() => {
    const items = data ?? [];
    if (filter === 'active') return items.filter((item) => item.installationState === 'installed' && item.enabled);
    if (filter === 'drafts') return items.filter((item) => item.installationState !== 'installed' || !item.enabled);
    return items;
  }, [data, filter]);

  return (
    <div className="flex-1">
      <div className="workbench-content-width pb-8 pt-3 lg:pt-4">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-semibold tracking-tight text-fg">
              {zh ? '打造属于你的专属空间' : 'Build your own interactive Spaces'}
            </h2>
            <p className="mt-2 text-sm leading-6 text-fg-muted">
              {zh
                ? '用对话创建可交互、接入真实数据与定时任务的个人空间，一键固定到桌面侧栏与手机底栏。'
                : 'Create interactive personal Spaces connected to live records and automations, then pin or schedule them on desktop and mobile.'}
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-edge-subtle bg-surface-panel p-1 text-xs">
            {([
              ['all', zh ? '全部空间' : 'All'],
              ['active', zh ? '已启用' : 'Active'],
              ['drafts', zh ? '草稿与停用' : 'Drafts'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                  filter === key ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {isLoading ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-44 rounded-xl" />)}
          </div>
        ) : error ? (
          <p className="rounded-xl border border-danger/30 bg-danger-soft p-4 text-sm text-danger">
            {error instanceof Error ? error.message : String(error)}
          </p>
        ) : filtered.length ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((app) => {
              const desktopPinned = layout?.desktopPins.includes(app.extensionId) ?? false;
              const mobilePinned = layout?.mobilePins.some((item) => item.extensionId === app.extensionId) ?? false;
              const hasSchedule = (layout?.schedules[app.extensionId]?.length ?? 0) > 0;
              return (
                <Link
                  key={app.id}
                  to={`/spaces/${encodeURIComponent(app.id)}`}
                  className="group flex min-h-44 flex-col rounded-xl border border-edge-subtle bg-surface-panel p-4 transition-colors hover:bg-surface-panel-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex size-10 items-center justify-center rounded-xl bg-accent-soft text-accent-fg">
                      <Layers className="size-5" />
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      {desktopPinned ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-surface-hover px-2 py-0.5 text-[10px] font-medium text-fg-muted">
                          <Pin className="size-3" />{zh ? '桌面' : 'Web'}
                        </span>
                      ) : null}
                      {mobilePinned ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-medium text-accent-fg">
                          <Smartphone className="size-3" />{zh ? '手机底栏' : 'Mobile'}
                        </span>
                      ) : null}
                      {hasSchedule ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-surface-hover px-2 py-0.5 text-[10px] font-medium text-fg-muted">
                          <CalendarClock className="size-3" />{zh ? '调度中' : 'Scheduled'}
                        </span>
                      ) : null}
                      <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[10px] font-medium text-fg-muted">
                        {app.installationState === 'not_installed'
                          ? (zh ? '草稿' : 'Draft')
                          : app.enabled
                            ? (zh ? '已启用' : 'Active')
                            : (zh ? '已停用' : 'Disabled')}
                      </span>
                    </div>
                  </div>
                  <h3 className="mt-4 truncate text-sm font-semibold text-fg">{app.name}</h3>
                  <p className="mt-1 line-clamp-2 text-xs leading-5 text-fg-muted">{app.description || app.idea}</p>
                  <div className="mt-auto flex items-center justify-end pt-3 text-xs font-medium text-accent">
                    {zh ? '在 Space Studio 打开' : 'Open Space Studio'}
                    <ArrowRight className="ml-1 size-3.5 transition-transform group-hover:translate-x-0.5" />
                  </div>
                </Link>
              );
            })}
          </div>
        ) : (
          <div className="px-6 py-16 text-center">
            <Layers className="mx-auto size-8 text-fg-subtle" />
            <h3 className="mt-4 text-sm font-semibold text-fg">{zh ? '还没有空间' : 'No spaces yet'}</h3>
            <p className="mx-auto mt-2 max-w-md text-sm text-fg-muted">
              {zh
                ? '描述你想追踪或管理的事务，XOPC 会为你生成可跨桌面与手机离线使用的专属空间。'
                : 'Describe what you want to track or automate, and XOPC will build a live Space that works across desktop and mobile.'}
            </p>
            <Button asChild variant="primary" className="mt-5">
              <Link to="/spaces/new"><Plus className="size-4" />{zh ? '创建第一个空间' : 'Create your first space'}</Link>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
