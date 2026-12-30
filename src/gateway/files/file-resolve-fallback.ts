import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

import type { FileResource } from '@xopcai/gateway-contract';

import { resolveAgentWorkspaceDir, resolveDefaultAgentId } from '../../agent/agent-scope.js';
import { extractProfileAgentId } from '../../config/agent-profile.js';
import { resolveSkillsDir } from '../../config/paths.js';
import { resolveStateDir } from '../../config/paths-state.js';
import type { Config } from '../../config/schema.js';
import {
  FileServiceError,
  SPACE_LIBRARY_SPACE_ID,
  type FileSpaceService,
  type ResolvedFileSpace,
} from '../../files/file-service.js';
import { getMediaBucketDir } from '../../media/paths.js';
import { resolveMediaBufferPath } from '../../media/store.js';
import { tryParseMediaUri } from '../../media/uri.js';
import { resolveNotesDir } from '../../notes/paths.js';
import { getProjectForSession } from '../../projects/workspace.js';
import { effectiveWorkspacePathForSession } from '../../session/session-workspace.js';
import {
  findSpaceVersionByFileName,
  findSpaceVersionByMediaId,
  resolveSpaceVersionForFilePreview,
} from '../../space/repository.js';
import { getSessionConfig } from '../../storage/sqlite/config-repository.js';
import {
  buildFilePathClassifierContext,
  looksLikeHostAbsolutePath,
  resolveFileReferenceCandidate,
} from './file-path-classifier.js';
import { fuzzySearchWorkspaceFiles } from '../workspace-file-search.js';

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SPACE_CONTENT_API_RE = /^\/api\/spaces\/items\/([a-f0-9-]{36})\/versions\/([a-f0-9-]{36})\/content(?:[?#].*)?$/i;
const FILE_CONTENT_API_RE = /^\/api\/files\/([^/?#]+)\/content(?:[?#].*)?$/i;
const SPACE_RELATIVE_PATH_RE = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/(.+)$/i;

export interface ResolvePreviewFileInput {
  rawPath: string;
  space: ResolvedFileSpace | null;
  sourceSpace: ResolvedFileSpace | null;
  conversationId?: string;
  projectId?: string;
  config: Config;
  files: FileSpaceService;
}

export interface ResolvedPreviewFileResult {
  resource: FileResource;
  absolutePath?: string;
  spaceVersion?: { itemId: string; versionId: string };
}

function isWithinRoot(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function normalizeFallbackRelativePath(rawPath: string): string | null {
  const normalized = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!normalized || normalized.includes('\0')) return null;
  const parts = normalized.split('/').filter((part) => part && part !== '.');
  if (parts.length === 0 || parts.some((part) => part === '..')) return null;
  return parts.join('/');
}

function decodeFileUrlPath(rawPath: string): string | null {
  if (!/^file:/i.test(rawPath)) return null;
  try {
    const url = new URL(rawPath);
    if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return null;
    let decoded = decodeURIComponent(url.pathname);
    if (/^\/[A-Za-z]:\//.test(decoded)) decoded = decoded.slice(1);
    return decoded || null;
  } catch {
    return null;
  }
}

function extractMediaUriFromInput(rawPath: string): string | null {
  if (rawPath.startsWith('media://')) return rawPath;
  if (rawPath.startsWith('/api/media/read') || rawPath.startsWith('/xopc/media')) {
    try {
      const url = new URL(rawPath, 'https://xopc.local');
      const uri = url.searchParams.get('uri')?.trim();
      return uri || null;
    } catch {
      return null;
    }
  }
  return null;
}

async function resolveSpecialUri(
  rawPath: string,
  space: ResolvedFileSpace | null,
  files: FileSpaceService,
): Promise<ResolvedPreviewFileResult | null> {
  const unwrapped = extractMediaUriFromInput(rawPath) ?? rawPath;

  if (unwrapped.startsWith('xopc-space:')) {
    const [itemId, versionId] = unwrapped.slice('xopc-space:'.length).split('/');
    if (!itemId || !versionId || !UUID_RE.test(itemId) || !UUID_RE.test(versionId)) {
      throw new FileServiceError(400, 'Invalid library file reference');
    }
    const entry = await resolveSpaceVersionForFilePreview(itemId, versionId);
    if (!entry) throw new FileServiceError(404, 'File not found');
    return {
      ...files.resolveSpaceVersionResource(entry),
      spaceVersion: { itemId: entry.itemId, versionId: entry.version.id },
    };
  }

  const spaceApiMatch = SPACE_CONTENT_API_RE.exec(unwrapped);
  if (spaceApiMatch) {
    const [, itemId, versionId] = spaceApiMatch;
    const entry = await resolveSpaceVersionForFilePreview(itemId!, versionId!);
    if (!entry) throw new FileServiceError(404, 'File not found');
    return {
      ...files.resolveSpaceVersionResource(entry),
      spaceVersion: { itemId: entry.itemId, versionId: entry.version.id },
    };
  }

  const spaceRelMatch = SPACE_RELATIVE_PATH_RE.exec(unwrapped.replace(/\\/g, '/'));
  if (spaceRelMatch) {
    const [, itemId, versionId] = spaceRelMatch;
    const entry = await resolveSpaceVersionForFilePreview(itemId!, versionId!);
    if (entry) {
      return {
        ...files.resolveSpaceVersionResource(entry),
        spaceVersion: { itemId: entry.itemId, versionId: entry.version.id },
      };
    }
  }

  if (unwrapped.startsWith('xopc-file:')) {
    const encodedId = unwrapped.slice('xopc-file:'.length);
    const id = decodeURIComponent(encodedId);
    const resolved = await files.resource(id);
    return {
      resource: resolved.resource,
      ...(resolved.spaceVersion
        ? { spaceVersion: resolved.spaceVersion }
        : resolved.space.id.startsWith('host-')
          ? { absolutePath: resolved.absolutePath }
          : {}),
    };
  }

  const fileApiMatch = FILE_CONTENT_API_RE.exec(unwrapped);
  if (fileApiMatch?.[1]) {
    const id = decodeURIComponent(fileApiMatch[1]);
    const resolved = await files.resource(id);
    return {
      resource: resolved.resource,
      ...(resolved.spaceVersion
        ? { spaceVersion: resolved.spaceVersion }
        : resolved.space.id.startsWith('host-')
          ? { absolutePath: resolved.absolutePath }
          : {}),
    };
  }

  if (unwrapped.startsWith('media://')) {
    const media = tryParseMediaUri(unwrapped);
    if (!media) throw new FileServiceError(400, 'Invalid media reference');
    if (media.bucket === 'outbound') {
      const entry = await findSpaceVersionByMediaId(media.id);
      if (entry) {
        return {
          ...files.resolveSpaceVersionResource(entry),
          spaceVersion: { itemId: entry.itemId, versionId: entry.version.id },
        };
      }
    }
    const mediaPath = resolveMediaBufferPath(media.id, media.bucket);
    return files.resolveLocalResource(space, mediaPath);
  }

  return null;
}

async function findOutboundMediaByOriginalName(fileName: string): Promise<string | null> {
  const ext = extname(fileName).toLowerCase();
  const rawStem = parse(fileName).name.replace(/[/\\?%*:|"<>]/g, '_').trim().slice(0, 60);
  if (!rawStem) return null;
  const outboundDir = getMediaBucketDir('outbound');
  const entries = await readdir(outboundDir).catch(() => null);
  if (!entries?.length) return null;

  const prefixLower = `${rawStem}---`.toLowerCase();
  const exactLower = fileName.toLowerCase();
  let best: { path: string; mtimeMs: number } | null = null;
  for (const name of entries) {
    const lower = name.toLowerCase();
    const matches = lower === exactLower || (lower.startsWith(prefixLower) && (!ext || lower.endsWith(ext)));
    if (!matches) continue;
    const candidate = join(outboundDir, name);
    const info = await stat(candidate).catch(() => null);
    if (!info?.isFile()) continue;
    if (!best || info.mtimeMs > best.mtimeMs) {
      best = { path: candidate, mtimeMs: info.mtimeMs };
    }
  }
  return best?.path ?? null;
}

async function findExactSubdirectoryMatch(root: string, normalizedRel: string): Promise<string | null> {
  const query = basename(normalizedRel);
  if (!query) return null;
  const candidates = await fuzzySearchWorkspaceFiles(root, query, 30, { filesOnly: true }).catch(() => []);
  if (candidates.length === 0) return null;

  const ignoreCase = process.platform === 'darwin' || process.platform === 'win32';
  const target = ignoreCase ? normalizedRel.toLowerCase() : normalizedRel;
  const suffix = `/${target}`;
  const matches = candidates.filter((item) => {
    const p = ignoreCase ? item.path.toLowerCase() : item.path;
    return p === target || p.endsWith(suffix);
  });
  if (matches.length === 0) return null;

  matches.sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
  return resolve(root, matches[0]!.path);
}

/**
 * Resolve a previewable file across the active workspace, other local workspaces,
 * xopc data/library directories, and archived Library (Space) items.
 */
export async function resolvePreviewFileWithFallbacks(
  input: ResolvePreviewFileInput,
): Promise<ResolvedPreviewFileResult> {
  const rawPath = input.rawPath.trim();
  if (!rawPath) throw new FileServiceError(400, 'path is required');

  const special = await resolveSpecialUri(rawPath, input.space, input.files);
  if (special) return special;

  const effectivePath = decodeFileUrlPath(rawPath) ?? rawPath;
  const isAbsoluteOrHome = effectivePath === '~'
    || effectivePath.startsWith('~/')
    || looksLikeHostAbsolutePath(effectivePath);

  const primaryRoot = input.sourceSpace?.root || input.space?.root || '';
  const validConversationId = input.conversationId && UUID_RE.test(input.conversationId) ? input.conversationId : undefined;
  const agentId = validConversationId
    ? undefined
    : input.sourceSpace?.bindings.find((binding) => binding.kind === 'agent')?.id;
  const ctx = {
    ...buildFilePathClassifierContext(input.config, validConversationId, agentId),
    workspaceRoot: primaryRoot,
  };

  if (isAbsoluteOrHome || primaryRoot) {
    const { candidate, invalid } = await resolveFileReferenceCandidate(effectivePath, primaryRoot, ctx);
    if (invalid || !candidate) throw new FileServiceError(400, 'Invalid file path');
    try {
      return await input.files.resolveLocalResource(input.space, candidate);
    } catch (error) {
      if (!(error instanceof FileServiceError) || error.status !== 404) throw error;
    }
  }

  const normalizedRel = !isAbsoluteOrHome ? normalizeFallbackRelativePath(effectivePath) : null;
  if (normalizedRel) {
    const candidateRoots: string[] = [];
    const sessionRootsForSearch: string[] = [];
    if (primaryRoot) sessionRootsForSearch.push(primaryRoot);

    if (validConversationId) {
      try {
        const sessionConfig = getSessionConfig(validConversationId);
        const effectiveSessionRoot = effectiveWorkspacePathForSession(
          input.config,
          validConversationId,
          sessionConfig,
          getProjectForSession(validConversationId),
        );
        if (effectiveSessionRoot) {
          candidateRoots.push(effectiveSessionRoot);
          sessionRootsForSearch.push(effectiveSessionRoot);
        }
        if (sessionConfig?.workingDirectoryOverride) {
          candidateRoots.push(sessionConfig.workingDirectoryOverride);
        }
        const sessionAgentRoot = resolveAgentWorkspaceDir(extractProfileAgentId(validConversationId));
        if (sessionAgentRoot) {
          candidateRoots.push(sessionAgentRoot);
          sessionRootsForSearch.push(sessionAgentRoot);
        }
      } catch {
        // Non-persisted or invalid session IDs should not block fallback resolution.
      }
    }

    const defaultRoot = resolveAgentWorkspaceDir(resolveDefaultAgentId());
    if (defaultRoot) {
      candidateRoots.push(defaultRoot);
      sessionRootsForSearch.push(defaultRoot);
    }

    const managedSpaces = await input.files.list().catch(() => []);
    for (const managed of managedSpaces) {
      if (managed.root && managed.id !== SPACE_LIBRARY_SPACE_ID) {
        candidateRoots.push(managed.root);
      }
    }

    const stateDir = resolveStateDir();
    candidateRoots.push(
      resolveNotesDir(),
      join(stateDir, 'memory'),
      getMediaBucketDir('outbound'),
      join(stateDir, 'endpoint-artifacts'),
      join(stateDir, 'tmp'),
      resolveSkillsDir(),
    );

    const seenRoots = new Set<string>();
    const canonicalPrimary = primaryRoot ? await realpath(primaryRoot).catch(() => null) : null;
    if (canonicalPrimary) seenRoots.add(canonicalPrimary);

    for (const root of candidateRoots) {
      const canonicalRoot = await realpath(root).catch(() => null);
      if (!canonicalRoot || seenRoots.has(canonicalRoot)) continue;
      seenRoots.add(canonicalRoot);
      const candidate = resolve(canonicalRoot, normalizedRel);
      if (!isWithinRoot(canonicalRoot, candidate)) continue;
      try {
        return await input.files.resolveLocalResource(input.space, candidate);
      } catch (error) {
        if (!(error instanceof FileServiceError) || error.status !== 404) throw error;
      }
    }

    const searchedRoots = new Set<string>();
    for (const root of sessionRootsForSearch) {
      const canonicalRoot = await realpath(root).catch(() => null);
      if (!canonicalRoot || searchedRoots.has(canonicalRoot)) continue;
      searchedRoots.add(canonicalRoot);
      const match = await findExactSubdirectoryMatch(canonicalRoot, normalizedRel);
      if (!match) continue;
      try {
        return await input.files.resolveLocalResource(input.space, match);
      } catch (error) {
        if (!(error instanceof FileServiceError) || error.status !== 404) throw error;
      }
    }
  }

  const fileName = basename(effectivePath.replace(/\\/g, '/'));
  if (fileName && fileName !== '.' && fileName !== '..') {
    const spaceEntry = await findSpaceVersionByFileName(fileName, {
      conversationId: input.conversationId,
      projectId: input.projectId,
    });
    if (spaceEntry) {
      return {
        ...input.files.resolveSpaceVersionResource(spaceEntry),
        spaceVersion: { itemId: spaceEntry.itemId, versionId: spaceEntry.version.id },
      };
    }

    const outboundPath = await findOutboundMediaByOriginalName(fileName);
    if (outboundPath) {
      try {
        return await input.files.resolveLocalResource(input.space, outboundPath);
      } catch (error) {
        if (!(error instanceof FileServiceError) || error.status !== 404) throw error;
      }
    }
  }

  throw new FileServiceError(404, 'File not found');
}
