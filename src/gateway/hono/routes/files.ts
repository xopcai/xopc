import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { FileVersionRequestSchema, type FileResource, type FileSpace } from '@xopcai/gateway-contract';
import type { Context, Hono } from 'hono';
import { z } from 'zod';

import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { FileServiceError, type FileSpaceService, fileResourceFromPath, fileResourceId, parseFileResourceId, resolveFilePath } from '../../../files/file-service.js';
import { listFileVersions, loadFileVersion, resolveFileVersion, saveFileVersion } from '../../../files/file-versions.js';
import { fileRangeResponse, isAudioVideoMime } from '../../../infra/http/file-response.js';
import { readSpaceContent } from '../../../space/repository.js';
import { resolvePreviewFileWithFallbacks } from '../../files/file-resolve-fallback.js';
import { MAX_FILE_SPACE_UPLOAD_BYTES } from '../../chat-limits.js';
import { getGatewayFileSpaceService } from '../../files/file-space-service.js';
import { fuzzySubsequenceScore, fuzzySearchWorkspaceFiles, invalidateWorkspaceFileCache } from '../../workspace-file-search.js';
import { isCloudCellMode } from '../../security/cloud-edge-assertion.js';
import { cloudCellUnavailableResponse } from '../../security/cloud-cell-guard.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { FileUploadBuffer, parseUploadChunk } from './file-upload.js';
import { registerFileReferenceRoutes } from './file-references.js';

const mutationLocks = new Map<string, Promise<void>>();

async function withMutationLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = mutationLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  mutationLocks.set(key, tail);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (mutationLocks.get(key) === tail) mutationLocks.delete(key);
  }
}

function publicSpace(space: Awaited<ReturnType<FileSpaceService['get']>>): FileSpace {
  const { root: _root, ...value } = space;
  return value;
}

function errorResponse(c: Context, error: unknown) {
  if (error instanceof FileServiceError) {
    return c.json({ error: { message: error.message } }, error.status);
  }
  throw error;
}

function contentDisposition(disposition: 'inline' | 'attachment', fileName: string): string {
  const sanitized = fileName.replace(/[\u0000-\u001f\u007f]/g, '_');
  const asciiFallback = sanitized.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(sanitized).replace(/['()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function registerFilesRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const files = getGatewayFileSpaceService(deps.service);
  const uploads = new FileUploadBuffer();
  registerFileReferenceRoutes(authenticated, deps);

  authenticated.get('/api/files/spaces', async (c) => {
    try {
      return c.json({ spaces: (await files.list()).map(publicSpace) });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.get('/api/files/default-space', async (c) => {
    try {
      return c.json({ space: publicSpace(await files.defaultSpace()) });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.get('/api/files/contexts/:kind/:id', async (c) => {
    try {
      const kind = c.req.param('kind');
      if (kind !== 'agent' && kind !== 'project' && kind !== 'session') throw new FileServiceError(400, 'Invalid context kind');
      const preparation = kind === 'session' ? getSessionPreparation(c.req.param('id')) : undefined;
      if (preparation && preparation.state !== 'ready') throw new FileServiceError(409, 'Session environment is not ready');
      return c.json({ space: publicSpace(await files.forContext(kind, c.req.param('id'))) });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.get('/api/files/spaces/:id/children', async (c) => {
    try {
      return c.json({ items: await files.children(c.req.param('id'), c.req.query('path') ?? '') });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.get('/api/files/spaces/:id/root', async (c) => {
    try {
      return c.json({ resource: await files.rootResource(c.req.param('id')) });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.get('/api/files/recent', async (c) => {
    try {
      const limit = Math.min(100, Math.max(1, Number(c.req.query('limit')) || 50));
      return c.json({ items: await files.recent(limit) });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.get('/api/files/search', async (c) => {
    try {
      const query = (c.req.query('q') ?? '').trim().toLocaleLowerCase();
      const limit = Math.min(100, Math.max(1, Number(c.req.query('limit')) || 50));
      const liteParam = c.req.query('lite');
      const lite = liteParam === '1' || liteParam === 'true';
      const filesOnly = c.req.query('filesOnly') === '1' || c.req.query('filesOnly') === 'true';
      const requestedSpaceId = c.req.query('spaceId');
      const spaces = requestedSpaceId ? [await files.get(requestedSpaceId)] : await files.list();

      if (lite) {
        const matches = await Promise.all(spaces.map(async (space) => {
          const candidates = await fuzzySearchWorkspaceFiles(space.root, query, limit, { filesOnly });
          return candidates.map((candidate) => {
            const relativePath = candidate.path;
            const slashIdx = relativePath.lastIndexOf('/');
            return {
              id: fileResourceId(space.id, relativePath),
              spaceId: space.id,
              name: candidate.name,
              relativePath,
              parentPath: slashIdx > 0 ? relativePath.slice(0, slashIdx) : '',
              kind: candidate.isDirectory ? ('directory' as const) : ('file' as const),
              mimeType: candidate.isDirectory ? 'inode/directory' : 'application/octet-stream',
              size: 0,
              modifiedAt: 0,
              revision: '',
              capabilities: [] as FileResource['capabilities'],
            };
          });
        }));
        const items = matches.flat()
          .map((file) => ({
            file,
            score: Math.max(
              fuzzySubsequenceScore(query, file.relativePath) ?? -Infinity,
              fuzzySubsequenceScore(query, file.name) ?? -Infinity,
            ),
          }))
          .sort((a, b) => b.score - a.score || a.file.relativePath.localeCompare(b.file.relativePath))
          .slice(0, limit)
          .map((row) => row.file);
        return c.json({ items });
      }

      const matches = await Promise.all(spaces.map(async (space) => {
        const candidates = await fuzzySearchWorkspaceFiles(space.root, query, limit, { filesOnly });
        return Promise.all(candidates.map(async (candidate) => {
          try {
            const absolutePath = await resolveFilePath(space.root, candidate.path);
            return await fileResourceFromPath(space, absolutePath);
          } catch (error) {
            if (error instanceof FileServiceError) return null;
            throw error;
          }
        }));
      }));
      const items = matches.flat()
        .filter((file): file is FileResource => file !== null)
        .map((file) => ({ file, score: Math.max(
          fuzzySubsequenceScore(query, file.relativePath) ?? -Infinity,
          fuzzySubsequenceScore(query, file.name) ?? -Infinity,
        ) }))
        .sort((a, b) => b.score - a.score || a.file.relativePath.localeCompare(b.file.relativePath))
        .slice(0, limit)
        .map((row) => row.file);
      return c.json({ items });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.post('/api/files/resolve', async (c) => {
    try {
      const body = await c.req.json<{ spaceId?: string; path?: string; taskRunId?: string; conversationId?: string; projectId?: string }>();
      if (!body.path?.trim()) throw new FileServiceError(400, 'path is required');
      const space = body.spaceId
        ? await files.get(body.spaceId)
        : await files.defaultSpace().catch(() => null);
      // Forwarded task replies keep relative links from the worker's workspace.
      const taskConversationId = body.taskRunId ? new TaskRunRepository().get(body.taskRunId)?.conversationId : undefined;
      if (body.taskRunId && !taskConversationId) throw new FileServiceError(404, 'Task file context not found');
      const sourceConversationId = taskConversationId ?? (body.conversationId?.trim() || undefined);
      const sourceSpace = taskConversationId ? await files.forContext('session', taskConversationId) : space;
      const resolved = await resolvePreviewFileWithFallbacks({
        rawPath: body.path,
        space,
        sourceSpace,
        conversationId: sourceConversationId ?? space?.bindings.find((binding) => binding.kind === 'session')?.id,
        projectId: body.projectId?.trim() || space?.bindings.find((binding) => binding.kind === 'project')?.id,
        config: deps.service.currentConfig,
        files,
      });
      return c.json({
        resource: resolved.resource,
        ...(resolved.absolutePath ? { absolutePath: resolved.absolutePath } : {}),
      });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.get('/api/files/:id', async (c) => {
    try {
      return c.json({ resource: (await files.resource(c.req.param('id'))).resource });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.get('/api/files/:id/host-path', async (c) => {
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'Host file paths');
    }
    try {
      const { absolutePath } = await files.resource(c.req.param('id'));
      if (!absolutePath) throw new FileServiceError(404, 'File is not stored on the local filesystem');
      return c.json({ absolutePath });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.get('/api/files/:id/content', async (c) => {
    try {
      const { resource, absolutePath, spaceVersion } = await files.resource(c.req.param('id'));
      if (resource.kind !== 'file') throw new FileServiceError(400, 'Resource is not a file');
      const playback = Boolean(c.req.query('playbackTicket'));
      if (playback && !isAudioVideoMime(resource.mimeType)) throw new FileServiceError(404, 'Media unavailable');
      if (c.req.header('if-none-match') === resource.revision) return c.body(null, 304);
      if (spaceVersion) {
        const content = await readSpaceContent(spaceVersion.itemId, spaceVersion.versionId, c.req.header('Range'), {
          mediaOnly: playback,
          headOnly: c.req.method === 'HEAD',
        });
        if (!content) throw new FileServiceError(404, 'File not found');
        const headers = new Headers({
          'Content-Type': resource.mimeType,
          'Content-Disposition': contentDisposition('inline', resource.name),
          ETag: resource.revision,
          'Accept-Ranges': 'bytes',
          ...(playback ? { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } : {}),
        });
        if (content.range === 'invalid') {
          headers.set('Content-Range', `bytes */${content.size}`);
          return new Response(null, { status: 416, headers });
        }
        if (content.range) {
          headers.set('Content-Range', `bytes ${content.range.start}-${content.range.end}/${content.size}`);
          headers.set('Content-Length', String(content.range.end - content.range.start + 1));
          return new Response(content.body, { status: 206, headers });
        }
        headers.set('Content-Length', String(content.size));
        return new Response(content.body, { headers });
      }
      if (isAudioVideoMime(resource.mimeType)) {
        return fileRangeResponse(absolutePath, resource.size, c.req.header('Range'), {
          'Content-Type': resource.mimeType,
          'Content-Disposition': contentDisposition('inline', resource.name),
          ...(playback ? { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } : {}),
          ETag: resource.revision,
        }, c.req.method === 'HEAD');
      }
      c.header('Content-Type', resource.mimeType);
      c.header('ETag', resource.revision);
      c.header('Content-Disposition', contentDisposition('inline', resource.name));
      return c.body(await readFile(absolutePath));
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.put('/api/files/:id/content', async (c) => {
    try {
      const body = await c.req.json<{ content?: string; revision?: string }>();
      if (typeof body.content !== 'string' || !body.revision) throw new FileServiceError(400, 'content and revision are required');
      const { content, revision } = body;
      const id = c.req.param('id');
      const initial = await files.resource(id);
      const resource = await withMutationLock(initial.absolutePath, async () => {
        const current = await files.resource(id);
        if (current.absolutePath !== initial.absolutePath) throw new FileServiceError(409, 'File has changed');
        if (!current.resource.capabilities.includes('edit')) throw new FileServiceError(403, 'File is not editable');
        if (revision !== current.resource.revision) throw new FileServiceError(409, 'File has changed');
        await writeFile(current.absolutePath, content, 'utf8');
        invalidateWorkspaceFileCache(current.space.root);
        deps.service.markCloudStateDirty?.('workspace_file_edit', { priority: 'workspace' });
        return (await files.resource(id)).resource;
      });
      return c.json({ resource });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.get('/api/files/:id/versions', async (c) => {
    try {
      const { absolutePath } = await files.resource(c.req.param('id'));
      if (!absolutePath) return c.json({ versions: [] });
      return c.json({ versions: await listFileVersions(absolutePath) });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.post('/api/files/:id/versions', async (c) => {
    try {
      const payload = FileVersionRequestSchema.safeParse(await c.req.json().catch(() => null));
      if (!payload.success) throw new FileServiceError(400, 'Version id and revision are required');
      const id = c.req.param('id');
      const { absolutePath, space } = await files.resource(id);
      if (!space.writable) throw new FileServiceError(403, 'File space is read-only');
      const version = await withMutationLock(absolutePath, () =>
        saveFileVersion(files, id, absolutePath, payload.data.revision, payload.data.id));
      return c.json({ version }, 201);
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.get('/api/files/:id/versions/:versionId/content', async (c) => {
    try {
      const id = z.uuid().safeParse(c.req.param('versionId'));
      if (!id.success) throw new FileServiceError(400, 'Invalid version id');
      const { absolutePath, resource } = await files.resource(c.req.param('id'));
      if (c.req.query('playbackTicket')) {
        if (!isAudioVideoMime(resource.mimeType)) throw new FileServiceError(404, 'Media unavailable');
        const { version, contentPath } = await resolveFileVersion(absolutePath, id.data);
        const file = await stat(contentPath);
        return fileRangeResponse(contentPath, file.size, c.req.header('Range'), {
          'Content-Type': resource.mimeType,
          'Content-Disposition': contentDisposition('inline', version.name),
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        }, c.req.method === 'HEAD');
      }
      const { version, content } = await loadFileVersion(absolutePath, id.data);
      c.header('Content-Type', resource.mimeType);
      c.header('Content-Disposition', contentDisposition('attachment', version.name));
      return c.body(content);
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.delete('/api/files/:id', async (c) => {
    try {
      const id = c.req.param('id');
      const initial = await files.resource(id);
      if (!initial.space.writable) throw new FileServiceError(403, 'File space is read-only');
      if (initial.resource.kind !== 'file') throw new FileServiceError(400, 'Resource is not a file');
      await withMutationLock(initial.absolutePath, async () => {
        const current = await files.resource(id);
        if (current.absolutePath !== initial.absolutePath) throw new FileServiceError(409, 'File has changed');
        if (current.resource.kind !== 'file') throw new FileServiceError(400, 'Resource is not a file');
        const { relativePath } = parseFileResourceId(id);
        const displayPath = await resolveFilePath(current.space.root, relativePath, false);
        await unlink(displayPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') throw new FileServiceError(404, 'File not found');
          throw error;
        });
        invalidateWorkspaceFileCache(current.space.root);
        deps.service.markCloudStateDirty?.('workspace_file_delete', { priority: 'workspace' });
      });
      return c.json({ ok: true });
    } catch (error) { return errorResponse(c, error); }
  });

  authenticated.post('/api/files/spaces/:id/upload', async (c) => {
    try {
      const space = await files.get(c.req.param('id'));
      if (!space.writable) throw new FileServiceError(403, 'File space is read-only');
      if (c.req.header('content-type')?.split(';')[0] === 'application/json') {
        const chunk = parseUploadChunk(await c.req.json().catch(() => null));
        const principal = getGatewayPrincipal(c);
        const parent = await resolveFilePath(space.root, chunk.directory);
        const target = await resolveFilePath(space.root, join(chunk.directory, chunk.name), false);
        if (parent === target) throw new FileServiceError(400, 'Invalid file name');
        const owner = JSON.stringify([principal.principalId, principal.deviceId]);
        const result = await withMutationLock(target, () => uploads.accept(owner, space, target, chunk));
        if (!result) return c.json({ error: 'Upload capacity reached' }, 429);
        if (result.resource) {
          deps.service.markCloudStateDirty?.('workspace_file_upload', { priority: 'workspace' });
        }
        return c.json(result, result.resource ? 201 : 200);
      }
      const form = await c.req.formData();
      const upload = form.get('file');
      const directory = String(form.get('directory') ?? '');
      if (!(upload instanceof File)) throw new FileServiceError(400, 'file is required');
      if (upload.size > MAX_FILE_SPACE_UPLOAD_BYTES) {
        return c.json({ error: 'Uploaded file exceeds 32 MB limit' }, 413);
      }
      const name = basename(upload.name).trim();
      if (!name || name !== upload.name) throw new FileServiceError(400, 'Invalid file name');
      const parent = await resolveFilePath(space.root, directory);
      const target = await resolveFilePath(space.root, join(directory, name), false);
      if (target === parent) throw new FileServiceError(400, 'Invalid file name');
      await writeFile(target, new Uint8Array(await upload.arrayBuffer()), { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'EEXIST') throw new FileServiceError(409, 'File already exists');
        throw error;
      });
      invalidateWorkspaceFileCache(space.root);
      deps.service.markCloudStateDirty?.('workspace_file_upload', { priority: 'workspace' });
      return c.json({ resource: await fileResourceFromPath(space, target) }, 201);
    } catch (error) { return errorResponse(c, error); }
  });
}
import { getSessionPreparation } from '../../../storage/sqlite/session-creation-repository.js';
