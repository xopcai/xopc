import {
  AlertTriangle,
  MessageSquarePlus,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { PageTabs } from '@/components/ui/page-tabs';
import { NumberInput } from '@/components/ui/number-input';
import { Button } from '@/components/ui/button';
import { DirectoryPickerPathField } from '@/features/fs/directory-picker-path-field';
import {
  AgentProfileEditor,
  type AgentProfileEditorHandle,
} from '@/features/agents/agent-profile-editor';
import { agentListDisplayName, agentListDisplayDescription, isBuiltInBaselineAgent } from '@/features/agents/agent-display-names';
import { ModelRouteEditor } from '@/features/agents/agent-model-route-editor';
import { updateGatewayAgent, uploadGatewayAgentAvatar } from '@/features/settings/agents-admin-api';
import { compareToolIds, groupToolIds, toolGroupLabel } from '@/features/settings/agent-defaults/tool-presentation';
import { CREATURE_PRESETS } from '@/features/agents/agent-profile-markdown';
import {
  ExternalRuntimeConfigForm,
  ExternalRuntimeRateLimitsSummary,
  ExternalRuntimeStatusDot,
  externalRuntimeDisplayName,
  externalRuntimeShortDescription,
  externalRuntimeStatusLabel,
} from '@/features/agents/external-runtime-config';
import type {
  AgentModelsOverride,
  AgentOverride,
  AgentProfile,
  ExternalRuntimeProbeResult,
  GatewayAgentRow,
  ModelIntent,
  ModelRoute,
  ToolPolicy,
} from '@/features/settings/types/agent-gateway';
import { messages as getMessages, type AgentsSettingsMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useMediaQuery } from '@/lib/use-media-query';

import { AgentAvatarField, type PendingAgentAvatar } from './agent-avatar-field';
import { bumpAgentAvatarCacheRevision } from './agent-avatar-cache';
import { SpecialistProfileEditor } from './specialist-profile-editor';

type AgentPanel = 'overview' | 'runtime' | 'profile' | 'capabilities' | 'work';
type CapabilityPanel = 'specialties' | 'models' | 'tools';
type WorkPanel = 'directory' | 'instructions' | 'tools' | 'runtime';

const SPECIALIST_INTENTS: ModelIntent[] = ['suggestion', 'browser', 'reasoning', 'coding', 'review', 'vision', 'understanding'];
const inputClass = 'w-full rounded-xl border border-edge bg-surface-base px-3 py-2.5 text-sm text-fg outline-none focus:border-accent focus:ring-2 focus:ring-accent/15';

function splitList(value: string): string[] {
  return [...new Set(value.split(',').map((item) => item.trim()).filter(Boolean))];
}

function optionalPositiveInt(value: string): number | undefined {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function InheritedBadge({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-medium text-accent">{children}</span>;
}

function SectionTitle({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <h3 className="text-base font-semibold text-fg">{title}</h3>
        {description ? <p className="mt-1 text-sm leading-5 text-fg-muted">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}

function SummaryCard({ label, value, detail, onClick }: { label: string; value: string; detail: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="min-w-0 rounded-2xl border border-edge bg-surface-base p-4 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
      <p className="text-xs font-medium text-fg-muted">{label}</p>
      <p className="mt-2 truncate text-sm font-semibold text-fg" title={value}>{value}</p>
      <p className="mt-1 text-xs text-fg-subtle">{detail}</p>
    </button>
  );
}

function AdvancedSection({ title, summary, defaultOpen = false, children }: { title: string; summary?: React.ReactNode; defaultOpen?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="rounded-xl border border-edge bg-surface-base p-4"
    >
      <summary className="cursor-pointer text-sm font-medium text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
        {title}
        {summary ? <span className="ml-2 text-xs font-normal text-fg-muted">{summary}</span> : null}
      </summary>
      <div className="mt-4">{children}</div>
    </details>
  );
}

function cleanObject<T extends Record<string, unknown>>(value: T): T | undefined {
  return Object.values(value).some((item) => item !== undefined) ? value : undefined;
}

export function AgentEditor({
  agent,
  toolIds,
  externalRuntimes,
  isTuiDefault = false,
  tuiDefaultSaving = false,
  zh,
  messages,
  externalError,
  onDirtyChange,
  onClose,
  onOpenDefaults,
  onSetTuiDefault,
  onChat,
  onTuneInChat,
  onCreateFromBaseline,
  onDelete,
}: {
  agent: GatewayAgentRow;
  toolIds: string[];
  externalRuntimes?: ExternalRuntimeProbeResult[];
  isTuiDefault?: boolean;
  tuiDefaultSaving?: boolean;
  zh: boolean;
  messages: AgentsSettingsMessages;
  externalError?: string | null;
  onDirtyChange: (dirty: boolean) => void;
  onClose: () => void;
  onOpenDefaults: () => void;
  onSetTuiDefault?: () => void;
  onChat: () => void;
  onTuneInChat?: () => void;
  onCreateFromBaseline?: () => void;
  onDelete: () => void;
}) {
  const [panel, setPanel] = useState<AgentPanel>('overview');
  const desktopNavigation = useMediaQuery('(min-width: 640px)');
  const [capabilityPanel, setCapabilityPanel] = useState<CapabilityPanel>('specialties');
  const [workPanel, setWorkPanel] = useState<WorkPanel>('directory');
  const [workVisited, setWorkVisited] = useState(false);
  const [savedOnce, setSavedOnce] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const scrollPositions = useRef<Record<string, number>>({});
  const [draft, setDraft] = useState<AgentOverride>(() => structuredClone(agent.override));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [profileVisited, setProfileVisited] = useState(false);
  const [documentDirty, setDocumentDirty] = useState({ soul: false, agents: false, tools: false });
  const profileFilesDirty = Object.values(documentDirty).some(Boolean);
  const profileEditorRef = useRef<AgentProfileEditorHandle>(null);
  const workEditorRef = useRef<AgentProfileEditorHandle>(null);
  const toolEditorRef = useRef<AgentProfileEditorHandle>(null);
  const [pendingAvatar, setPendingAvatar] = useState<PendingAgentAvatar | null>(null);
  const [avatarReading, setAvatarReading] = useState(false);

  const externalExecution = draft.execution;
  const isExternal = Boolean(externalExecution);
  const isReadOnlyBaseline = !isExternal && isBuiltInBaselineAgent(agent);
  const externalProbe = externalExecution
    ? externalRuntimes?.find((entry) => entry.kind === externalExecution.kind)
    : undefined;
  const configDirty = !isReadOnlyBaseline && JSON.stringify(draft) !== JSON.stringify(agent.override);
  const dirty = !isReadOnlyBaseline && (configDirty || (!isExternal && profileFilesDirty) || pendingAvatar !== null);
  const invalidModelOverride = !isExternal && !isReadOnlyBaseline && [
    draft.models?.chat,
    draft.models?.background,
    ...Object.values(draft.models?.intents ?? {}),
    draft.models?.imageUnderstanding,
    draft.models?.imageGeneration,
  ].some((route) => route !== undefined && route !== null && !route.primary.trim());

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const allTools = useMemo(
    () => [...new Set([
      ...toolIds, ...Object.keys(agent.effective.tools), ...Object.keys(draft.tools ?? {}),
      ...(draft.toolAllowlist ?? []),
    ])].sort(compareToolIds),
    [agent.effective.tools, draft.toolAllowlist, draft.tools, toolIds],
  );
  const groupedTools = useMemo(() => groupToolIds(allTools), [allTools]);
  const overrideLabels = [
    draft.models ? (zh ? '模型' : 'Models') : null,
    draft.skills ? (zh ? '技能' : 'Skills') : null,
    draft.tools ? (zh ? '工具权限' : 'Tool access') : null,
    null,
  ].filter((label): label is string => Boolean(label));
  const toolAllowlist = draft.toolAllowlist;
  const availableToolCount = toolAllowlist
    ? allTools.filter((id) => toolAllowlist.includes(id) && agent.effective.tools[id]?.mode !== 'deny').length
    : null;
  const deniedToolCount = Object.values(agent.effective.tools).filter((policy) => policy.mode === 'deny').length;
  const askToolCount = Object.values(agent.effective.tools).filter((policy) => policy.mode === 'ask').length;
  const skillSummary = agent.effective.skills.mode === 'selected'
    ? (zh ? `${agent.effective.skills.include.length} 个已选技能` : `${agent.effective.skills.include.length} selected skills`)
    : (zh ? '所有已启用技能' : 'All enabled skills');
  const profileName = draft.profile?.name ?? agent.name ?? agent.id;
  const updateIdentity = (field: keyof Pick<AgentProfile, 'name' | 'description' | 'creature' | 'style' | 'language' | 'emoji' | 'avatar'>, value: string) => {
    setDraft((current) => ({
      ...current,
      profile: { ...current.profile, name: current.profile?.name ?? agent.name ?? agent.id, [field]: value },
    }));
  };
  const workingDirectoryMessages = getMessages(zh ? 'zh' : 'en').chat.workingDirectory;
  const intentLabels: Record<ModelIntent, string> = {
    fast: messages.editorIntentFast,
    suggestion: zh ? '下一轮推荐' : 'Next turn suggestions',
    browser: messages.editorIntentBrowser,
    reasoning: messages.editorIntentReasoning,
    coding: messages.editorIntentCoding,
    review: messages.editorIntentReview,
    vision: messages.editorIntentVision,
    understanding: messages.editorIntentUnderstanding,
  };
  const toolModeLabels = {
    inherit: messages.editorToolModeInherit,
    allow: messages.editorToolModeAllow,
    ask: messages.editorToolModeAsk,
    deny: messages.editorToolModeDeny,
  } as const;

  const save = async () => {
    if (isReadOnlyBaseline) return;
    const completed: string[] = [];
    setSaving(true);
    setError(null);
    try {
      if (!isExternal) {
        await profileEditorRef.current?.save();
        if (documentDirty.soul) completed.push(zh ? '个性与边界' : 'Personality & boundaries');
        await workEditorRef.current?.save();
        if (documentDirty.agents) completed.push(zh ? '工作规范' : 'Working instructions');
        await toolEditorRef.current?.save();
        if (documentDirty.tools) completed.push(zh ? '工具使用约定' : 'Tool guidance');
      }
      if (pendingAvatar) {
        await uploadGatewayAgentAvatar(agent.id, pendingAvatar);
        bumpAgentAvatarCacheRevision(agent.id);
        completed.push(zh ? '头像图片' : 'Avatar image');
      }
      const next = await updateGatewayAgent(
        agent.id,
        isExternal
          ? {
              expectedRevision: agent.revision,
              workspace: draft.workspace ?? null,
              profile: draft.profile,
              execution: draft.execution,
            }
          : {
              expectedRevision: agent.revision,
              specialistProfile: draft.specialistProfile ?? null,
              workspace: draft.workspace ?? null,
              profile: draft.profile,
              models: draft.models ?? null,
              skills: draft.skills ?? null,
              tools: draft.tools ?? null,
              toolAllowlist: draft.toolAllowlist ?? null,
              runtime: draft.runtime ?? null,
            },
      );
      const saved = next.agents.find((candidate) => candidate.id === agent.id);
      if (saved) setDraft(structuredClone(saved.override));
      setDocumentDirty({ soul: false, agents: false, tools: false });
      setSavedOnce(true);
      setPendingAvatar(null);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      setError(completed.length ? (zh ? `已保存：${completed.join('、')}。其余更改未保存，请重试。${reason}` : `Saved: ${completed.join(', ')}. Remaining changes were not saved; retry. ${reason}`) : reason);
    } finally {
      setSaving(false);
    }
  };

  const makeDefault = async () => {
    setSaving(true);
    setError(null);
    try {
      await updateGatewayAgent(agent.id, { setDefault: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const setTool = (id: string, mode: ToolPolicy['mode'] | 'inherit') => {
    const tools = { ...(draft.tools ?? {}) };
    if (mode === 'inherit') delete tools[id];
    else tools[id] = { ...tools[id], mode };
    setDraft({ ...draft, tools: Object.keys(tools).length > 0 ? tools : undefined });
  };

  const setToolAvailable = (id: string, available: boolean) => {
    const toolAllowlist = new Set(draft.toolAllowlist ?? []);
    if (available) toolAllowlist.add(id);
    else toolAllowlist.delete(id);
    const tools = { ...(draft.tools ?? {}) };
    if (available && (tools[id]?.mode === 'deny' || agent.effective.tools[id]?.mode === 'deny')) {
      tools[id] = { ...tools[id], mode: 'allow' };
    }
    setDraft({
      ...draft,
      toolAllowlist: [...toolAllowlist],
      tools: Object.keys(tools).length > 0 ? tools : undefined,
    });
  };

  const setIntent = (intent: ModelIntent, route: ModelRoute | null | undefined) => {
    const models: AgentModelsOverride = { ...(draft.models ?? {}) };
    const intents = { ...(models.intents ?? {}) };
    if (route === undefined) delete intents[intent];
    else intents[intent] = route;
    if (Object.keys(intents).length > 0) models.intents = intents;
    else delete models.intents;
    setDraft({ ...draft, models: Object.keys(models).length > 0 ? models : undefined });
  };

  const handleProfileFilesDirty = useCallback((value: boolean) => setDocumentDirty(current => ({ ...current, soul: value })), []);
  const handleWorkFilesDirty = useCallback((value: boolean) => setDocumentDirty(current => ({ ...current, agents: value })), []);
  const handleToolFilesDirty = useCallback((value: boolean) => setDocumentDirty(current => ({ ...current, tools: value })), []);
  const differs = (keys: Array<keyof AgentOverride>) => keys.some(key => JSON.stringify(draft[key]) !== JSON.stringify(agent.override[key]));
  const identityChanged = JSON.stringify({ ...draft.profile, instructions: undefined }) !== JSON.stringify({ ...agent.override.profile, instructions: undefined });
  const profileDirty = identityChanged || documentDirty.soul || pendingAvatar !== null;
  const capabilityDirty = differs(['models', 'skills', 'tools', 'toolAllowlist', 'specialistProfile']);
  const workDirty = differs(['workspace', 'runtime']) || draft.profile?.instructions !== agent.override.profile?.instructions || documentDirty.agents || documentDirty.tools;
  const executionDirty = differs(['execution', 'workspace']);
  const externalProfileDirty = JSON.stringify(draft.profile) !== JSON.stringify(agent.override.profile) || pendingAvatar !== null;
  const dirtySuffix = (value: boolean) => value ? <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-label={zh ? '有未保存的更改' : 'Unsaved changes'} /> : undefined;
  const navItems: Array<{ id: AgentPanel; label: string; suffix?: React.ReactNode }> = isExternal
    ? [
        { id: 'overview', label: zh ? '概览' : 'Overview' },
        { id: 'runtime', label: zh ? '运行时' : 'Runtime', suffix: dirtySuffix(executionDirty) },
        { id: 'profile', label: zh ? '资料与指令' : 'Profile', suffix: dirtySuffix(externalProfileDirty) },
      ]
    : [
        { id: 'overview', label: zh ? '概览' : 'Overview' },
        { id: 'profile', label: zh ? '个性' : 'Personality', suffix: dirtySuffix(profileDirty) },
        { id: 'capabilities', label: zh ? '能力' : 'Capabilities', suffix: dirtySuffix(capabilityDirty) },
        { id: 'work', label: zh ? '工作设置' : 'Work settings', suffix: dirtySuffix(workDirty) },
      ];
  const scrollKey = panel === 'capabilities' ? `${panel}:${capabilityPanel}` : panel === 'work' ? `${panel}:${workPanel}` : panel;
  const switchPanel = (next: AgentPanel, capability = capabilityPanel, work = workPanel) => {
    scrollPositions.current[scrollKey] = mainRef.current?.scrollTop ?? 0;
    if (next === 'profile') setProfileVisited(true);
    if (next === 'work') setWorkVisited(true);
    setPanel(next);
    setCapabilityPanel(capability);
    setWorkPanel(work);
  };
  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = scrollPositions.current[scrollKey] ?? 0;
  }, [scrollKey]);

  return (
    <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
      <aside className="shrink-0 border-b border-edge px-3 py-2 sm:w-44 sm:overflow-y-auto sm:border-b-0 sm:border-r sm:py-4">
        <PageTabs items={navItems} activeTab={panel} onChange={switchPanel}
          ariaLabel={zh ? '智能体设置' : 'Agent settings'} tabIdPrefix="agent-tab" panelIdPrefix="agent-panel"
          orientation={desktopNavigation ? 'vertical' : 'horizontal'}
          className={cn('m-0 grid overflow-visible p-0 sm:flex sm:flex-col', isExternal ? 'grid-cols-3' : 'grid-cols-4')}
          buttonClassName="min-w-0 justify-center px-1 text-xs sm:justify-start sm:px-3 sm:py-3 sm:text-sm [&>span]:min-w-0 [&>span]:break-words"
          selectedClassName="bg-accent-soft text-accent-fg" />
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <main ref={mainRef} role="tabpanel" id={`agent-panel-${panel}`} aria-labelledby={`agent-tab-${panel}`} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:p-6">
          {error || externalError ? <p role="alert" className="mb-4 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-600">{error ?? externalError}</p> : null}

          {panel === 'overview' && isExternal && externalExecution ? (
            <div className="space-y-6">
              <SectionTitle
                title={agentListDisplayName({ id: agent.id, name: profileName, storeLocalizations: agent.storeLocalizations }, messages)}
                description={externalRuntimeShortDescription(externalExecution.kind, zh)}
                action={(
                  <div className="flex flex-wrap items-center gap-2">
                    {onTuneInChat ? (
                      <Button variant="secondary" onClick={onTuneInChat}>
                        <Sparkles className="size-4" />
                        {zh ? '对话微调' : 'Tune in chat'}
                      </Button>
                    ) : null}
                    <Button onClick={onChat}><MessageSquarePlus className="size-4" />{zh ? '开始对话' : 'Start chat'}</Button>
                  </div>
                )}
              />
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-edge bg-surface-base p-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <ExternalRuntimeStatusDot status={externalProbe?.status} />
                    <p className="text-sm font-semibold text-fg">
                      {externalRuntimeDisplayName(externalExecution.kind)}
                    </p>
                    <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                      {externalRuntimeStatusLabel(externalProbe?.status, zh)}
                    </span>
                    {externalProbe?.version ? (
                      <span className="rounded-md bg-surface-hover px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
                        {externalProbe.version}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1.5 text-xs leading-5 text-fg-muted">
                    {zh
                      ? '直接对话时使用默认工作区（或对话所选目录），在项目对话中自动绑定项目目录；工具调用和上下文由外部 CLI 驱动。'
                      : 'Uses its default workspace (or the folder chosen for that chat) in direct chats and binds the project directory in project chats; tools and execution are driven by the external CLI.'}
                  </p>
                  {externalProbe?.status === 'ready' && externalProbe.rateLimits ? (
                    <div className="max-w-sm">
                      <ExternalRuntimeRateLimitsSummary rateLimits={externalProbe.rateLimits} zh={zh} />
                    </div>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="ghost" onClick={() => switchPanel('profile')}>
                    {zh ? '编辑资料与头像' : 'Edit profile & avatar'}
                  </Button>
                  <Button onClick={() => switchPanel('runtime')}>
                    {zh ? '配置运行时' : 'Configure runtime'}
                  </Button>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <SummaryCard
                  onClick={() => switchPanel('runtime')}
                  label={zh ? '运行时模型' : 'Runtime model'}
                  value={externalExecution.model || (zh ? '跟随 CLI 默认' : 'Auto (CLI default)')}
                  detail={
                    externalExecution.kind === 'codex'
                      ? (externalExecution.homePath
                        ? (zh ? '已自定义 CODEX_HOME' : 'Custom CODEX_HOME')
                        : (zh ? '默认 ~/.codex' : 'Default ~/.codex'))
                      : externalExecution.kind === 'claude'
                        ? (externalExecution.configDir
                          ? (zh ? '已自定义 CLAUDE_CONFIG_DIR' : 'Custom CLAUDE_CONFIG_DIR')
                          : (zh ? '默认 ~/.claude' : 'Default ~/.claude'))
                        : (externalExecution.authMethod
                          ? externalExecution.authMethod
                          : (zh ? '自动使用宿主机登录' : 'Host CLI login'))
                  }
                />
                <SummaryCard
                  onClick={() => switchPanel('profile')}
                  label={zh ? '工作指令' : 'Working instructions'}
                  value={draft.profile?.instructions?.trim() ? (zh ? '已自定义' : 'Configured') : (zh ? '未设置' : 'Not set')}
                  detail={
                    externalExecution.kind === 'codex'
                      ? (zh ? '注入为 Codex developerInstructions' : 'Passed as Codex developerInstructions')
                      : externalExecution.kind === 'claude'
                        ? (zh ? '注入为 Claude --append-system-prompt' : 'Passed as Claude --append-system-prompt')
                        : (zh ? '注入为 Antigravity systemPrompt' : 'Passed as Antigravity systemPrompt')
                  }
                />
                <SummaryCard
                  onClick={() => switchPanel('runtime')}
                  label={zh ? '默认工作区' : 'Default workspace'}
                  value={agent.effective.workspace}
                  detail={draft.workspace ? (zh ? '单独设置' : 'Agent specific') : (zh ? '自动工作区' : 'Automatic workspace')}
                />
              </div>
              <div className="flex items-center justify-between gap-4 rounded-2xl border border-red-500/25 bg-red-500/5 p-4">
                <div>
                  <h4 className="text-sm font-semibold text-red-600">{zh ? '删除智能体' : 'Delete agent'}</h4>
                  <p className="mt-1 text-xs text-fg-muted">
                    {zh ? '配置条目会被移除，删除前仍会再次确认。' : 'The configuration entry will be removed after confirmation.'}
                  </p>
                </div>
                <Button variant="ghost" className="text-red-600" onClick={onDelete}>
                  <AlertTriangle className="size-4" />
                  {zh ? '删除' : 'Delete'}
                </Button>
              </div>
            </div>
          ) : null}

          {panel === 'runtime' && isExternal && externalExecution ? (
            <div className="space-y-6">
              <SectionTitle
                title={zh ? '外部运行时配置' : 'External runtime configuration'}
                description={
                  zh
                    ? '调整 CLI 路径、认证目录与默认模型，并可随时检测宿主机连接与可用模型列表。'
                    : 'Configure CLI paths, auth settings, and default model, then test host connectivity and available models.'
                }
              />
              <ExternalRuntimeConfigForm
                value={externalExecution}
                initialProbe={externalProbe}
                disabled={saving}
                zh={zh}
                workingDirectoryMessages={workingDirectoryMessages}
                onChange={(next) => setDraft((current) => ({ ...current, execution: next }))}
              />
              <section className="rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h4 className="text-sm font-semibold text-fg">{zh ? '默认工作区' : 'Default workspace'}</h4>
                    <p className="mt-1 text-xs leading-5 text-fg-muted">
                      {zh
                        ? '直接与该智能体对话时使用的默认目录；留空则使用自动工作区。项目对话仍使用项目目录。'
                        : 'Default working directory for direct chats with this agent, or leave empty to use the automatic workspace. Project chats still use the project workspace.'}
                    </p>
                  </div>
                  {!draft.workspace ? (
                    <InheritedBadge>{zh ? '自动' : 'Automatic'}</InheritedBadge>
                  ) : (
                    <Button
                      variant="ghost"
                      className="px-2 py-1 text-xs"
                      onClick={() => setDraft((current) => ({ ...current, workspace: undefined }))}
                    >
                      <RotateCcw className="size-3.5" />
                      {zh ? '恢复自动' : 'Use automatic'}
                    </Button>
                  )}
                </div>
                <div className="mt-4">
                  <DirectoryPickerPathField
                    value={draft.workspace ?? ''}
                    onChange={(workspace) => setDraft((current) => ({ ...current, workspace: workspace || undefined }))}
                    wd={workingDirectoryMessages}
                    placeholder={agent.effective.workspace}
                    inputAriaLabel={zh ? '智能体工作区路径' : 'Agent workspace path'}
                    inputClassName={`${inputClass} font-mono`}
                    disabled={saving}
                  />
                </div>
              </section>
            </div>
          ) : null}

          {panel === 'profile' && isExternal && externalExecution ? (
            <div className="space-y-6">
              <SectionTitle
                title={zh ? '资料与指令' : 'Identity & instructions'}
                description={
                  zh
                    ? '设置智能体名称、头像和每次会话附加给外部运行时的工作指令。'
                    : 'Configure display identity and the working instructions injected into each external runtime session.'
                }
              />
              <section className="space-y-4 rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                <AgentAvatarField
                  agentId={agent.id}
                  avatar={draft.profile?.avatar ?? agent.avatar}
                  runtimeKind={externalExecution.kind}
                  zh={zh}
                  disabled={saving}
                  pending={pendingAvatar}
                  onPendingChange={setPendingAvatar}
                  onReadingChange={setAvatarReading}
                  onChange={(avatar) => updateIdentity('avatar', avatar)}
                />
                <div className="grid gap-4 border-t border-edge-subtle pt-4 sm:grid-cols-2">
                  <label className="text-xs font-medium text-fg-muted sm:col-span-2">
                    {zh ? '名称' : 'Name'}
                    <input
                      className={`${inputClass} mt-1.5`}
                      value={profileName}
                      onChange={(event) => updateIdentity('name', event.target.value)}
                      placeholder={externalRuntimeDisplayName(externalExecution.kind)}
                    />
                  </label>
                  <label className="block text-xs font-medium text-fg-muted sm:col-span-2">
                    {zh ? '介绍' : 'Description'}
                    <textarea
                      rows={2}
                      className={`${inputClass} mt-1.5 resize-y leading-6`}
                      value={draft.profile?.description ?? ''}
                      onChange={(event) => updateIdentity('description', event.target.value)}
                      placeholder={zh ? '例如：用于仓库重构、代码审查和自动化修复。' : 'e.g. Dedicated coding agent for refactors, reviews, and fixes.'}
                    />
                  </label>
                </div>
              </section>
              <section className="rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                <h4 className="text-sm font-semibold text-fg">{zh ? '工作指令' : 'Working instructions'}</h4>
                <p className="mt-1 text-xs leading-5 text-fg-muted">
                  {externalExecution.kind === 'codex'
                    ? (zh ? '会在创建或恢复 Codex 会话时作为 developerInstructions 传入。' : 'Sent as developerInstructions when starting or resuming Codex sessions.')
                    : externalExecution.kind === 'claude'
                      ? (zh ? '会在创建或恢复 Claude Code 会话时通过 --append-system-prompt 传入。' : 'Passed via --append-system-prompt when starting or resuming Claude Code sessions.')
                      : (zh ? '会在创建 Antigravity ACP 会话时作为 systemPrompt.append 传入。' : 'Sent as systemPrompt.append when creating Antigravity ACP sessions.')}
                </p>
                <textarea
                  rows={6}
                  className={`${inputClass} mt-3 resize-y leading-6`}
                  value={draft.profile?.instructions ?? ''}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    profile: {
                      ...current.profile,
                      name: current.profile?.name || agent.name || agent.id,
                      instructions: event.target.value || undefined,
                    },
                  }))}
                  placeholder={zh ? '可选：代码风格约束、提交规范、测试要求…' : 'Optional: coding conventions, testing expectations, review style…'}
                />
              </section>
            </div>
          ) : null}

          {panel === 'overview' && !isExternal ? (
            <div className="space-y-6">
              <SectionTitle
                title={agentListDisplayName({ id: agent.id, name: profileName, storeLocalizations: agent.storeLocalizations }, messages)}
                description={isReadOnlyBaseline
                  ? (zh
                    ? '官方调校的内置基线，仅支持只读查看；能力持续跟随全局默认，如需定制人设或规则请新建专属智能体。'
                    : 'Official read-only baseline tuned by xopc. Capabilities follow global defaults; create a new agent to customize role or rules.')
                  : (zh ? '查看当前真正生效的配置。未覆盖的部分会持续跟随全局默认值。' : 'Review what actually takes effect. Anything not overridden keeps following global defaults.')}
                action={(
                  <div className="flex flex-wrap items-center gap-2">
                    {isReadOnlyBaseline ? (
                      onCreateFromBaseline ? (
                        <Button variant="secondary" onClick={onCreateFromBaseline}>
                          <Sparkles className="size-4" />
                          {zh ? '基于此新建' : 'New from baseline'}
                        </Button>
                      ) : null
                    ) : onTuneInChat ? (
                      <Button variant="secondary" onClick={onTuneInChat}>
                        <Sparkles className="size-4" />
                        {zh ? '对话微调' : 'Tune in chat'}
                      </Button>
                    ) : null}
                    <Button onClick={onChat}><MessageSquarePlus className="size-4" />{zh ? '开始对话' : 'Start chat'}</Button>
                  </div>
                )}
              />
              <section className="space-y-3 rounded-2xl border border-edge bg-surface-base p-4">
                <p className="text-sm leading-6 text-fg-muted">{agentListDisplayDescription({ id: agent.id, description: draft.profile?.description, storeLocalizations: agent.storeLocalizations }, messages) || (zh ? '添加介绍，让这个智能体的定位更清晰。' : 'Add a description to explain this agent’s role.')}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {(draft.specialistProfile?.specialties ?? []).map(item => <span key={item} className="rounded-lg bg-surface-hover px-2 py-1 text-xs text-fg-muted">{item}</span>)}
                  <Button variant="ghost" onClick={() => switchPanel('capabilities', 'specialties')}>{zh ? '查看专长' : 'View specialties'}</Button>
                  <Button variant="ghost" onClick={() => switchPanel('profile')}>{isReadOnlyBaseline ? (zh ? '查看个性' : 'View personality') : (zh ? '编辑个性' : 'Edit personality')}</Button>
                </div>
              </section>
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-accent/20 bg-accent/5 p-4">
                <div>
                  <p className="text-sm font-medium text-fg">
                    {isReadOnlyBaseline
                      ? (zh ? '官方内置基线 · 能力使用全局默认' : 'Official built-in baseline · Uses global defaults')
                      : overrideLabels.length > 0
                        ? (zh ? `已自定义：${overrideLabels.join('、')}` : `Customized: ${overrideLabels.join(', ')}`)
                        : (zh ? '能力配置使用全局默认' : 'Capabilities use global defaults')}
                  </p>
                  <p className="mt-1 text-xs leading-5 text-fg-muted">
                    {isReadOnlyBaseline
                      ? (zh ? '内置智能体本身为只读基线；调整模型、技能或工具策略请修改全局默认配置。' : 'This built-in agent stays read-only. Update global defaults to change its models, skills, or tool policies.')
                      : overrideLabels.length > 0
                        ? (zh ? '其他能力会继续跟随全局默认配置。' : 'All other capabilities continue to follow global defaults.')
                        : (zh ? '修改全局默认配置后，这个智能体会自动同步。' : 'This agent updates automatically when global defaults change.')}
                  </p>
                </div>
                <Button onClick={onOpenDefaults}>{zh ? '查看全局默认配置' : 'View global defaults'}</Button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <SummaryCard onClick={() => switchPanel('capabilities', 'models')} label={zh ? '对话模型' : 'Chat model'} value={agent.effective.models.chat.primary} detail={draft.models?.chat ? (zh ? '单独设置' : 'Agent override') : (zh ? '继承全局' : 'Inherited globally')} />
                <SummaryCard onClick={() => switchPanel('capabilities', 'tools')} label={zh ? '技能' : 'Skills'} value={skillSummary} detail={draft.skills ? (zh ? '单独设置' : 'Agent override') : (zh ? '继承全局' : 'Inherited globally')} />
                <SummaryCard onClick={() => switchPanel('capabilities', 'tools')} label={zh ? '工具权限' : 'Tool access'} value={availableToolCount !== null ? (zh ? `${availableToolCount} 个已开放` : `${availableToolCount} in scope`) : deniedToolCount > 0 ? (zh ? `${deniedToolCount} 个禁用` : `${deniedToolCount} denied`) : (zh ? '全部可用' : 'All available')} detail={toolAllowlist ? (zh ? '受智能体工具范围限制' : 'Limited by agent tool scope') : draft.tools ? (zh ? `${Object.keys(draft.tools).length} 个本地覆盖` : `${Object.keys(draft.tools).length} local overrides`) : (zh ? '继承全局' : 'Inherited globally')} />
                <SummaryCard onClick={() => switchPanel('work', capabilityPanel, 'directory')} label={zh ? '工作区' : 'Workspace'} value={agent.effective.workspace} detail={draft.workspace ? (zh ? '单独设置' : 'Agent specific') : (zh ? '自动工作区' : 'Automatic workspace')} />
              </div>
              {!agent.isDefault || (agent.override.enabled && !isTuiDefault && onSetTuiDefault) ? (
                <div className="flex flex-wrap items-center gap-2">
                  {!agent.isDefault ? <Button onClick={() => void makeDefault()} disabled={saving}>{zh ? '设为默认智能体' : 'Make default agent'}</Button> : null}
                  {agent.override.enabled && !isTuiDefault && onSetTuiDefault ? (
                    <Button variant="secondary" onClick={onSetTuiDefault} disabled={saving || tuiDefaultSaving}>
                      {messages.setTuiDefault}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {isReadOnlyBaseline ? (
                <p className="rounded-2xl bg-surface-base p-4 text-sm text-fg-muted">
                  {zh ? '官方内置智能体为只读基线，不可修改或删除。如需定制专属角色或行为规则，请点击上方「基于此新建」。' : 'Official built-in agents are read-only baselines and cannot be modified or deleted. Use "New from baseline" above to create a customized agent.'}
                </p>
              ) : !agent.isDefault ? (
                <div className="flex items-center justify-between gap-4 rounded-2xl border border-red-500/25 bg-red-500/5 p-4"><div><h4 className="text-sm font-semibold text-red-600">{zh ? '删除智能体' : 'Delete agent'}</h4><p className="mt-1 text-xs text-fg-muted">{zh ? '配置条目会被移除，删除前仍会再次确认。' : 'The configuration entry will be removed after confirmation.'}</p></div><Button variant="ghost" className="text-red-600" onClick={onDelete}><AlertTriangle className="size-4" />{zh ? '删除' : 'Delete'}</Button></div>
              ) : (
                <p className="rounded-2xl bg-surface-base p-4 text-sm text-fg-muted">{zh ? '默认智能体不能删除，请先将其他智能体设为默认。' : 'The default agent cannot be deleted. Make another agent the default first.'}</p>
              )}
            </div>
          ) : null}

          {!isExternal && profileVisited ? (
            <div className={cn('space-y-6', panel !== 'profile' && 'hidden')}>
              <SectionTitle
                title={zh ? '资料与个性' : 'Identity and personality'}
                description={isReadOnlyBaseline
                  ? (zh ? '官方内置智能体的只读人设配置；如需调整表达风格或边界，请基于此新建专属智能体。' : 'Read-only identity and personality for this built-in baseline. Create a new agent to customize style or boundaries.')
                  : (zh ? '设置它是谁，以及如何与你交流。' : 'Define who this agent is and how it communicates.')}
              />
              {isReadOnlyBaseline ? (
                <section className="space-y-4 rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <p className="text-xs font-medium text-fg-muted">{zh ? '名称' : 'Name'}</p>
                      <p className="mt-1 text-sm font-medium text-fg">{agentListDisplayName({ id: agent.id, name: profileName, storeLocalizations: agent.storeLocalizations }, messages)}</p>
                    </div>
                    <div>
                      <p className="text-xs font-medium text-fg-muted">{zh ? '角色定位' : 'Role'}</p>
                      <p className="mt-1 text-sm text-fg">{draft.profile?.creature || '—'}</p>
                    </div>
                    <div className="sm:col-span-2">
                      <p className="text-xs font-medium text-fg-muted">{zh ? '介绍' : 'Description'}</p>
                      <p className="mt-1 text-sm leading-6 text-fg-muted">{agentListDisplayDescription({ id: agent.id, description: draft.profile?.description, storeLocalizations: agent.storeLocalizations }, messages) || '—'}</p>
                    </div>
                    {draft.profile?.style ? (
                      <div>
                        <p className="text-xs font-medium text-fg-muted">{zh ? '表达风格' : 'Style'}</p>
                        <p className="mt-1 text-sm text-fg">{draft.profile.style}</p>
                      </div>
                    ) : null}
                    {draft.profile?.language ? (
                      <div>
                        <p className="text-xs font-medium text-fg-muted">{zh ? '主要语言' : 'Primary language'}</p>
                        <p className="mt-1 text-sm text-fg">{draft.profile.language}</p>
                      </div>
                    ) : null}
                  </div>
                </section>
              ) : (
                <section className="rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                  <div className="grid items-center gap-4 sm:grid-cols-2">
                  <div className="min-w-0">
                    <AgentAvatarField agentId={agent.id} avatar={draft.profile?.avatar} zh={zh} disabled={saving}
                      pending={pendingAvatar} onPendingChange={setPendingAvatar} onReadingChange={setAvatarReading}
                      onChange={avatar => updateIdentity('avatar', avatar)} />
                  </div>
                    <label className="text-xs font-medium text-fg-muted">{zh ? '名称' : 'Name'}<input className={`${inputClass} mt-1.5`} value={profileName} onChange={(event) => updateIdentity('name', event.target.value)} placeholder={zh ? '例如：小助' : 'e.g. Nova'} /></label>
                  </div>
                  <div className="mt-4 grid gap-4 sm:grid-cols-2">
                    <label className="text-xs font-medium text-fg-muted sm:col-span-2">{zh ? '介绍' : 'Description'}<textarea rows={2} className={`${inputClass} mt-1.5 resize-y leading-6`} value={draft.profile?.description ?? ''} onChange={(event) => updateIdentity('description', event.target.value)} placeholder={zh ? '例如：帮你整理想法、查找资料，把复杂任务拆成可以执行的步骤。' : 'e.g. Helps organize ideas, research topics, and turn complex tasks into actionable steps.'} /><span className="mt-1.5 block text-xs font-normal">{zh ? '简要说明定位；详细行为在下方「个性与边界」设置。' : 'Describe the agent’s purpose and how it helps. Set detailed behavior in Personality & boundaries below.'}</span></label>

                    <label className="text-xs font-medium text-fg-muted">{zh ? '表达风格' : 'Style'}<input className={`${inputClass} mt-1.5`} value={draft.profile?.style ?? ''} onChange={(event) => updateIdentity('style', event.target.value)} placeholder={zh ? '例如：直接、温和' : 'e.g. direct and warm'} /></label>
                    <label className="text-xs font-medium text-fg-muted">{zh ? '主要语言' : 'Primary language'}<input className={`${inputClass} mt-1.5`} value={draft.profile?.language ?? ''} onChange={(event) => updateIdentity('language', event.target.value)} placeholder={zh ? '例如：简体中文' : 'e.g. English'} /></label>
                  </div>
                  <div className="mt-4"><AdvancedSection title={zh ? '更多身份设置' : 'More identity settings'} summary={[draft.profile?.creature, draft.profile?.emoji].filter(Boolean).join(' · ')}>
                    <div className="grid gap-4 sm:grid-cols-2">
                    <label className="text-xs font-medium text-fg-muted">{zh ? '签名表情（可选）' : 'Signature emoji (optional)'}<input className={`${inputClass} mt-1.5`} value={draft.profile?.emoji ?? ''} onChange={(event) => updateIdentity('emoji', event.target.value)} placeholder="✨" /><span className="mt-1.5 block text-xs font-normal">{zh ? '用于表达个性，与头像分开设置。' : 'A personal touch, separate from the avatar.'}</span></label>
                    <label className="text-xs font-medium text-fg-muted">{zh ? '角色定位' : 'Role'}<input className={`${inputClass} mt-1.5`} list={`agent-creatures-${agent.id}`} value={draft.profile?.creature ?? ''} onChange={(event) => updateIdentity('creature', event.target.value)} placeholder={zh ? 'AI 智能体、研究伙伴…' : 'AI agent, research partner…'} /><datalist id={`agent-creatures-${agent.id}`}>{CREATURE_PRESETS.map((item) => <option key={item.value} value={item.value}>{zh ? item.labelZh : item.labelEn}</option>)}</datalist></label>
                    </div>
                  </AdvancedSection></div>
                </section>
              )}
              <AgentProfileEditor
                ref={profileEditorRef}
                file="SOUL.md"
                agentId={agent.id}
                zh={zh}
                readOnly={isReadOnlyBaseline}
                onDirtyChange={handleProfileFilesDirty}
              />
            </div>
          ) : null}

          {panel === 'capabilities' ? <div className="mb-5 space-y-3">
            <SectionTitle
              title={zh ? '能力' : 'Capabilities'}
              description={isReadOnlyBaseline
                ? (zh ? '只读查看内置基线的专长与生效能力；如需调整模型、技能或工具策略，请前往全局默认配置。' : 'Read-only view of this built-in baseline. Update global defaults to change models, skills, or tool policies.')
                : (zh ? '声明擅长的任务，并配置实际可用的模型、技能与工具。' : 'Describe specialties and configure the models, skills, and tools available to this agent.')}
              action={isReadOnlyBaseline ? <Button variant="secondary" onClick={onOpenDefaults}>{zh ? '查看全局默认配置' : 'View global defaults'}</Button> : undefined}
            />
            <PageTabs items={[
              { id: 'specialties' as const, label: zh ? '擅长的任务' : 'Specialties' },
              { id: 'models' as const, label: zh ? '模型' : 'Models' },
              { id: 'tools' as const, label: zh ? '技能与工具' : 'Skills & tools' },
            ]} activeTab={capabilityPanel} onChange={next => switchPanel('capabilities', next)} ariaLabel={zh ? '能力设置' : 'Capability settings'} tabIdPrefix="agent-capability-tab" panelIdPrefix="agent-capability-panel" />
          </div> : null}
          {panel === 'capabilities' && capabilityPanel === 'specialties' ? <div role="tabpanel" id="agent-capability-panel-specialties" aria-labelledby="agent-capability-tab-specialties">
            {isReadOnlyBaseline ? (
              <section className="space-y-4 rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                <div>
                  <h4 className="text-sm font-semibold text-fg">{zh ? '内置专长' : 'Built-in specialties'}</h4>
                  <p className="mt-1 text-xs text-fg-muted">{zh ? '用于任务路由与委派识别（官方基线只读）。' : 'Used for task routing and delegation matching (read-only baseline).'}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(draft.specialistProfile?.specialties ?? []).length > 0
                    ? (draft.specialistProfile?.specialties ?? []).map((item) => (
                      <span key={item} className="rounded-lg bg-surface-hover px-2.5 py-1 text-xs text-fg">{item}</span>
                    ))
                    : <span className="text-xs text-fg-muted">{zh ? '通用协作' : 'General assistance'}</span>}
                </div>
                {(draft.specialistProfile?.domains?.length || draft.specialistProfile?.taskTypes?.length) ? (
                  <div className="grid gap-4 border-t border-edge-subtle pt-4 sm:grid-cols-2">
                    {draft.specialistProfile?.domains?.length ? (
                      <div>
                        <p className="text-xs font-medium text-fg-muted">{zh ? '领域标签' : 'Domains'}</p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {draft.specialistProfile.domains.map((domain) => (
                            <span key={domain} className="rounded-md bg-surface-hover px-2 py-0.5 font-mono text-[11px] text-fg-muted">{domain}</span>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {draft.specialistProfile?.taskTypes?.length ? (
                      <div>
                        <p className="text-xs font-medium text-fg-muted">{zh ? '任务类型' : 'Task types'}</p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {draft.specialistProfile.taskTypes.map((taskType) => (
                            <span key={taskType} className="rounded-md bg-surface-hover px-2 py-0.5 font-mono text-[11px] text-fg-muted">{taskType}</span>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </section>
            ) : (
              <SpecialistProfileEditor profile={draft.specialistProfile} zh={zh}
                onChange={(specialistProfile) => setDraft(current => ({ ...current, specialistProfile }))} />
            )}
          </div> : null}

          {panel === 'capabilities' && capabilityPanel === 'models' ? (
            isReadOnlyBaseline ? (
              <div role="tabpanel" id="agent-capability-panel-models" aria-labelledby="agent-capability-tab-models" className="space-y-4">
                <section className="space-y-3 rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-fg">{zh ? '当前生效模型（继承全局默认）' : 'Effective models (inherited globally)'}</h4>
                      <p className="mt-1 text-xs text-fg-muted">{zh ? '修改全局默认模型后，此内置智能体会自动同步。' : 'Changes to global default models apply automatically to this built-in agent.'}</p>
                    </div>
                    <InheritedBadge>{zh ? '继承全局' : 'Inherited globally'}</InheritedBadge>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border border-edge bg-surface-panel p-3">
                      <p className="text-xs text-fg-muted">{messages.editorChatModel}</p>
                      <p className="mt-1 truncate font-mono text-xs font-medium text-fg" title={agent.effective.models.chat.primary}>{agent.effective.models.chat.primary}</p>
                    </div>
                    <div className="rounded-xl border border-edge bg-surface-panel p-3">
                      <p className="text-xs text-fg-muted">{intentLabels.fast}</p>
                      <p className="mt-1 truncate font-mono text-xs font-medium text-fg">{agent.effective.models.intents.fast?.primary ?? agent.effective.models.chat.primary}</p>
                    </div>
                    {agent.effective.models.background ? (
                      <div className="rounded-xl border border-edge bg-surface-panel p-3">
                        <p className="text-xs text-fg-muted">{zh ? '后台省流巡检' : 'Background'}</p>
                        <p className="mt-1 truncate font-mono text-xs font-medium text-fg">{agent.effective.models.background.primary}</p>
                      </div>
                    ) : null}
                    {SPECIALIST_INTENTS.filter((intent) => agent.effective.models.intents[intent]).map((intent) => (
                      <div key={intent} className="rounded-xl border border-edge bg-surface-panel p-3">
                        <p className="text-xs text-fg-muted">{intentLabels[intent]}</p>
                        <p className="mt-1 truncate font-mono text-xs font-medium text-fg">{agent.effective.models.intents[intent]!.primary}</p>
                      </div>
                    ))}
                    {agent.effective.models.imageUnderstanding ? (
                      <div className="rounded-xl border border-edge bg-surface-panel p-3">
                        <p className="text-xs text-fg-muted">{zh ? '图片理解' : 'Image understanding'}</p>
                        <p className="mt-1 truncate font-mono text-xs font-medium text-fg">{agent.effective.models.imageUnderstanding.primary}</p>
                      </div>
                    ) : null}
                    {agent.effective.models.imageGeneration ? (
                      <div className="rounded-xl border border-edge bg-surface-panel p-3">
                        <p className="text-xs text-fg-muted">{zh ? '图片生成' : 'Image generation'}</p>
                        <p className="mt-1 truncate font-mono text-xs font-medium text-fg">{agent.effective.models.imageGeneration.primary}</p>
                      </div>
                    ) : null}
                  </div>
                </section>
              </div>
            ) : (
            <div role="tabpanel" id="agent-capability-panel-models" aria-labelledby="agent-capability-tab-models" className="space-y-6">
              <SectionTitle
                title={zh ? '模型路由' : 'Model routing'}
                description={zh ? '默认只需关注主对话模型；快响应、后台巡检、专项意图与图片能力按需在下方展开覆盖，默认继承全局设置。' : 'Focus on the primary chat model by default; expand fast, background, specialist intent, or image overrides below only when needed.'}
                action={draft.models ? <Button variant="ghost" onClick={() => setDraft({ ...draft, models: undefined })}><RotateCcw className="size-4" />{zh ? '全部继承' : 'Inherit all'}</Button> : undefined}
              />
              <div>
                <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{zh ? '主对话模型' : 'Primary chat model'}</h4>
                <ModelRouteEditor label={messages.editorChatModel} inherited={agent.effective.models.chat} value={draft.models?.chat} zh={zh} onChange={(chat) => {
                  const models = { ...(draft.models ?? {}) };
                  if (chat) models.chat = chat;
                  else delete models.chat;
                  setDraft({ ...draft, models: Object.keys(models).length > 0 ? models : undefined });
                }} />
              </div>
              <AdvancedSection
                title={zh ? '快响应与后台模型' : 'Fast & background tiers'}
                summary={draft.models?.intents?.fast || draft.models?.background ? (zh ? '已自定义' : 'Customized') : (zh ? '继承全局' : 'Inherited globally')}
                defaultOpen={Boolean(draft.models?.intents?.fast || draft.models?.background)}
              >
                <div className="space-y-3">
                  <ModelRouteEditor
                    label={intentLabels.fast}
                    inherited={agent.effective.models.intents.fast ?? agent.effective.models.chat}
                    value={draft.models?.intents?.fast}
                    zh={zh}
                    allowChatFallback
                    onChange={(route) => setIntent('fast', route)}
                  />
                  <ModelRouteEditor
                    label={zh ? '后台省流巡检（巡检 / 摘要 / 压缩）' : 'Background (triage / digest / compaction)'}
                    inherited={agent.effective.models.background ?? agent.effective.models.intents.fast ?? agent.effective.models.chat}
                    value={draft.models?.background}
                    zh={zh}
                    allowChatFallback
                    onChange={(background) => {
                      const models = { ...(draft.models ?? {}) };
                      if (background === undefined) delete models.background;
                      else models.background = background;
                      setDraft({ ...draft, models: Object.keys(models).length > 0 ? models : undefined });
                    }}
                  />
                </div>
              </AdvancedSection>
              <AdvancedSection
                title={zh ? '专项任务意图' : 'Specialist task intents'}
                summary={zh ? '按推理、编程、评审、视觉、画像理解细化覆盖；默认继承全局设置。' : 'Optional overrides for reasoning, coding, review, vision, and understanding; inherits global defaults.'}
                defaultOpen={SPECIALIST_INTENTS.some((intent) => draft.models?.intents?.[intent] !== undefined)}
              >
                <div className="space-y-3">
                  {SPECIALIST_INTENTS.map((intent) => (
                    <ModelRouteEditor
                      key={intent}
                      label={intentLabels[intent]}
                      inherited={agent.effective.models.intents[intent]
                        ?? (intent === 'suggestion' ? agent.effective.models.intents.fast : undefined)
                        ?? agent.effective.models.chat}
                      value={draft.models?.intents?.[intent]}
                      zh={zh}
                      allowChatFallback
                      modelKind={intent === 'vision' ? 'vision' : 'text'}
                      onChange={(route) => setIntent(intent, route)}
                    />
                  ))}
                </div>
              </AdvancedSection>
              <AdvancedSection
                title={zh ? '图片能力' : 'Image capabilities'}
                summary={draft.models?.imageUnderstanding !== undefined || draft.models?.imageGeneration !== undefined ? (zh ? '已自定义' : 'Customized') : (zh ? '继承全局' : 'Inherited globally')}
                defaultOpen={draft.models?.imageUnderstanding !== undefined || draft.models?.imageGeneration !== undefined}
              >
                <div className="space-y-3">
                  <ModelRouteEditor
                    label={zh ? '图片理解' : 'Image understanding'}
                    modelKind="vision"
                    inherited={agent.effective.models.imageUnderstanding}
                    value={draft.models?.imageUnderstanding}
                    zh={zh}
                    allowDisabled
                    onChange={(imageUnderstanding) => {
                      const models = { ...(draft.models ?? {}) };
                      if (imageUnderstanding === undefined) delete models.imageUnderstanding;
                      else models.imageUnderstanding = imageUnderstanding;
                      setDraft({ ...draft, models: Object.keys(models).length > 0 ? models : undefined });
                    }}
                  />
                  <ModelRouteEditor
                    label={zh ? '图片生成' : 'Image generation'}
                    modelKind="image"
                    inherited={agent.effective.models.imageGeneration}
                    value={draft.models?.imageGeneration}
                    zh={zh}
                    allowDisabled
                    onChange={(imageGeneration) => {
                      const models = { ...(draft.models ?? {}) };
                      if (imageGeneration === undefined) delete models.imageGeneration;
                      else if (imageGeneration === null) models.imageGeneration = null;
                      else models.imageGeneration = {
                        ...imageGeneration,
                        timeoutMs: draft.models?.imageGeneration?.timeoutMs ?? agent.effective.models.imageGeneration?.timeoutMs,
                        autoProviderFallback: draft.models?.imageGeneration?.autoProviderFallback ?? agent.effective.models.imageGeneration?.autoProviderFallback ?? true,
                      };
                      setDraft({ ...draft, models: Object.keys(models).length > 0 ? models : undefined });
                    }}
                  />
                  {draft.models?.imageGeneration ? (
                    <AdvancedSection title={zh ? "图片执行策略" : "Image execution policy"} summary={zh ? "当前超时和回退策略继续生效。" : "Current timeout and fallback settings remain active."}>

                      <div className="grid gap-4 rounded-2xl border border-edge bg-surface-base p-4 sm:grid-cols-2">
                        <label className="text-xs font-medium text-fg-muted">{zh ? '生成超时（毫秒）' : 'Generation timeout (ms)'}<NumberInput allowEmpty type="number" min={1} className={`${inputClass} mt-1.5`} value={draft.models.imageGeneration.timeoutMs ?? ''} onChange={(event) => setDraft({ ...draft, models: { ...draft.models, imageGeneration: { ...draft.models!.imageGeneration!, timeoutMs: optionalPositiveInt(event.target.value) } } })} /></label>
                        <div className="text-xs font-medium text-fg-muted"><span>{zh ? '提供商自动回退' : 'Automatic provider fallback'}</span><SlidingTabList className="mt-1.5 flex rounded-xl bg-surface-hover p-1" role="group" aria-label={zh ? "自动切换服务" : "Automatic provider fallback"} indicatorClassName="rounded-lg bg-surface-panel shadow-surface">{([true, false] as const).map((enabled) => <button aria-pressed={draft.models?.imageGeneration?.autoProviderFallback === enabled} key={String(enabled)} type="button" onClick={() => setDraft({ ...draft, models: { ...draft.models, imageGeneration: { ...draft.models!.imageGeneration!, autoProviderFallback: enabled } } })} className={cn('flex-1 rounded-lg px-3 py-2 text-xs font-medium', draft.models?.imageGeneration?.autoProviderFallback === enabled ? 'bg-surface-panel text-fg shadow-surface' : 'text-fg-muted')}>{enabled ? (zh ? '开启' : 'On') : (zh ? '关闭' : 'Off')}</button>)}</SlidingTabList></div>
                      </div>

                    </AdvancedSection>
                  ) : null}
                </div>
              </AdvancedSection>
            </div>
            )
          ) : null}

          {panel === 'capabilities' && capabilityPanel === 'tools' ? (
            isReadOnlyBaseline ? (
              <div role="tabpanel" id="agent-capability-panel-tools" aria-labelledby="agent-capability-tab-tools" className="space-y-4">
                <section className="space-y-3 rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-fg">{zh ? '技能策略' : 'Skill policy'}</h4>
                      <p className="mt-1 text-xs text-fg-muted">{skillSummary}</p>
                    </div>
                    <InheritedBadge>{zh ? '继承全局' : 'Inherited globally'}</InheritedBadge>
                  </div>
                </section>
                <section className="space-y-3 rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-fg">{zh ? '工具权限' : 'Tool permissions'}</h4>
                      <p className="mt-1 text-xs text-fg-muted">
                        {toolAllowlist
                          ? (zh ? `使用限定工具范围（当前 ${availableToolCount ?? 0} 个开放）。` : `Uses a scoped tool allowlist (${availableToolCount ?? 0} tools enabled).`)
                          : deniedToolCount > 0 || askToolCount > 0
                            ? (zh
                              ? `继承全局默认策略（${[deniedToolCount > 0 ? `${deniedToolCount} 个禁用` : null, askToolCount > 0 ? `${askToolCount} 个需询问` : null].filter(Boolean).join('、')}）。`
                              : `Inherits global defaults (${[deniedToolCount > 0 ? `${deniedToolCount} denied` : null, askToolCount > 0 ? `${askToolCount} ask` : null].filter(Boolean).join(', ')}).`)
                            : (zh ? '全部工具策略继承全局默认配置。' : 'All tool policies inherit global defaults.')}
                      </p>
                    </div>
                    <Button variant="ghost" onClick={onOpenDefaults}>{zh ? '前往全局默认修改' : 'Edit in global defaults'}</Button>
                  </div>
                </section>
              </div>
            ) : (
            <div role="tabpanel" id="agent-capability-panel-tools" aria-labelledby="agent-capability-tab-tools" className="space-y-7">
              <SectionTitle title={zh ? '技能与工具' : 'Skills and tools'} description={zh ? '默认继承全局能力；只设置确实不同的部分。' : 'Keep inheritance for global capabilities; override only agents that genuinely differ.'} />
              <section className="rounded-2xl border border-edge bg-surface-base p-4">
                <div className="flex items-center justify-between gap-3">
                  <div><h4 className="text-sm font-semibold text-fg">{zh ? '技能策略' : 'Skill policy'}</h4><p className="mt-1 text-xs text-fg-muted">{draft.skills ? (zh ? '当前使用单独设置' : 'Using an agent override') : (zh ? '当前继承全局' : 'Currently inherited globally')}</p></div>
                  {draft.skills ? <Button variant="ghost" onClick={() => setDraft({ ...draft, skills: undefined })}><RotateCcw className="size-4" />{zh ? '继承' : 'Inherit'}</Button> : null}
                </div>
                <SlidingTabList className="mt-4 flex gap-2" role="group" aria-label={zh ? "技能策略" : "Skill policy"} indicatorClassName="rounded-lg bg-surface-active">
                  <Button aria-pressed={draft.skills?.mode === 'merge'} variant="ghost" onClick={() => setDraft({ ...draft, skills: { mode: 'merge', add: [], remove: [] } })}>{messages.editorSkillModeMerge}</Button>
                  <Button aria-pressed={draft.skills?.mode === 'replace'} variant="ghost" onClick={() => setDraft({ ...draft, skills: { mode: 'replace', include: [] } })}>{messages.editorSkillModeReplace}</Button>
                </SlidingTabList>
                {draft.skills?.mode === 'merge' ? <div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="text-xs font-medium text-fg-muted">{zh ? '新增技能' : 'Add skills'}<input className={`${inputClass} mt-1.5`} value={draft.skills.add.join(', ')} onChange={(event) => setDraft({ ...draft, skills: { mode: 'merge', add: splitList(event.target.value), remove: draft.skills?.mode === 'merge' ? draft.skills.remove : [] } })} /></label><label className="text-xs font-medium text-fg-muted">{zh ? '移除技能' : 'Remove skills'}<input className={`${inputClass} mt-1.5`} value={draft.skills.remove.join(', ')} onChange={(event) => setDraft({ ...draft, skills: { mode: 'merge', add: draft.skills?.mode === 'merge' ? draft.skills.add : [], remove: splitList(event.target.value) } })} /></label></div> : null}
                {draft.skills?.mode === 'replace' ? <label className="mt-4 block text-xs font-medium text-fg-muted">{zh ? '仅启用这些技能' : 'Enable only these skills'}<input className={`${inputClass} mt-1.5`} value={draft.skills.include.join(', ')} onChange={(event) => setDraft({ ...draft, skills: { mode: 'replace', include: splitList(event.target.value) } })} /></label> : null}
              </section>

              <AdvancedSection
                title={zh ? '工具权限明细' : 'Tool permissions'}
                summary={toolAllowlist
                  ? (zh ? `受限范围（${availableToolCount ?? 0} 个开放）` : `Limited scope (${availableToolCount ?? 0} enabled)`)
                  : draft.tools
                    ? (zh ? `${Object.keys(draft.tools).length} 个本地覆盖` : `${Object.keys(draft.tools).length} local overrides`)
                    : (zh ? '全部继承全局默认' : 'Inherits global defaults')}
                defaultOpen={Boolean(toolAllowlist || draft.tools)}
              >
                <div className="mb-3 flex items-center justify-between">
                  <p className="text-xs text-fg-muted">
                    {toolAllowlist
                      ? (zh ? '此智能体使用限定的工具范围。可在下方启用或移除工具，保存后从下一轮对话生效。' : 'This agent uses a limited tool set. Add or remove tools below; changes apply from the next conversation turn.')
                      : (zh ? '默认全部继承全局工具策略；仅在需要为该智能体单独限制或放行某个工具时覆盖。' : 'Inherits global tool policies by default; override only tools that genuinely differ for this agent.')}
                  </p>
                  {draft.tools ? <Button variant="ghost" onClick={() => setDraft({ ...draft, tools: undefined })}><RotateCcw className="size-4" />{zh ? '全部继承' : 'Inherit all'}</Button> : null}
                </div>
                <div className="divide-y divide-edge overflow-clip rounded-2xl border border-edge bg-surface-base">
                  {groupedTools.map(({ group, ids }) => (
                    <div key={group} className="divide-y divide-edge">
                      <div className="sticky top-0 z-10 flex items-center justify-between bg-surface-panel/95 px-4 py-2 text-xs font-semibold text-fg-muted backdrop-blur-sm">
                        <span>{toolGroupLabel(group, zh)}</span>
                        <span className="font-normal">{ids.length}</span>
                      </div>
                      {ids.map((id) => {
                        if (toolAllowlist && !toolAllowlist.includes(id)) {
                          return <div key={id} className="flex items-center justify-between gap-3 px-4 py-3"><div><code className="text-xs text-fg-muted">{id}</code><p className="mt-1 text-[11px] text-fg-muted">{zh ? '未开放' : 'Unavailable'}</p></div><Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => setToolAvailable(id, true)}>{zh ? '启用' : 'Enable'}</Button></div>;
                        }
                        const local = draft.tools?.[id]?.mode;
                        const effective = agent.effective.tools[id]?.mode ?? 'allow';
                        return <div key={id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"><div><code className="text-xs text-fg">{id}</code><p className="mt-1 text-[11px] text-fg-muted">{local ? (zh ? '单独设置' : 'Agent override') : `${zh ? '继承' : 'Inherits'} ${toolModeLabels[effective]}`}</p></div><div className="flex flex-wrap items-center gap-2"><SlidingTabList className="flex rounded-xl bg-surface-hover p-1" role="group" aria-label={id} indicatorClassName="rounded-lg bg-surface-panel shadow-surface">{(['inherit', 'allow', 'ask', 'deny'] as const).map((mode) => <button aria-pressed={mode === 'inherit' ? !local : local === mode} key={mode} type="button" onClick={() => setTool(id, mode)} className={cn('rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors', (mode === 'inherit' ? !local : local === mode) ? 'bg-surface-panel text-fg shadow-surface' : 'text-fg-muted hover:text-fg')}>{toolModeLabels[mode]}</button>)}</SlidingTabList>{toolAllowlist ? <Button variant="ghost" className="px-2 py-1.5 text-xs" onClick={() => setToolAvailable(id, false)}>{zh ? '移除' : 'Remove'}</Button> : null}</div></div>;
                      })}
                    </div>
                  ))}
                </div>
              </AdvancedSection>
            </div>
            )
          ) : null}

          {workVisited ? (
            <div className={cn('space-y-6', panel !== 'work' && 'hidden')}>
              <SectionTitle
                title={zh ? '工作设置' : 'Work settings'}
                description={isReadOnlyBaseline
                  ? (zh ? '只读查看内置基线的工作目录、规范文档与运行策略。' : 'Read-only view of this built-in baseline’s workspace, instructions, and runtime policy.')
                  : (zh ? '管理工作目录、执行规范与运行策略。' : 'Manage the working directory, instructions, and execution policy.')}
              />
              <PageTabs items={[
                { id: 'directory' as const, label: zh ? '工作目录' : 'Directory', suffix: dirtySuffix(differs(['workspace'])) },
                { id: 'instructions' as const, label: zh ? '工作规范' : 'Instructions', suffix: dirtySuffix(documentDirty.agents || draft.profile?.instructions !== agent.override.profile?.instructions) },
                { id: 'tools' as const, label: zh ? '工具约定' : 'Tool guidance', suffix: dirtySuffix(documentDirty.tools) },
                { id: 'runtime' as const, label: zh ? '运行策略' : 'Runtime', suffix: dirtySuffix(differs(['runtime'])) },
              ]} activeTab={workPanel} onChange={next => switchPanel('work', capabilityPanel, next)}
                ariaLabel={zh ? '工作设置分区' : 'Work settings sections'} tabIdPrefix="agent-work-tab" panelIdPrefix="agent-work-panel" />
              <div role="tabpanel" id="agent-work-panel-directory" aria-labelledby="agent-work-tab-directory" hidden={workPanel !== 'directory'} className="space-y-6">
                <section className="rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div><h4 className="text-sm font-semibold text-fg">{zh ? '工作区' : 'Workspace'}</h4><p className="mt-1 text-xs leading-5 text-fg-muted">{isReadOnlyBaseline ? (zh ? '内置智能体默认使用自动工作区（项目对话会自动绑定项目目录）。' : 'Built-in agents use their automatic workspace (project chats bind the project directory).') : (zh ? '选择这个智能体读写文件时使用的目录；留空则使用自动工作区。' : 'Choose where this agent reads and writes files, or leave it empty to use the automatic workspace.')}</p></div>
                    {isReadOnlyBaseline || !draft.workspace ? <InheritedBadge>{zh ? '自动' : 'Automatic'}</InheritedBadge> : <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setDraft((current) => ({ ...current, workspace: undefined }))}><RotateCcw className="size-3.5" />{zh ? '恢复自动' : 'Use automatic'}</Button>}
                  </div>
                  <div className="mt-4">
                    {isReadOnlyBaseline ? (
                      <p className="rounded-xl border border-edge bg-surface-panel px-3 py-2.5 font-mono text-xs text-fg break-all">{agent.effective.workspace}</p>
                    ) : (
                      <DirectoryPickerPathField
                        value={draft.workspace ?? ''}
                        onChange={(workspace) => setDraft((current) => ({ ...current, workspace: workspace || undefined }))}
                        wd={workingDirectoryMessages}
                        placeholder={agent.effective.workspace}
                        inputAriaLabel={zh ? '智能体工作区路径' : 'Agent workspace path'}
                        inputClassName={`${inputClass} font-mono`}
                        disabled={saving}
                      />
                    )}
                  </div>
                </section>
              </div>
              <div role="tabpanel" id="agent-work-panel-instructions" aria-labelledby="agent-work-tab-instructions" hidden={workPanel !== 'instructions'} className="space-y-6">
                <AgentProfileEditor ref={workEditorRef} file="AGENTS.md" agentId={agent.id} zh={zh} readOnly={isReadOnlyBaseline} onDirtyChange={handleWorkFilesDirty} />
                {isReadOnlyBaseline ? (
                  draft.profile?.instructions ? (
                    <section className="rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                      <h4 className="text-sm font-semibold text-fg">{zh ? '附加指令' : 'Additional instructions'}</h4>
                      <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-fg-muted">{draft.profile.instructions}</p>
                    </section>
                  ) : null
                ) : (
                  <AdvancedSection title={zh ? '附加规则' : 'Additional rules'} summary={draft.profile?.instructions ? (zh ? '已设置' : 'Configured') : undefined}>
                    <h4 className="text-sm font-semibold text-fg">{zh ? '附加指令' : 'Additional instructions'}</h4>
                    <p className="mt-1 text-xs leading-5 text-fg-muted">{zh ? '补充简短的执行规则；长期工作规范请写入上方「工作规范」。' : 'Add short execution rules. Keep lasting work guidance in Working instructions above.'}</p>
                    <textarea rows={4} className={`${inputClass} mt-4 resize-y leading-6`} value={draft.profile?.instructions ?? ''} onChange={(event) => setDraft((current) => ({ ...current, profile: { ...current.profile, name: current.profile?.name || agent.name || agent.id, instructions: event.target.value || undefined } }))} placeholder={zh ? '可选：补充必须始终遵循的规则' : 'Optional: add a rule that must always be followed'} />
                  </AdvancedSection>
                )}
              </div>
              <div role="tabpanel" id="agent-work-panel-tools" aria-labelledby="agent-work-tab-tools" hidden={workPanel !== 'tools'} className="space-y-6">
                <AgentProfileEditor ref={toolEditorRef} file="TOOLS.md" agentId={agent.id} zh={zh} readOnly={isReadOnlyBaseline} onDirtyChange={handleToolFilesDirty} />
              </div>
              <div role="tabpanel" id="agent-work-panel-runtime" aria-labelledby="agent-work-tab-runtime" hidden={workPanel !== 'runtime'} className="space-y-6">
                {isReadOnlyBaseline ? (
                  <section className="space-y-4 rounded-2xl border border-edge bg-surface-base p-4 sm:p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-semibold text-fg">{zh ? '运行策略（继承全局默认）' : 'Runtime policy (inherited globally)'}</h4>
                        <p className="mt-1 text-xs text-fg-muted">{zh ? '执行限制与提示词缓存跟随全局默认设置。' : 'Execution limits and prompt cache follow global defaults.'}</p>
                      </div>
                      <Button variant="ghost" onClick={onOpenDefaults}>{zh ? '查看全局默认配置' : 'View global defaults'}</Button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-xl border border-edge bg-surface-panel p-3">
                        <p className="text-xs text-fg-muted">{zh ? '单次最大轮数' : 'Maximum turns'}</p>
                        <p className="mt-1 font-mono text-xs font-medium text-fg">{agent.effective.runtime.maxTurns ?? (zh ? '系统默认' : 'System default')}</p>
                      </div>
                      <div className="rounded-xl border border-edge bg-surface-panel p-3">
                        <p className="text-xs text-fg-muted">{zh ? '单轮超时（毫秒）' : 'Turn timeout (ms)'}</p>
                        <p className="mt-1 font-mono text-xs font-medium text-fg">{agent.effective.runtime.timeoutMs ?? (zh ? '系统默认' : 'System default')}</p>
                      </div>
                      <div className="rounded-xl border border-edge bg-surface-panel p-3">
                        <p className="text-xs text-fg-muted">{zh ? '最大工具失败次数' : 'Maximum tool failures'}</p>
                        <p className="mt-1 font-mono text-xs font-medium text-fg">{agent.effective.runtime.maxToolFailuresPerTurn ?? (zh ? '系统默认' : 'System default')}</p>
                      </div>
                      <div className="rounded-xl border border-edge bg-surface-panel p-3">
                        <p className="text-xs text-fg-muted">{zh ? '提示词缓存' : 'Prompt cache'}</p>
                        <p className="mt-1 font-mono text-xs font-medium text-fg">{agent.effective.runtime.promptCache ? `${agent.effective.runtime.promptCache.mode} / ${agent.effective.runtime.promptCache.lifetime}` : (zh ? '继承全局' : 'Inherited globally')}</p>
                      </div>
                    </div>
                  </section>
                ) : (
                  <>
                <SectionTitle title={zh ? '运行限制' : 'Runtime limits'} description={zh ? '留空即继承全局限制。' : 'Leave blank to inherit global limits. Use overrides only to tighten or relax a specialist agent.'} action={undefined} />
                <AdvancedSection title={zh ? "执行限制" : "Execution limits"} summary={zh ? "保留当前运行限制；未覆盖的字段继承全局设置。" : "Current limits remain active; unspecified limits inherit globally."}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {([
                      ['maxTurns', zh ? '单次最大轮数' : 'Maximum turns'],
                      ['timeoutMs', zh ? '单轮超时（毫秒）' : 'Turn timeout (ms)'],
                      ['maxToolFailuresPerTurn', zh ? '最大工具失败次数' : 'Maximum tool failures'],
                    ] as const).map(([key, label]) => <label key={key} className="text-xs font-medium text-fg-muted"><span className="flex items-center gap-2">{label}{draft.runtime?.[key] === undefined ? <InheritedBadge>{zh ? '继承' : 'Inherited'}</InheritedBadge> : null}</span><NumberInput allowEmpty type="number" min={1} className={`${inputClass} mt-1.5`} value={draft.runtime?.[key] ?? ''} placeholder={String(agent.effective.runtime[key] ?? '')} onChange={(event) => { const runtime = cleanObject({ ...(draft.runtime ?? {}), [key]: optionalPositiveInt(event.target.value) }); setDraft({ ...draft, runtime }); }} /></label>)}
                  </div>
                </AdvancedSection>

                <AdvancedSection title={zh ? "提示词缓存" : "Prompt cache"} summary={draft.runtime?.promptCache?.mode ?? (zh ? "继承全局" : "Inherited globally")}>
                  <section className="rounded-2xl border border-edge bg-surface-base p-4">
                    <div className="flex items-center justify-between gap-3"><div><h4 className="text-sm font-semibold text-fg">{zh ? '提示词缓存' : 'Prompt cache'}</h4><p className="mt-1 text-xs text-fg-muted">{draft.runtime?.promptCache ? (zh ? '使用单独设置' : 'Using agent override') : (zh ? '继承全局' : 'Inherited globally')}</p></div>{draft.runtime?.promptCache ? <Button variant="ghost" onClick={() => { const runtime = cleanObject({ ...(draft.runtime ?? {}), promptCache: undefined }); setDraft({ ...draft, runtime }); }}><RotateCcw className="size-4" />{zh ? '继承' : 'Inherit'}</Button> : null}</div>
                    {draft.runtime?.promptCache ? <div className="mt-4 grid gap-4 sm:grid-cols-2"><div className="text-xs font-medium text-fg-muted"><span>{zh ? '模式' : 'Mode'}</span><SlidingTabList className="mt-1.5 flex rounded-xl bg-surface-hover p-1" role="group" aria-label={zh ? "缓存模式" : "Cache mode"} indicatorClassName="rounded-lg bg-surface-panel shadow-surface">{(['auto', 'off'] as const).map((mode) => <button aria-pressed={draft.runtime?.promptCache?.mode === mode} key={mode} type="button" onClick={() => setDraft({ ...draft, runtime: { ...draft.runtime, promptCache: { ...draft.runtime!.promptCache!, mode } } })} className={cn('flex-1 rounded-lg px-3 py-2 text-xs font-medium', draft.runtime?.promptCache?.mode === mode ? 'bg-surface-panel text-fg shadow-surface' : 'text-fg-muted')}>{mode === 'auto' ? messages.editorCacheModeAuto : messages.editorCacheModeOff}</button>)}</SlidingTabList></div><div className="text-xs font-medium text-fg-muted"><span>{zh ? '缓存周期' : 'Lifetime'}</span><SlidingTabList className="mt-1.5 flex rounded-xl bg-surface-hover p-1" role="group" aria-label={zh ? "缓存周期" : "Cache lifetime"} indicatorClassName="rounded-lg bg-surface-panel shadow-surface">{(['short', 'long'] as const).map((lifetime) => <button aria-pressed={draft.runtime?.promptCache?.lifetime === lifetime} key={lifetime} type="button" onClick={() => setDraft({ ...draft, runtime: { ...draft.runtime, promptCache: { ...draft.runtime!.promptCache!, lifetime } } })} className={cn('flex-1 rounded-lg px-3 py-2 text-xs font-medium', draft.runtime?.promptCache?.lifetime === lifetime ? 'bg-surface-panel text-fg shadow-surface' : 'text-fg-muted')}>{lifetime === 'short' ? messages.editorCacheLifetimeShort : messages.editorCacheLifetimeLong}</button>)}</SlidingTabList></div></div> : <Button className="mt-4" onClick={() => setDraft({ ...draft, runtime: { ...draft.runtime, promptCache: { ...(agent.effective.runtime.promptCache ?? { mode: 'auto', lifetime: 'short' }) } } })}>{zh ? '自定义缓存策略' : 'Customize cache policy'}</Button>}
                  </section>
                </AdvancedSection>
                  </>
                )}
              </div>
            </div>
          ) : null}

        </main>

        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-edge bg-surface-panel px-5 py-3">
          {isReadOnlyBaseline ? (
            <>
              <p className="text-xs text-fg-muted" role="status">{saving ? (zh ? '更新默认设置中…' : 'Updating default…') : (zh ? '官方内置基线（只读）' : 'Official built-in baseline (read-only)')}</p>
              <div className="flex gap-2">
                {onCreateFromBaseline ? (
                  <Button variant="secondary" onClick={onCreateFromBaseline}>
                    <Sparkles className="size-4" />
                    {zh ? '基于此新建' : 'New from baseline'}
                  </Button>
                ) : null}
                <Button onClick={onClose}>{zh ? '关闭' : 'Close'}</Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-xs text-fg-muted" role="status">{saving ? (zh ? '保存中…' : 'Saving…') : invalidModelOverride ? (zh ? '请补全自定义模型' : 'Complete the custom model reference') : dirty ? (zh ? '有未保存的更改' : 'Unsaved changes') : savedOnce ? (zh ? '更改已保存' : 'Changes saved') : (zh ? '未修改' : 'No changes')}</p>
              <div className="flex gap-2"><Button onClick={onClose}>{zh ? '关闭' : 'Close'}</Button><Button variant="primary" disabled={saving || avatarReading || !dirty || invalidModelOverride || (draft.profile !== undefined && !draft.profile.name.trim())} onClick={() => void save()}>{saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存更改' : 'Save changes')}</Button></div>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
