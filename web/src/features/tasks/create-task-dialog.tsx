import * as Dialog from '@radix-ui/react-dialog';
import type { TaskPriority } from '@xopcai/gateway-contract';
import {
  AlertCircle,
  Bot,
  Check,
  Circle,
  CircleDashed,
  FolderKanban,
  Loader2,
  Plus,
  SignalHigh,
  SignalLow,
  SignalMedium,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react';

import { Button } from '@/components/ui/button';
import { PopoverSelect, type PopoverSelectOption } from '@/components/ui/popover-select';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { agentListDisplayName } from '@/features/settings/agents/agent-display-names';
import { createTask } from '@/features/tasks/home-api';
import { taskCopy } from '@/features/tasks/task-copy';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { showActivity } from '@/stores/activity-store';

export const DEFINE_TASK_SKILL_NAME = 'define-task';

export interface CreateTaskProjectOption {
  id: string;
  name: string;
}

export interface DefineTaskChatDraft {
  title: string;
  body: string;
  projectId?: string;
  projectName?: string;
  priority: TaskPriority;
  criteria: string[];
}

export function buildDefineTaskChatHref(draft: DefineTaskChatDraft, language: 'zh' | 'en'): string {
  const zh = language === 'zh';
  const params = new URLSearchParams();
  if (draft.projectId?.trim()) {
    params.set('projectId', draft.projectId.trim());
  } else {
    params.set('projectScope', 'none');
  }
  params.set('skill', DEFINE_TASK_SKILL_NAME);

  const parts: string[] = [];
  if (draft.title.trim()) {
    parts.push(zh ? `标题：${draft.title.trim()}` : `Title: ${draft.title.trim()}`);
  }
  if (draft.body.trim()) {
    parts.push(zh ? `说明：${draft.body.trim()}` : `Details: ${draft.body.trim()}`);
  }
  if (draft.priority !== 'normal') {
    parts.push(zh ? `优先级：${draft.priority}` : `Priority: ${draft.priority}`);
  }
  if (draft.criteria.length > 0) {
    parts.push(
      zh
        ? `已有验收想法：${draft.criteria.join('；')}`
        : `Initial criteria: ${draft.criteria.join('; ')}`,
    );
  }

  const prompt = parts.length > 0
    ? (zh
      ? `帮我把这个想法完善成一个可验证的任务（补齐目标、边界和验收标准）再创建：${parts.join('｜')}`
      : `Help refine this into a verifiable task with clear scope and acceptance criteria before creating it: ${parts.join(' | ')}`)
    : (zh
      ? '帮我通过对话梳理一个新任务的目标、约束条件与验收标准，确认后再创建。'
      : 'Help me define a new task in chat with a clear goal, constraints, and acceptance criteria before creating it.');

  params.set('draft', prompt);
  return `/chat/new?${params.toString()}`;
}

export interface CreateTaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  language: 'zh' | 'en';
  projects: readonly CreateTaskProjectOption[];
  agents: readonly ChatAgentOption[];
  defaultProjectId?: string;
  onCreated: () => Promise<void> | void;
  onDefineInChat?: (draft: DefineTaskChatDraft) => void;
}

const CHIP_TRIGGER_BASE =
  'h-8 w-auto max-w-[12.5rem] gap-1.5 rounded-lg border border-edge-subtle bg-surface-grouped/85 px-2.5 text-xs font-medium text-fg shadow-none transition-colors hover:border-edge hover:bg-surface-hover focus-visible:ring-1 focus-visible:ring-accent [&>svg:last-child]:size-3 [&>svg:last-child]:text-current [&>svg:last-child]:opacity-50';

const CHIP_CONTENT_CLASS = 'z-[110] w-auto min-w-[11.5rem] max-w-[16rem]';

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

function PriorityIcon({ priority, className }: { priority: TaskPriority; className?: string }) {
  switch (priority) {
    case 'critical':
      return <AlertCircle className={cn('size-3.5 shrink-0 text-danger-fg', className)} aria-hidden />;
    case 'high':
      return <SignalHigh className={cn('size-3.5 shrink-0 text-warning-fg', className)} aria-hidden />;
    case 'low':
      return <SignalLow className={cn('size-3.5 shrink-0 text-fg-subtle', className)} aria-hidden />;
    case 'normal':
    default:
      return <SignalMedium className={cn('size-3.5 shrink-0 text-fg-muted', className)} aria-hidden />;
  }
}

function priorityChipTone(priority: TaskPriority): string | undefined {
  if (priority === 'critical') {
    return 'border-danger-solid/25 bg-danger-soft text-danger-fg hover:border-danger-solid/40 hover:bg-danger-soft';
  }
  if (priority === 'high') {
    return 'border-warning-solid/25 bg-warning-soft text-warning-fg hover:border-warning-solid/40 hover:bg-warning-soft';
  }
  return undefined;
}

function parseCriteriaLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);
}

export function CreateTaskDialog({
  open,
  onOpenChange,
  language,
  projects,
  agents,
  defaultProjectId = '',
  onCreated,
  onDefineInChat,
}: CreateTaskDialogProps) {
  const zh = language === 'zh';
  const copy = taskCopy(language);
  const { agentsSettings } = messages(language);

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [phase, setPhase] = useState<'ready' | 'backlog'>('ready');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [projectId, setProjectId] = useState(defaultProjectId);
  const [agentId, setAgentId] = useState('');
  const [projectSearch, setProjectSearch] = useState('');
  const [criteriaOpen, setCriteriaOpen] = useState(false);
  const [criteriaItems, setCriteriaItems] = useState<string[]>([]);
  const [criterionDraft, setCriterionDraft] = useState('');
  const [creating, setCreating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const criterionInputRef = useRef<HTMLInputElement | null>(null);

  const resetForm = (nextProjectId: string) => {
    setTitle('');
    setBody('');
    setPhase('ready');
    setPriority('normal');
    setProjectId(nextProjectId);
    setAgentId('');
    setProjectSearch('');
    setCriteriaOpen(false);
    setCriteriaItems([]);
    setCriterionDraft('');
    setErrorMessage(null);
  };

  useEffect(() => {
    if (!open) return;
    setErrorMessage(null);
    setProjectSearch('');
    if (defaultProjectId) {
      setProjectId((current) => current || defaultProjectId);
    }
    const timer = window.setTimeout(() => titleInputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [defaultProjectId, open]);

  useEffect(() => {
    const el = bodyTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(76, Math.min(el.scrollHeight, 200))}px`;
  }, [body, open]);

  const selectedProjectName = useMemo(
    () => projects.find((project) => project.id === projectId)?.name,
    [projectId, projects],
  );

  const stageOptions = useMemo<PopoverSelectOption[]>(
    () => [
      {
        value: 'ready',
        label: zh ? '待开始' : 'Ready',
        icon: <Circle className="size-3.5 shrink-0 text-accent-fg" aria-hidden />,
      },
      {
        value: 'backlog',
        label: zh ? '待规划' : 'Backlog',
        icon: <CircleDashed className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />,
      },
    ],
    [zh],
  );

  const priorityOptions = useMemo<PopoverSelectOption[]>(
    () => [
      { value: 'critical', label: copy.priorityLabels.critical, icon: <PriorityIcon priority="critical" /> },
      { value: 'high', label: copy.priorityLabels.high, icon: <PriorityIcon priority="high" /> },
      { value: 'normal', label: copy.priorityLabels.normal, icon: <PriorityIcon priority="normal" /> },
      { value: 'low', label: copy.priorityLabels.low, icon: <PriorityIcon priority="low" /> },
    ],
    [copy.priorityLabels],
  );

  const priorityChipLabel = useMemo(() => {
    if (priority === 'normal') return zh ? '普通' : 'Normal';
    if (priority === 'low') return zh ? '低' : 'Low';
    if (priority === 'high') return zh ? '高' : 'High';
    return copy.priorityLabels.critical;
  }, [copy.priorityLabels.critical, priority, zh]);

  const filteredProjectOptions = useMemo<PopoverSelectOption[]>(() => {
    const query = projectSearch.trim().toLowerCase();
    return projects
      .filter((project) => !query || project.name.toLowerCase().includes(query))
      .map((project) => ({
        value: project.id,
        label: project.name,
        icon: <FolderKanban className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />,
      }));
  }, [projectSearch, projects]);

  const agentOptions = useMemo<PopoverSelectOption[]>(
    () => agents.map((agent) => ({
      value: agent.id,
      label: agentListDisplayName(agent, agentsSettings),
      icon: <Bot className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />,
    })),
    [agents, agentsSettings],
  );

  const commitCriterionDraft = () => {
    const parsed = parseCriteriaLines(criterionDraft);
    if (parsed.length === 0) return;
    setCriteriaItems((prev) => [...prev, ...parsed]);
    setCriterionDraft('');
  };

  const handleCriterionKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      commitCriterionDraft();
    } else if (event.key === 'Backspace' && !criterionDraft && criteriaItems.length > 0) {
      setCriteriaItems((prev) => prev.slice(0, -1));
    }
  };

  const handleCriterionPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text');
    if (!text.includes('\n')) return;
    const lines = parseCriteriaLines(text);
    if (lines.length <= 1) return;
    event.preventDefault();
    setCriteriaItems((prev) => [...prev, ...lines]);
    setCriterionDraft('');
  };

  const openCriteriaSection = () => {
    setCriteriaOpen(true);
    window.setTimeout(() => criterionInputRef.current?.focus(), 20);
  };

  const handleDefineInChat = () => {
    if (!onDefineInChat || creating) return;
    const allCriteria = [...criteriaItems, ...parseCriteriaLines(criterionDraft)];
    const payload: DefineTaskChatDraft = {
      title: title.trim(),
      body: body.trim(),
      ...(projectId ? { projectId } : {}),
      ...(selectedProjectName ? { projectName: selectedProjectName } : {}),
      priority,
      criteria: allCriteria,
    };
    resetForm(defaultProjectId);
    onOpenChange(false);
    onDefineInChat(payload);
  };

  const submitCreate = async () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle || creating) {
      if (!trimmedTitle) titleInputRef.current?.focus();
      return;
    }

    const pendingCriteria = parseCriteriaLines(criterionDraft);
    const allCriteria = [...criteriaItems, ...pendingCriteria];
    const trimmedBody = body.trim();

    setCreating(true);
    setErrorMessage(null);
    try {
      await createTask({
        idempotencyKey: crypto.randomUUID(),
        title: trimmedTitle,
        ...(trimmedBody ? { body: trimmedBody } : {}),
        ...(projectId ? { projectId } : {}),
        ...(agentId ? { delegateAgentId: agentId } : {}),
        priority,
        contract: {
          objective: trimmedBody || trimmedTitle,
          expectedOutputs: [],
          acceptanceCriteria: allCriteria,
          constraints: [],
          approvalRequired: [],
          assumptions: [],
          risks: [],
          acceptancePolicy: allCriteria.length > 0 ? 'verified_then_review' : 'manual',
          outputDestinations: [],
        },
        dependencies: [],
        context: [],
        authorityGrants: [],
        activation: { mode: 'capture', phase },
      });
      resetForm(defaultProjectId);
      onOpenChange(false);
      await onCreated();
      showActivity({ title: zh ? '任务已创建' : 'Task created', tone: 'success' });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : (zh ? '创建任务失败' : 'Failed to create task');
      setErrorMessage(message);
      showActivity({ title: message, tone: 'error' });
    } finally {
      setCreating(false);
    }
  };

  const handleFormSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitCreate();
  };

  const handleDialogKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submitCreate();
    }
  };

  const shortcutHint = isMacPlatform()
    ? (zh ? '⌘↵ 创建' : '⌘↵ to create')
    : (zh ? 'Ctrl+↵ 创建' : 'Ctrl+↵ to create');

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
        <Dialog.Content
          onKeyDown={handleDialogKeyDown}
          className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(27.5rem,calc(100dvh-2rem))] w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-float focus:outline-none"
        >
          {/* Minimal header */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-edge-subtle px-5 py-3">
            <div className="flex min-w-0 items-center gap-1.5 text-xs">
              {selectedProjectName ? (
                <>
                  <span className="inline-flex max-w-[12rem] items-center gap-1 truncate rounded-md bg-surface-grouped px-1.5 py-0.5 font-medium text-fg-muted">
                    <FolderKanban className="size-3 shrink-0 text-fg-subtle" aria-hidden />
                    <span className="truncate">{selectedProjectName}</span>
                  </span>
                  <span className="text-fg-disabled" aria-hidden>/</span>
                </>
              ) : null}
              <Dialog.Title className="font-medium text-fg-muted">
                {zh ? '新建任务' : 'New task'}
              </Dialog.Title>
              <Dialog.Description className="sr-only">
                {zh ? '创建一个新任务并指定目标、项目和验收标准。' : 'Create a new task with objective, project, and acceptance criteria.'}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button
                type="button"
                variant="ghost"
                className="size-7 rounded-md p-0 text-fg-subtle hover:text-fg"
                aria-label={zh ? '关闭' : 'Close'}
              >
                <X className="size-4" aria-hidden />
              </Button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleFormSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Clean writing canvas + property strip */}
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-4">
              <input
                ref={titleInputRef}
                id="new-task-title"
                type="text"
                required
                autoComplete="off"
                aria-label={zh ? '任务标题' : 'Task title'}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={zh ? '要完成什么目标？' : 'Task title…'}
                className="w-full bg-transparent text-lg font-semibold leading-7 tracking-tight text-fg placeholder:font-medium placeholder:text-fg-disabled"
              />

              <textarea
                ref={bodyTextareaRef}
                id="new-task-body"
                rows={3}
                aria-label={zh ? '说明与背景（可选）' : 'Details (optional)'}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                placeholder={zh ? '补充背景、交付要求或约束条件…' : 'Add background, scope, or delivery notes…'}
                className="mt-1.5 w-full resize-none bg-transparent text-sm leading-relaxed text-fg placeholder:text-fg-disabled"
              />

              {/* Compact Linear-style property chips */}
              <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={copy.taskProperties}>
                <PopoverSelect
                  value={phase}
                  options={stageOptions}
                  placeholder={zh ? '阶段' : 'Stage'}
                  allowEmpty={false}
                  ariaLabel={zh ? '初始阶段' : 'Initial stage'}
                  onChange={(value) => setPhase(value === 'backlog' ? 'backlog' : 'ready')}
                  triggerIcon={
                    phase === 'backlog'
                      ? <CircleDashed className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                      : <Circle className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
                  }
                  triggerClassName={CHIP_TRIGGER_BASE}
                  contentClassName={CHIP_CONTENT_CLASS}
                />

                <PopoverSelect
                  value={priority}
                  options={priorityOptions}
                  placeholder={copy.priority}
                  allowEmpty={false}
                  ariaLabel={copy.priority}
                  selectedLabel={priorityChipLabel}
                  onChange={(value) => setPriority((value || 'normal') as TaskPriority)}
                  triggerIcon={<PriorityIcon priority={priority} />}
                  triggerClassName={cn(CHIP_TRIGGER_BASE, priorityChipTone(priority))}
                  contentClassName={CHIP_CONTENT_CLASS}
                />

                <PopoverSelect
                  value={projectId}
                  options={filteredProjectOptions}
                  placeholder={zh ? '项目' : 'Project'}
                  allowEmpty
                  emptyLabel={zh ? '无（独立任务）' : 'No project'}
                  ariaLabel={zh ? '所属项目' : 'Project'}
                  onChange={(value) => {
                    setProjectId(value);
                    setProjectSearch('');
                  }}
                  triggerIcon={<FolderKanban className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />}
                  triggerClassName={cn(CHIP_TRIGGER_BASE, !projectId && 'text-fg-muted')}
                  contentClassName={CHIP_CONTENT_CLASS}
                  searchPlaceholder={projects.length > 6 ? (zh ? '搜索项目…' : 'Search projects…') : undefined}
                  searchValue={projects.length > 6 ? projectSearch : undefined}
                  onSearchChange={projects.length > 6 ? setProjectSearch : undefined}
                />

                <PopoverSelect
                  value={agentId}
                  options={agentOptions}
                  placeholder={zh ? '执行者' : 'Assignee'}
                  allowEmpty
                  emptyLabel={copy.unassigned}
                  ariaLabel={copy.executorLabel}
                  onChange={setAgentId}
                  triggerIcon={<Bot className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />}
                  triggerClassName={cn(CHIP_TRIGGER_BASE, !agentId && 'text-fg-muted')}
                  contentClassName={CHIP_CONTENT_CLASS}
                />
              </div>

              {/* Progressive disclosure: structured acceptance criteria or conversational define-task handoff */}
              <div className="mt-4 border-t border-edge-subtle pt-3">
                {!criteriaOpen && criteriaItems.length === 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={openCriteriaSection}
                      className="-ml-1.5 inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <Plus className="size-3.5" aria-hidden />
                      <span>{zh ? '添加验收标准' : 'Add acceptance criteria'}</span>
                    </button>
                    {onDefineInChat ? (
                      <button
                        type="button"
                        onClick={handleDefineInChat}
                        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-accent-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        <Sparkles className="size-3.5" aria-hidden />
                        <span>{zh ? '复杂任务？在对话中完善' : 'Define with AI in chat'}</span>
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-muted">
                        <span>{zh ? '验收标准' : 'Acceptance criteria'}</span>
                        {criteriaItems.length > 0 ? (
                          <span className="tabular-nums text-[11px] text-fg-subtle">
                            {criteriaItems.length}
                          </span>
                        ) : null}
                      </span>
                      <div className="flex items-center gap-2">
                        {onDefineInChat ? (
                          <button
                            type="button"
                            onClick={handleDefineInChat}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-accent-fg transition-colors hover:bg-surface-hover"
                          >
                            <Sparkles className="size-3" aria-hidden />
                            <span>{zh ? '交给对话补全' : 'Refine in chat'}</span>
                          </button>
                        ) : null}
                        {criteriaItems.length === 0 && !criterionDraft.trim() ? (
                          <button
                            type="button"
                            onClick={() => setCriteriaOpen(false)}
                            className="rounded px-1.5 py-0.5 text-[11px] text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
                          >
                            {zh ? '收起' : 'Hide'}
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {criteriaItems.length > 0 ? (
                      <ul className="space-y-1">
                        {criteriaItems.map((item, index) => (
                          <li
                            key={`${index}-${item}`}
                            className="group flex items-start gap-2 rounded-lg bg-surface-grouped/70 px-2.5 py-1.5 text-xs text-fg"
                          >
                            <span
                              className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded border border-edge-strong bg-surface-panel text-fg-disabled"
                              aria-hidden
                            >
                              <Check className="size-2.5 opacity-0" />
                            </span>
                            <span className="min-w-0 flex-1 break-words leading-relaxed">{item}</span>
                            <button
                              type="button"
                              onClick={() => setCriteriaItems((prev) => prev.filter((_, i) => i !== index))}
                              aria-label={zh ? `移除验收标准：${item}` : `Remove criterion: ${item}`}
                              className="shrink-0 rounded p-0.5 text-fg-disabled opacity-70 transition-colors hover:bg-surface-hover hover:text-fg group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                            >
                              <X className="size-3" aria-hidden />
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}

                    <div className="flex items-center gap-2 rounded-lg border border-edge-subtle bg-surface-grouped/50 px-2.5 py-1.5 transition-colors focus-within:border-accent/60 focus-within:bg-surface-panel">
                      <Plus className="size-3.5 shrink-0 text-fg-disabled" aria-hidden />
                      <input
                        ref={criterionInputRef}
                        type="text"
                        autoComplete="off"
                        value={criterionDraft}
                        onChange={(event) => setCriterionDraft(event.target.value)}
                        onKeyDown={handleCriterionKeyDown}
                        onPaste={handleCriterionPaste}
                        aria-label={zh ? '新增验收标准' : 'New acceptance criterion'}
                        placeholder={zh ? '输入验收标准，回车添加（支持粘贴多行）…' : 'Add a criterion and press Enter…'}
                        className="min-w-0 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-disabled"
                      />
                      {criterionDraft.trim() ? (
                        <button
                          type="button"
                          onClick={commitCriterionDraft}
                          className="shrink-0 rounded-md bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg transition-colors hover:bg-surface-active"
                        >
                          {zh ? '添加' : 'Add'}
                        </button>
                      ) : null}
                    </div>
                  </div>
                )}
              </div>

              {errorMessage ? (
                <p
                  role="alert"
                  className="mt-3 flex items-center gap-2 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg"
                >
                  <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                  <span>{errorMessage}</span>
                </p>
              ) : null}
            </div>

            {/* Minimal footer with shortcut hint */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-edge-subtle px-5 py-3">
              <span className="hidden text-[11px] text-fg-subtle sm:inline">{shortcutHint}</span>
              <div className="ml-auto flex items-center gap-2">
                <Dialog.Close asChild>
                  <Button type="button" variant="ghost" className="h-8 px-3 text-xs">
                    {zh ? '取消' : 'Cancel'}
                  </Button>
                </Dialog.Close>
                <Button
                  type="submit"
                  variant="primary"
                  className="h-8 px-3.5 text-xs"
                  disabled={!title.trim() || creating}
                >
                  {creating ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                  {creating ? (zh ? '创建中…' : 'Creating…') : (zh ? '创建任务' : 'Create task')}
                </Button>
              </div>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
