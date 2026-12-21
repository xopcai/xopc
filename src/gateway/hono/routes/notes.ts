import { createHash, randomUUID } from 'node:crypto';
import { access, mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  NoteDeleteOutputSchema,
  NoteGetOutputSchema,
  NoteRecordingCreateBodySchema,
  NoteRecordingFinishJsonBodySchema,
  NoteRecordingSegmentSchema,
  NoteRecordingStreamTicketBodySchema,
  ProductReadContracts,
  noteAppendBodySchema,
  noteCatalysisFeedbackBodySchema,
  noteChatBodySchema,
  noteCreateJsonBodySchema,
  noteHistoryRestoreBodySchema,
  noteMoveBodySchema,
  noteQuickCaptureBodySchema,
  noteShareCreateBodySchema,
  noteShareRefreshBodySchema,
  noteSyncBodySchema,
  noteTaskCreateBodySchema,
  noteUpdateBodySchema,
  type NotePatchFields,
  type ProductReadId,
} from '@xopcai/gateway-contract';
import type { Context, Hono } from 'hono';
import { z } from 'zod';

import { capabilityHttpContext, capabilityHttpError } from '../../../capabilities/adapters/http.js';
import { CapabilityError } from '../../../capabilities/runtime/dispatcher.js';
import { MAX_NOTE_MEDIA_FILE_BYTES, MAX_NOTE_RECORDING_AUDIO_BYTES } from '../../chat-limits.js';
import { createProductDispatcher } from '../../../capabilities/runtime/product.js';
import { resolveGatewayEffectiveHost } from '../../../config/gateway-bind.js';
import { NoteRecordingError } from '../../../notes/recordings/index.js';
import { fileRangeResponse, isAudioVideoMime } from '../../../media-shared/http/file-response.js';
import type { CaptureChannel, CaptureSource, Note, NoteKind } from '../../../notes/types.js';
import { agentExists, getDefaultAgentId } from '../../../routing/resolve-route.js';
import { resolveConversationId } from '../../../routing/session-key.js';
import { NoteShareService, NoteShareVersionConflictError } from '../../../share/note-share-service.js';
import { getShareStore } from '../../../share/share-store.js';
import type { ShareConfig } from '../../../share/share-types.js';
import { resolveShareUrl } from '../../../share/share-url.js';
import { listNoteBacklinks, listNoteTagSummaries } from '../../../storage/sqlite/index.js';
import { resolveReverseProxyPublicUrl } from '../../public-url.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { resolveP2pIngressPeerId } from '../../security/tunnel-ingress.js';
import { defineGatewayRoute } from './define-route.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const BUNDLE_ID = 'notes';
const MAX_NOTE_RECORDING_AUDIO_MB = Math.round(MAX_NOTE_RECORDING_AUDIO_BYTES / (1024 * 1024));
const NOTE_RECORDING_AUDIO_TOO_LARGE_ERROR = `Uploaded audio exceeds ${MAX_NOTE_RECORDING_AUDIO_MB} MB limit`;

async function spoolBoundedRecordingAudio(
  blob: Blob,
  maxBytes: number,
): Promise<
  | { ok: false; reason: 'too_large' }
  | { ok: true; empty: true }
  | { ok: true; empty: false; dir: string; filePath: string }
> {
  if (blob.size > maxBytes) {
    return { ok: false, reason: 'too_large' };
  }
  if (blob.size === 0) {
    return { ok: true, empty: true };
  }
  const dir = await mkdtemp(join(tmpdir(), 'xopc-rec-upload-'));
  const filePath = join(dir, 'audio.bin');
  try {
    if (typeof blob.stream === 'function') {
      const reader = blob.stream().getReader();
      const fh = await open(filePath, 'w');
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            await fh.close();
            await rm(dir, { recursive: true, force: true }).catch(() => undefined);
            return { ok: false, reason: 'too_large' };
          }
          await fh.write(value);
        }
      } catch (err) {
        await reader.cancel().catch(() => undefined);
        throw err;
      } finally {
        await fh.close().catch(() => undefined);
      }
      if (total === 0) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        return { ok: true, empty: true };
      }
      return { ok: true, empty: false, dir, filePath };
    }

    const buffer = Buffer.from(await blob.arrayBuffer());
    if (buffer.byteLength > maxBytes) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      return { ok: false, reason: 'too_large' };
    }
    if (buffer.byteLength === 0) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      return { ok: true, empty: true };
    }
    await writeFile(filePath, buffer);
    return { ok: true, empty: false, dir, filePath };
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

const VALID_KINDS = new Set<NoteKind>(['thought', 'todo', 'voice', 'media', 'bookmark', 'mixed', 'task']);
const VALID_CHANNELS = new Set<CaptureChannel>(['app', 'web', 'electron', 'tui', 'telegram', 'wechat', 'feishu']);

const NoteDeleteBodySchema = z
  .unknown()
  .refine(
    (raw): raw is Record<string, unknown> =>
      raw !== null && typeof raw === 'object' && !Array.isArray(raw),
    'Expected an object',
  );

const NoteAiEditBodySchema = z
  .unknown()
  .refine(
    (raw): raw is Record<string, unknown> =>
      raw !== null && typeof raw === 'object' && !Array.isArray(raw),
    'Invalid JSON body',
  );

function noteNotFound() {
  return { error: 'Note not found', code: 'note_not_found' };
}

function readIdempotencyKey(value: string | undefined): string | undefined {
  const key = value?.trim();
  return key || undefined;
}

function parseCaptureSourceFromUnknown(body: Record<string, unknown>): CaptureSource {
  const channel = typeof body.channel === 'string' && VALID_CHANNELS.has(body.channel as CaptureChannel)
    ? (body.channel as CaptureChannel)
    : 'web';
  const platform = body.platform === 'ios' || body.platform === 'android' || body.platform === 'harmonyos'
    ? body.platform
    : undefined;
  return { channel, platform };
}

function buildNotePatch(fields: NotePatchFields): Partial<Note> {
  const patch: Partial<Note> = {};
  if (fields.title !== undefined) patch.title = fields.title;
  if (fields.markdown !== undefined) patch.markdown = fields.markdown;
  if (fields.kind !== undefined) patch.kind = fields.kind;
  if (fields.status !== undefined) patch.status = fields.status;
  if (fields.tags !== undefined) patch.tags = fields.tags;
  if (fields.pinned !== undefined) patch.pinned = fields.pinned;
  if (fields.localVersion !== undefined) patch.localVersion = fields.localVersion;
  if (fields.ai !== undefined) patch.ai = fields.ai as unknown as Note['ai'];
  if (fields.aiDeep !== undefined) patch.aiDeep = fields.aiDeep as unknown as Note['aiDeep'];
  return patch;
}

function noteThreadName(note: Note): string {
  const title = note.title?.trim() || note.markdown.trim().slice(0, 28) || '未命名笔记';
  return `讨论：${title}`;
}

export function registerNotesRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;
  const capabilities = createProductDispatcher(() => service.notesServiceInstance, { getProjects: () => service.projects });
  const invokeRead = async (c: Context, operation: ProductReadId, input: unknown) =>
    ProductReadContracts[operation].output.parse(await capabilities.call(operation, input, capabilityHttpContext(c)));
  const invokeNote = async (c: Context, operation: string, input: unknown, key?: string) => {
    const context = capabilityHttpContext(c);
    return NoteGetOutputSchema.parse(await capabilities.call(operation, input, context,
      { ...capabilities.describe(operation, context), idempotencyKey: key ?? randomUUID() }));
  };
  const shareConfig = (): Partial<ShareConfig> => {
    const gateway = service.currentConfig?.gateway as Record<string, unknown> | undefined;
    const raw = gateway?.share;
    return raw && typeof raw === 'object' ? raw as Partial<ShareConfig> : {};
  };
  const shareStore = () => {
    const store = getShareStore(shareConfig());
    store.updateConfig(shareConfig());
    return store;
  };
  const noteShares = () => new NoteShareService(shareStore(), service.notesServiceInstance);
  const shareUrlContext = () => ({
    gatewayHost: resolveGatewayEffectiveHost(service.currentConfig),
    gatewayPort: service.currentConfig?.gateway?.port ?? 18790,
    reverseProxyPublicUrl: resolveReverseProxyPublicUrl(service.currentConfig),
  });

  // POST /api/notes/quick-capture — minimal text capture
  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/quick-capture',
    bundleId: BUNDLE_ID,
    bodySchema: noteQuickCaptureBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-string',
    handler: async ({ c, body }) => {
      const idempotencyKey = readIdempotencyKey(c.req.header('idempotency-key'));
      if (idempotencyKey && idempotencyKey.length > 200) {
        return c.json({ error: 'Idempotency-Key is too long' }, 400);
      }
      const source: CaptureSource = { channel: body.channel, platform: body.platform };
      try {
        return c.json(await invokeNote(c, 'xopc.notes.capture', { text: body.text, capturedVia: source }, idempotencyKey), 201);
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  // GET /api/notes — list with filters
  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        const input: Record<string, unknown> = { ...c.req.query() };
        for (const key of ['limit', 'offset']) if (input[key] !== undefined) input[key] = Number(input[key]);
        for (const key of ['pinned', 'unassigned', 'agentEdited']) {
          if (input[key] === 'true') input[key] = true;
          if (input[key] === 'false') input[key] = false;
        }
        return c.json(await capabilities.call('xopc.notes.list', input, capabilityHttpContext(c)));
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/project-summaries',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        return c.json(await invokeRead(c, 'xopc.notes.project_summaries', {}));
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/tag-summaries',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => c.json({ items: listNoteTagSummaries() }),
  });

  // POST /api/notes — full create (JSON or multipart)
  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        const contentType = c.req.header('content-type') || '';
        const idempotencyKey = readIdempotencyKey(c.req.header('idempotency-key'));
        if (idempotencyKey && idempotencyKey.length > 200) {
          return c.json({ error: 'Idempotency-Key is too long' }, 400);
        }

        if (contentType.includes('multipart/form-data')) {
          let body: Record<string, unknown>;
          try {
            body = await c.req.parseBody({ all: true });
          } catch {
            return c.json({ error: 'Invalid multipart body' }, 400);
          }

          const markdown = typeof body.markdown === 'string' ? body.markdown.trim() : undefined;
          const kindRaw = typeof body.kind === 'string' ? body.kind : undefined;
          const tagsRaw = typeof body.tags === 'string' ? body.tags : undefined;
          const source = parseCaptureSourceFromUnknown(body);
          const projectId = typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : undefined;
          if (projectId && !service.projects.get(projectId)) return c.json({ error: 'Project not found' }, 400);

          const file = body.file;
          let buf: Buffer | null = null;
          let fileName = 'upload';
          let mimeType = 'application/octet-stream';
          if (file && typeof file === 'object') {
            if (file instanceof File) {
              if (file.size > MAX_NOTE_MEDIA_FILE_BYTES) {
                return c.json({ error: 'Uploaded file exceeds 32 MB limit' }, 413);
              }
              buf = Buffer.from(await file.arrayBuffer());
              fileName = file.name || fileName;
              mimeType = file.type || mimeType;
            } else if (typeof (file as Blob).arrayBuffer === 'function') {
              const blob = file as Blob;
              if (blob.size > MAX_NOTE_MEDIA_FILE_BYTES) {
                return c.json({ error: 'Uploaded file exceeds 32 MB limit' }, 413);
              }
              buf = Buffer.from(await blob.arrayBuffer());
            }
            if (buf && buf.byteLength > MAX_NOTE_MEDIA_FILE_BYTES) {
              return c.json({ error: 'Uploaded file exceeds 32 MB limit' }, 413);
            }
          }

          const { note } = await invokeNote(c, 'xopc.notes.create', {
            markdown,
            kind: kindRaw && VALID_KINDS.has(kindRaw as NoteKind) ? (kindRaw as NoteKind) : undefined,
            tags: tagsRaw ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean) : undefined,
            capturedVia: source,
            projectId,
          }, idempotencyKey);

          if (buf) {
            const durationRaw = body.duration;
            const duration =
              typeof durationRaw === 'string'
                ? parseInt(durationRaw, 10)
                : typeof durationRaw === 'number'
                  ? durationRaw
                  : undefined;
            await service.notesServiceInstance.addAttachment(note.id, {
              name: fileName,
              buffer: buf,
              mimeType,
              duration: Number.isFinite(duration) ? duration : undefined,
              retainWithoutReference: kindRaw === 'voice',
            }, idempotencyKey);
          }

          const full = await service.notesServiceInstance.getNote(note.id);
          return c.json({ note: full }, 201);
        }

        // JSON body validated via @xopcai/gateway-contract schema
        let rawJson: unknown = {};
        try {
          rawJson = await c.req.json();
        } catch {
          rawJson = {};
        }
        const parsed = noteCreateJsonBodySchema.parse(
          rawJson && typeof rawJson === 'object' && !Array.isArray(rawJson) ? rawJson : {},
        );
        if (parsed.projectId && !service.projects.get(parsed.projectId)) {
          return c.json({ error: 'Project not found' }, 400);
        }

        const { note } = await invokeNote(c, 'xopc.notes.create', {
          title: parsed.title,
          markdown: parsed.markdown,
          kind: parsed.kind,
          tags: parsed.tags,
          capturedVia: { channel: parsed.channel, platform: parsed.platform },
          pinned: parsed.pinned === true,
          projectId: parsed.projectId,
        }, idempotencyKey);
        return c.json({ note }, 201);
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  // POST /api/notes/sync — local-first markdown sync with optimistic conflict check
  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/sync',
    bundleId: BUNDLE_ID,
    bodySchema: noteSyncBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-string',
    handler: async ({ c, body }) => {
      const patch = buildNotePatch(body);
      const result = await service.notesServiceInstance.syncNote(body.noteId, patch, body.baseRemoteVersion);
      if (!result.note) {
        return c.json(noteNotFound(), 404);
      }
      if (result.conflict) {
        return c.json({ conflict: true, note: result.note }, 409);
      }
      return c.json({ conflict: false, note: result.note });
    },
  });

  // POST /api/notes/:id/catalyze — generate an AI catalysis report and write it back
  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/catalyze',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const result = await service.notesServiceInstance.catalyzeNote(c.req.param('id'), service.currentConfig);
      if (!result) {
        return c.json(noteNotFound(), 404);
      }
      return c.json(result);
    },
  });

  // POST /api/notes/:id/catalysis-feedback — record whether the catalysis was useful
  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/catalysis-feedback',
    bundleId: BUNDLE_ID,
    bodySchema: noteCatalysisFeedbackBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-string',
    handler: async ({ c, body }) => {
      const note = await service.notesServiceInstance.recordCatalysisFeedback(c.req.param('id'), body.feedback);
      if (!note) {
        return c.json(noteNotFound(), 404);
      }
      return c.json({ note });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/:id/backlinks',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const noteId = c.req.param('id');
      const note = await service.notesServiceInstance.getNote(noteId);
      if (!note) {
        return c.json(noteNotFound(), 404);
      }
      return c.json({ items: listNoteBacklinks(noteId) });
    },
  });

  // POST /api/notes/:id/chat — create or reuse a note-bound web chat thread
  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/chat',
    bundleId: BUNDLE_ID,
    bodySchema: noteChatBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-string',
    handler: async ({ c, body }) => {
      const noteId = c.req.param('id');
      const note = await service.notesServiceInstance.getNote(noteId);
      if (!note) {
        return c.json(noteNotFound(), 404);
      }

      const projectId = body.projectId;
      const project = projectId ? service.projects.get(projectId) : undefined;
      if (projectId && !project) return c.json({ error: 'Project not found' }, 400);
      let agentId = body.agentId
        ? body.agentId.toLowerCase()
        : project?.defaultAgentId ?? getDefaultAgentId();
      if (!agentExists(agentId)) {
        agentId = getDefaultAgentId();
      }

      const sourceBinding = {
        kind: 'note' as const,
        sourceId: noteId,
        version: String(note.updatedAt),
        attachedAt: Date.now(),
      };
      const forceNew = body.forceNew === true;
      const existingKey = note.aiDeep?.catalysis?.sourceConversationId;
      if (!forceNew && existingKey) {
        const existingSession = await service.sessions.getSession(existingKey);
        if (existingSession) {
          const meta = await service.sessionIndexInstance.getSessionMetadata(existingKey);
          await service.sessionIndexInstance.updateSessionMetadata(existingKey, {
            ...(projectId ? { projectId } : {}),
            customData: {
              ...(meta?.customData ?? {}),
              sourceBinding,
            },
          });
          return c.json({ session: existingSession, conversationId: existingKey, reused: true, sourceBinding });
        }
      }

      const peerId = `note_${noteId}_${Date.now()}`;
      const conversationId = resolveConversationId({
        agentId,
        source: 'webchat',
        accountId: 'default',
        peerKind: 'direct',
        peerId,
      });

      await service.sessionIndexInstance.saveMessages(conversationId, [], {
        metadata: {
          ...(projectId ? { projectId } : {}),
          sourceChannel: 'webchat',
          sourceChatId: `default:direct:${peerId}`,
          sessionType: 'chat',
          hiddenFromSessionList: true,
          routing: {
            agentId,
            source: 'webchat',
            accountId: 'default',
            peerKind: 'direct',
            peerId,
          },
        },
      });

      const meta = await service.sessionIndexInstance.getSessionMetadata(conversationId);
      await service.sessionIndexInstance.updateSessionMetadata(conversationId, {
        ...(projectId ? { projectId } : {}),
        name: noteThreadName(note),
        tags: Array.from(new Set([...(meta?.tags ?? []), 'note'])),
        customData: {
          ...(meta?.customData ?? {}),
          sourceBinding,
        },
      });

      await service.notesServiceInstance.linkNoteThread(noteId, conversationId);
      const session = await service.sessions.getSession(conversationId);
      return c.json({ session, conversationId, reused: false, sourceBinding }, 201);
    },
  });

  function noteContextStatusPayload(result: NonNullable<Awaited<ReturnType<typeof service.notesServiceInstance.getAgentContextStatus>>>) {
    const artifact = result.artifact;
    return {
      noteUpdatedAt: result.noteUpdatedAt,
      stale: result.stale,
      status: artifact?.status ?? 'failed',
      generatedAt: artifact?.generatedAt,
      tokenEstimate: artifact?.tokenEstimate,
      truncated: artifact?.truncated ?? false,
      attachments: artifact?.attachments ?? [],
    };
  }

  // GET /api/notes/:id/context-status — build/read the Note grounding artifact status
  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/:id/context-status',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const result = await service.notesServiceInstance.getAgentContextStatus(c.req.param('id'), service.currentConfig);
      if (!result) {
        return c.json(noteNotFound(), 404);
      }
      return c.json(noteContextStatusPayload(result));
    },
  });

  // POST /api/notes/:id/context-rebuild — force rebuild media/document understanding artifact
  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/context-rebuild',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const result = await service.notesServiceInstance.getAgentContextStatus(c.req.param('id'), service.currentConfig, true);
      if (!result) {
        return c.json(noteNotFound(), 404);
      }
      return c.json(noteContextStatusPayload(result));
    },
  });

  // GET /api/notes/:id/threads — list chat threads linked to a note
  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/:id/threads',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const noteId = c.req.param('id');
      const keys = await service.notesServiceInstance.listNoteThreads(noteId);
      if (!keys) {
        return c.json(noteNotFound(), 404);
      }
      const sessions = [];
      for (const key of keys) {
        const session = await service.sessions.getSession(key);
        if (session) sessions.push(session);
      }
      return c.json({ items: sessions, total: sessions.length });
    },
  });

  // POST /api/notes/:id/append — append assistant output or selected text back to the note
  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/append',
    bundleId: BUNDLE_ID,
    bodySchema: noteAppendBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-string',
    handler: async ({ c, body }) => {
      try {
        return c.json(
          await invokeNote(
            c,
            'xopc.notes.append',
            { id: c.req.param('id'), content: body.content, heading: body.heading, expectedRevision: body.expectedRevision },
            readIdempotencyKey(c.req.header('idempotency-key')),
          ),
        );
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  // GET /api/notes/:id — single note
  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/:id',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        return c.json(await capabilities.call('xopc.notes.get', { id: c.req.param('id') }, capabilityHttpContext(c)));
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/:id/shares',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const note = await service.notesServiceInstance.getNote(c.req.param('id'));
      if (!note) return c.json(noteNotFound(), 404);
      const shares = noteShares();
      const now = Date.now();
      const items = shares.list(note.id).map((record) => {
        const resolved = resolveShareUrl(record.token, shareUrlContext());
        return {
          id: record.id,
          kind: 'note' as const,
          fileName: record.fileName,
          shareUrl: resolved.shareUrl,
          lanUrl: resolved.lanUrl,
          reachability: resolved.reachability,
          reachabilityHint: resolved.reachabilityHint,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
          viewCount: record.downloadCount,
          maxViews: record.maxViews,
          revoked: record.revoked,
          expired: now >= new Date(record.expiresAt).getTime(),
          description: record.description ?? null,
          sourceVersion: record.sourceVersion,
          snapshotRevision: record.snapshotRevision,
          attachmentCount: record.attachmentCount,
          stale: note.updatedAt > record.sourceVersion,
        };
      });
      return c.json({ items, total: items.length, noteVersion: note.updatedAt });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/shares',
    bundleId: BUNDLE_ID,
    bodySchema: noteShareCreateBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const principalId = getGatewayPrincipal(c).principalId;
      const shares = noteShares();
      try {
        const record = await shares.create(c.req.param('id'), {
          expectedNoteVersion: body.expectedNoteVersion,
          attachmentIds: body.attachmentIds,
          ttlMs: body.ttlMs,
          maxViews: body.maxViews,
          description: body.description,
          gatewayTokenHash: createHash('sha256').update(principalId, 'utf8').digest('hex').slice(0, 12),
        });
        const resolved = resolveShareUrl(record.token, shareUrlContext());
        return c.json({
          ok: true,
          payload: {
            id: record.id,
            kind: record.kind,
            shareUrl: resolved.shareUrl,
            lanUrl: resolved.lanUrl,
            reachability: resolved.reachability,
            reachabilityHint: resolved.reachabilityHint,
            expiresAt: record.expiresAt,
            maxViews: record.maxViews,
            sourceNoteId: record.sourceNoteId,
            sourceVersion: record.sourceVersion,
            snapshotRevision: record.snapshotRevision,
            attachmentCount: record.attachmentCount,
            fileName: record.fileName,
          },
        }, 201);
      } catch (err) {
        if (err instanceof NoteShareVersionConflictError) {
          return c.json({ ok: false, error: { code: 'note_version_conflict', message: err.message, currentVersion: err.currentVersion } }, 409);
        }
        const message = err instanceof Error ? err.message : String(err);
        return c.json({ ok: false, error: { message } }, message === 'Note not found' ? 404 : 400);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/shares/:shareId/refresh',
    bundleId: BUNDLE_ID,
    bodySchema: noteShareRefreshBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const shares = noteShares();
      try {
        const record = await shares.refresh(c.req.param('id'), c.req.param('shareId'), {
          expectedNoteVersion: body.expectedNoteVersion,
          attachmentIds: body.attachmentIds,
        });
        const resolved = resolveShareUrl(record.token, shareUrlContext());
        return c.json({
          ok: true,
          payload: {
            id: record.id,
            shareUrl: resolved.shareUrl,
            sourceVersion: record.sourceVersion,
            snapshotRevision: record.snapshotRevision,
            attachmentCount: record.attachmentCount,
          },
        });
      } catch (err) {
        if (err instanceof NoteShareVersionConflictError) {
          return c.json({ ok: false, error: { code: 'note_version_conflict', message: err.message, currentVersion: err.currentVersion } }, 409);
        }
        const message = err instanceof Error ? err.message : String(err);
        return c.json({ ok: false, error: { message } }, message === 'Note share not found' || message === 'Note not found' ? 404 : 400);
      }
    },
  });

  // PATCH /api/notes/:id — update
  defineGatewayRoute(authenticated, {
    method: 'patch',
    path: '/api/notes/:id',
    bundleId: BUNDLE_ID,
    bodySchema: noteUpdateBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-string',
    handler: async ({ c, body }) => {
      const id = c.req.param('id');
      const patch = buildNotePatch(body);

      const current = await service.notesServiceInstance.getNote(id);
      if (!current) return c.json(noteNotFound(), 404);
      if (c.req.header('idempotency-key') && body.expectedRevision === undefined) {
        return c.json({ ok: false, error: { code: 'INVALID_INPUT', message: 'Idempotent note updates require expectedRevision from the original read' } }, 400);
      }
      try {
        return c.json(await invokeNote(c, 'xopc.notes.update', {
          id,
          patch,
          trigger: body.trigger,
          expectedRevision: body.expectedRevision ?? current.remoteVersion ?? 1,
        }, readIdempotencyKey(c.req.header('idempotency-key'))));
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  // DELETE /api/notes/:id — delete note
  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/notes/:id',
    bundleId: BUNDLE_ID,
    bodySchema: NoteDeleteBodySchema,
    bodyParseMode: 'optional-json',
    onInvalidRequest: (c, failure) =>
      capabilityHttpError(
        c,
        new CapabilityError(
          'INVALID_INPUT',
          failure.kind === 'invalid_json' ? 'Invalid JSON body' : 'Expected an object',
        ),
      ),
    handler: async ({ c, body }) => {
      try {
        const id = c.req.param('id');
        const key = readIdempotencyKey(c.req.header('idempotency-key'));
        if (key && body.expectedRevision === undefined) throw new CapabilityError('INVALID_INPUT', 'Stable retries require the original expectedRevision');
        let expectedRevision = body.expectedRevision;
        if (expectedRevision === undefined) {
          const note = await service.notesServiceInstance.getNote(id);
          if (!note) throw new CapabilityError('NOT_FOUND', 'Note not found');
          expectedRevision = note.remoteVersion ?? 1;
        }
        const caller = capabilityHttpContext(c);
        const operation = 'xopc.notes.delete';
        return c.json(NoteDeleteOutputSchema.parse(await capabilities.call(operation, { ...body, id, expectedRevision }, caller,
          { ...capabilities.describe(operation, caller), idempotencyKey: key ?? randomUUID() })));
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  // GET /api/notes/:id/history — list version snapshots
  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/:id/history',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        return c.json(await invokeRead(c, 'xopc.notes.history', { id: c.req.param('id') }));
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  // GET /api/notes/:id/history/:timestamp — get full snapshot
  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/:id/history/:timestamp',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        return c.json(await invokeRead(c, 'xopc.notes.snapshot', { id: c.req.param('id'), timestamp: Number(c.req.param('timestamp')) }));
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  // POST /api/notes/:id/history/restore — restore a snapshot
  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/history/restore',
    bundleId: BUNDLE_ID,
    bodySchema: noteHistoryRestoreBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-string',
    handler: async ({ c, body }) => {
      const id = c.req.param('id');
      const current = await service.notesServiceInstance.getNote(id);
      if (!current) return c.json(noteNotFound(), 404);
      if (c.req.header('idempotency-key') && body.expectedRevision === undefined) {
        return c.json({ ok: false, error: { code: 'INVALID_INPUT', message: 'Idempotent restore requires expectedRevision from the original read' } }, 400);
      }
      try {
        return c.json(await invokeNote(c, 'xopc.notes.restore', { id, timestamp: body.timestamp, expectedRevision: body.expectedRevision ?? current.remoteVersion ?? 1 },
          readIdempotencyKey(c.req.header('idempotency-key'))));
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  // POST /api/notes/:id/ai/edit — generate previewable markdown AI patch
  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/ai/edit',
    bundleId: BUNDLE_ID,
    bodySchema: NoteAiEditBodySchema,
    onInvalidRequest: (c) => capabilityHttpError(c, new CapabilityError('INVALID_INPUT', 'Invalid JSON body')),
    handler: async ({ c, body }) => {
      try {
        const validated = await capabilities.call('xopc.notes.preview_edit', { ...body, id: c.req.param('id') }, capabilityHttpContext(c));
        if (!service.currentConfig) return c.json(validated);
        const contextObj = body.context && typeof body.context === 'object'
          ? (body.context as { range?: { start: number; end: number } })
          : undefined;
        const modelResult = await service.notesServiceInstance.generateAiSelectionEdit(
          c.req.param('id'),
          typeof body.instruction === 'string' ? body.instruction : '',
          typeof body.markdown === 'string' ? body.markdown : undefined,
          contextObj?.range,
          service.currentConfig,
          c.req.raw.signal,
        );
        return c.json(modelResult ?? validated);
      } catch (error) {
        return capabilityHttpError(c, error);
      }
    },
  });

  // POST /api/notes/:id/media — upload attachment to existing note
  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/media',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const noteId = c.req.param('id');
      const idempotencyKey = readIdempotencyKey(c.req.header('idempotency-key'));
      if (idempotencyKey && idempotencyKey.length > 200) {
        return c.json({ error: 'Idempotency-Key is too long' }, 400);
      }
      let body: Record<string, unknown>;
      try {
        body = await c.req.parseBody({ all: true });
      } catch {
        return c.json({ error: 'Invalid multipart body' }, 400);
      }

      const file = body.file;
      if (!file || typeof file !== 'object') {
        return c.json({ error: 'Missing file field' }, 400);
      }

      let buf: Buffer;
      let fileName = 'upload';
      let mimeType = 'application/octet-stream';

      if (file instanceof File) {
        if (file.size > MAX_NOTE_MEDIA_FILE_BYTES) {
          return c.json({ error: 'Uploaded file exceeds 32 MB limit' }, 413);
        }
        buf = Buffer.from(await file.arrayBuffer());
        fileName = file.name || fileName;
        mimeType = file.type || mimeType;
      } else if (typeof (file as Blob).arrayBuffer === 'function') {
        const blob = file as Blob;
        if (blob.size > MAX_NOTE_MEDIA_FILE_BYTES) {
          return c.json({ error: 'Uploaded file exceeds 32 MB limit' }, 413);
        }
        buf = Buffer.from(await blob.arrayBuffer());
      } else {
        return c.json({ error: 'Invalid file upload' }, 400);
      }
      if (buf.byteLength === 0) {
        return c.json({ error: 'Uploaded file is empty' }, 400);
      }
      if (buf.byteLength > MAX_NOTE_MEDIA_FILE_BYTES) {
        return c.json({ error: 'Uploaded file exceeds 32 MB limit' }, 413);
      }

      const durationRaw = body.duration;
      const duration = typeof durationRaw === 'string' ? parseInt(durationRaw, 10) : undefined;

      const attachment = await service.notesServiceInstance.addAttachment(noteId, {
        name: fileName,
        buffer: buf,
        mimeType,
        duration: Number.isFinite(duration) ? duration : undefined,
      }, idempotencyKey);

      if (!attachment) {
        return c.json(noteNotFound(), 404);
      }
      return c.json({ attachment }, 201);
    },
  });

  // GET /api/notes/:id/media/:attachmentId — serve attachment file
  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/:id/media/:attachmentId',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const noteId = c.req.param('id');
      const attachmentId = c.req.param('attachmentId');

      const result = await service.notesServiceInstance.getAttachmentPath(noteId, attachmentId);
      if (!result) {
        return c.json({ error: 'Attachment not found' }, 404);
      }

      const { filePath, mimeType, fileName } = result;
      const playback = Boolean(c.req.query('playbackTicket'));
      if (playback && !isAudioVideoMime(mimeType)) return c.json({ error: 'Media unavailable' }, 404);

      try {
        await access(filePath);
      } catch {
        return c.json({ error: 'Attachment file missing' }, 404);
      }

      const fileStat = await stat(filePath);

      return fileRangeResponse(filePath, fileStat.size, c.req.header('Range'), {
        'Content-Type': mimeType,
        'Content-Disposition': `inline; filename="${encodeURIComponent(fileName)}"`,
        'Cache-Control': playback ? 'private, no-store' : 'private, max-age=31536000, immutable',
        ...(playback ? { 'X-Content-Type-Options': 'nosniff' } : {}),
      }, c.req.method === 'HEAD');
    },
  });

  // ── Task / Space / Open tracking ────────────────────────────────────

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/task',
    bundleId: BUNDLE_ID,
    bodySchema: noteTaskCreateBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-string',
    handler: async ({ c, body }) => {
      const source: CaptureSource = { channel: body.channel, platform: body.platform };
      const note = await service.notesServiceInstance.createTask(body.title, source, {
        dueAt: body.dueAt,
        priority: body.priority,
        sourceConversationId: body.sourceConversationId,
        sourceNoteId: body.sourceNoteId,
        groupId: body.groupId,
      });
      return c.json({ note }, 201);
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/toggle-done',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const note = await service.notesServiceInstance.toggleTaskDone(c.req.param('id'));
      if (!note) return c.json({ error: 'Not found or not a task' }, 404);
      return c.json({ note });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/open',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const note = await service.notesServiceInstance.recordOpen(c.req.param('id'));
      if (!note) return c.json({ error: 'Not found' }, 404);
      return c.json({ note });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/move',
    bundleId: BUNDLE_ID,
    bodySchema: noteMoveBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-string',
    handler: async ({ c, body }) => {
      const note = await service.notesServiceInstance.moveToGroup(c.req.param('id'), body.groupId);
      if (!note) return c.json({ error: 'Not found' }, 404);
      return c.json({ note });
    },
  });

  // ── Multi-clip Voice Recordings (/api/notes/:id/recordings/*) ───────

  const recordingErrorResponse = (c: Context, error: unknown) => {
    if (error instanceof NoteRecordingError) {
      const status = error.code === 'not_found' ? 404 : error.code === 'conflict' ? 409 : 400;
      return c.json({ error: error.message, code: error.code }, status);
    }
    throw error;
  };

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/:id/recordings',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const noteId = c.req.param('id');
      try {
        const recordings = await service.noteRecordings.list(noteId);
        return c.json({ noteId, recordings });
      } catch (error) {
        return recordingErrorResponse(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/recordings',
    bundleId: BUNDLE_ID,
    bodySchema: NoteRecordingCreateBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-string',
    handler: async ({ c, body }) => {
      const noteId = c.req.param('id');
      try {
        const recording = await service.noteRecordings.start({
          noteId,
          source: body.source ?? 'web',
          ...(body.language ? { language: body.language } : {}),
          ...(body.recordedAt !== undefined ? { recordedAt: body.recordedAt } : {}),
        });
        return c.json(recording, 201);
      } catch (error) {
        return recordingErrorResponse(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/recordings/:recordingId/stream-ticket',
    bundleId: BUNDLE_ID,
    bodySchema: NoteRecordingStreamTicketBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-string',
    handler: async ({ c, body }) => {
      const noteId = c.req.param('id');
      const recordingId = c.req.param('recordingId');
      const rec = service.noteRecordings.get(recordingId, noteId);
      if (!rec) return c.json({ error: 'Recording not found', code: 'not_found' }, 404);
      if (rec.status !== 'recording') {
        return c.json({ error: 'Recording is no longer active', code: 'conflict' }, 409);
      }
      const principal = getGatewayPrincipal(c);
      const origin = c.req.header('Origin') ?? '';
      const p2pPeerId = resolveP2pIngressPeerId(c);
      return c.json(
        service.noteRecordingLiveStreams.issue({
          recordingId,
          noteId,
          origin,
          principal: principal.principalId,
          principalKind: principal.kind,
          ...(p2pPeerId ? { p2pPeerId } : {}),
          ...(body.language ? { language: body.language } : {}),
        }),
      );
    },
  });

  const isAllowedRecordingAudioMime = (mimeType: string): boolean => {
    const base = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
    return base.startsWith('audio/');
  };

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/recordings/:recordingId/finish',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const noteId = c.req.param('id');
      const recordingId = c.req.param('recordingId');
      const contentType = c.req.header('Content-Type') ?? '';
      try {
        if (contentType.includes('multipart/form-data')) {
          let body: Record<string, unknown>;
          try {
            body = await c.req.parseBody({ all: true });
          } catch {
            return c.json({ error: 'Invalid multipart body' }, 400);
          }
          const rawFile = Array.isArray(body.file) ? body.file[0] : body.file;
          let audio: { filePath: string; mimeType: string; fileName?: string } | undefined;
          let tempUploadDir: string | undefined;
          try {
            if (rawFile instanceof File || (rawFile && typeof (rawFile as Blob).arrayBuffer === 'function')) {
              const blob = rawFile as Blob;
              if (blob.size > MAX_NOTE_RECORDING_AUDIO_BYTES) {
                return c.json({ error: NOTE_RECORDING_AUDIO_TOO_LARGE_ERROR }, 413);
              }
              const resolvedMime = (blob.type || 'audio/webm').trim();
              if (!isAllowedRecordingAudioMime(resolvedMime)) {
                return c.json({ error: 'Uploaded file must be an audio MIME type' }, 400);
              }
              const spooled = await spoolBoundedRecordingAudio(blob, MAX_NOTE_RECORDING_AUDIO_BYTES);
              if (!spooled.ok) {
                return c.json({ error: NOTE_RECORDING_AUDIO_TOO_LARGE_ERROR }, 413);
              }
              if (!spooled.empty) {
                tempUploadDir = spooled.dir;
                audio = {
                  filePath: spooled.filePath,
                  mimeType: resolvedMime,
                  ...(rawFile instanceof File && rawFile.name ? { fileName: rawFile.name } : {}),
                };
              }
            }
            const durationRaw = typeof body.durationMs === 'string' ? Number(body.durationMs) : undefined;
            const durationMs = durationRaw !== undefined && Number.isFinite(durationRaw) && durationRaw >= 0
              ? Math.round(durationRaw)
              : undefined;
            const transcriptText = typeof body.transcriptText === 'string' ? body.transcriptText : undefined;
            const language = typeof body.language === 'string' && body.language.trim() ? body.language.trim() : undefined;
            if (language && language.length > 32) {
              return c.json({ error: 'Language code exceeds 32 characters' }, 400);
            }
            let segments: z.infer<typeof NoteRecordingSegmentSchema>[] | undefined;
            if (typeof body.segmentsJson === 'string' && body.segmentsJson.trim()) {
              let parsedRaw: unknown;
              try {
                parsedRaw = JSON.parse(body.segmentsJson);
              } catch {
                return c.json({ error: 'Invalid segmentsJson payload' }, 400);
              }
              const parsedSegs = z.array(NoteRecordingSegmentSchema).safeParse(parsedRaw);
              if (!parsedSegs.success) {
                return c.json({ error: 'Invalid segmentsJson schema' }, 400);
              }
              segments = parsedSegs.data;
            }
            const updated = await service.noteRecordings.finish({
              noteId,
              recordingId,
              durationMs,
              transcriptText,
              language,
              segments,
              liveInterrupted: body.liveInterrupted === 'true',
              audio,
            });
            return c.json(updated);
          } finally {
            if (tempUploadDir) {
              await rm(tempUploadDir, { recursive: true, force: true }).catch(() => undefined);
            }
          }
        }

        const rawJson = await c.req.json().catch(() => ({}));
        const parsed = NoteRecordingFinishJsonBodySchema.safeParse(rawJson);
        if (!parsed.success) {
          return c.json({ error: 'Invalid finish payload' }, 400);
        }
        if (parsed.data.retryTranscription) {
          return c.json(service.noteRecordings.retryTranscription(noteId, recordingId));
        }
        const updated = await service.noteRecordings.finish({
          noteId,
          recordingId,
          durationMs: parsed.data.durationMs,
          transcriptText: parsed.data.transcriptText,
          language: parsed.data.language,
          segments: parsed.data.segments,
        });
        return c.json(updated);
      } catch (error) {
        return recordingErrorResponse(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/:id/recordings/:recordingId/audio',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const noteId = c.req.param('id');
      const recordingId = c.req.param('recordingId');
      try {
        const { filePath, mimeType, fileName } = await service.noteRecordings.getAudioPath(noteId, recordingId);
        if (!isAudioVideoMime(mimeType)) {
          return c.json({ error: 'Unsupported recording audio MIME type' }, 404);
        }
        try {
          await access(filePath);
        } catch {
          return c.json({ error: 'Recording audio file missing' }, 404);
        }
        const fileStat = await stat(filePath);
        return fileRangeResponse(filePath, fileStat.size, c.req.header('Range'), {
          'Content-Type': mimeType,
          'Content-Disposition': `inline; filename="${encodeURIComponent(fileName)}"`,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        }, c.req.method === 'HEAD');
      } catch (error) {
        return recordingErrorResponse(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/notes/:id/recordings/:recordingId',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const noteId = c.req.param('id');
      const recordingId = c.req.param('recordingId');
      try {
        const res = await service.noteRecordings.delete(noteId, recordingId);
        return c.json(res);
      } catch (error) {
        return recordingErrorResponse(c, error);
      }
    },
  });
}
