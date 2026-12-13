import { CheckCircle2, ListChecks, Loader2, Search } from 'lucide-react';
import { useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import useSWR from 'swr';

import { Skeleton } from '@/components/ui/skeleton';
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
  {
    id: 'desktop-pet',
    names: [...CORE_SKILL_NAMES, 'hatch-pet'],
    en: 'Desktop Pet',
    zh: '桌面宠物',
  },
] as const;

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
  const [installingOffice, setInstallingOffice] = useState(false);
  const [officeError, setOfficeError] = useState<string>();
  const officeNeedsInstall = data && resolveOfficeSkills(data.catalog).some(({ installed }) => !installed);
  const configuredIds = draft.skills.mode === 'selected' ? draft.skills.include : draft.skills.exclude;
  const skills = useMemo(() => {
    const catalog = [...(data?.catalog ?? [])];
    const known = new Set(catalog.map((skill) => skill.name));
    for (const name of configuredIds) {
      if (!known.has(name)) catalog.push({ name, description: '', enabled: true } as SkillCatalogEntry);
    }
    const normalizedQuery = query.trim().toLowerCase();
    return catalog
      .filter((skill) => !normalizedQuery || `${skill.name} ${skill.description}`.toLowerCase().includes(normalizedQuery))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [configuredIds, data?.catalog, query]);

  const isIncluded = (name: string) => draft.skills.mode === 'selected'
    ? draft.skills.include.includes(name)
    : !draft.skills.exclude.includes(name);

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

  const selectedCount = (data?.catalog ?? []).filter((skill) => skill.enabled && isIncluded(skill.name)).length;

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
      const enableMessage = (skills: string[]) => zh
        ? `请先在技能页面启用 ${skills.join(', ')}，再应用办公成果预设。`
        : `Enable ${skills.join(', ')} on the Skills page before applying the Office preset.`;
      if (disabled.length > 0) {
        setOfficeError(enableMessage(disabled));
        return;
      }

      if (missing.length > 0) {
        setInstallingOffice(true);
        try {
          const results = await Promise.allSettled(missing.map(({ name }) =>
            installMarketplaceSkill({ name, provider: 'store', target: 'global', overwrite: false }),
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
        } catch (error) {
          setOfficeError(error instanceof Error ? error.message : String(error));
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

  return (
    <div className="space-y-5">
      <section className="rounded-xl bg-surface-hover/20 p-5">
        <h2 className="text-base font-semibold text-fg">{zh ? '技能策略' : 'Skill policy'}</h2>
        <p className="mt-1 text-sm text-fg-muted">{zh ? '决定所有智能体默认可以使用哪些技能。' : 'Choose which skills every agent can discover and use by default.'}</p>
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <button type="button" onClick={() => setDraft({ ...draft, skills: { mode: 'all-enabled', exclude: [] } })} className={cn('flex items-start gap-3 rounded-xl bg-surface-base/55 p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent', draft.skills.mode === 'all-enabled' ? 'bg-accent-soft shadow-surface' : 'hover:bg-surface-hover')}>
            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-accent" />
            <span><span className="block text-sm font-medium text-fg">{zh ? '使用所有已启用技能' : 'Use every enabled skill'}</span><span className="mt-1 block text-xs leading-5 text-fg-muted">{zh ? '适合需要完整目录的高级智能体；新增技能会自动加入。' : 'For advanced agents that need the full catalog; newly enabled skills are added automatically.'}</span></span>
          </button>
          <button type="button" onClick={() => setDraft({ ...draft, skills: { mode: 'selected', include: [] } })} className={cn('flex items-start gap-3 rounded-xl bg-surface-base/55 p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent', draft.skills.mode === 'selected' ? 'bg-accent-soft shadow-surface' : 'hover:bg-surface-hover')}>
            <ListChecks className="mt-0.5 size-5 shrink-0 text-accent" />
            <span><span className="block text-sm font-medium text-fg">{zh ? '只使用选中的技能' : 'Use selected skills only'}</span><span className="mt-1 block text-xs leading-5 text-fg-muted">{zh ? '适合严格受控的环境；新增技能不会自动加入。' : 'For tightly controlled environments; new skills are not added automatically.'}</span></span>
          </button>
        </div>
        <div className="mt-4">
          <p className="text-xs font-medium text-fg-muted">{zh ? '能力组合（会替换当前选择）' : 'Capability packs (replaces the current selection)'}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {SKILL_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => void selectPreset(preset)}
                disabled={!data || installingOffice}
                className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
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
          {officeError ? <p className="mt-2 text-sm text-danger-fg" role="alert">{officeError}</p> : null}
        </div>
      </section>

      <section className="rounded-xl bg-surface-hover/20 p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><h2 className="text-base font-semibold text-fg">{draft.skills.mode === 'selected' ? (zh ? '选择可用技能' : 'Select available skills') : (zh ? '管理例外' : 'Manage exceptions')}</h2><p className="mt-1 text-sm text-fg-muted">{zh ? `当前默认可用 ${selectedCount} 个技能。` : `${selectedCount} skills are available by default.`}</p></div>
          <label className="relative block w-full sm:w-72"><span className="sr-only">{zh ? '搜索技能' : 'Search skills'}</span><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={zh ? '搜索技能' : 'Search skills'} className="w-full rounded-lg border border-edge bg-surface-panel py-2 pl-9 pr-3 text-sm text-fg outline-none focus:border-accent" /></label>
        </div>
        {error ? <p className="mt-4 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-600">{error instanceof Error ? error.message : String(error)}</p> : null}
        {isLoading ? <div className="mt-4 space-y-2">{[0, 1, 2, 3].map((item) => <Skeleton key={item} className="h-14 rounded-xl" />)}</div> : (
          <div className="mt-4 flex max-h-[32rem] flex-col gap-1 overflow-y-auto rounded-xl bg-surface-base/45 p-1 [&>label]:rounded-lg [&>label]:bg-surface-panel/55">
            {skills.map((skill) => {
              const checked = isIncluded(skill.name);
              return (
                <label key={skill.name} className={cn('flex cursor-pointer items-start gap-3 px-4 py-3 hover:bg-surface-hover/60', !skill.enabled && 'cursor-not-allowed opacity-55')}>
                  <input type="checkbox" checked={checked} disabled={!skill.enabled} onChange={() => toggleSkill(skill.name)} className="mt-0.5 size-4 rounded border-edge accent-[var(--color-accent)]" />
                  <span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium text-fg">{skill.name}</span>{!skill.enabled ? <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[10px] text-fg-muted">{zh ? '全局未启用' : 'Disabled globally'}</span> : null}</span>{skill.description ? <span className="mt-1 block line-clamp-2 text-xs leading-5 text-fg-muted">{skill.description}</span> : null}</span>
                </label>
              );
            })}
            {skills.length === 0 ? <p className="px-4 py-8 text-center text-sm text-fg-muted">{zh ? '没有匹配的技能。' : 'No matching skills.'}</p> : null}
          </div>
        )}
      </section>
    </div>
  );
}
