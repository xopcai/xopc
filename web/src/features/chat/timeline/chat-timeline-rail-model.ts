import type { SessionTimelineItem } from '@/features/chat/session/session-manager';
import { getFriendlyToolTitle } from '@/features/chat/messages/tool-friendly-title';
import { stripEnvelopeTimestampPrefix } from '@/features/chat/messages/user-message-plain-text';

export type ChatTimelineLabels = {
  title: string;
  turn: string;
  messageFallback: string;
  toolCount_one: string;
  toolCount_other: string;
  searchedWeb: string;
  searchedMemory: string;
  searchedCode: string;
  searched: string;
  readFile: string;
  runCommand: string;
  listDirectory: string;
  writeFile: string;
  editFile: string;
  openUrl: string;
  fetchUrl: string;
  unknownTool: string;
};

export type TimelineToolSummary = {
  key: string;
  label: string;
  running: boolean;
};

export type TimelineEventSummary = {
  key: string;
  label: string;
  tone: 'context' | 'branch' | 'compaction';
};

export type TimelineTurn = {
  id: string;
  messageIndex: number;
  ordinal: number;
  title: string;
  preview: string;
  timestamp?: number;
  tools: TimelineToolSummary[];
  events: TimelineEventSummary[];
};

function compactText(text: string | undefined, max: number): string {
  if (!text) return '';
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(0, max - 3)).trimEnd()}...`;
}

function compactUserTurnPreview(text: string | undefined, max: number): string {
  return compactText(stripEnvelopeTimestampPrefix(text ?? ''), max);
}

function toolLabel(name: string, labels: ChatTimelineLabels): string {
  return getFriendlyToolTitle(name, labels);
}

function outlineEventTone(kind: SessionTimelineItem['kind']): TimelineEventSummary['tone'] | null {
  if (kind === 'context' || kind === 'branch' || kind === 'compaction') return kind;
  return null;
}

function outlineEventLabel(item: SessionTimelineItem): string {
  return compactText(item.preview || item.title, 72) || item.kind;
}

/** Preserve completed turns when the session manager appends an immutable delta. */
export function createTimelineBuilder() {
  let previous: readonly SessionTimelineItem[] = [];
  let previousLabels: ChatTimelineLabels | undefined;
  let turns: TimelineTurn[] = [];
  return (items: readonly SessionTimelineItem[], labels: ChatTimelineLabels) => {
    if (previousLabels === labels && previous === items) return turns;
    const resume = previousLabels === labels && turns.length > 0 && items.length > previous.length
      && previous.every((item, i) => item === items[i]);
    const start = resume ? previous.findLastIndex(item => item.kind === 'turn' && item.role === 'user') : -1;
    const anchor = previous[start]?.displayIndex;
    turns = start >= 0 && anchor !== undefined
      ? buildTimeline(items.slice(start), labels, turns.slice(0, -1))
      : buildTimeline(items, labels);
    previous = items;
    previousLabels = labels;
    return turns;
  };
}

export function buildTimeline(
  items: readonly SessionTimelineItem[],
  labels: ChatTimelineLabels,
  turns: TimelineTurn[] = [],
): TimelineTurn[] {
  let current: TimelineTurn | null = null;
  let lastDisplayIndex = 0;
  const toolKeys = new Set<string>();
  const eventKeys = new Set<string>();

  for (const item of items) {
    if (item.displayIndex !== undefined) {
      lastDisplayIndex = item.displayIndex;
    }
    if (item.kind === 'turn' && item.role === 'user') {
      const ordinal = item.turn || turns.length + 1;
      current = {
        id: item.id,
        messageIndex: item.displayIndex ?? lastDisplayIndex,
        ordinal,
        title: labels.turn.replace('{{count}}', String(ordinal)),
        preview: compactUserTurnPreview(item.preview || item.title, 88) || labels.messageFallback,
        ...(item.timestamp !== undefined ? { timestamp: item.timestamp } : {}),
        tools: [],
        events: [],
      };
      toolKeys.clear();
      eventKeys.clear();
      turns.push(current);
      continue;
    }

    if (!current) continue;

    if (item.kind === 'tool' || item.kind === 'file' || item.kind === 'command') {
      const name = item.meta?.toolName || item.title || item.kind;
      const label = item.kind === 'file' || item.kind === 'command' ? item.title : toolLabel(name, labels);
      const key = `${item.id}:${name}`;
      if (!toolKeys.has(key)) {
        toolKeys.add(key);
        current.tools.push({
          key,
          label,
          running: item.status === 'running',
        });
      }
      continue;
    }

    const tone = outlineEventTone(item.kind);
    if (!tone) continue;
    const key = `${item.id}:${item.kind}`;
    if (!eventKeys.has(key)) {
      eventKeys.add(key);
      current.events.push({
        key,
        label: outlineEventLabel(item),
        tone,
      });
    }
  }

  return turns;
}

export function formatToolCount(count: number, labels: ChatTimelineLabels): string {
  const template = count === 1 ? labels.toolCount_one : labels.toolCount_other;
  return template.replace('{{count}}', String(count));
}

/** Find the most recent user turn at or before the visible transcript row. */
export function activeTimelineIndex(turns: readonly TimelineTurn[], messageIndex: number): number {
  let low = 0;
  let high = turns.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (turns[mid].messageIndex <= messageIndex) low = mid;
    else high = mid - 1;
  }
  return low;
}
