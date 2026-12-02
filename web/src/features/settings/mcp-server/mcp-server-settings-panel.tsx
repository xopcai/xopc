import { Activity, Globe, Monitor, RefreshCw } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { PageTabs, type PageTabItem } from '@/components/ui/page-tabs';
import { SettingsFormSection } from '@/features/settings/settings-form-section';
import { SettingsPanelSkeleton } from '@/features/settings/settings-loading-skeleton';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

import { fetchMcpServerAudit, fetchMcpServerOverview } from './mcp-server-api';
import { LocalMcpSettings } from './mcp-server-local-settings';
import { RemoteMcpSettings } from './mcp-server-remote-settings';
import { formatMcpTime } from './mcp-server-settings-fields';

type McpSettingsTab = 'remote' | 'local' | 'activity';

export function McpServerSettingsPanel() {
  const zh = useLocaleStore((state) => state.language) === 'zh';
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get('tab');
  const activeTab = tab === 'local' || tab === 'activity' ? tab : 'remote';
  const { data: overview, error, isLoading, mutate: reloadOverview } = useSWR(
    'mcp-server-overview',
    fetchMcpServerOverview,
  );
  const items: PageTabItem<McpSettingsTab>[] = [
    { id: 'remote', label: zh ? '远程接入' : 'Remote access', icon: Globe },
    { id: 'local', label: zh ? '本机接入' : 'Local access', icon: Monitor },
    { id: 'activity', label: zh ? '调用记录' : 'Call history', icon: Activity },
  ];

  return (
    <div className="@container min-w-0 space-y-5">
      <PageTabs
        items={items}
        activeTab={activeTab}
        onChange={(nextTab) => setSearchParams((current) => {
          const next = new URLSearchParams(current);
          if (nextTab === 'remote') next.delete('tab');
          else next.set('tab', nextTab);
          return next;
        }, { replace: true })}
        ariaLabel={zh ? '外部 AI 接入' : 'External AI access'}
        tabIdPrefix="mcp-settings-tab"
        panelIdPrefix="mcp-settings-panel"
        scrollActiveIntoView
      />
      {items.map(({ id }) => (
        <section
          key={id}
          id={`mcp-settings-panel-${id}`}
          role="tabpanel"
          aria-labelledby={`mcp-settings-tab-${id}`}
          hidden={id !== activeTab}
          tabIndex={0}
          className="min-w-0 rounded-xl"
        >
          {id === 'activity' ? (
            <McpCallHistory active={activeTab === id} zh={zh} />
          ) : isLoading && !overview ? (
            <SettingsPanelSkeleton rows={3} />
          ) : overview ? (
            id === 'remote'
              ? <RemoteMcpSettings overview={overview} reloadOverview={reloadOverview} zh={zh} />
              : <LocalMcpSettings overview={overview} reloadOverview={reloadOverview} zh={zh} />
          ) : (
            <SettingsFormSection className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-fg-muted" role="alert">
                {error instanceof Error ? error.message : (zh ? '无法加载 MCP 服务配置。' : 'Could not load MCP server settings.')}
              </p>
              <Button variant="tonal" onClick={() => void reloadOverview()}>{zh ? '重试' : 'Retry'}</Button>
            </SettingsFormSection>
          )}
        </section>
      ))}
    </div>
  );
}

function McpCallHistory({ active, zh }: { active: boolean; zh: boolean }) {
  const { data, error, isLoading, isValidating, mutate } = useSWR(
    active ? 'mcp-server-audit' : null,
    () => fetchMcpServerAudit(undefined, 30),
  );

  return (
    <SettingsFormSection>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div>
          <h2 className="text-sm font-semibold text-fg">{zh ? '近期调用' : 'Recent calls'}</h2>
          <p className="mt-1 text-xs text-fg-muted">{zh ? '查看最近 30 条本机和远程调用。' : 'View the last 30 local and remote calls.'}</p>
        </div>
        <Button variant="ghost" disabled={isValidating} onClick={() => void mutate()}>
          <RefreshCw className={cn('size-4', isValidating && 'animate-spin motion-reduce:animate-none')} aria-hidden />
          {zh ? '刷新' : 'Refresh'}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="py-2 text-sm text-danger-fg">
          {zh ? '无法加载调用记录，请刷新重试。' : 'Could not load call history. Refresh to try again.'}
        </p>
      ) : null}
      {isLoading ? <SettingsPanelSkeleton rows={3} /> : null}
      {data?.entries.length ? (
        <ul className="divide-y divide-edge-subtle">
          {data.entries.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
              <div className="min-w-0">
                <p className="break-all font-mono text-xs text-fg">{entry.capabilityId}</p>
                <p className="mt-1 text-xs text-fg-muted">
                  {entry.transport === 'remote' ? (zh ? '远程' : 'Remote') : (zh ? '本机' : 'Local')}
                </p>
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg-muted tabular-nums">
                <span className={entry.status === 'succeeded' ? 'text-success-fg' : 'text-danger-fg'}>
                  {entry.status === 'succeeded' ? (zh ? '成功' : 'Succeeded') : entry.status}
                </span>
                <span>{entry.durationMs} ms</span>
                <time dateTime={new Date(entry.at).toJSON() ?? undefined}>{formatMcpTime(entry.at, zh)}</time>
              </div>
            </li>
          ))}
        </ul>
      ) : data && !error ? (
        <p className="py-2 text-sm text-fg-muted">{zh ? '暂无外部 MCP 调用记录。' : 'No external MCP calls recorded yet.'}</p>
      ) : null}
    </SettingsFormSection>
  );
}
