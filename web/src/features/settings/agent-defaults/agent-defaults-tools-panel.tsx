import { ChevronRight, Search, SlidersHorizontal } from 'lucide-react';
import { useMemo, useState } from 'react';

import { NumberInput } from '@/components/ui/number-input';
import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import type {
  AgentDefaults,
  BuiltinToolSummary,
  ToolPolicy,
} from '@/features/settings/types/agent-gateway';
import { cn } from '@/lib/cn';

import { InfoHintButton, InlineInfoTip, UnitInputFrame } from './settings-compact-ui';
import { compareToolIds, groupToolIds, toolGroup, toolGroupLabel } from './tool-presentation';
import { TrustPolicySection } from './trust-policy-section';

type ToolFilter = 'all' | ToolPolicy['mode'];

function positiveInt(value: string): number | undefined {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function formatLimitSummary(policy: ToolPolicy, zh: boolean): string | null {
  const parts: string[] = [];
  if (policy.maxCallsPerTurn) {
    parts.push(zh ? `${policy.maxCallsPerTurn}次` : `${policy.maxCallsPerTurn}/turn`);
  }
  if (policy.timeoutMs) {
    parts.push(policy.timeoutMs >= 1_000 && policy.timeoutMs % 1_000 === 0
      ? `${policy.timeoutMs / 1_000}s`
      : `${policy.timeoutMs}ms`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function AgentDefaultsToolsPanel({
  draft,
  setDraft,
  builtinTools,
  zh,
}: {
  draft: AgentDefaults;
  setDraft: (draft: AgentDefaults) => void;
  builtinTools: BuiltinToolSummary[];
  zh: boolean;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ToolFilter>('all');
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set());
  const [expandedTool, setExpandedTool] = useState<string>();
  const [showInfo, setShowInfo] = useState(false);

  const descriptions = useMemo(
    () => new Map(builtinTools.map((tool) => [tool.id, tool.description])),
    [builtinTools],
  );
  const allTools = useMemo(
    () => [...new Set([...builtinTools.map((tool) => tool.id), ...Object.keys(draft.tools)])]
      .sort(compareToolIds),
    [builtinTools, draft.tools],
  );
  const counts = useMemo(() => ({
    allow: allTools.filter((id) => (draft.tools[id]?.mode ?? 'allow') === 'allow').length,
    ask: allTools.filter((id) => draft.tools[id]?.mode === 'ask').length,
    deny: allTools.filter((id) => draft.tools[id]?.mode === 'deny').length,
  }), [allTools, draft.tools]);

  const visibleTools = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return allTools.filter((id) => {
      const mode = draft.tools[id]?.mode ?? 'allow';
      const description = descriptions.get(id);
      const group = toolGroup(id);
      const searchable = `${id} ${description?.en ?? ''} ${description?.zh ?? ''} ${toolGroupLabel(group, false)} ${toolGroupLabel(group, true)}`.toLowerCase();
      return (!normalizedQuery || searchable.includes(normalizedQuery)) && (filter === 'all' || mode === filter);
    });
  }, [allTools, descriptions, draft.tools, filter, query]);

  const groupedTools = useMemo(() => groupToolIds(visibleTools), [visibleTools]);
  const forceExpand = Boolean(query.trim() || filter !== 'all' || groupedTools.length === 1);

  const toggleGroup = (group: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  };

  const updateTool = (id: string, patch: Partial<ToolPolicy>) => {
    const current = draft.tools[id] ?? { mode: 'allow' };
    setDraft({ ...draft, tools: { ...draft.tools, [id]: { ...current, ...patch } } });
  };

  const updateGroupMode = (ids: readonly string[], mode: ToolPolicy['mode']) => {
    const nextTools = { ...draft.tools };
    for (const id of ids) {
      const current = nextTools[id] ?? { mode: 'allow' };
      nextTools[id] = { ...current, mode };
    }
    setDraft({ ...draft, tools: nextTools });
  };

  const filterOptions: Array<{ id: ToolFilter; label: string }> = [
    { id: 'all', label: zh ? `全部 ${allTools.length}` : `All ${allTools.length}` },
    { id: 'allow', label: zh ? `允许 ${counts.allow}` : `Allow ${counts.allow}` },
    { id: 'ask', label: zh ? `询问 ${counts.ask}` : `Ask ${counts.ask}` },
    { id: 'deny', label: zh ? `禁用 ${counts.deny}` : `Deny ${counts.deny}` },
  ];

  return (
    <div className="space-y-4">
      <TrustPolicySection zh={zh} />

      <section className="rounded-xl bg-surface-hover/20 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-fg">
              {zh ? '默认工具权限' : 'Default tool permissions'}
            </h2>
            <InfoHintButton
              open={showInfo}
              onToggle={() => setShowInfo((value) => !value)}
              ariaLabel={zh ? '查看工具权限说明' : 'Show tool permission details'}
              controlsId="tools-permission-help"
            />
            <SlidingTabList
              className="inline-flex flex-wrap gap-0.5 rounded-lg bg-surface-base p-0.5"
              role="group"
              aria-label={zh ? '工具筛选' : 'Tool filter'}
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
            <span className="sr-only">{zh ? '搜索工具' : 'Search tools'}</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
            <input
              type="search"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={zh ? '搜索工具…' : 'Search tools…'}
              className="w-full rounded-lg border border-edge bg-surface-panel py-1.5 pl-8 pr-3 text-sm text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
            />
          </label>
        </div>

        <InlineInfoTip id="tools-permission-help" open={showInfo} className="mt-3">
          {zh
            ? '允许：直接执行；询问：执行前确认；禁用：智能体无法使用。分组仅说明用途；命令与组合工具的实际读写及外部影响取决于调用内容，请逐项核对。'
            : 'Allow runs directly, Ask requires confirmation, and Deny makes the tool unavailable. Groups describe intent only; actual impact of commands and composite tools depends on arguments.'}
        </InlineInfoTip>

        <div className="mt-3 divide-y divide-edge-subtle overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel/75">
          {groupedTools.map(({ group, ids }) => {
            const isOpen = forceExpand || openGroups.has(group);
            const askCount = ids.filter((id) => draft.tools[id]?.mode === 'ask').length;
            const denyCount = ids.filter((id) => draft.tools[id]?.mode === 'deny').length;
            return (
              <div key={group}>
                <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 transition-colors hover:bg-surface-hover/50">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleGroup(group)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <ChevronRight
                      className={cn(
                        'size-4 shrink-0 text-fg-subtle transition-transform duration-150 motion-reduce:transition-none',
                        isOpen && 'rotate-90',
                      )}
                      aria-hidden
                    />
                    <span className="truncate text-sm font-medium text-fg">{toolGroupLabel(group, zh)}</span>
                    <span className="shrink-0 font-mono text-xs text-fg-subtle">{ids.length}</span>
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {askCount > 0 ? (
                      <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-fg">
                        {zh ? `${askCount} 询问` : `${askCount} ask`}
                      </span>
                    ) : null}
                    {denyCount > 0 ? (
                      <span className="rounded-full bg-danger-soft px-2 py-0.5 text-[11px] font-medium text-danger-fg">
                        {zh ? `${denyCount} 禁用` : `${denyCount} deny`}
                      </span>
                    ) : null}
                    {askCount === 0 && denyCount === 0 ? (
                      <span className="rounded-full bg-surface-base px-2 py-0.5 text-[11px] text-fg-subtle">
                        {zh ? '全部允许' : 'All allowed'}
                      </span>
                    ) : null}

                    {isOpen && ids.length > 1 ? (
                      <div className="flex items-center gap-1 pl-1">
                        <button
                          type="button"
                          onClick={() => updateGroupMode(ids, 'allow')}
                          className="cursor-pointer rounded-md border border-edge bg-surface-panel px-2 py-0.5 text-[11px] font-medium text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          {zh ? '全允许' : 'Allow all'}
                        </button>
                        <button
                          type="button"
                          onClick={() => updateGroupMode(ids, 'ask')}
                          className="cursor-pointer rounded-md border border-edge bg-surface-panel px-2 py-0.5 text-[11px] font-medium text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          {zh ? '全询问' : 'Ask all'}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>

                {isOpen ? (
                  <div className="space-y-1 bg-surface-base/45 px-2.5 pb-2.5 pt-1">
                    {ids.map((id) => {
                      const policy = draft.tools[id] ?? { mode: 'allow' as const };
                      const description = descriptions.get(id);
                      const expanded = expandedTool === id;
                      const limitSummary = formatLimitSummary(policy, zh);
                      const indicatorClass = policy.mode === 'ask'
                        ? 'rounded-md bg-warning-soft'
                        : policy.mode === 'deny'
                          ? 'rounded-md bg-danger-soft'
                          : 'rounded-md bg-surface-panel shadow-surface';

                      return (
                        <div key={id} className="rounded-lg bg-surface-panel px-3 py-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span className="text-sm font-medium text-fg">
                                {(zh ? description?.zh : description?.en) || id}
                              </span>
                              <code className="text-[11px] text-fg-subtle">{id}</code>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <SlidingTabList
                                className="inline-flex gap-0.5 rounded-lg bg-surface-base p-0.5"
                                role="group"
                                aria-label={id}
                                indicatorClassName={indicatorClass}
                              >
                                {(['allow', 'ask', 'deny'] as const).map((mode) => {
                                  const selected = policy.mode === mode;
                                  return (
                                    <button
                                      key={mode}
                                      type="button"
                                      aria-pressed={selected}
                                      onClick={() => updateTool(id, { mode })}
                                      className={cn(
                                        'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                                        selected
                                          ? mode === 'ask'
                                            ? 'bg-warning-soft text-warning-fg'
                                            : mode === 'deny'
                                              ? 'bg-danger-soft text-danger-fg'
                                              : 'bg-surface-panel text-fg shadow-surface'
                                          : 'text-fg-muted hover:text-fg',
                                      )}
                                    >
                                      {mode === 'allow' ? (zh ? '允许' : 'Allow') : mode === 'ask' ? (zh ? '询问' : 'Ask') : (zh ? '禁用' : 'Deny')}
                                    </button>
                                  );
                                })}
                              </SlidingTabList>

                              <button
                                type="button"
                                aria-label={zh ? `${id} 调用限制` : `${id} call limits`}
                                aria-expanded={expanded}
                                onClick={() => setExpandedTool(expanded ? undefined : id)}
                                className={cn(
                                  'inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                                  limitSummary
                                    ? 'bg-accent-soft text-accent-fg'
                                    : expanded
                                      ? 'bg-surface-hover text-fg'
                                      : 'text-fg-subtle hover:bg-surface-hover hover:text-fg',
                                )}
                              >
                                <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden />
                                {limitSummary ? <span className="font-mono text-[11px]">{limitSummary}</span> : null}
                              </button>
                            </div>
                          </div>

                          {expanded ? (
                            <div className="mt-2.5 grid gap-3 border-t border-edge-subtle pt-2.5 sm:grid-cols-2">
                              <label className="flex items-center justify-between gap-2 text-xs text-fg-muted">
                                <span>{zh ? '每轮最多调用' : 'Max calls / turn'}</span>
                                <UnitInputFrame unit={zh ? '次' : 'calls'} className="w-32">
                                  <NumberInput
                                    allowEmpty
                                    type="number"
                                    min={1}
                                    value={policy.maxCallsPerTurn ?? ''}
                                    placeholder={zh ? '不限' : 'None'}
                                    onChange={(event) => updateTool(id, { maxCallsPerTurn: positiveInt(event.target.value) })}
                                    className="w-full bg-transparent px-2.5 py-1 text-right text-xs text-fg placeholder:text-fg-subtle outline-none"
                                  />
                                </UnitInputFrame>
                              </label>
                              <label className="flex items-center justify-between gap-2 text-xs text-fg-muted">
                                <span>{zh ? '单次超时' : 'Call timeout'}</span>
                                <UnitInputFrame unit="ms" className="w-32">
                                  <NumberInput
                                    allowEmpty
                                    type="number"
                                    min={1}
                                    value={policy.timeoutMs ?? ''}
                                    placeholder={zh ? '默认' : 'Default'}
                                    onChange={(event) => updateTool(id, { timeoutMs: positiveInt(event.target.value) })}
                                    className="w-full bg-transparent px-2.5 py-1 text-right text-xs text-fg placeholder:text-fg-subtle outline-none"
                                  />
                                </UnitInputFrame>
                              </label>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}

          {groupedTools.length === 0 ? (
            <p className="px-4 py-10 text-center text-xs text-fg-muted">{zh ? '没有匹配的工具。' : 'No matching tools.'}</p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
