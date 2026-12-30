import type { TaskPriority } from '@xopcai/gateway-contract';
import { Circle } from 'lucide-react';
import { memo } from 'react';

import { DatePicker } from '@/components/ui/date-picker';
import { Select, SelectOption } from '@/components/ui/popover-select';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { agentListDisplayName } from '@/features/agents/agent-display-names';
import { TaskExpandableContent } from '@/features/tasks/task-expandable-content';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

export function dateInputValue(timestamp: number | undefined): string {
  if (timestamp === undefined) return '';
  const date = new Date(timestamp);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

export function dueAtFromInput(value: string): number | null {
  return value ? new Date(`${value}T23:59:59.999`).getTime() : null;
}

export const TASK_PRIORITIES: TaskPriority[] = ['low', 'normal', 'high', 'critical'];

export const TASK_CHAT_PANEL_STORAGE_KEY = 'xopc.taskDetail.chatPanelPercent';
export const DEFAULT_TASK_CHAT_PANEL_PERCENT = 42;

export function clampTaskChatPanelPercent(percent: number, containerWidth: number): number {
  const minimum = Math.max(30, (352 / Math.max(containerWidth, 1)) * 100);
  const maximum = Math.min(60, ((containerWidth - 488) / Math.max(containerWidth, 1)) * 100);
  if (maximum < minimum) return DEFAULT_TASK_CHAT_PANEL_PERCENT;
  return Math.min(maximum, Math.max(minimum, percent));
}

export function readTaskChatPanelPercent(): number {
  try {
    const stored = Number(window.localStorage.getItem(TASK_CHAT_PANEL_STORAGE_KEY));
    return Number.isFinite(stored) && stored >= 30 && stored <= 60
      ? stored
      : DEFAULT_TASK_CHAT_PANEL_PERCENT;
  } catch {
    return DEFAULT_TASK_CHAT_PANEL_PERCENT;
  }
}

export const TaskPriorityField = memo(function TaskPriorityField({
  value,
  disabled,
  label,
  labels,
  onChange,
}: {
  value: TaskPriority;
  disabled: boolean;
  label: string;
  labels: Record<TaskPriority, string>;
  onChange: (priority: TaskPriority) => void;
}) {
  return (
    <label className="grid gap-1.5 text-xs text-fg-muted">
      <span>{label}</span>
      <Select
        triggerClassName="border-0 bg-surface-hover shadow-none focus-visible:ring-2 focus-visible:ring-accent/30"
        contentClassName="border-0"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as TaskPriority)}
      >
        {TASK_PRIORITIES.map((priority) => (
          <SelectOption key={priority} value={priority}>
            {labels[priority]}
          </SelectOption>
        ))}
      </Select>
    </label>
  );
});

export const TaskDueDateField = memo(function TaskDueDateField({
  value,
  disabled,
  label,
  onChange,
}: {
  value: string;
  disabled: boolean;
  label: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="grid gap-1.5 text-xs text-fg-muted">
      <span>{label}</span>
      <DatePicker disabled={disabled} value={value} onChange={onChange} ariaLabel={label} />
    </label>
  );
});

export const TaskExecutorField = memo(function TaskExecutorField({
  value,
  disabled,
  label,
  unassignedLabel,
  agents,
  language,
  onChange,
}: {
  value: string;
  disabled: boolean;
  label: string;
  unassignedLabel: string;
  agents: ChatAgentOption[];
  language: 'en' | 'zh';
  onChange: (agentId: string) => void;
}) {
  const { agentsSettings } = messages(language);
  return (
    <label className="grid gap-1.5 text-xs text-fg-muted">
      <span>{label}</span>
      <Select
        triggerClassName="border-0 bg-surface-hover shadow-none focus-visible:ring-2 focus-visible:ring-accent/30"
        contentClassName="border-0"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <SelectOption value="" disabled>
          {unassignedLabel}
        </SelectOption>
        {agents.map((agent) => (
          <SelectOption key={agent.id} value={agent.id}>
            {agentListDisplayName(agent, agentsSettings)}
          </SelectOption>
        ))}
      </Select>
    </label>
  );
});

export function TextList({ items, empty, contentKey }: {
  items: string[];
  empty: string;
  contentKey: string;
}) {
  const language = useLocaleStore((state) => state.language);
  if (items.length === 0) return <p className="text-sm leading-6 text-fg-muted">{empty}</p>;
  return (
    <TaskExpandableContent content={items.join('\n')} contentKey={contentKey} language={language} previewHeight={144}>
      <ul className="space-y-2">
        {items.map((item) => (
          <li key={item} className="flex gap-2 text-sm leading-6 text-fg">
            <Circle className="mt-1 size-4 shrink-0 text-fg-subtle" />
            <span className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{item}</span>
          </li>
        ))}
      </ul>
    </TaskExpandableContent>
  );
}
