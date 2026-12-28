import type { SessionContextItem } from '@xopcai/gateway-contract';
import {
  BookOpen,
  CircleDot,
  File,
  FileCodeCorner,
  FileDiff,
  FileImage,
  FileSpreadsheet,
  FileText,
  FolderGit2,
  GitCommitHorizontal,
  GitPullRequest,
  Globe,
  LayoutTemplate,
  Lightbulb,
  Link2,
  MessageSquare,
  NotebookText,
  PenTool,
  Server,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';

import {
  parseWorkspaceFileLinkTarget,
  type WorkspaceFileLinkTarget,
} from '@/components/markdown/internal-links';
import { chatProductHref } from '@/features/chat/product-preview/product-preview-route';
import { noteDetailHref } from '@/features/notes/note-detail-route';
import type { FileReferencePreview } from '@/features/workspace/file-reference-preview';
import { resolveWorkspaceFileReference } from '@/features/workspace/workspace-api';
import { resolveAppLink } from '@/lib/app-link';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { useWorkspacePreviewStore } from '@/stores/workspace-preview-store';

import type { sessionContextCopy } from './session-context-copy';

export type ContextItemAction =
  | { kind: 'external'; url: string }
  | { kind: 'internal-route'; to: string }
  | { kind: 'note'; to: string }
  | { kind: 'file'; target: WorkspaceFileLinkTarget }
  | { kind: 'preview' };

export type ContextItemTone = 'neutral' | 'accent' | 'warning';

export type ContextItemTypeBadgeKey =
  | 'typeNote'
  | 'typeHtml'
  | 'typeDoc'
  | 'typeCode'
  | 'typeImage'
  | 'typeSheet'
  | 'typeFile'
  | 'typePr'
  | 'typePrReview'
  | 'typeIssue'
  | 'typeRepo'
  | 'typeDiscussion'
  | 'typeDesign'
  | 'typeBlocker'
  | 'typeAlert'
  | 'typeDecision'
  | 'typeEnv'
  | 'typeCommit'
  | 'typeLink';

export interface ContextItemVisual {
  icon: LucideIcon;
  tone: ContextItemTone;
  badgeKey: ContextItemTypeBadgeKey;
}

const HTML_FILE_EXTENSIONS = new Set(['html', 'htm']);
const DOC_FILE_EXTENSIONS = new Set(['md', 'markdown', 'mdx', 'pdf', 'txt', 'rtf', 'doc', 'docx']);
const IMAGE_FILE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif']);
const SHEET_FILE_EXTENSIONS = new Set(['csv', 'tsv', 'xls', 'xlsx', 'ods']);
const CODE_FILE_EXTENSIONS = new Set([
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'swift',
  'c', 'cc', 'cpp', 'cxx', 'h', 'hpp', 'cs', 'php',
  'sh', 'bash', 'zsh', 'fish', 'sql', 'css', 'scss', 'sass', 'less',
  'json', 'jsonc', 'yaml', 'yml', 'toml', 'xml', 'ini', 'env',
  'vue', 'svelte', 'astro', 'graphql', 'gql', 'proto', 'prisma', 'tf',
]);
const CODE_FILE_BASENAMES = new Set([
  'dockerfile', 'makefile', 'procfile', 'gemfile', 'rakefile', 'justfile', 'cmakelists.txt',
]);

const CONTEXT_ITEM_ICON_BADGE_TONE_CLASS: Record<ContextItemTone, string> = {
  neutral: 'bg-surface-inset text-fg-muted',
  accent: 'bg-accent-soft text-accent-fg',
  warning: 'bg-warning-soft text-warning-fg',
};

export function contextItemIconBadgeClassName(tone: ContextItemTone): string {
  return `inline-flex size-6 shrink-0 items-center justify-center rounded-md ${CONTEXT_ITEM_ICON_BADGE_TONE_CLASS[tone]}`;
}

function isWorkspaceFileLink(raw: string): boolean {
  return /^xopc:\/\/workspace\/file/i.test(raw) || raw.startsWith('/xopc/workspace/file');
}

function extractFileVisualInfo(rawPath: string): { basename: string; ext: string } {
  const parsed = parseContextFileTarget(rawPath);
  const candidate = (parsed?.path ?? rawPath).trim().split(/[?#]/, 1)[0] ?? '';
  const basename = (candidate.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '').toLowerCase();
  const dot = basename.lastIndexOf('.');
  const ext = dot > 0 && dot < basename.length - 1 ? basename.slice(dot + 1) : '';
  return { basename, ext };
}

function resolveFileContextVisual(item: SessionContextItem, rawPath: string): ContextItemVisual {
  const { basename, ext } = extractFileVisualInfo(rawPath);
  if (HTML_FILE_EXTENSIONS.has(ext)) {
    return { icon: LayoutTemplate, tone: 'neutral', badgeKey: 'typeHtml' };
  }
  if (DOC_FILE_EXTENSIONS.has(ext)) {
    return { icon: FileText, tone: 'neutral', badgeKey: 'typeDoc' };
  }
  if (IMAGE_FILE_EXTENSIONS.has(ext)) {
    return { icon: FileImage, tone: 'neutral', badgeKey: 'typeImage' };
  }
  if (SHEET_FILE_EXTENSIONS.has(ext)) {
    return { icon: FileSpreadsheet, tone: 'neutral', badgeKey: 'typeSheet' };
  }
  if (CODE_FILE_EXTENSIONS.has(ext) || CODE_FILE_BASENAMES.has(basename)) {
    return { icon: FileCodeCorner, tone: 'neutral', badgeKey: 'typeCode' };
  }
  if (item.category === 'design') {
    return { icon: LayoutTemplate, tone: 'neutral', badgeKey: 'typeDesign' };
  }
  if (item.category === 'doc') {
    return { icon: FileText, tone: 'neutral', badgeKey: 'typeDoc' };
  }
  if (item.category === 'code') {
    return { icon: FileCodeCorner, tone: 'neutral', badgeKey: 'typeCode' };
  }
  return { icon: File, tone: 'neutral', badgeKey: 'typeFile' };
}

export function resolveContextItemVisual(item: SessionContextItem): ContextItemVisual {
  if (item.kind === 'note') {
    return { icon: NotebookText, tone: 'neutral', badgeKey: 'typeNote' };
  }

  const rawTarget = (item.url || item.target).trim();
  if (isWorkspaceFileLink(rawTarget)) {
    return resolveFileContextVisual(item, rawTarget);
  }

  if (item.kind === 'file') {
    if (/^xopc:\/\//i.test(rawTarget) || rawTarget.startsWith('#/')) {
      return { icon: Link2, tone: 'neutral', badgeKey: 'typeLink' };
    }
    return resolveFileContextVisual(item, item.target);
  }

  if (item.kind === 'fact') {
    if (item.category === 'alert') {
      return { icon: TriangleAlert, tone: 'warning', badgeKey: 'typeBlocker' };
    }
    return { icon: Lightbulb, tone: 'neutral', badgeKey: 'typeDecision' };
  }

  // kind === 'link' (external or internal links classified by semantic category)
  switch (item.category) {
    case 'pr':
      return { icon: GitPullRequest, tone: 'accent', badgeKey: 'typePr' };
    case 'pr_review':
      return { icon: FileDiff, tone: 'accent', badgeKey: 'typePrReview' };
    case 'issue':
      return { icon: CircleDot, tone: 'neutral', badgeKey: 'typeIssue' };
    case 'repo':
      return { icon: FolderGit2, tone: 'neutral', badgeKey: 'typeRepo' };
    case 'discussion':
      return { icon: MessageSquare, tone: 'neutral', badgeKey: 'typeDiscussion' };
    case 'doc':
      return { icon: BookOpen, tone: 'neutral', badgeKey: 'typeDoc' };
    case 'design':
      return { icon: PenTool, tone: 'neutral', badgeKey: 'typeDesign' };
    case 'alert':
      return { icon: TriangleAlert, tone: 'warning', badgeKey: 'typeAlert' };
    case 'env':
      return { icon: Server, tone: 'neutral', badgeKey: 'typeEnv' };
    case 'decision':
      return { icon: Lightbulb, tone: 'neutral', badgeKey: 'typeDecision' };
    case 'code': {
      if (/\/commits?(?:\/|$)/i.test(rawTarget)) {
        return { icon: GitCommitHorizontal, tone: 'neutral', badgeKey: 'typeCommit' };
      }
      return { icon: FileCodeCorner, tone: 'neutral', badgeKey: 'typeCode' };
    }
    default:
      return { icon: Globe, tone: 'neutral', badgeKey: 'typeLink' };
  }
}

export function typeBadgeLabel(
  item: SessionContextItem,
  copy: ReturnType<typeof sessionContextCopy>,
): string {
  const { badgeKey } = resolveContextItemVisual(item);
  return copy[badgeKey];
}

export function originBadgeLabel(
  item: SessionContextItem,
  copy: ReturnType<typeof sessionContextCopy>,
): string {
  if (item.scope === 'project' && item.pinned) return copy.originPinned;
  if (item.origin === 'agent') return copy.originAgent;
  if (item.scope === 'project') return copy.originProject;
  return copy.originInChat;
}

export function copyValueForContextItem(item: SessionContextItem): string {
  if (item.kind === 'fact') {
    return [item.title, item.summary].filter(Boolean).join('\n');
  }
  return item.url || item.target;
}

export function parseContextFileTarget(raw: string): WorkspaceFileLinkTarget | null {
  const trimmed = raw.trim().replace(/^`+|`+$/g, '');
  if (!trimmed) return null;

  const withoutCol = trimmed.replace(/:(\d+):\d+$/, ':$1');
  const parsed = parseWorkspaceFileLinkTarget(withoutCol);
  if (parsed) return parsed;

  let path = withoutCol.replace(/\\/g, '/');
  let line: number | undefined;
  const hashLine = path.match(/#L(\d+)$/i);
  if (hashLine?.[1]) {
    line = Number(hashLine[1]);
    path = path.slice(0, -hashLine[0].length);
  } else {
    const colonLine = path.match(/:(\d+)$/);
    if (colonLine?.[1]) {
      line = Number(colonLine[1]);
      path = path.slice(0, -colonLine[0].length);
    }
  }

  path = path.replace(/^\.\//, '');
  if (!path || /^[a-z][a-z0-9+.-]*:/i.test(path)) return null;
  const isAbsolute = path.startsWith('~/') || path.startsWith('/') || /^[A-Za-z]:\//.test(path);
  return {
    path,
    ...(Number.isFinite(line) && line && line > 0 ? { line: Math.floor(line) } : {}),
    kind: isAbsolute ? 'absolute' : 'workspace-relative',
  };
}

export function resolveContextItemAction(
  item: SessionContextItem,
  returnTo: string,
): ContextItemAction {
  if (item.kind === 'note') {
    return { kind: 'note', to: noteDetailHref(returnTo, item.target) };
  }

  const rawLink = (item.url || item.target).trim();
  if (/^xopc:\/\/workspace\/file/i.test(rawLink) || rawLink.startsWith('/xopc/workspace/file')) {
    const parsed = parseWorkspaceFileLinkTarget(rawLink);
    if (parsed) return { kind: 'file', target: parsed };
  }

  if (/^xopc:\/\//i.test(rawLink) || rawLink.startsWith('#/')) {
    const intent = resolveAppLink(rawLink);
    if (intent.kind === 'internal-route') {
      return { kind: 'internal-route', to: chatProductHref(returnTo, intent.route) };
    }
  }

  if (/^https?:\/\//i.test(rawLink)) {
    const intent = resolveAppLink(rawLink);
    if (intent.kind === 'internal-route') {
      return { kind: 'internal-route', to: chatProductHref(returnTo, intent.route) };
    }
    if (intent.kind === 'external-http') {
      return { kind: 'external', url: intent.url };
    }
  }

  if (item.kind === 'file') {
    const target = parseContextFileTarget(item.target);
    if (target) return { kind: 'file', target };
  }

  return { kind: 'preview' };
}

export function openContextFileInRightWorkspace(
  target: WorkspaceFileLinkTarget,
  options: {
    projectId?: string;
    conversationId?: string;
    resolveFailedDescription: string;
  },
): void {
  const workspace = useRightWorkspaceStore.getState();
  const scope = workspace.scope;
  const request: FileReferencePreview = { status: 'loading', target };
  const context = {
    projectId: options.projectId?.trim() || undefined,
    conversationId: options.conversationId?.trim() || undefined,
  };
  const id = workspace.openFile(
    {
      path: target.path,
      projectId: context.projectId,
      conversationId: context.conversationId,
      reference: request,
    },
    scope,
  );
  const pending = { id, scope, reference: request };
  const isCurrent = () =>
    useRightWorkspaceStore
      .getState()
      .panes[scope]?.tabs.some(
        (tab) => tab.id === id && tab.kind === 'file' && tab.reference === request,
      );
  const retry = () => openContextFileInRightWorkspace(target, options);

  void (async () => {
    const scoped = await resolveWorkspaceFileReference(target.path, context);
    if (!isCurrent()) return;
    const path = scoped?.absolutePath || scoped?.workspaceRelativePath;
    if (path && scoped?.capabilities.includes('preview')) {
      useWorkspacePreviewStore.getState().setPath(
        path,
        target.line,
        context.projectId,
        context.conversationId,
        undefined,
        {
          ...pending,
          resolvedFile: scoped.fileId ? { id: scoped.fileId, mtimeMs: scoped.mtimeMs } : undefined,
        },
      );
      return;
    }

    if (target.kind === 'workspace-relative' && (context.projectId || context.conversationId)) {
      const fallback = await resolveWorkspaceFileReference(target.path);
      if (!isCurrent()) return;
      const fallbackPath = fallback?.absolutePath || fallback?.workspaceRelativePath;
      if (fallbackPath && fallback?.capabilities.includes('preview')) {
        useWorkspacePreviewStore.getState().setPath(
          fallbackPath,
          target.line,
          undefined,
          undefined,
          undefined,
          {
            ...pending,
            defaultWorkspace: true,
            resolvedFile: fallback.fileId ? { id: fallback.fileId, mtimeMs: fallback.mtimeMs } : undefined,
          },
        );
        return;
      }
    }

    workspace.finishFileReference(id, scope, request, {
      reference: scoped
        ? { status: 'ready', target, ref: scoped, retry: scoped.exists ? undefined : retry }
        : { status: 'error', target, message: options.resolveFailedDescription, retry },
    });
  })().catch((error) => {
    workspace.finishFileReference(id, scope, request, {
      reference: {
        status: 'error',
        target,
        message: error instanceof Error ? error.message : String(error),
        retry,
      },
    });
  });
}

export async function pinContextItemToProject(
  item: SessionContextItem,
  projectId: string,
  conversationId?: string | null,
): Promise<void> {
  await fetchJson(apiUrl(`/api/projects/${encodeURIComponent(projectId)}/context`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: item.kind,
      target: item.url || item.target,
      title: item.title,
      ...(item.summary ? { summary: item.summary } : {}),
      category: item.category,
      pinned: true,
      ...(conversationId ? { conversationId } : {}),
    }),
  });
}

export async function removeContextItem(
  item: SessionContextItem,
  options: { projectId?: string; conversationId?: string | null },
): Promise<void> {
  if (item.origin === 'extracted' && options.conversationId) {
    await fetchJson(
      apiUrl(`/api/sessions/${encodeURIComponent(options.conversationId)}/context-items/dismiss`),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: item.kind, target: item.target, itemId: item.id }),
      },
    );
  } else if (item.scope === 'project' && options.projectId) {
    await fetchJson(
      apiUrl(`/api/projects/${encodeURIComponent(options.projectId)}/context/${encodeURIComponent(item.id)}`),
      { method: 'DELETE' },
    );
  } else if (item.scope === 'session' && options.conversationId) {
    await fetchJson(
      apiUrl(`/api/sessions/${encodeURIComponent(options.conversationId)}/context-items/${encodeURIComponent(item.id)}`),
      { method: 'DELETE' },
    );
  }
}
