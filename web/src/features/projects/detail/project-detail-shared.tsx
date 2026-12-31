import {
  Columns3,
  File,
  Folder,
  LayoutDashboard,
  MessageSquarePlus,
  Settings,
  Sparkles,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';

import type { TreeEntry } from '@/features/file-tree/file-tree-types';
import type {
  Project,
  ProjectActivityEvent,
  ProjectFileEntry,
  ProjectSession,
} from '@/features/projects/api';
import {
  resolveProjectDescription,
  type ProjectSettingsDraft,
} from '@/features/projects/project-settings-draft';
import { cn } from '@/lib/cn';
import { formatMediumDateTime } from '@/lib/date-formatters';
import { interpolateTemplate } from '@/lib/format-template';

export type TabId =
  | 'overview'
  | 'tasks'
  | 'automations'
  | 'files'
  | 'notes'
  | 'sessions'
  | 'skills'
  | 'settings';

export type WorkspaceMigrationMode = 'follow' | 'fixed';

export const TABS: Array<{ id: TabId; icon: LucideIcon }> = [
  { id: 'overview', icon: LayoutDashboard },
  { id: 'tasks', icon: Columns3 },
  { id: 'automations', icon: Zap },
  { id: 'files', icon: Folder },
  { id: 'notes', icon: File },
  { id: 'sessions', icon: MessageSquarePlus },
  { id: 'skills', icon: Sparkles },
  { id: 'settings', icon: Settings },
];

const PROJECT_TAB_IDS = new Set<TabId>(TABS.map((tab) => tab.id));
export const PROJECT_FILES_PANEL_WIDTH_STORAGE_KEY = 'xopc.projectFiles.panelWidthPx';
export const PROJECT_FILES_PANEL_WIDTH_DEFAULT = 320;
export const PROJECT_FILES_PANEL_WIDTH_MIN = 220;
export const PROJECT_FILES_PANEL_WIDTH_MAX = 560;

export function projectSettingsDirty(draft: ProjectSettingsDraft, project: Project): boolean {
  return draft.name !== project.name
    || draft.description !== resolveProjectDescription(project)
    || draft.defaultAgentId !== (project.defaultAgentId ?? '');
}

export function clampProjectFilesPanelWidth(px: number): number {
  return Math.min(PROJECT_FILES_PANEL_WIDTH_MAX, Math.max(PROJECT_FILES_PANEL_WIDTH_MIN, Math.round(px)));
}

export function readProjectFilesPanelWidth(): number {
  try {
    const raw = window.localStorage.getItem(PROJECT_FILES_PANEL_WIDTH_STORAGE_KEY);
    if (raw == null) return PROJECT_FILES_PANEL_WIDTH_DEFAULT;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? clampProjectFilesPanelWidth(parsed) : PROJECT_FILES_PANEL_WIDTH_DEFAULT;
  } catch {
    return PROJECT_FILES_PANEL_WIDTH_DEFAULT;
  }
}

export function writeProjectFilesPanelWidth(px: number): void {
  try {
    window.localStorage.setItem(PROJECT_FILES_PANEL_WIDTH_STORAGE_KEY, String(clampProjectFilesPanelWidth(px)));
  } catch {
    /* ignore storage failures */
  }
}

export function isProjectTabId(value: string | undefined): value is TabId {
  return Boolean(value && PROJECT_TAB_IDS.has(value as TabId));
}

export const interpolate = interpolateTemplate;

export function formatDate(value?: string | number, fallback = ''): string {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return formatMediumDateTime(date);
}

export function statusTone(status: string): string {
  if (status === 'active') return 'bg-accent-soft text-accent-fg';
  if (status === 'completed') return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
  if (status === 'paused') return 'bg-amber-500/10 text-amber-700 dark:text-amber-300';
  if (status === 'archived') return 'bg-surface-inset text-fg-subtle';
  return 'bg-surface-hover text-fg-muted';
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="grid gap-1.5 text-sm">
      <span className="font-medium text-fg-muted">{label}</span>
      {children}
      {hint ? <span className="text-xs leading-5 text-fg-subtle">{hint}</span> : null}
    </label>
  );
}

export function inputClass(multiline = false): string {
  return cn(
    'w-full rounded-md border border-edge bg-surface-base px-3 text-sm text-fg outline-none focus:border-accent',
    multiline ? 'min-h-24 py-2 leading-5' : 'min-h-10',
  );
}

export function projectSearchText(project: Project): string {
  return [
    project.name,
    project.slug,
    project.workspaceRoot,
    project.description,
    project.brief,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function projectRecentTime(project: Project): number {
  const raw = project.lastActiveAt ?? project.updatedAt ?? project.createdAt;
  const time = raw ? new Date(raw).getTime() : 0;
  return Number.isFinite(time) ? time : 0;
}

export function directoryName(path: string): string {
  return path.trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ?? '';
}

export function getMissingWorkspaceRoot(err: unknown): string | null {
  const body = (err as { body?: { code?: string; workspaceRoot?: string } } | null)?.body;
  return body?.code === 'workspace_root_missing' && body.workspaceRoot ? body.workspaceRoot : null;
}

export function getProjectDeleteErrorCode(err: unknown): 'worktrees' | 'active_runs' | null {
  const code = (err as { body?: { code?: string } } | null)?.body?.code;
  if (code === 'execution_environments_exist' || code === 'managed_worktrees_exist') return 'worktrees';
  if (code === 'active_session_runs') return 'active_runs';
  return null;
}

export function formatProjectDeleteError(
  err: unknown,
  labels: { deleteBlockedWorktrees: string; deleteBlockedActiveRuns: string },
): string {
  const kind = getProjectDeleteErrorCode(err);
  if (kind === 'worktrees') return labels.deleteBlockedWorktrees;
  if (kind === 'active_runs') return labels.deleteBlockedActiveRuns;
  return err instanceof Error ? err.message : String(err);
}

export function activityActorLabel(activity: ProjectActivityEvent): string {
  const actor = activity.actor;
  if (actor.name) return actor.name;
  if (actor.agentId) return actor.agentId;
  if (actor.id) return actor.id;
  if (actor.conversationId) return actor.conversationId;
  return actor.kind;
}

export function activityObjectLabel(activity: ProjectActivityEvent): string {
  return activity.primaryObject.title?.trim() || activity.primaryObject.id;
}

export function activitySourceLabel(activity: ProjectActivityEvent): string {
  const source = activity.source;
  if (source.toolCallId) return `${source.kind} · ${source.toolCallId}`;
  if (source.runId) return `${source.kind} · ${source.runId}`;
  if (source.requestId) return `${source.kind} · ${source.requestId}`;
  return source.kind;
}

function formatProjectSessionSource(source: string): string {
  const normalized = source.trim().toLowerCase();
  if (!normalized) return '';
  if (normalized === 'tui') return 'TUI';
  if (normalized === 'acp') return 'ACP';
  if (normalized === 'webchat') return 'Webchat';
  return normalized;
}

export function projectSessionSource(session: ProjectSession): string {
  const explicit = session.sourceChannel?.trim();
  if (explicit) return formatProjectSessionSource(explicit);
  return '';
}

export function activityPayloadPreview(activity: ProjectActivityEvent): string {
  const changes = activity.payload.changes;
  if (Array.isArray(changes) && changes.length) {
    return changes.filter((value): value is string => typeof value === 'string').join(', ');
  }
  const contentPreview = activity.payload.contentPreview;
  if (typeof contentPreview === 'string' && contentPreview.trim()) return contentPreview.trim();
  const title = activity.payload.title ?? activity.payload.name;
  if (typeof title === 'string' && title.trim()) return title.trim();
  return '';
}

export function projectFileEntriesToTreeEntries(entries: ProjectFileEntry[]): TreeEntry[] {
  return entries.map((entry) => ({
    fileId: entry.fileId,
    name: entry.name,
    path: entry.path,
    isDirectory: entry.type === 'directory',
    children: entry.type === 'directory' ? [] : undefined,
  }));
}

export function mergeProjectFileChildren(
  tree: TreeEntry[],
  targetPath: string,
  children: TreeEntry[],
): TreeEntry[] {
  return tree.map((entry) => {
    if (entry.path === targetPath) {
      return { ...entry, children };
    }
    if (entry.isDirectory && entry.children?.length) {
      return { ...entry, children: mergeProjectFileChildren(entry.children, targetPath, children) };
    }
    return entry;
  });
}
