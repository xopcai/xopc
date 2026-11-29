import {
  Bookmark,
  BookOpenText,
  CalendarDays,
  FileCode2,
  FileText,
  ListTodo,
  Mail,
  StickyNote,
  type LucideIcon,
} from 'lucide-react';

import type { ConnectorInstance } from '@/features/connectors/connectors-api';
import type { Project } from '@/features/projects/api';
import type { ProjectUnderstanding } from '@/features/projects/project-understanding-api';
import type {
  DeepUnderstandingPhase,
  WritingStyleDimension,
} from '@/features/work-discovery/api';
import type { UnderstandingSignalKind } from '@/features/work-discovery/understanding-source-convergence';

export type OnboardingStep = 'understand' | 'projects';
export type UnderstandView = 'select' | 'analyzing' | 'reveal';
export type ProjectView = 'select' | 'created';
export type ItemDecision = 'accepted' | 'edited' | 'rejected';

export type CreatedOnboardingProject = {
  project: Project;
  created: boolean;
  understandingStatus: ProjectUnderstanding['status'];
  overview: string | null;
};

export const TIER1_ORDER = [
  'local-ai-instructions',
  'local-obsidian',
  'local-markdown-notes',
  'local-recent-files',
  'chromium-bookmarks',
] as const;

export type SourceUiMeta = {
  id: string;
  zh: string;
  en: string;
  icon: LucideIcon;
  signalKind: UnderstandingSignalKind;
};

export const SOURCE_META: Record<string, SourceUiMeta> = {
  'local-ai-instructions': { id: 'local-ai-instructions', zh: 'AI 规则', en: 'AI Rules', icon: FileCode2, signalKind: 'note' },
  'local-obsidian': { id: 'local-obsidian', zh: 'Obsidian', en: 'Obsidian', icon: BookOpenText, signalKind: 'note' },
  'local-markdown-notes': { id: 'local-markdown-notes', zh: '本地笔记', en: 'Local Notes', icon: StickyNote, signalKind: 'note' },
  'local-recent-files': { id: 'local-recent-files', zh: '近期文档', en: 'Recent Docs', icon: FileText, signalKind: 'recent' },
  'chromium-bookmarks': { id: 'chromium-bookmarks', zh: '浏览器书签', en: 'Bookmarks', icon: Bookmark, signalKind: 'data' },
  'apple-notes': { id: 'apple-notes', zh: '备忘录', en: 'Notes', icon: StickyNote, signalKind: 'note' },
  'apple-mail': { id: 'apple-mail', zh: '邮件', en: 'Mail', icon: Mail, signalKind: 'mail' },
  'apple-calendar': { id: 'apple-calendar', zh: '日历', en: 'Calendar', icon: CalendarDays, signalKind: 'calendar' },
  'apple-reminders': { id: 'apple-reminders', zh: '提醒事项', en: 'Reminders', icon: ListTodo, signalKind: 'task' },
};

export const DIMENSION_LABELS: Record<WritingStyleDimension, { zh: string; en: string }> = {
  language: { zh: '语言', en: 'Language' },
  structure: { zh: '结构', en: 'Structure' },
  tone: { zh: '语气', en: 'Tone' },
  density: { zh: '密度', en: 'Density' },
  scenarios: { zh: '场景', en: 'Scenarios' },
  vocabulary: { zh: '术语', en: 'Vocabulary' },
};

export const DOMAIN_LABELS: Record<string, { zh: string; en: string }> = {
  identity: { zh: '角色', en: 'Identity' },
  capabilities: { zh: '专长', en: 'Capabilities' },
  cognition: { zh: '思维', en: 'Cognition' },
  behavior: { zh: '节奏', en: 'Rhythm' },
  values: { zh: '原则', en: 'Values' },
  preferences: { zh: '偏好', en: 'Preferences' },
  relationships: { zh: '协作', en: 'People' },
};

export function isConnectorConnected(instance: ConnectorInstance | undefined): boolean {
  return Boolean(instance?.enabled && (
    instance.status === 'connected'
    || instance.connectionStatus === 'connected'
    || instance.authStatus === 'connected'
  ));
}

export function sourceLabel(sourceId: string, zh: boolean): string {
  const meta = SOURCE_META[sourceId];
  if (!meta) return sourceId;
  return zh ? meta.zh : meta.en;
}

export type HostPlatform = 'darwin' | 'win32' | 'linux';

export function normalizeHostPlatform(raw?: string): HostPlatform {
  if (raw === 'win32' || raw === 'linux' || raw === 'darwin') return raw;
  return 'darwin';
}

export function sourcePlatformHint(sourceId: string, platform: HostPlatform, zh: boolean): string | undefined {
  if (sourceId === 'local-recent-files') {
    if (platform === 'win32') return zh ? '文档 · OneDrive' : 'Documents · OneDrive';
    if (platform === 'linux') return 'Documents · Desktop';
    return zh ? '文稿 · 桌面' : 'Documents · Desktop';
  }
  if (sourceId === 'local-markdown-notes') {
    if (platform === 'win32') return zh ? 'Notes · OneDrive' : 'Notes · OneDrive';
    if (platform === 'linux') return 'Notes · Org · Logseq';
    return zh ? 'Notes · iCloud' : 'Notes · iCloud';
  }
  if (sourceId === 'chromium-bookmarks') {
    if (platform === 'win32') return 'Edge · Chrome';
    if (platform === 'linux') return 'Chrome · Chromium';
    return 'Chrome · Arc';
  }
  return undefined;
}

export function compactPath(value: string): string {
  const normalized = value.replaceAll('\\', '/');
  const winDrive = /^[A-Za-z]:/.exec(normalized)?.[0];
  const parts = normalized.replace(/^[A-Za-z]:/, '').split('/').filter(Boolean);
  if (winDrive) {
    if (parts.length <= 2) return `${winDrive}\\${parts.join('\\')}`;
    return `${winDrive}\\…\\${parts.slice(-2).join('\\')}`;
  }
  return parts.slice(-2).join('/') || value;
}

export function phaseCenterLabel(phase: DeepUnderstandingPhase, zh: boolean): string {
  if (phase === 'collecting') return zh ? '读取本地线索…' : 'Reading local sources…';
  if (phase === 'analyzing_writing') return zh ? '提炼写作与表达风格…' : 'Analyzing writing style…';
  if (phase === 'synthesizing') return zh ? '跨来源综合画像…' : 'Synthesizing profile…';
  return zh ? '整理初版认识…' : 'Finishing up…';
}

export function compactOverviewSnippet(overview: string | null): string | null {
  if (!overview) return null;
  const firstLine = overview
    .split('\n')
    .map((line) => line.replace(/^[#>*\-\s]+/, '').trim())
    .find(Boolean);
  return firstLine ? firstLine.slice(0, 120) : null;
}
