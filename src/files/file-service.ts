import { createHash } from 'node:crypto';
import { access, lstat, open, opendir, realpath, stat } from 'node:fs/promises';
import { constants, type Dirent } from 'node:fs';
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';

import type { FileCapability, FileResource, FileSpace, FileSpaceBinding } from '@xopcai/gateway-contract';

import { listAgentEntries, resolveAgentWorkspaceDir, resolveDefaultAgentId } from '../agent/agent-scope.js';
import type { Config } from '../config/schema.js';
import { isCloudCellMode } from '../infra/cloud-cell-mode.js';
import { resolveProjectAgentId, type ProjectService } from '../projects/index.js';
import { resolveSpaceVersionForFilePreview, type SpaceFilePreviewEntry } from '../space/repository.js';

const SKIPPED_NAMES = new Set(['.DS_Store', '.git', 'node_modules']);
const MAX_GRANTED_HOST_RESOURCES = 512;
const GRANTED_HOST_RESOURCES = new Map<string, string>();
const BLOCKED_HOST_FILE_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.kube']);
const BLOCKED_HOST_FILE_NAMES = new Set(['xopc.json', 'xopc.db', 'xopc.db-wal', 'xopc.db-shm', '.netrc', '.npmrc']);

function isSensitiveHostFile(absolutePath: string): boolean {
  const normalized = absolutePath.replaceAll('\\', '/');
  const segments = normalized.split('/').filter(Boolean);
  for (const seg of segments) {
    if (BLOCKED_HOST_FILE_SEGMENTS.has(seg.toLowerCase())) return true;
  }
  const leaf = (segments[segments.length - 1] ?? '').toLowerCase();
  return BLOCKED_HOST_FILE_NAMES.has(leaf) || leaf === '.env' || leaf.startsWith('.env.');
}

function rememberGrantedHostResource(resourceId: string, absolutePath: string): void {
  if (GRANTED_HOST_RESOURCES.size >= MAX_GRANTED_HOST_RESOURCES && !GRANTED_HOST_RESOURCES.has(resourceId)) {
    const oldest = GRANTED_HOST_RESOURCES.keys().next().value;
    if (oldest !== undefined) GRANTED_HOST_RESOURCES.delete(oldest);
  }
  GRANTED_HOST_RESOURCES.set(resourceId, absolutePath);
}
const TEXT_SNIFF_BYTES = 8 * 1024;
const TEXT_EXTENSIONS = new Set([
  'astro', 'bash', 'bat', 'c', 'cc', 'cfg', 'clj', 'cljs', 'cljc', 'cmd', 'conf', 'cpp', 'cs', 'css', 'csv', 'cts', 'cxx',
  'dart', 'editorconfig', 'edn', 'env', 'erl', 'ex', 'exs', 'fish', 'fs', 'fsx', 'gitattributes', 'gitignore', 'go', 'gql',
  'graphql', 'groovy', 'h', 'hh', 'hpp', 'hrl', 'htm', 'html', 'hxx', 'ini', 'java', 'js', 'json', 'json5', 'jsonc', 'jsx',
  'kt', 'kts', 'less', 'lock', 'log', 'lua', 'm', 'markdown', 'md', 'mdx', 'mjs', 'mm', 'mts', 'nix', 'npmrc', 'php', 'pl', 'pm', 'properties',
  'proto', 'ps1', 'py', 'pyw', 'r', 'rb', 'rs', 'sass', 'scala', 'scss', 'sh', 'sol', 'sql', 'svelte', 'svg', 'swift',
  'tf', 'tfvars', 'toml', 'ts', 'tsv', 'tsx', 'txt', 'vue', 'xml', 'xsd', 'xsl', 'yaml', 'yml', 'zsh',
]);
const TEXT_FILE_NAMES = new Set([
  '.dockerignore', '.eslintignore', '.prettierignore', '.stylelintignore',
  'brewfile', 'changelog', 'codeowners', 'dockerfile', 'gemfile', 'jenkinsfile',
  'license', 'makefile', 'procfile', 'rakefile', 'readme',
]);
const MIME_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif',
  md: 'text/markdown', markdown: 'text/markdown', mdx: 'text/markdown', txt: 'text/plain', json: 'application/json', html: 'text/html', htm: 'text/html', css: 'text/css',
  js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript', ts: 'text/typescript', tsx: 'text/typescript',
  csv: 'text/csv', tsv: 'text/tab-separated-values', xml: 'application/xml', yaml: 'application/yaml', yml: 'application/yaml',
  pdf: 'application/pdf', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', weba: 'audio/webm',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', ogv: 'video/ogg',
};

export const SPACE_LIBRARY_SPACE_ID = 'space-library';
const SPACE_LIBRARY_SPACE: ResolvedFileSpace = {
  id: SPACE_LIBRARY_SPACE_ID,
  title: 'Library',
  kind: 'artifact_store',
  bindings: [],
  writable: false,
  root: '',
};

export type ResolvedFileSpace = FileSpace & { root: string };

type RecentFileCandidate = {
  space: ResolvedFileSpace;
  absolutePath: string;
  displayPath: string;
  modifiedAt: number;
};

const RECENT_DIRECTORY_CONCURRENCY = 8;
const RECENT_RESOURCE_CONCURRENCY = 16;

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (next < values.length) {
      const index = next++;
      results[index] = await mapper(values[index]!);
    }
  }));
  return results;
}

async function collectRecentCandidates(
  space: ResolvedFileSpace,
  limit: number,
  maxFiles: number,
): Promise<RecentFileCandidate[]> {
  const directories: Array<{ absolutePath: string; displayPath: string }> = [{ absolutePath: space.root, displayPath: space.root }];
  const visited = new Set<string>();
  const candidates: RecentFileCandidate[] = [];
  let filesSeen = 0;

  while (directories.length > 0 && filesSeen < maxFiles) {
    const batch = directories.splice(0, RECENT_DIRECTORY_CONCURRENCY)
      .filter((directory) => {
        if (visited.has(directory.absolutePath)) return false;
        visited.add(directory.absolutePath);
        return true;
      });
    const scanned = await Promise.all(batch.map(async (directory) => {
      const entries: Dirent[] = [];
      const handle = await opendir(directory.absolutePath).catch(() => null);
      if (!handle) return [];
      for await (const entry of handle) {
        if (!SKIPPED_NAMES.has(entry.name)) entries.push(entry);
      }
      return mapWithConcurrency(entries, RECENT_RESOURCE_CONCURRENCY, async (entry) => {
        const absolutePath = resolve(directory.absolutePath, entry.name);
        const displayPath = resolve(directory.displayPath, entry.name);
        if (entry.isDirectory()) return { directory: { absolutePath, displayPath } };
        if (entry.isFile()) {
          const info = await stat(absolutePath).catch(() => null);
          return info?.isFile() ? { file: { space, absolutePath, displayPath, modifiedAt: Math.max(0, Math.round(info.mtimeMs)) } } : {};
        }
        if (!entry.isSymbolicLink()) return {};
        const canonicalTarget = await realpath(absolutePath).catch(() => null);
        if (!canonicalTarget || !isWithin(space.root, canonicalTarget)) return {};
        const info = await stat(canonicalTarget).catch(() => null);
        if (info?.isDirectory()) return { directory: { absolutePath: canonicalTarget, displayPath } };
        return info?.isFile()
          ? { file: { space, absolutePath: canonicalTarget, displayPath, modifiedAt: Math.max(0, Math.round(info.mtimeMs)) } }
          : {};
      });
    }));

    for (const result of scanned.flat()) {
      if (result.directory) directories.push(result.directory);
      if (!result.file || filesSeen >= maxFiles) continue;
      filesSeen += 1;
      candidates.push(result.file);
    }
  }

  return candidates.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, limit);
}

function normalizeRelativePath(input: string): string {
  const normalized = input.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (normalized.includes('\0') || normalized.split('/').some((part) => part === '..')) {
    throw new FileServiceError(400, 'Invalid file path');
  }
  return normalized.split('/').filter((part) => part && part !== '.').join('/');
}

function fileExtension(name: string): string {
  return name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
}

function isTextFileName(name: string): boolean {
  const normalized = name.toLowerCase();
  const extension = fileExtension(normalized);
  return TEXT_EXTENSIONS.has(extension)
    || TEXT_FILE_NAMES.has(normalized)
    || normalized.startsWith('.env.')
    || normalized.startsWith('dockerfile.');
}

function bufferLooksText(buffer: Buffer): boolean {
  if (buffer.length === 0) return true;
  let controlBytes = 0;
  for (const byte of buffer) {
    if (byte === 0) return false;
    if ((byte < 8 || (byte > 13 && byte < 32)) && byte !== 27) controlBytes += 1;
  }
  return controlBytes / buffer.length < 0.01;
}

async function isTextFile(name: string, absolutePath: string): Promise<boolean> {
  if (isTextFileName(name)) return true;
  if (MIME_TYPES[fileExtension(name)]) return false;
  const handle = await open(absolutePath, 'r').catch(() => null);
  if (!handle) return false;
  try {
    const buffer = Buffer.allocUnsafe(TEXT_SNIFF_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return bufferLooksText(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

function mimeType(name: string, directory: boolean, textFile: boolean): string {
  if (directory) return 'inode/directory';
  const extension = fileExtension(name);
  return MIME_TYPES[extension] ?? (textFile ? 'text/plain' : 'application/octet-stream');
}

function capabilities(name: string, directory: boolean, writable: boolean, textFile: boolean): FileCapability[] {
  if (directory) return writable ? ['share', 'upload'] : ['share'];
  const extension = fileExtension(name);
  const result: FileCapability[] = ['download', 'share'];
  if (MIME_TYPES[extension] || textFile) result.unshift('preview');
  if (writable) {
    if (result.includes('preview')) result.push('save_version');
    if (textFile) result.push('edit');
    result.push('delete');
  }
  return result;
}

export function fileSpaceId(root: string): string {
  return createHash('sha256').update(root).digest('base64url').slice(0, 24);
}

export function fileResourceId(spaceId: string, relativePath: string): string {
  return `${spaceId}.${Buffer.from(normalizeRelativePath(relativePath)).toString('base64url')}`;
}

export function parseFileResourceId(id: string): { spaceId: string; relativePath: string } {
  const separator = id.indexOf('.');
  if (separator <= 0) throw new FileServiceError(400, 'Invalid file id');
  try {
    return {
      spaceId: id.slice(0, separator),
      relativePath: normalizeRelativePath(Buffer.from(id.slice(separator + 1), 'base64url').toString('utf8')),
    };
  } catch (error) {
    if (error instanceof FileServiceError) throw error;
    throw new FileServiceError(400, 'Invalid file id');
  }
}

export async function resolveFilePath(root: string, path: string, mustExist = true): Promise<string> {
  const canonicalRoot = await realpath(root).catch(() => { throw new FileServiceError(404, 'File space is unavailable'); });
  const candidate = isAbsolute(path)
    ? resolve(path)
    : resolve(canonicalRoot, normalizeRelativePath(path));
  if (!mustExist) {
    const parent = await realpath(dirname(candidate)).catch(() => { throw new FileServiceError(404, 'Parent directory not found'); });
    if (!isWithin(canonicalRoot, parent)) throw new FileServiceError(400, 'Invalid file path');
    return resolve(parent, basename(candidate));
  }
  const canonicalTarget = await realpath(candidate).catch(() => { throw new FileServiceError(404, 'File not found'); });
  if (!isWithin(canonicalRoot, canonicalTarget)) throw new FileServiceError(400, 'File is outside its space');
  return canonicalTarget;
}

export class FileServiceError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, message: string) {
    super(message);
  }
}

export function parseSpaceLibraryRelativePath(relativePath: string): { itemId: string; versionId: string; fileName?: string } | null {
  const parts = relativePath.replace(/\\/g, '/').replace(/^\/+/, '').split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const [itemId, versionId, ...rest] = parts;
  if (!itemId || !versionId || itemId === '.' || itemId === '..' || versionId === '.' || versionId === '..') return null;
  return { itemId, versionId, fileName: rest.length > 0 ? rest.join('/') : undefined };
}

export function fileResourceFromSpaceVersion(entry: SpaceFilePreviewEntry): FileResource {
  const name = entry.version.fileName || 'file';
  const relativePath = `${entry.itemId}/${entry.version.id}/${name}`;
  const rawMime = entry.version.mimeType?.split(';', 1)[0]?.trim().toLowerCase();
  const textByName = isTextFileName(name);
  const resolvedMime = (rawMime && rawMime !== 'application/octet-stream')
    ? rawMime
    : mimeType(name, false, entry.hasBody || textByName);
  const textFile = entry.hasBody
    || textByName
    || resolvedMime.startsWith('text/')
    || resolvedMime === 'application/json'
    || resolvedMime === 'application/xml'
    || resolvedMime === 'application/yaml';
  return {
    id: fileResourceId(SPACE_LIBRARY_SPACE_ID, relativePath),
    spaceId: SPACE_LIBRARY_SPACE_ID,
    name,
    relativePath,
    parentPath: `${entry.itemId}/${entry.version.id}`,
    kind: 'file',
    mimeType: resolvedMime,
    size: entry.version.sizeBytes,
    modifiedAt: Math.max(0, Math.round(entry.version.createdAt)),
    revision: entry.version.id,
    capabilities: capabilities(name, false, false, textFile),
  };
}

export async function fileResourceFromPath(
  space: ResolvedFileSpace,
  absolutePath: string,
  displayPath = absolutePath,
): Promise<FileResource> {
  const info = await stat(absolutePath);
  const revisionInfo = await stat(absolutePath, { bigint: true });
  const canonicalRoot = await realpath(space.root);
  const relativePath = relative(canonicalRoot, displayPath).split(sep).join('/');
  const name = basename(displayPath);
  const directory = info.isDirectory();
  const textFile = !directory && await isTextFile(name, absolutePath);
  return {
    id: fileResourceId(space.id, relativePath),
    spaceId: space.id,
    name,
    relativePath,
    parentPath: dirname(relativePath).split(sep).join('/').replace(/^\.$/, ''),
    kind: directory ? 'directory' : 'file',
    mimeType: mimeType(name, directory, textFile),
    size: info.size,
    modifiedAt: Math.max(0, Math.round(info.mtimeMs)),
    revision: `${revisionInfo.mtimeNs}:${revisionInfo.ctimeNs}:${revisionInfo.ino}:${revisionInfo.size}`,
    capabilities: capabilities(name, directory, space.writable, textFile),
  };
}

export class FileSpaceService {
  private readonly dynamicSpaces = new Map<string, ResolvedFileSpace>();
  private cache: { at: number; spaces: ResolvedFileSpace[] } | null = null;

  constructor(
    private readonly getConfig: () => Config,
    private readonly projects: ProjectService,
    private readonly resolveSessionWorkspace: (conversationId: string) => string | Promise<string>,
    private readonly listSessionWorkspaces: () => Array<{ conversationId: string; root: string }> | Promise<Array<{ conversationId: string; root: string }>> = () => [],
  ) {}

  private async createSpace(
    root: string,
    title: string,
    bindings: FileSpaceBinding[],
  ): Promise<ResolvedFileSpace | null> {
    const canonicalRoot = await realpath(root).catch(() => null);
    if (!canonicalRoot) return null;
    const rootStat = await stat(canonicalRoot).catch(() => null);
    if (!rootStat?.isDirectory()) return null;
    const writable = await access(canonicalRoot, constants.W_OK).then(() => true).catch(() => false);
    return {
      id: fileSpaceId(canonicalRoot), title, kind: 'workspace', bindings, writable, root: canonicalRoot,
      lastActivityAt: Math.max(0, Math.round(rootStat.mtimeMs)),
    };
  }

  async list(): Promise<ResolvedFileSpace[]> {
    if (this.cache && Date.now() - this.cache.at < 5_000) return this.cache.spaces;
    const config = this.getConfig();
    const spaces: ResolvedFileSpace[] = [];
    for (const agent of listAgentEntries()) {
      const space = await this.createSpace(resolveAgentWorkspaceDir(agent.id), agent.id, [{ kind: 'agent', id: agent.id }]);
      if (space) spaces.push(space);
    }
    let offset = 0;
    while (true) {
      const page = this.projects.list({ limit: 500, offset });
      for (const project of page.items) {
        const agentId = resolveProjectAgentId({ config, projects: this.projects, projectId: project.id });
        const root = project.workspaceRoot ?? resolveAgentWorkspaceDir(agentId);
        const space = await this.createSpace(root, project.name, [{ kind: 'project', id: project.id }]);
        if (space) spaces.push(space);
      }
      if (!page.hasMore || page.items.length === 0) break;
      offset += page.items.length;
    }
    const merged = new Map<string, ResolvedFileSpace>();
    for (const { conversationId, root } of await this.listSessionWorkspaces()) {
      const space = await this.createSpace(root, conversationId, [{ kind: 'session', id: conversationId }]);
      if (space) spaces.push(space);
    }
    for (const space of [...spaces, ...this.dynamicSpaces.values()]) {
      const existing = merged.get(space.id);
      if (existing) existing.bindings = [...existing.bindings, ...space.bindings.filter((binding) => !existing.bindings.some((item) => item.kind === binding.kind && item.id === binding.id))];
      else merged.set(space.id, { ...space, bindings: [...space.bindings] });
    }
    const result = [...merged.values()].sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
    this.cache = { at: Date.now(), spaces: result };
    return result;
  }

  async forContext(kind: 'agent' | 'project' | 'session', id: string): Promise<ResolvedFileSpace> {
    let root: string | undefined;
    let title = id;
    if (kind === 'agent') root = resolveAgentWorkspaceDir(id);
    if (kind === 'project') {
      const project = this.projects.get(id);
      if (project) {
        const config = this.getConfig();
        const agentId = resolveProjectAgentId({ config, projects: this.projects, projectId: id });
        root = project.workspaceRoot ?? resolveAgentWorkspaceDir(agentId);
      }
      title = project?.name ?? id;
    }
    if (kind === 'session') root = await this.resolveSessionWorkspace(id);
    if (!root) throw new FileServiceError(404, 'File space not found');
    const space = await this.createSpace(root, title, [{ kind, id }]);
    if (!space) throw new FileServiceError(404, 'File space is unavailable');
    this.dynamicSpaces.set(space.id, space);
    this.cache = null;
    return space;
  }

  defaultSpace(): Promise<ResolvedFileSpace> {
    return this.forContext('agent', resolveDefaultAgentId());
  }

  /** Host spaces support explicit local file links without adding whole disks to discovery. */
  private async hostSpace(path: string): Promise<ResolvedFileSpace> {
    const root = parse(resolve(path)).root;
    return {
      id: `host-${Buffer.from(root).toString('base64url')}`,
      title: 'Local files', kind: 'workspace', bindings: [], writable: false, root,
    };
  }

  async resolveLocalResource(space: ResolvedFileSpace | null, candidate: string): Promise<{ resource: FileResource; absolutePath?: string }> {
    const absolutePath = await realpath(candidate).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new FileServiceError(404, 'File not found');
      if (error.code === 'EACCES' || error.code === 'EPERM') throw new FileServiceError(403, 'File access denied');
      throw error;
    });
    const info = await stat(absolutePath);
    if (!info.isFile() && !info.isDirectory()) throw new FileServiceError(400, 'Not a file or directory');
    await access(absolutePath, constants.R_OK).catch(() => { throw new FileServiceError(403, 'File access denied'); });
    const spaceRoot = space?.root ? await realpath(space.root).catch(() => null) : null;
    if (space && spaceRoot && isWithin(spaceRoot, absolutePath)) {
      return { resource: await fileResourceFromPath(space, absolutePath) };
    }
    if (isCloudCellMode()) {
      throw new FileServiceError(403, 'Host files outside workspace are not accessible in XOPC Cloud');
    }
    if (isSensitiveHostFile(absolutePath)) {
      throw new FileServiceError(403, 'Sensitive host files cannot be previewed');
    }
    const host = await this.hostSpace(absolutePath);
    const resource = await fileResourceFromPath(host, absolutePath);
    rememberGrantedHostResource(resource.id, absolutePath);
    return { resource, absolutePath };
  }

  resolveSpaceVersionResource(entry: SpaceFilePreviewEntry): { resource: FileResource } {
    return { resource: fileResourceFromSpaceVersion(entry) };
  }

  async get(id: string): Promise<ResolvedFileSpace> {
    if (id === SPACE_LIBRARY_SPACE_ID) {
      return SPACE_LIBRARY_SPACE;
    }
    if (id.startsWith('host-')) {
      throw new FileServiceError(403, 'Direct host filesystem spaces are not traversable');
    }
    const hadCache = this.cache !== null;
    let space = (await this.list()).find((item) => item.id === id);
    if (!space && hadCache) {
      this.cache = null;
      space = (await this.list()).find((item) => item.id === id);
    }
    if (!space) throw new FileServiceError(404, 'File space not found');
    return space;
  }

  async resource(id: string): Promise<{
    space: ResolvedFileSpace;
    resource: FileResource;
    absolutePath: string;
    spaceVersion?: { itemId: string; versionId: string };
  }> {
    const locator = parseFileResourceId(id);
    if (locator.spaceId.startsWith('host-')) {
      if (isCloudCellMode()) {
        throw new FileServiceError(403, 'Host files outside workspace are not accessible in XOPC Cloud');
      }
      const grantedPath = GRANTED_HOST_RESOURCES.get(id);
      if (!grantedPath) {
        throw new FileServiceError(403, 'Host file resource has not been granted');
      }
      const host = await this.hostSpace(grantedPath);
      const absolutePath = await realpath(grantedPath).catch(() => {
        throw new FileServiceError(404, 'File not found');
      });
      if (absolutePath !== grantedPath) {
        throw new FileServiceError(403, 'Host file target changed');
      }
      const info = await stat(absolutePath);
      if (!info.isFile()) throw new FileServiceError(400, 'Host resource is not a file');
      return { space: host, resource: await fileResourceFromPath(host, absolutePath), absolutePath };
    }
    const space = await this.get(locator.spaceId);
    if (space.id === SPACE_LIBRARY_SPACE_ID) {
      const parsed = parseSpaceLibraryRelativePath(locator.relativePath);
      if (!parsed) throw new FileServiceError(400, 'Invalid library file id');
      const entry = await resolveSpaceVersionForFilePreview(parsed.itemId, parsed.versionId);
      if (!entry) throw new FileServiceError(404, 'File not found');
      return {
        space,
        resource: fileResourceFromSpaceVersion(entry),
        absolutePath: entry.mediaPath ?? '',
        spaceVersion: { itemId: entry.itemId, versionId: entry.version.id },
      };
    }
    const absolutePath = await resolveFilePath(space.root, locator.relativePath);
    const info = await stat(absolutePath);
    if (!info.isFile() && !info.isDirectory()) throw new FileServiceError(400, 'Not a file or directory');
    return { space, resource: await fileResourceFromPath(space, absolutePath, resolve(space.root, locator.relativePath)), absolutePath };
  }

  async rootResource(spaceId: string): Promise<FileResource> {
    const space = await this.get(spaceId);
    const absolutePath = await resolveFilePath(space.root, '');
    return fileResourceFromPath(space, absolutePath);
  }

  async children(spaceId: string, path = ''): Promise<FileResource[]> {
    const space = await this.get(spaceId);
    const directory = await resolveFilePath(space.root, path);
    if (!(await stat(directory)).isDirectory()) throw new FileServiceError(400, 'Path is not a directory');
    const entries: FileResource[] = [];
    const dir = await opendir(directory);
    for await (const entry of dir) {
      if (SKIPPED_NAMES.has(entry.name)) continue;
      const target = resolve(directory, entry.name);
      const linkInfo = await lstat(target).catch(() => null);
      if (!linkInfo) continue;
      const canonicalTarget = await resolveFilePath(space.root, target).catch(() => null);
      if (!canonicalTarget) continue;
      const info = await stat(canonicalTarget).catch(() => null);
      if (!info || (!info.isFile() && !info.isDirectory())) continue;
      entries.push(await fileResourceFromPath(space, canonicalTarget, resolve(space.root, path, entry.name)));
    }
    return entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1);
  }

  async recent(limit: number, maxFilesPerSpace = 5_000): Promise<FileResource[]> {
    const spaces = await this.list();
    const candidates = (await Promise.all(spaces.map((space) =>
      collectRecentCandidates(space, limit, maxFilesPerSpace),
    )))
      .flat()
      .sort((a, b) => b.modifiedAt - a.modifiedAt)
      .slice(0, limit);
    const resources = await mapWithConcurrency(candidates, RECENT_RESOURCE_CONCURRENCY, async (candidate) =>
      fileResourceFromPath(candidate.space, candidate.absolutePath, candidate.displayPath).catch(() => null),
    );
    return resources.filter((resource): resource is FileResource => resource !== null);
  }
}
