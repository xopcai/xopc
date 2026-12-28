import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';

import {
  turnOutcomeKindFromFileName,
  type TurnOutcomeDeliverable,
} from '@xopcai/gateway-contract';

import { fileResourceId, fileSpaceId } from '../../files/file-service.js';
import { MEDIA_MAX_BYTES } from '../../media/store.js';
import { evaluateFilePolicy } from '../sandbox/exec-policy.js';
import { readWorkspaceFile } from '../sandbox/fileAccess.js';
import { persistToolMedia } from '../tools/tool-media.js';
import { resolvePathUnderWorkspace } from '../tools/tool-paths.js';
import type { TurnCheckpointDiff } from './checkpoint.js';

const MAX_FALLBACK_MEDIA_FILES = 9;
const NON_GIT_MAX_DEPTH = 2;
const NON_GIT_MAX_ENTRIES = 600;

const VISUAL_AND_AUDIO_MEDIA_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.avif',
  '.mp4', '.webm', '.mov',
  '.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac',
]);

const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '__pycache__',
  '.xopc',
  '.next',
  '.vite',
]);

const MARKDOWN_LINK_OR_IMAGE_RE = /(!?)\[[^\]]*\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\)/g;
const BARE_WORKSPACE_FILE_URL_RE = /xopc:\/\/workspace\/file\?[^\s[\]()<>"']*/gi;

export type NonGitWorkspaceSnapshot = Map<string, { mtimeMs: number; size: number }>;

function isMediaExtension(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  return VISUAL_AND_AUDIO_MEDIA_EXTENSIONS.has(ext);
}

function hasIgnoredSegment(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  return normalized.split('/').filter(Boolean).some(
    (segment) => segment === '..' || IGNORED_PATH_SEGMENTS.has(segment.toLowerCase()),
  );
}

function safeDecodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Capture a fast, bounded file snapshot for non-Git workspaces (e.g. default `~/.xopc/workspace-*`)
 * so newly created media deliverables can still be detected without scanning huge directory trees.
 * Returns `null` if the directory exceeds the safety entry budget or is unreadable.
 */
export async function captureNonGitWorkspaceSnapshot(
  cwd: string,
  signal?: AbortSignal,
): Promise<NonGitWorkspaceSnapshot | null> {
  const snapshot: NonGitWorkspaceSnapshot = new Map();
  let scanned = 0;

  const walk = async (dir: string, relPrefix: string, depth: number): Promise<boolean> => {
    if (signal?.aborted) return false;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return depth > 0;
    }
    for (const entry of entries) {
      if (signal?.aborted) return false;
      scanned += 1;
      if (scanned > NON_GIT_MAX_ENTRIES) return false;
      const name = entry.name;
      if (!name || name.startsWith('.') || IGNORED_PATH_SEGMENTS.has(name.toLowerCase())) continue;
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      const full = join(dir, name);
      if (entry.isDirectory()) {
        if (depth < NON_GIT_MAX_DEPTH) {
          const ok = await walk(full, rel, depth + 1);
          if (!ok) return false;
        }
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const info = await stat(full);
        snapshot.set(rel, { mtimeMs: info.mtimeMs, size: info.size });
      } catch {
        // Ignore transient files disappearing mid-scan.
      }
    }
    return true;
  };

  const completed = await walk(cwd, '', 0);
  return completed ? snapshot : null;
}

export function diffNonGitWorkspaceSnapshots(
  before: NonGitWorkspaceSnapshot,
  after: NonGitWorkspaceSnapshot,
): TurnCheckpointDiff['files'] {
  const files: TurnCheckpointDiff['files'] = [];
  for (const [path, info] of after.entries()) {
    const prev = before.get(path);
    if (!prev) {
      files.push({ path, status: 'added' });
    } else if (prev.mtimeMs !== info.mtimeMs || prev.size !== info.size) {
      files.push({ path, status: 'modified' });
    }
  }
  for (const path of before.keys()) {
    if (!after.has(path)) {
      files.push({ path, status: 'deleted' });
    }
  }
  return files;
}

function normalizeCandidatePath(rawTarget: string, cwd: string): string | null {
  let cleaned = rawTarget.trim().replace(/^<|>$/g, '').trim();
  if (!cleaned) return null;

  if (/^xopc:\/\/workspace\/file\?/i.test(cleaned)) {
    try {
      const url = new URL(cleaned);
      const param = url.searchParams.get('path')?.trim();
      if (!param) return null;
      cleaned = param;
    } catch {
      return null;
    }
  } else if (/^file:\/\//i.test(cleaned)) {
    try {
      const url = new URL(cleaned);
      if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return null;
      cleaned = safeDecodePath(url.pathname);
      if (/^\/[A-Za-z]:\//.test(cleaned)) cleaned = cleaned.slice(1);
    } catch {
      return null;
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned) && !/^[A-Za-z]:[\\/]/.test(cleaned)) {
    return null;
  } else {
    cleaned = safeDecodePath(cleaned.split(/[?#]/, 1)[0]!.trim());
  }

  cleaned = cleaned.split(/[?#]/, 1)[0]!.trim();
  if (!cleaned) return null;
  if (!isMediaExtension(cleaned)) return null;

  const resolved = resolvePathUnderWorkspace(cleaned, cwd);
  const rel = relative(cwd, resolved);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return null;
  }
  const posixRel = rel.split(sep).join('/');
  if (hasIgnoredSegment(posixRel)) return null;
  return posixRel;
}

function extractExplicitMediaPathsFromTexts(texts: readonly string[], cwd: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const record = (raw: string) => {
    const normalized = normalizeCandidatePath(raw, cwd);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    found.push(normalized);
  };

  for (const text of texts) {
    if (!text) continue;
    for (const match of text.matchAll(MARKDOWN_LINK_OR_IMAGE_RE)) {
      const isImage = match[1] === '!';
      const target = match[2] ?? match[3] ?? '';
      if (isImage || /^xopc:\/\/workspace\/file\?/i.test(target) || /^file:\/\//i.test(target)) {
        record(target);
      }
    }
    for (const match of text.matchAll(BARE_WORKSPACE_FILE_URL_RE)) {
      record(match[0]);
    }
  }
  return found;
}

function textReferencesPath(joinedTextLower: string, relPath: string): boolean {
  if (!joinedTextLower) return false;
  const relLower = relPath.toLowerCase();
  const baseLower = basename(relPath).toLowerCase();
  return joinedTextLower.includes(relLower) || (baseLower.length >= 4 && joinedTextLower.includes(baseLower));
}

/**
 * Conservative fallback deliverable promotion for external runtimes that write an image/audio/video
 * directly to the workspace (e.g. via Python/shell) without calling `xopc_media_send` or
 * `xopc_artifacts_publish`.
 *
 * Promotes only:
 * 1. Media files explicitly linked/embedded by the assistant in its reply (`xopc://workspace/file?...`,
 *    `![...](...)`, `file://...`), OR
 * 2. Media files added/modified in the turn's workspace checkpoint when explicitly mentioned in the
 *    assistant's reply, OR
 * 3. Newly added media files in a pure-media turn (every non-deleted checkpoint file is a media file).
 */
export async function collectFallbackExternalMediaDeliverables(params: {
  cwd: string;
  assistantTexts: readonly string[];
  checkpointFiles?: TurnCheckpointDiff['files'];
}): Promise<TurnOutcomeDeliverable[]> {
  const candidateRelPaths: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (relPath: string) => {
    if (!relPath || seen.has(relPath)) return;
    seen.add(relPath);
    candidateRelPaths.push(relPath);
  };

  for (const relPath of extractExplicitMediaPathsFromTexts(params.assistantTexts, params.cwd)) {
    addCandidate(relPath);
  }

  const nonDeletedCheckpoint = (params.checkpointFiles ?? []).filter((file) => file.status !== 'deleted');
  if (nonDeletedCheckpoint.length > 0) {
    const pureMediaTurn = nonDeletedCheckpoint.every((file) => {
      const rel = file.path.replace(/\\/g, '/').replace(/^\.\//, '');
      return isMediaExtension(rel) && !hasIgnoredSegment(rel);
    });
    const joinedTextLower = params.assistantTexts.join('\n').toLowerCase();

    for (const file of nonDeletedCheckpoint) {
      const normalized = normalizeCandidatePath(file.path, params.cwd);
      if (!normalized) continue;
      if (
        (pureMediaTurn && file.status === 'added')
        || textReferencesPath(joinedTextLower, normalized)
      ) {
        addCandidate(normalized);
      }
    }
  }

  if (candidateRelPaths.length === 0) return [];

  const canonicalRoot = await realpath(params.cwd).catch(() => null);
  const deliverables: TurnOutcomeDeliverable[] = [];

  for (const relPath of candidateRelPaths.slice(0, MAX_FALLBACK_MEDIA_FILES)) {
    const resolved = resolvePathUnderWorkspace(relPath, params.cwd);
    try {
      const policy = evaluateFilePolicy({
        operation: 'read',
        path: resolved,
        workspaceRoot: params.cwd,
      });
      if (!policy.allowed) continue;

      const canonicalTarget = await realpath(policy.canonicalPath ?? resolved);
      const fileStat = await stat(canonicalTarget);
      if (!fileStat.isFile() || fileStat.size === 0 || fileStat.size > MEDIA_MAX_BYTES) continue;

      const buffer = readWorkspaceFile(params.cwd, canonicalTarget, MEDIA_MAX_BYTES);
      const media = await persistToolMedia({ buffer, filePath: canonicalTarget });
      let sourceFileId: string | undefined;
      if (canonicalRoot) {
        const sourcePath = relative(canonicalRoot, canonicalTarget);
        if (sourcePath && sourcePath !== '..' && !sourcePath.startsWith(`..${sep}`) && !isAbsolute(sourcePath)) {
          sourceFileId = fileResourceId(fileSpaceId(canonicalRoot), sourcePath.split(sep).join('/'));
        }
      }
      const kind = media.type === 'photo'
        ? 'image'
        : media.type === 'video'
          ? 'video'
          : media.type === 'audio'
            ? 'audio'
            : turnOutcomeKindFromFileName(media.name);

      deliverables.push({
        artifactId: media.id,
        ...(sourceFileId ? { sourceFileId } : {}),
        title: media.name,
        kind,
        mimeType: media.mimeType,
        sizeBytes: media.size,
        sha256: media.sha256,
        availability: 'available',
        location: 'artifact_store',
        capabilities: kind === 'archive' || kind === 'file' ? ['download'] : ['preview', 'download'],
        uri: media.uri,
        workspaceRelativePath: relPath,
      });
    } catch {
      // Skip unreadable or vanished files silently in fallback mode.
    }
  }

  return deliverables;
}
