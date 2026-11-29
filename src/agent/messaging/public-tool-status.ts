import { resolveToolActivity, toolActivityId } from '@xopcai/gateway-contract';

import { redactSensitiveOutput } from '../../utils/logger/redact.js';

const GENERIC_FILENAMES = new Set([
  'index.ts', 'index.tsx', 'index.js', 'index.jsx', 'index.mjs',
  'package.json', 'tsconfig.json', 'readme.md', 'skill.md', 'agents.md',
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      return asRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function truncate(value: string, max: number): string {
  const compact = value.replace(/\s+/g, ' ').trim();
  if (compact.length <= max) return compact;
  return `${compact.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function compactPath(raw: string): string {
  const cleaned = raw.replace(/\\/g, '/').replace(/\/+$/, '').trim();
  if (!cleaned) return '';
  const parts = cleaned.split('/').filter(Boolean);
  const base = parts.at(-1) ?? '';
  if (parts.length >= 2 && GENERIC_FILENAMES.has(base.toLowerCase())) {
    const parent = parts.at(-2) ?? '';
    if (parent && parent !== '.' && parent !== '..') {
      return truncate(`${parent}/${base}`, 52);
    }
  }
  return truncate(base, 52);
}

function compactUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.replace(/^www\./, '');
    const path = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '';
    return truncate(path ? `${host}${path}` : host, 56);
  } catch {
    return '';
  }
}

/** Extract a concise, redacted, human-readable object target from raw tool arguments. */
export function formatHumanToolTarget(toolName: string, args: unknown): string {
  const input = asRecord(args);
  if (!input) return '';

  const id = toolActivityId(toolName);
  if (id === 'skill_view' || id === 'tool_manual' || id === 'tool_search') {
    return typeof input.name === 'string' ? truncate(redactSensitiveOutput(input.name), 48) : '';
  }

  for (const key of ['path', 'file_path', 'filepath', 'file'] as const) {
    if (typeof input[key] === 'string' && input[key].trim()) {
      return compactPath(input[key]);
    }
  }

  for (const key of ['url', 'href', 'uri'] as const) {
    if (typeof input[key] === 'string' && input[key].trim()) {
      const url = compactUrl(input[key]);
      if (url) return url;
    }
  }

  for (const key of ['query', 'q', 'search_term', 'pattern', 'title'] as const) {
    if (typeof input[key] === 'string' && input[key].trim()) {
      return truncate(redactSensitiveOutput(input[key]), 56);
    }
  }

  for (const key of ['command', 'cmd', 'shell'] as const) {
    if (typeof input[key] === 'string' && input[key].trim()) {
      const firstLine = input[key]
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line && !line.startsWith('#')) ?? '';
      if (firstLine) return truncate(redactSensitiveOutput(firstLine), 56);
    }
  }

  return '';
}

/**
 * Muse Layer-1 calm, privacy-safe ambient status text for IM channels (Telegram / Weixin)
 * while the agent is executing tools before the final answer begins.
 */
export function formatChannelAmbientToolStatus(toolName: string, _args?: unknown): string | null {
  const id = toolActivityId(toolName);
  if (id === 'tool_search' || id === 'tool_manual' || id === 'skill_view') {
    return null;
  }
  if (id === 'computer_use') return 'Working on your computer…';
  if (id === 'phone_use') return 'Working on your phone…';
  if (id === 'browser_use') return 'Browsing the web…';
  if (id === 'image_generate') return 'Creating an image…';
  if (id === 'delegate_task' || id === 'personal_task') return 'Setting up the task…';

  const activity = resolveToolActivity(toolName, 'running');
  if (activity.category === 'web' && activity.action === 'search') return 'Searching the web…';
  if (activity.category === 'web' || activity.category === 'navigation') return 'Checking a webpage…';
  if (activity.category === 'memory') return 'Recalling relevant context…';
  if (activity.category === 'code') return 'Searching the codebase…';
  if (activity.category === 'file' && (activity.action === 'read' || activity.action === 'list')) return 'Reading files…';
  if (activity.category === 'file') return 'Updating files…';
  if (activity.category === 'command') return 'Running a command…';
  if (activity.category === 'planning') return 'Updating the plan…';
  return 'Working on it…';
}

function formatDuration(durationMs?: number): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return '';
  if (durationMs < 1000) return ` (${Math.round(durationMs)}ms)`;
  return ` (${(durationMs / 1000).toFixed(1)}s)`;
}

function cliActionVerb(toolName: string, state: 'start' | 'done' | 'error'): { icon: string; verb: string } {
  const id = toolActivityId(toolName);
  if (id === 'browser_use') {
    return { icon: '🌐', verb: state === 'start' ? 'Browsing' : state === 'done' ? 'Browsed' : 'Browser failed' };
  }
  if (id === 'computer_use') {
    return { icon: '💻', verb: state === 'start' ? 'Using computer' : state === 'done' ? 'Used computer' : 'Computer action failed' };
  }
  if (id === 'update_plan') {
    return { icon: '📋', verb: state === 'start' ? 'Updating plan' : state === 'done' ? 'Updated plan' : 'Plan update failed' };
  }

  const activity = resolveToolActivity(toolName, state === 'start' ? 'running' : state === 'error' ? 'failed' : 'completed');
  if (activity.category === 'web' && activity.action === 'search') {
    return { icon: '🔍', verb: state === 'start' ? 'Searching web' : state === 'done' ? 'Searched web' : 'Web search failed' };
  }
  if (activity.category === 'memory') {
    return { icon: '💭', verb: state === 'start' ? 'Checking memory' : state === 'done' ? 'Checked memory' : 'Memory check failed' };
  }
  if (activity.category === 'code') {
    return { icon: '🔎', verb: state === 'start' ? 'Searching code' : state === 'done' ? 'Searched code' : 'Code search failed' };
  }
  if (activity.category === 'web' || activity.category === 'navigation') {
    return { icon: '🌐', verb: state === 'start' ? 'Checking webpage' : state === 'done' ? 'Checked webpage' : 'Webpage fetch failed' };
  }
  if (activity.category === 'file' && activity.action === 'read') {
    return { icon: '📄', verb: state === 'start' ? 'Reading' : state === 'done' ? 'Read' : 'Failed reading' };
  }
  if (activity.category === 'file' && activity.action === 'list') {
    return { icon: '📁', verb: state === 'start' ? 'Listing' : state === 'done' ? 'Listed' : 'Failed listing' };
  }
  if (activity.category === 'file' && (activity.action === 'edit' || activity.action === 'write')) {
    return { icon: '✏️', verb: state === 'start' ? 'Editing' : state === 'done' ? 'Updated' : 'Failed updating' };
  }
  if (activity.category === 'command') {
    return { icon: '⚙️', verb: state === 'start' ? 'Running' : state === 'done' ? 'Ran' : 'Command failed' };
  }
  const readableName = id.replace(/_/g, ' ').trim() || toolName;
  return {
    icon: '•',
    verb: state === 'start' ? `Running ${readableName}` : state === 'done' ? `Completed ${readableName}` : `Failed ${readableName}`,
  };
}

/** Human-readable single-line step summary for CLI output (Subject-Verb-Object + timing). */
export function formatCliToolLine(
  toolName: string,
  args: unknown,
  state: 'start' | 'done' | 'error',
  durationMs?: number,
): string {
  const { icon, verb } = cliActionVerb(toolName, state);
  const target = formatHumanToolTarget(toolName, args);
  const suffix = state === 'start' ? '…' : formatDuration(durationMs);
  const prefix = state === 'start' ? icon : state === 'done' ? '✓' : '✗';
  return target
    ? `${prefix} ${verb} · ${target}${suffix}`
    : `${prefix} ${verb}${suffix}`;
}
