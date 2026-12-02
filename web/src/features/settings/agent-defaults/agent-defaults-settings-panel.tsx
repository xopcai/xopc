import { Gauge, Puzzle, ShieldCheck } from 'lucide-react';
import { useCallback, useState } from 'react';
import useSWR from 'swr';
import { useSearchParams } from 'react-router-dom';

import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { Button } from '@/components/ui/button';
import { AutosaveStatus } from '@/components/ui/autosave-status';
import { Skeleton } from '@/components/ui/skeleton';
import { AgentDefaultsRuntimePanel } from '@/features/settings/agent-defaults/agent-defaults-runtime-panel';
import { AgentDefaultsSkillsPanel } from '@/features/settings/agent-defaults/agent-defaults-skills-panel';
import { AgentDefaultsToolsPanel } from '@/features/settings/agent-defaults/agent-defaults-tools-panel';
import { SettingsPageFrame, SettingsPageHeader } from '@/features/settings/settings-page-layout';
import { fetchGlobalDefaults, updateGlobalDefaults } from '@/features/settings/global-defaults-api';
import type { AgentDefaults, BuiltinToolSummary } from '@/features/settings/types/agent-gateway';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useAutosave } from '@/lib/use-autosave';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

type DefaultsPanel = 'skills' | 'tools' | 'runtime';

function DefaultsSkeleton() {
  return (
    <SettingsPageFrame gap="gap-5">
      <div className="flex items-center justify-between"><div className="space-y-2"><Skeleton className="h-7 w-56" /><Skeleton className="h-4 w-96 max-w-full" /></div><Skeleton className="h-9 w-28" /></div>
      <Skeleton className="h-20 rounded-2xl" />
      <Skeleton className="h-12 rounded-xl" />
      <Skeleton className="h-72 rounded-2xl" />
    </SettingsPageFrame>
  );
}

function AgentDefaultsEditor({
  initial,
  builtinTools,
  zh,
}: {
  initial: AgentDefaults;
  builtinTools: BuiltinToolSummary[];
  zh: boolean;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedPanel = searchParams.get('panel');
  const activePanel: DefaultsPanel = requestedPanel === 'skills' || requestedPanel === 'tools' || requestedPanel === 'runtime' ? requestedPanel : 'skills';
  const setActivePanel = (panel: DefaultsPanel) => {
    const next = new URLSearchParams(searchParams);
    next.set('panel', panel);
    setSearchParams(next, { replace: true });
  };
  const [draft, setDraft] = useState<AgentDefaults>(() => structuredClone(initial));
  const [saved, setSaved] = useState<AgentDefaults>(() => structuredClone(initial));
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  const tabs: Array<{ id: DefaultsPanel; label: string; icon: typeof Puzzle }> = [
    { id: 'skills', label: zh ? '技能' : 'Skills', icon: Puzzle },
    { id: 'tools', label: zh ? '工具' : 'Tools', icon: ShieldCheck },
    { id: 'runtime', label: zh ? '运行' : 'Runtime', icon: Gauge },
  ];

  const save = useCallback(async (snapshot: AgentDefaults) => {
    const submitted = structuredClone(snapshot);
    const latest = await fetchGlobalDefaults();
    const next = await updateGlobalDefaults({ ...submitted, models: latest.defaults.models }, { scope: 'agent' });
    const normalized = structuredClone(next.defaults);
    setDraft((current) => JSON.stringify(current) === JSON.stringify(submitted) ? normalized : current);
    setSaved(structuredClone(normalized));
  }, []);

  const autosave = useAutosave({ value: draft, dirty, onSave: save, delayMs: 0 });

  return (
    <SettingsPageFrame gap="gap-5" onBlurCapture={autosave.onBlurCapture}>
      <SettingsPageHeader
        title={messages(zh ? 'zh' : 'en').settingsSections['agent-defaults']}
        subtitle={
          zh
            ? '所有智能体默认继承以下技能、工具权限与运行限制，也可在单个智能体中单独覆盖。'
            : 'Inherited by every agent for skills, tool permissions, and runtime limits unless overridden per agent.'
        }
        actions={(
          <AutosaveStatus status={autosave.status} error={autosave.error} />
        )}
      />

      {autosave.error ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger-fg" role="alert">
          <span>{autosave.error}</span>
          <Button type="button" variant="ghost" className="h-8 text-danger-fg" onClick={autosave.retry}>
            {zh ? '重试' : 'Retry'}
          </Button>
        </div>
      ) : null}

      <SlidingTabList as="nav" className="grid w-full max-w-md grid-cols-3 rounded-full bg-surface-hover/50 p-0.5" aria-label={zh ? '默认配置分区' : 'Default configuration sections'} indicatorClassName="rounded-full bg-surface-active">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-pressed={activePanel === id} onClick={() => setActivePanel(id)} className={cn('flex min-w-0 items-center justify-center gap-2 rounded-full px-4 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent', activePanel === id ? 'bg-surface-active text-fg' : 'text-fg-muted hover:text-fg')}>
            <Icon className={cn('size-4 shrink-0', activePanel === id ? 'text-fg' : 'text-fg-subtle')} />
            <span className="text-sm font-medium">{label}</span>
          </button>
        ))}
      </SlidingTabList>

      {activePanel === 'skills' ? <AgentDefaultsSkillsPanel draft={draft} setDraft={setDraft} zh={zh} /> : null}
      {activePanel === 'tools' ? <AgentDefaultsToolsPanel draft={draft} setDraft={setDraft} builtinTools={builtinTools} zh={zh} /> : null}
      {activePanel === 'runtime' ? <AgentDefaultsRuntimePanel draft={draft} setDraft={setDraft} zh={zh} /> : null}
    </SettingsPageFrame>
  );
}

export function AgentDefaultsSettingsPanel() {
  const token = useGatewayStore((state) => state.conversationId);
  const language = useLocaleStore((state) => state.language);
  const zh = language === 'zh';
  const { data, error, isLoading, mutate } = useSWR(token ? 'settings-agent-defaults' : null, fetchGlobalDefaults);

  if (!token) return <SettingsPageFrame><p className="text-sm text-fg-muted">{zh ? '需要本机服务令牌。' : 'Local service token required.'}</p></SettingsPageFrame>;
  if (error && !data) return <SettingsPageFrame><p className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger-fg" role="alert">{String(error)}</p><Button variant="secondary" onClick={() => void mutate()}>{zh ? '重试' : 'Retry'}</Button></SettingsPageFrame>;
  if (isLoading || !data) return <DefaultsSkeleton />;

  return <AgentDefaultsEditor initial={data.defaults} builtinTools={data.builtinTools} zh={zh} />;
}
