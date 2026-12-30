import { basename, isAbsolute, relative, sep } from 'node:path';

import type { SessionContextItem } from '@xopcai/gateway-contract';

import { parseFileResourceId } from '../../files/file-service.js';

const REPORT_FILE_EXTENSIONS = new Set(['html', 'htm', 'md', 'markdown', 'mdx', 'pdf']);

const IGNORED_REPORT_BASENAMES = new Set([
  'agents.md',
  'bootstrap.md',
  'changelog.md',
  'claude.md',
  'code_of_conduct.md',
  'contributing.md',
  'heartbeat.md',
  'identity.md',
  'license.md',
  'memory.md',
  'readme.md',
  'security.md',
  'skill.md',
  'soul.md',
  'todo.md',
  'tools.md',
  'user.md',
]);

const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '__pycache__',
]);

const FILE_WRITE_TOOL_NAMES = new Set([
  'write_file',
  'write',
  'write_to_file',
  'create_file',
  'edit_file',
  'edit',
]);

const PATCH_TOOL_NAMES = new Set([
  'apply_patch',
  'patch_file',
]);

const ARTIFACT_TOOL_NAMES = new Set([
  'publish_artifacts',
  'send_media',
  'xopc_artifacts_publish',
  'xopc_media_send',
  'xopc_media_generate_image',
  'xopc.artifacts.publish',
  'xopc.media.send',
  'xopc.media.generate_image',
]);

const MARKDOWN_WORKSPACE_LINK_RE = /\[([^\]\n]+)\]\(([^)\n]+)\)/g;
const BARE_WORKSPACE_FILE_URL_RE = /xopc:\/\/workspace\/file[^\s[\]()<>"']*/gi;
const GENERIC_LINK_LABELS = new Set([
  'open',
  'open in xopc',
  'view',
  'preview',
  'download',
  'file',
  '打开',
  '查看',
  '预览',
  '下载',
]);

export interface ReportTranscriptRow {
  seq: number;
  role: string | null;
  payloadJson: string;
  createdAt: number;
}

interface ExtractedFileCandidate {
  target: string;
  title?: string;
  createdAt: number;
  lastSeq: number;
  deleted?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function fileExtension(path: string): string {
  const base = path.split('/').filter(Boolean).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function normalizeReportFilePath(
  rawPath: string,
  workspaceRoots?: string | readonly string[],
): string | null {
  let cleaned = rawPath.trim().replace(/^`+|`+$/g, '');
  if (!cleaned) return null;

  if (/^file:/i.test(cleaned)) {
    try {
      const url = new URL(cleaned);
      if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return null;
      cleaned = decodeURIComponent(url.pathname);
      if (/^\/[A-Za-z]:\//.test(cleaned)) cleaned = cleaned.slice(1);
    } catch {
      return null;
    }
  }

  cleaned = cleaned
    .replace(/#L\d+$/i, '')
    .replace(/:\d+(?::\d+)?$/, '')
    .trim();
  if (!cleaned || /^https?:\/\//i.test(cleaned) || /^media:\/\//i.test(cleaned)) return null;

  const roots = typeof workspaceRoots === 'string'
    ? [workspaceRoots]
    : (workspaceRoots ?? []);
  if (roots.length > 0 && isAbsolute(cleaned)) {
    for (const root of roots) {
      if (!root) continue;
      const rel = relative(root, cleaned);
      if (rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) {
        cleaned = rel.split(sep).join('/');
        break;
      }
    }
  }

  cleaned = cleaned.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/');
  if (!cleaned || cleaned.length > 1024) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned) && !/^[A-Za-z]:\//.test(cleaned)) return null;

  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  for (const segment of segments) {
    if (segment === '..' || segment.startsWith('.') || IGNORED_PATH_SEGMENTS.has(segment.toLowerCase())) {
      return null;
    }
  }

  const base = segments[segments.length - 1]!.toLowerCase();
  if (IGNORED_REPORT_BASENAMES.has(base)) return null;

  const ext = fileExtension(cleaned);
  if (!REPORT_FILE_EXTENSIONS.has(ext)) return null;

  return cleaned;
}

function tryParseWorkspaceFileResourcePath(resourceId: unknown): string | null {
  if (typeof resourceId !== 'string' || !resourceId.trim() || resourceId.startsWith('host-file:')) {
    return null;
  }
  try {
    const parsed = parseFileResourceId(resourceId);
    return parsed.relativePath || null;
  } catch {
    return null;
  }
}

function parseXopcWorkspaceFilePath(rawUrl: string): string | null {
  try {
    const url = rawUrl.startsWith('/xopc/')
      ? new URL(rawUrl, 'https://xopc.local')
      : new URL(rawUrl);
    if (url.protocol === 'xopc:' && url.hostname === 'workspace' && url.pathname === '/file') {
      return url.searchParams.get('path')?.trim() || null;
    }
    if (url.pathname === '/xopc/workspace/file') {
      return url.searchParams.get('path')?.trim() || null;
    }
    return null;
  } catch {
    return null;
  }
}

function isMeaningfulLabel(label: string, target: string): boolean {
  const cleaned = label.trim();
  if (!cleaned || cleaned.length > 140) return false;
  if (GENERIC_LINK_LABELS.has(cleaned.toLowerCase())) return false;
  if (/^xopc:\/\//i.test(cleaned) || /^file:\/\//i.test(cleaned)) return false;
  if (cleaned === target) return false;
  return true;
}

function extractPatchTargetsFromText(patchText: string): Array<{ path: string; deleted: boolean }> {
  const results: Array<{ path: string; deleted: boolean }> = [];
  const lines = patchText.replace(/\r\n/g, '\n').split('\n');
  let pendingUpdatePath: string | null = null;

  for (const line of lines) {
    if (line.startsWith('*** Add File: ')) {
      pendingUpdatePath = null;
      const p = line.slice('*** Add File: '.length).trim();
      if (p) results.push({ path: p, deleted: false });
    } else if (line.startsWith('*** Delete File: ')) {
      pendingUpdatePath = null;
      const p = line.slice('*** Delete File: '.length).trim();
      if (p) results.push({ path: p, deleted: true });
    } else if (line.startsWith('*** Update File: ')) {
      const p = line.slice('*** Update File: '.length).trim();
      pendingUpdatePath = p || null;
      if (p) results.push({ path: p, deleted: false });
    } else if (line.startsWith('*** Move to: ') && pendingUpdatePath) {
      const moved = line.slice('*** Move to: '.length).trim();
      if (moved) {
        results.push({ path: pendingUpdatePath, deleted: true });
        results.push({ path: moved, deleted: false });
      }
      pendingUpdatePath = null;
    }
  }
  return results;
}

function extractToolCallCandidates(
  toolName: string,
  args: Record<string, unknown> | null,
  workspaceRoots?: readonly string[],
): Array<{ target: string; deleted?: boolean }> {
  if (!args) return [];
  const lowerName = toolName.toLowerCase();
  const out: Array<{ target: string; deleted?: boolean }> = [];

  if (FILE_WRITE_TOOL_NAMES.has(lowerName)) {
    const raw = args.path ?? args.file_path ?? args.filePath ?? args.target_file ?? args.TargetFile;
    if (typeof raw === 'string') {
      const normalized = normalizeReportFilePath(raw, workspaceRoots);
      if (normalized) out.push({ target: normalized });
    }
    return out;
  }

  if (PATCH_TOOL_NAMES.has(lowerName)) {
    if (typeof args.patch === 'string') {
      for (const entry of extractPatchTargetsFromText(args.patch)) {
        const normalized = normalizeReportFilePath(entry.path, workspaceRoots);
        if (normalized) out.push({ target: normalized, deleted: entry.deleted });
      }
    }
    return out;
  }

  if (lowerName === 'publish_artifacts' && Array.isArray(args.paths)) {
    for (const raw of args.paths) {
      if (typeof raw !== 'string') continue;
      const normalized = normalizeReportFilePath(raw, workspaceRoots);
      if (normalized) out.push({ target: normalized });
    }
    return out;
  }

  if (lowerName === 'send_media' && typeof args.filePath === 'string') {
    const normalized = normalizeReportFilePath(args.filePath, workspaceRoots);
    if (normalized) out.push({ target: normalized });
    return out;
  }

  return out;
}

function extractToolResultCandidates(
  payload: Record<string, unknown>,
  workspaceRoots?: readonly string[],
): Array<{ target: string; deleted?: boolean }> {
  if (payload.isError === true) return [];
  const details = asRecord(payload.details);
  if (details?.status === 'failed' || typeof details?.error === 'string') return [];

  const toolName = typeof payload.toolName === 'string' ? payload.toolName.toLowerCase() : '';
  const out: Array<{ target: string; deleted?: boolean }> = [];

  if (FILE_WRITE_TOOL_NAMES.has(toolName) && details) {
    const delivery = asRecord(details.delivery);
    const primary = asRecord(delivery?.primary);
    const fromResourceId = primary?.kind === 'file' ? tryParseWorkspaceFileResourcePath(primary.id) : null;
    const raw = fromResourceId ?? (typeof details.path === 'string' ? details.path : null);
    if (raw) {
      const normalized = normalizeReportFilePath(raw, workspaceRoots);
      if (normalized) out.push({ target: normalized });
    }
  }

  if (PATCH_TOOL_NAMES.has(toolName) && details) {
    if (Array.isArray(details.changes)) {
      for (const item of details.changes) {
        const change = asRecord(item);
        if (!change) continue;
        if (change.kind === 'delete') {
          const raw = typeof change.path === 'string' ? change.path : typeof change.absolutePath === 'string' ? change.absolutePath : null;
          const normalized = raw ? normalizeReportFilePath(raw, workspaceRoots) : null;
          if (normalized) out.push({ target: normalized, deleted: true });
          continue;
        }
        if (change.kind === 'move' && typeof change.path === 'string') {
          const oldNormalized = normalizeReportFilePath(change.path, workspaceRoots);
          if (oldNormalized) out.push({ target: oldNormalized, deleted: true });
        }
        const raw = typeof change.moveTo === 'string'
          ? change.moveTo
          : typeof change.path === 'string'
            ? change.path
            : typeof change.absoluteMoveTo === 'string'
              ? change.absoluteMoveTo
              : typeof change.absolutePath === 'string'
                ? change.absolutePath
                : null;
        const normalized = raw ? normalizeReportFilePath(raw, workspaceRoots) : null;
        if (normalized) out.push({ target: normalized });
      }
    } else if (Array.isArray(details.files)) {
      for (const raw of details.files) {
        if (typeof raw !== 'string') continue;
        const normalized = normalizeReportFilePath(raw, workspaceRoots);
        if (normalized) out.push({ target: normalized });
      }
    }
  }

  const baseToolName = toolName.split('__').at(-1) ?? toolName;
  const resolvedCapability = typeof details?.resolvedCapability === 'string' ? details.resolvedCapability : undefined;
  if (
    (ARTIFACT_TOOL_NAMES.has(toolName)
      || ARTIFACT_TOOL_NAMES.has(baseToolName)
      || (resolvedCapability !== undefined && ARTIFACT_TOOL_NAMES.has(resolvedCapability)))
    && details
    && Array.isArray(details.artifacts)
  ) {
    for (const item of details.artifacts) {
      const artifact = asRecord(item);
      if (!artifact || artifact.availability !== 'available') continue;
      const fromResourceId = tryParseWorkspaceFileResourcePath(artifact.sourceFileId);
      if (fromResourceId) {
        const normalized = normalizeReportFilePath(fromResourceId, workspaceRoots);
        if (normalized) out.push({ target: normalized });
      }
    }
  }

  return out;
}

function extractAssistantTextFileLinks(
  text: string,
  workspaceRoots?: readonly string[],
): Array<{ target: string; title?: string }> {
  if (!text) return [];
  const results: Array<{ target: string; title?: string }> = [];
  const seenInMessage = new Map<string, number>();

  const record = (rawPath: string, label?: string) => {
    const target = normalizeReportFilePath(rawPath, workspaceRoots);
    if (!target) return;
    const title = label && isMeaningfulLabel(label, target) ? label.trim() : undefined;
    const existingIndex = seenInMessage.get(target);
    if (existingIndex !== undefined) {
      if (title && !results[existingIndex]!.title) {
        results[existingIndex]!.title = title;
      }
      return;
    }
    seenInMessage.set(target, results.length);
    results.push({ target, ...(title ? { title } : {}) });
  };

  for (const match of text.matchAll(MARKDOWN_WORKSPACE_LINK_RE)) {
    const label = match[1]?.trim() ?? '';
    const href = (match[2] ?? '').trim().replace(/^<|>$/g, '');
    if (!href) continue;
    const xopcPath = parseXopcWorkspaceFilePath(href);
    if (xopcPath) {
      record(xopcPath, label);
      continue;
    }
    if (/^file:/i.test(href)) {
      record(href, label);
    }
  }

  for (const match of text.matchAll(BARE_WORKSPACE_FILE_URL_RE)) {
    const xopcPath = parseXopcWorkspaceFilePath(match[0]);
    if (xopcPath) record(xopcPath);
  }

  return results;
}

function isFailedToolResult(payload: Record<string, unknown>): boolean {
  if (payload.isError === true) return true;
  const details = asRecord(payload.details);
  return details?.status === 'failed' || typeof details?.error === 'string';
}

/**
 * Deterministically extract session-produced report files (.html/.htm/.md/.markdown/.mdx/.pdf)
 * from recent transcript entries (file write/patch/artifact tool calls and assistant workspace file links).
 */
export function extractReportFilesFromTranscriptRows(
  rows: readonly ReportTranscriptRow[],
  options: {
    workspaceRoot?: string;
    workspaceRoots?: readonly string[];
    excludedTargets?: ReadonlySet<string>;
    limit?: number;
  } = {},
): SessionContextItem[] {
  const limit = options.limit ?? 20;
  const workspaceRoots = [
    ...(options.workspaceRoots ?? []),
    ...(options.workspaceRoot ? [options.workspaceRoot] : []),
  ];
  const chronological = [...rows].sort((a, b) => a.seq - b.seq);

  // Track toolCall inputs by toolCallId so successful toolResult entries can confirm written/published paths.
  const pendingCalls = new Map<string, { toolName: string; candidates: Array<{ target: string; deleted?: boolean }> }>();
  const resolved = new Map<string, ExtractedFileCandidate>();

  const upsertCandidate = (
    target: string,
    createdAt: number,
    seq: number,
    opts: { title?: string; deleted?: boolean } = {},
  ) => {
    if (opts.deleted) {
      resolved.delete(target);
      return;
    }
    const existing = resolved.get(target);
    resolved.set(target, {
      target,
      title: opts.title ?? existing?.title,
      createdAt: Math.max(createdAt, existing?.createdAt ?? 0),
      lastSeq: Math.max(seq, existing?.lastSeq ?? 0),
    });
  };

  for (const row of chronological) {
    let payload: Record<string, unknown> | null = null;
    try {
      payload = asRecord(JSON.parse(row.payloadJson));
    } catch {
      continue;
    }
    if (!payload) continue;

    if (row.role === 'assistant') {
      const content = payload.content;
      const textParts: string[] = [];
      if (typeof content === 'string') {
        textParts.push(content);
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (typeof block === 'string') {
            textParts.push(block);
            continue;
          }
          const rec = asRecord(block);
          if (!rec) continue;
          if ((rec.type === 'text' || rec.type === 'output_text') && typeof rec.text === 'string') {
            textParts.push(rec.text);
          } else if (rec.type === 'toolCall' && typeof rec.id === 'string' && typeof rec.name === 'string') {
            const candidates = extractToolCallCandidates(rec.name, asRecord(rec.arguments), workspaceRoots);
            if (candidates.length > 0) {
              pendingCalls.set(rec.id, { toolName: rec.name, candidates });
            }
          }
        }
      }

      if (textParts.length > 0) {
        const links = extractAssistantTextFileLinks(textParts.join('\n'), workspaceRoots);
        for (const link of links) {
          upsertCandidate(link.target, row.createdAt, row.seq, { title: link.title });
        }
      }
      continue;
    }

    if (row.role === 'toolResult') {
      const toolCallId = typeof payload.toolCallId === 'string' ? payload.toolCallId : '';
      const failed = isFailedToolResult(payload);
      const pending = toolCallId ? pendingCalls.get(toolCallId) : undefined;
      if (toolCallId) pendingCalls.delete(toolCallId);
      if (failed) continue;

      const fromResult = extractToolResultCandidates(payload, workspaceRoots);
      const entries = fromResult.length > 0 ? fromResult : (pending?.candidates ?? []);
      for (const entry of entries) {
        upsertCandidate(entry.target, row.createdAt, row.seq, { deleted: entry.deleted });
      }
    }
  }

  return [...resolved.values()]
    .filter((candidate) => !options.excludedTargets?.has(candidate.target))
    .sort((a, b) => b.createdAt - a.createdAt || b.lastSeq - a.lastSeq)
    .slice(0, limit)
    .map((candidate): SessionContextItem => {
      const base = basename(candidate.target);
      const title = candidate.title || base;
      return {
        id: `extracted:file:${candidate.target}`,
        kind: 'file',
        category: 'doc',
        scope: 'session',
        origin: 'extracted',
        title,
        ...(candidate.target !== title ? { subtitle: candidate.target } : {}),
        target: candidate.target,
        mentionedInSession: true,
        updatedAt: candidate.createdAt,
      };
    });
}
