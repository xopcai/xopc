import * as Dialog from '@radix-ui/react-dialog';
import type { TaskPriority } from '@xopcai/gateway-contract';
import {
  AlertCircle,
  Bot,
  Circle,
  CircleDashed,
  FileOutput,
  FolderKanban,
  Loader2,
  SignalHigh,
  SignalLow,
  SignalMedium,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

import { Button } from '@/components/ui/button';
import { PopoverSelect, type PopoverSelectOption } from '@/components/ui/popover-select';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import type { AssistantCreationHandoff } from '@/features/chat/composer/assistant-chat-handoff';
import { agentListDisplayName } from '@/features/agents/agent-display-names';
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
}

const MAX_DERIVED_TITLE = 60;

export function deriveTaskTitleFromGoal(goal: string): string {
  const normalized = goal.trim().replace(/\s+/g, ' ');
  if (!normalized) return '';
  const firstClause = normalized.split(/[。！？\n]|(?<=[.!?])\s/)[0]?.trim() || normalized;
  return firstClause.length > MAX_DERIVED_TITLE
    ? `${firstClause.slice(0, MAX_DERIVED_TITLE - 1).trimEnd()}…`
    : firstClause;
}

export function buildDefineTaskAssistantHandoff(
  draft: DefineTaskChatDraft,
  language: 'zh' | 'en',
): AssistantCreationHandoff {
  const zh = language === 'zh';
  const parts: string[] = [];
  const projectLabel = draft.projectName?.trim() || draft.projectId?.trim();
  if (projectLabel) {
    parts.push(zh ? `所属项目：${projectLabel}` : `Project: ${projectLabel}`);
  }
  if (draft.title.trim()) {
    parts.push(zh ? `标题：${draft.title.trim()}` : `Title: ${draft.title.trim()}`);
  }
  if (draft.body.trim() && draft.body.trim() !== draft.title.trim()) {
    parts.push(zh ? `说明：${draft.body.trim()}` : `Details: ${draft.body.trim()}`);
  }
  if (draft.priority !== 'normal') {
    parts.push(zh ? `优先级：${draft.priority}` : `Priority: ${draft.priority}`);
  }

  const text = parts.length > 0
    ? (zh
      ? `帮我把这个想法完善成一个清晰可执行的任务再创建：${parts.join('｜')}`
      : `Help refine this into a clear executable task before creating it: ${parts.join(' | ')}`)
    : (zh
      ? '帮我通过对话梳理一个新任务的目标和上下文，确认后再创建。'
      : 'Help me define a new task in chat with a clear goal and context before creating it.');

  return {
    skill: DEFINE_TASK_SKILL_NAME,
    text,
    autoSend: false,
  };
}

export function buildDefineTaskChatHref(draft: DefineTaskChatDraft, language: 'zh' | 'en'): string {
  const handoff = buildDefineTaskAssistantHandoff(draft, language);
  const params = new URLSearchParams();
  if (draft.projectId?.trim()) {
    params.set('projectId', draft.projectId.trim());
  } else {
    params.set('projectScope', 'none');
  }
  params.set('skill', DEFINE_TASK_SKILL_NAME);
  params.set('draft', handoff.text);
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

  const [goal, setGoal] = useState('');
  const [filesText, setFilesText] = useState('');
  const [filesOpen, setFilesOpen] = useState(false);
  const [activationMode, setActivationMode] = useState<'start' | 'capture'>('start');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [projectId, setProjectId] = useState(defaultProjectId);
  const [agentId, setAgentId] = useState('');
  const [projectSearch, setProjectSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const goalTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const resetForm = (nextProjectId: string) => {
    setGoal('');
    setFilesText('');
    setFilesOpen(false);
    setActivationMode('start');
    setPriority('normal');
    setProjectId(nextProjectId);
    setAgentId('');
    setProjectSearch('');
    setErrorMessage(null);
  };

  useEffect(() => {
    if (!open) return;
    setErrorMessage(null);
    setProjectSearch('');
    if (defaultProjectId) {
      setProjectId((current) => current || defaultProjectId);
    }
    const timer = window.setTimeout(() => goalTextareaRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [defaultProjectId, open]);

  useEffect(() => {
    const el = goalTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(108, Math.min(el.scrollHeight, 220))}px`;
  }, [goal, open]);

  const selectedProjectName = useMemo(
    () => projects.find((project) => project.id === projectId)?.name,
    [projectId, projects],
  );

  const parsedExpectedFiles = useMemo(
    () => filesText
      .split(/[\n,，]/)
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 20),
    [filesText],
  );

  const activationOptions = useMemo<PopoverSelectOption[]>(
    () => [
      {
        value: 'start',
        label: zh ? '创建并立即执行' : 'Start immediately',
        icon: <Circle className="size-3.5 shrink-0 text-accent-fg" aria-hidden />,
      },
      {
        value: 'capture',
        label: zh ? '仅加入队列' : 'Queue only',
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

  const handleDefineInChat = () => {
    if (!onDefineInChat || creating) return;
    const trimmedGoal = goal.trim();
    const derivedTitle = deriveTaskTitleFromGoal(trimmedGoal);
    const payload: DefineTaskChatDraft = {
      title: derivedTitle,
      body: trimmedGoal,
      ...(projectId ? { projectId } : {}),
      ...(selectedProjectName ? { projectName: selectedProjectName } : {}),
      priority,
    };
    resetForm(defaultProjectId);
    onOpenChange(false);
    onDefineInChat(payload);
  };

  const submitCreate = async () => {
    const trimmedGoal = goal.trim();
    if (!trimmedGoal || creating) {
      if (!trimmedGoal) goalTextareaRef.current?.focus();
      return;
    }

    const derivedTitle = deriveTaskTitleFromGoal(trimmedGoal);
    const hasDistinctBody = trimmedGoal !== derivedTitle;

    setCreating(true);
    setErrorMessage(null);
    try {
      await createTask({
        idempotencyKey: crypto.randomUUID(),
        title: derivedTitle,
        ...(hasDistinctBody ? { body: trimmedGoal } : {}),
        ...(projectId ? { projectId } : {}),
        ...(agentId ? { delegateAgentId: agentId } : {}),
        priority,
        contract: {
          objective: trimmedGoal,
          expectedOutputs: parsedExpectedFiles,
          constraints: [],
          outputDestinations: [],
        },
        context: [],
        activation: activationMode === 'capture'
          ? { mode: 'capture' }
          : { mode: 'start', ...(agentId ? { executor: { kind: 'agent', agentId } } : {}) },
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
    ? (zh ? '⌘↵ 立即创建' : '⌘↵ to start')
    : (zh ? 'Ctrl+↵ 立即创建' : 'Ctrl+↵ to start');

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
                {zh ? '发起后台任务' : 'New background task'}
              </Dialog.Title>
              <Dialog.Description className="sr-only">
                {zh ? '输入你想让 AI 在后台完成的目标，系统会自动生成标题并执行。' : 'Describe the goal for the background task. A concise title is generated automatically.'}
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
            {/* Goal-first writing canvas + optional property chips */}
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-4">
              <textarea
                ref={goalTextareaRef}
                id="new-task-goal"
                rows={4}
                required
                aria-label={zh ? '任务目标' : 'Task goal'}
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
                placeholder={zh
                  ? '描述你想让 AI 在后台完成的目标，例如：调研 Fly.io 与 Railway 的架构和价格，整理成对比文档…'
                  : 'Describe what you want AI to accomplish in the background…'}
                className="w-full resize-none bg-transparent text-base font-medium leading-7 tracking-tight text-fg placeholder:font-normal placeholder:text-fg-disabled focus:outline-none"
              />

              <p className="mt-1 text-[11px] text-fg-subtle">
                {zh ? '自动提炼短标题，可直接输入完整目标与约束' : 'A short title is derived automatically from your goal.'}
              </p>

              {/* Compact optional chips aligned to delegate_task(goal, files?, agentId?, projectId?) */}
              <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={copy.taskProperties}>
                <PopoverSelect
                  value={agentId}
                  options={agentOptions}
                  placeholder={zh ? '默认主助手' : 'Default agent'}
                  allowEmpty
                  emptyLabel={zh ? '默认主助手' : 'Default agent'}
                  ariaLabel={copy.executorLabel}
                  onChange={setAgentId}
                  triggerIcon={<Bot className="size-3.5 shrink-0 text-accent-fg" aria-hidden />}
                  triggerClassName={cn(CHIP_TRIGGER_BASE, !agentId && 'text-fg-muted')}
                  contentClassName={CHIP_CONTENT_CLASS}
                />

                <button
                  type="button"
                  onClick={() => setFilesOpen((prev) => !prev)}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-lg border border-edge-subtle bg-surface-grouped/85 px-2.5 text-xs font-medium transition-colors hover:border-edge hover:bg-surface-hover',
                    parsedExpectedFiles.length > 0 ? 'border-accent/35 bg-accent-soft text-accent-fg' : 'text-fg-muted',
                  )}
                >
                  <FileOutput className="size-3.5 shrink-0" aria-hidden />
                  <span>
                    {parsedExpectedFiles.length > 0
                      ? (zh ? `预期文件 (${parsedExpectedFiles.length})` : `Files (${parsedExpectedFiles.length})`)
                      : (zh ? '预期文件' : 'Output files')}
                  </span>
                </button>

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
                  value={activationMode}
                  options={activationOptions}
                  placeholder={zh ? '执行方式' : 'Run mode'}
                  allowEmpty={false}
                  ariaLabel={zh ? '执行方式' : 'Execution mode'}
                  onChange={(value) => setActivationMode(value === 'capture' ? 'capture' : 'start')}
                  triggerIcon={
                    activationMode === 'capture'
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
              </div>

              {filesOpen ? (
                <div className="mt-3 rounded-lg border border-edge-subtle bg-surface-grouped/60 p-2.5">
                  <label htmlFor="new-task-files" className="block text-[11px] font-medium text-fg-muted">
                    {zh ? '预期产出文件路径（逗号或换行分隔，用于完成护栏检查）' : 'Expected output file paths (comma or newline separated)'}
                  </label>
                  <input
                    id="new-task-files"
                    type="text"
                    value={filesText}
                    onChange={(event) => setFilesText(event.target.value)}
                    placeholder={zh ? '例如：docs/comparison.md, reports/summary.csv' : 'e.g. docs/comparison.md, reports/summary.csv'}
                    className="mt-1.5 h-8 w-full rounded-md border border-edge bg-surface-base px-2.5 text-xs text-fg placeholder:text-fg-disabled focus-visible:border-accent focus-visible:outline-none"
                  />
                </div>
              ) : null}

              {onDefineInChat ? (
                <div className="mt-4 border-t border-edge-subtle pt-3">
                  <button
                    type="button"
                    onClick={handleDefineInChat}
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-accent-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Sparkles className="size-3.5" aria-hidden />
                    <span>{zh ? '复杂任务？在对话中完善' : 'Define with AI in chat'}</span>
                  </button>
                </div>
              ) : null}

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
                  disabled={!goal.trim() || creating}
                >
                  {creating ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                  {creating
                    ? (zh ? '创建中…' : 'Creating…')
                    : activationMode === 'capture'
                      ? (zh ? '加入队列' : 'Add to queue')
                      : (zh ? '开始后台执行' : 'Start task')}
                </Button>
              </div>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
