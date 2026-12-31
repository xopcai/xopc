import { Info, Loader2, Search, X } from 'lucide-react';
import { useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import useSWR from 'swr';

import { Skeleton } from '@/components/ui/skeleton';
import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { installMarketplaceSkill } from '@/features/skills/skill-api';
import { getSkills } from '@/features/skills/skill-list-api';
import type { SkillCatalogEntry } from '@/features/skills/skill.types';
import type { AgentDefaults } from '@/features/settings/types/agent-gateway';
import { cn } from '@/lib/cn';

function unique(values: string[]): string[] {
  return [...new Set(values)].sort();
}

const CORE_SKILL_NAMES = ['chat-charts', 'configure-xopc', 'define-task', 'doc-coauthoring', 'find-skills'] as const;

const OFFICE_SKILLS = [
  { bundled: 'docx', store: 'document-authoring' },
  { bundled: 'pdf', store: 'pdf-workbench' },
  { bundled: 'pptx', store: 'presentation-deck' },
  { bundled: 'xlsx', store: 'spreadsheet-workbench' },
] as const;

function resolveOfficeSkills(catalog: SkillCatalogEntry[]) {
  const byName = new Map(catalog.map((skill) => [skill.name, skill]));
  return OFFICE_SKILLS.map(({ bundled, store }) => {
    const installed = byName.get(bundled) ?? byName.get(store);
    return { name: installed?.name ?? store, installed };
  });
}

const SKILL_PRESETS = [
  {
    id: 'core',
    names: [...CORE_SKILL_NAMES],
    en: 'Core',
    zh: '核心',
  },
  {
    id: 'office',
    names: CORE_SKILL_NAMES,
    en: 'Office',
    zh: '办公成果',
  },
  {
    id: 'local-app',
    names: [...CORE_SKILL_NAMES, 'build-xopc-local-app'],
    en: 'Local App',
    zh: '本地应用',
  },
] as const;

type SkillFilter = 'all' | 'enabled' | 'excluded';

export function AgentDefaultsSkillsPanel({
  draft,
  setDraft,
  zh,
}: {
  draft: AgentDefaults;
  setDraft: Dispatch<SetStateAction<AgentDefaults>>;
  zh: boolean;
}) {
  const { data, error, isLoading, mutate } = useSWR('agent-defaults-skills-catalog', getSkills, { revalidateOnFocus: false });
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SkillFilter>('all');
  const [inspectedSkillName, setInspectedSkillName] = useState<string>();
  const [installingOffice, setInstallingOffice] = useState(false);
  const [officeError, setOfficeError] = useState<string>();
  const officeNeedsInstall = data && resolveOfficeSkills(data.catalog).some(({ installed }) => !installed);
  const configuredIds = draft.skills.mode === 'selected' ? draft.skills.include : draft.skills.exclude;

  const isIncluded = (name: string) => draft.skills.mode === 'selected'
    ? draft.skills.include.includes(name)
    : !draft.skills.exclude.includes(name);

  const fullCatalog = useMemo(() => {
    const catalog = [...(data?.catalog ?? [])];
    const known = new Set(catalog.map((skill) => skill.name));
    for (const name of configuredIds) {
      if (!known.has(name)) catalog.push({ name, description: '', enabled: true } as SkillCatalogEntry);
    }
    return catalog.sort((left, right) => left.name.localeCompare(right.name));
  }, [configuredIds, data?.catalog]);

  const skills = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return fullCatalog.filter((skill) => {
      const included = draft.skills.mode === 'selected'
        ? draft.skills.include.includes(skill.name)
        : !draft.skills.exclude.includes(skill.name);
      if (filter === 'enabled' && !(skill.enabled && included)) return false;
      if (filter === 'excluded' && (!skill.enabled || included)) return false;
      return !normalizedQuery || `${skill.name} ${skill.description}`.toLowerCase().includes(normalizedQuery);
    });
  }, [draft.skills, filter, fullCatalog, query]);

  const toggleSkill = (name: string) => {
    if (draft.skills.mode === 'selected') {
      const include = draft.skills.include.includes(name)
        ? draft.skills.include.filter((item) => item !== name)
        : unique([...draft.skills.include, name]);
      setDraft({ ...draft, skills: { mode: 'selected', include } });
      return;
    }
    const exclude = draft.skills.exclude.includes(name)
      ? draft.skills.exclude.filter((item) => item !== name)
      : unique([...draft.skills.exclude, name]);
    setDraft({ ...draft, skills: { mode: 'all-enabled', exclude } });
  };

  const enabledCatalogCount = fullCatalog.filter((skill) => skill.enabled).length;
  const selectedCount = fullCatalog.filter((skill) => skill.enabled && isIncluded(skill.name)).length;
  const inspectedSkill = inspectedSkillName
    ? fullCatalog.find((skill) => skill.name === inspectedSkillName)
    : undefined;

  const selectPreset = async (preset: (typeof SKILL_PRESETS)[number]) => {
    if (!data || installingOffice) return;
    setOfficeError(undefined);
    const previousPolicy = JSON.stringify(draft.skills);
    let catalog = data.catalog;
    let names: readonly string[] = preset.names;

    if (preset.id === 'office') {
      let office = resolveOfficeSkills(catalog);
      const missing = office.filter(({ installed }) => !installed);
      const disabled = office.filter(({ installed }) => installed?.enabled === false).map(({ name }) => name);
      const enableMessage = (skillNames: string[]) => zh
        ? `请先在技能页面启用 ${skillNames.join(', ')}，再应用办公成果预设。`
        : `Enable ${skillNames.join(', ')} on the Skills page before applying the Office preset.`;
      if (disabled.length > 0) {
        setOfficeError(enableMessage(disabled));
        return;
      }

      if (missing.length > 0) {
        setInstallingOffice(true);
        try {
          const results = await Promise.allSettled(missing.map(({ name }) =>
            installMarketplaceSkill({ name, target: 'global', overwrite: false }),
          ));
          const refreshed = await getSkills();
          await mutate(refreshed, { revalidate: false });
          catalog = refreshed.catalog;
          office = resolveOfficeSkills(catalog);
          const unavailable = office.filter(({ installed }) => !installed).map(({ name }) => {
            const result = results[missing.findIndex((skill) => skill.name === name)];
            return result?.status === 'rejected' && result.reason instanceof Error
              ? `${name} · ${result.reason.message}`
              : name;
          });
          if (unavailable.length > 0) {
            setOfficeError(zh ? `未能安装办公技能。${unavailable.join('；')}` : `Could not install Office skills. ${unavailable.join(', ')}`);
            return;
          }
          const newlyDisabled = office.filter(({ installed }) => installed?.enabled === false).map(({ name }) => name);
          if (newlyDisabled.length > 0) {
            setOfficeError(enableMessage(newlyDisabled));
            return;
          }
        } catch (err) {
          setOfficeError(err instanceof Error ? err.message : String(err));
          return;
        } finally {
          setInstallingOffice(false);
        }
      }
      names = [...names, ...office.map(({ name }) => name)];
    }

    const enabled = new Set(catalog.filter((skill) => skill.enabled).map((skill) => skill.name));
    const include = unique(names.filter((name) => enabled.has(name)));
    setDraft((current) => JSON.stringify(current.skills) === previousPolicy
      ? { ...current, skills: { mode: 'selected', include } }
      : current);
  };

  const filterOptions: Array<{ id: SkillFilter; label: string }> = [
    { id: 'all', label: zh ? '全部' : 'All' },
    { id: 'enabled', label: zh ? '已启用' : 'Enabled' },
    { id: 'excluded', label: zh ? '已排除' : 'Excluded' },
  ];

  return (
    <div className="space-y-4">
      <section className="rounded-xl bg-surface-hover/20 px-4 py-1 sm:px-5">
        <div className="divide-y divide-edge-subtle">
          <div className="flex flex-col gap-2.5 py-3.5 md:flex-row md:items-center md:justify-between md:gap-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-fg">{zh ? '默认范围' : 'Default scope'}</p>
              <p className="mt-0.5 text-xs text-fg-subtle">
                {draft.skills.mode === 'all-enabled'
                  ? (zh ? '新安装的技能将自动对所有智能体可用。' : 'Newly enabled skills are added automatically.')
                  : (zh ? '严格受控：新安装的技能不会自动加入。' : 'Controlled mode: new skills are not added automatically.')}
              </p>
            </div>
            <SlidingTabList
              className="inline-flex w-fit max-w-full shrink-0 gap-0.5 rounded-lg bg-surface-base p-1"
              role="group"
              aria-label={zh ? '技能策略' : 'Skill policy'}
              indicatorClassName="rounded-md bg-surface-panel shadow-surface"
            >
              <button
                type="button"
                aria-pressed={draft.skills.mode === 'all-enabled'}
                onClick={() => setDraft({ ...draft, skills: { mode: 'all-enabled', exclude: [] } })}
                className={cn(
                  'whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition-colors',
                  draft.skills.mode === 'all-enabled'
                    ? 'bg-surface-panel text-fg shadow-surface'
                    : 'text-fg-muted hover:text-fg',
                )}
              >
                {zh ? '全部已启用' : 'All enabled'}
              </button>
              <button
                type="button"
                aria-pressed={draft.skills.mode === 'selected'}
                onClick={() => setDraft({ ...draft, skills: { mode: 'selected', include: [] } })}
                className={cn(
                  'whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition-colors',
                  draft.skills.mode === 'selected'
                    ? 'bg-surface-panel text-fg shadow-surface'
                    : 'text-fg-muted hover:text-fg',
                )}
              >
                {zh ? '仅选中' : 'Selected only'}
              </button>
            </SlidingTabList>
          </div>

          <div className="py-3.5">
            <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between md:gap-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-fg">{zh ? '快捷组合' : 'Capability packs'}</p>
                <p className="mt-0.5 text-xs text-fg-subtle">
                  {zh ? '一键切换为对应能力包，替换当前选择。' : 'Replace current selection with a preset pack.'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {SKILL_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => void selectPreset(preset)}
                    disabled={!data || installingOffice}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {preset.id === 'office' && installingOffice ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                    {preset.id === 'office' && installingOffice
                      ? (zh ? '正在安装办公技能' : 'Installing Office skills')
                      : preset.id === 'office' && officeNeedsInstall
                        ? (zh ? '安装并应用办公成果' : 'Install and apply Office')
                        : (zh ? preset.zh : preset.en)}
                  </button>
                ))}
              </div>
            </div>
            {officeError ? <p className="mt-2.5 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg" role="alert">{officeError}</p> : null}
          </div>
        </div>
      </section>

      <section className="rounded-xl bg-surface-hover/20 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-fg">
              {draft.skills.mode === 'selected' ? (zh ? '可用技能' : 'Selected skills') : (zh ? '可用技能' : 'Available skills')}
            </h2>
            <span className="rounded-full bg-surface-base px-2 py-0.5 font-mono text-xs text-fg-subtle">
              {selectedCount} / {enabledCatalogCount}
            </span>
            <SlidingTabList
              className="inline-flex gap-0.5 rounded-lg bg-surface-base p-0.5"
              role="group"
              aria-label={zh ? '技能筛选' : 'Skill filter'}
              indicatorClassName="rounded-md bg-surface-panel shadow-surface"
            >
              {filterOptions.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={filter === option.id}
                  onClick={() => setFilter(option.id)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                    filter === option.id ? 'bg-surface-panel text-fg shadow-surface' : 'text-fg-muted hover:text-fg',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </SlidingTabList>
          </div>
          <label className="relative block w-full sm:w-56">
            <span className="sr-only">{zh ? '搜索技能' : 'Search skills'}</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
            <input
              type="search"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={zh ? '搜索技能…' : 'Search skills…'}
              className="w-full rounded-lg border border-edge bg-surface-panel py-1.5 pl-8 pr-3 text-sm text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
            />
          </label>
        </div>

        {error ? (
          <p className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg" role="alert">
            {error instanceof Error ? error.message : String(error)}
          </p>
        ) : null}

        {isLoading ? (
          <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
            {[0, 1, 2, 3, 4, 5].map((item) => <Skeleton key={item} className="h-9 rounded-lg" />)}
          </div>
        ) : (
          <div className="mt-3 max-h-[26rem] overflow-y-auto rounded-xl bg-surface-base/45 p-1.5">
            {skills.length > 0 ? (
              <div className="grid gap-1 sm:grid-cols-2">
                {skills.map((skill) => {
                  const checked = isIncluded(skill.name);
                  const inspecting = inspectedSkillName === skill.name;
                  return (
                    <div
                      key={skill.name}
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-lg border px-3 py-2 transition-colors',
                        inspecting
                          ? 'border-accent/50 bg-accent-soft/60'
                          : 'border-transparent bg-surface-panel/75 hover:bg-surface-hover/70',
                        !skill.enabled && 'opacity-55',
                      )}
                    >
                      <label className={cn('flex min-w-0 flex-1 items-center gap-2.5', skill.enabled ? 'cursor-pointer' : 'cursor-not-allowed')}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!skill.enabled}
                          onChange={() => toggleSkill(skill.name)}
                          className="ui-checkbox"
                        />
                        <span className={cn('truncate text-sm font-medium', checked && skill.enabled ? 'text-fg' : 'text-fg-muted')}>
                          {skill.name}
                        </span>
                        {!skill.enabled ? (
                          <span className="shrink-0 rounded-full bg-surface-hover px-1.5 py-0.5 text-[10px] text-fg-subtle">
                            {zh ? '全局未启用' : 'Off'}
                          </span>
                        ) : null}
                      </label>
                      {skill.description ? (
                        <button
                          type="button"
                          aria-label={zh ? `查看 ${skill.name} 说明` : `Inspect ${skill.name}`}
                          aria-pressed={inspecting}
                          onClick={() => setInspectedSkillName(inspecting ? undefined : skill.name)}
                          className={cn(
                            'inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md p-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                            inspecting ? 'text-accent-fg' : 'text-fg-subtle hover:bg-surface-hover hover:text-fg',
                          )}
                        >
                          <Info className="size-3.5" aria-hidden />
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="px-4 py-8 text-center text-xs text-fg-muted">{zh ? '没有匹配的技能。' : 'No matching skills.'}</p>
            )}
          </div>
        )}

        {inspectedSkill?.description ? (
          <div className="mt-3 rounded-lg border border-edge bg-surface-panel px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <code className="text-xs font-semibold text-fg">{inspectedSkill.name}</code>
              <button
                type="button"
                aria-label={zh ? '收起技能说明' : 'Close skill details'}
                onClick={() => setInspectedSkillName(undefined)}
                className="inline-flex cursor-pointer items-center rounded p-0.5 text-fg-subtle hover:bg-surface-hover hover:text-fg"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </div>
            <p className="mt-1 text-xs leading-5 text-fg-muted">{inspectedSkill.description}</p>
          </div>
        ) : null}
      </section>
    </div>
  );
}
