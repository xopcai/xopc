// Send media tool - allows sending local files or conversation-scoped media:// URIs as media
import { createHash } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import { readWorkspaceFile } from '../sandbox/fileAccess.js';
import { MEDIA_ARTIFACT_MAX_BYTES, MEDIA_MAX_BYTES, readMediaBuffer } from '../../media/store.js';
import { imageGenerationReferencesMediaUri } from '../../media/session-references.js';
import { tryParseMediaUri } from '../../media/uri.js';
import { basename } from 'node:path';
import { AgentTool, type AgentToolResult } from '@earendil-works/pi-agent-core';
import { turnOutcomeKindFromFileName } from '@xopcai/gateway-contract';
import { checkFileSafety } from '../prompt/safety.js';
import { resolvePathUnderWorkspace } from './tool-paths.js';
import {
  buildOutboundMediaMetadata,
  detectToolMediaMimeType,
  mediaTypeFromMimeType,
  persistToolMedia,
  type ToolMediaType,
} from './tool-media.js';
import { isExternalMessagingChannel } from '../../channels/internal-outbound.js';
import type { MessageBus, OutboundMessage } from '../../infra/bus/index.js';

const SendMediaSchema = Type.Object({
  filePath: Type.String({
    description:
      'File to send. Accepts a workspace path (relative or absolute inside workspace) or a media:// URI generated in the current conversation.',
  }),
  mediaType: Type.Optional(Type.Enum({
    photo: 'photo',
    video: 'video',
    audio: 'audio',
    document: 'document',
  }, { description: 'Type of media to send (auto-detected if not specified)' })),
  caption: Type.Optional(Type.String({ description: 'Caption for the media' })),
});

interface MessageContext {
  channel: string;
  chatId: string;
  conversationId?: string;
  metadata?: Record<string, unknown>;
}

type SendMediaParams = {
  filePath: string;
  mediaType?: 'photo' | 'video' | 'audio' | 'document';
  caption?: string;
};

export function createSendMediaTool(
  workspace: string,
  bus: MessageBus,
  getContext: () => MessageContext | null,
): AgentTool {
  return {
    name: 'send_media',
    description:
      'Send a media file (photo, video, audio, document) to the current conversation. Relative paths resolve to the current agent workspace (same as read_file).',
    parameters: SendMediaSchema,
    label: '📎 Send Media',

    async execute(
      _toolCallId: string,
      params: any,
      _signal?: AbortSignal,
    ): Promise<AgentToolResult<{}>> {
      const p = params as SendMediaParams;
      const ctx = getContext();
      if (!ctx) {
        return {
          content: [{ type: 'text', text: 'Error: No active conversation context' }],
          details: {},
        };
      }

      const trimmedInput = p.filePath.trim();
      if (trimmedInput.startsWith('media://')) {
        const conversationId = ctx.conversationId
          ?? (typeof ctx.metadata?.conversationId === 'string' ? ctx.metadata.conversationId : undefined);
        const parsed = tryParseMediaUri(trimmedInput);
        if (!parsed || !conversationId || !imageGenerationReferencesMediaUri(conversationId, trimmedInput)) {
          return {
            content: [{ type: 'text', text: 'Error sending media: Media URI is not available in this conversation' }],
            details: { error: 'Media URI is not available in this conversation' },
          };
        }
        try {
          const loaded = await readMediaBuffer(parsed.id, parsed.bucket);
          if (!loaded.buffer.length || loaded.buffer.length > MEDIA_ARTIFACT_MAX_BYTES) {
            throw new Error('Media exceeds size limit or is empty');
          }
          const mimeType = detectToolMediaMimeType(loaded.buffer, loaded.path);
          const type = (p.mediaType as ToolMediaType | undefined) ?? mediaTypeFromMimeType(mimeType);
          const media = {
            id: parsed.id,
            bucket: parsed.bucket,
            type,
            mimeType,
            name: basename(loaded.path),
            size: loaded.buffer.length,
            sha256: createHash('sha256').update(loaded.buffer).digest('hex'),
            uri: trimmedInput,
            path: loaded.path,
          };

          if (isExternalMessagingChannel(ctx.channel)) {
            const outboundMetadata = buildOutboundMediaMetadata(ctx.metadata, media.name);
            const msg: OutboundMessage = {
              channel: ctx.channel,
              chat_id: ctx.chatId,
              content: p.caption || '',
              mediaUrl: `data:${media.mimeType};base64,${loaded.buffer.toString('base64')}`,
              mediaType: media.type,
              ...(outboundMetadata ? { metadata: outboundMetadata } : {}),
            };
            await bus.publishOutbound(msg);
          }

          return {
            content: [{ type: 'text', text: `Media attached: ${media.name} (${media.type})` }],
            details: {
              media: [media],
              artifacts: [{
                artifactId: media.id,
                title: media.name,
                kind: media.type === 'photo'
                  ? 'image'
                  : media.type === 'video'
                    ? 'video'
                    : media.type === 'audio'
                      ? 'audio'
                      : turnOutcomeKindFromFileName(media.name),
                mimeType: media.mimeType,
                sizeBytes: media.size,
                sha256: media.sha256,
                availability: 'available',
                location: 'artifact_store',
                capabilities: ['preview', 'download'],
                uri: media.uri,
              }],
              ...(p.caption ? { caption: p.caption } : {}),
            },
          };
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          return {
            content: [{ type: 'text', text: `Error sending media: ${errorMessage}` }],
            details: { error: errorMessage },
          };
        }
      }

      const resolved = resolvePathUnderWorkspace(p.filePath, workspace);
      const safety = checkFileSafety('read', resolved);
      if (!safety.allowed) {
        return {
          content: [{ type: 'text', text: `🚫 ${safety.message}` }],
          details: {},
        };
      }

      try {
        const fileBuffer = readWorkspaceFile(workspace, resolved, MEDIA_MAX_BYTES);
        const media = await persistToolMedia({
          buffer: fileBuffer,
          filePath: resolved,
          ...(p.mediaType ? { mediaType: p.mediaType as ToolMediaType } : {}),
        });

        if (isExternalMessagingChannel(ctx.channel)) {
          const outboundMetadata = buildOutboundMediaMetadata(ctx.metadata, media.name);
          const msg: OutboundMessage = {
            channel: ctx.channel,
            chat_id: ctx.chatId,
            content: p.caption || '',
            mediaUrl: `data:${media.mimeType};base64,${fileBuffer.toString('base64')}`,
            mediaType: media.type as ToolMediaType,
            ...(outboundMetadata ? { metadata: outboundMetadata } : {}),
          };
          await bus.publishOutbound(msg);
        }

        const fileName = basename(resolved);
        return {
          content: [{ type: 'text', text: `Media attached: ${fileName} (${media.type})` }],
          details: {
            media: [media],
            artifacts: [{
              artifactId: media.id,
              title: media.name,
              kind: media.type === 'photo'
                ? 'image'
                : media.type === 'video'
                  ? 'video'
                  : media.type === 'audio'
                    ? 'audio'
                    : turnOutcomeKindFromFileName(media.name),
              mimeType: media.mimeType,
              sizeBytes: media.size,
              sha256: media.sha256,
              availability: 'available',
              location: 'artifact_store',
              capabilities: ['preview', 'download'],
              uri: media.uri,
            }],
            ...(p.caption ? { caption: p.caption } : {}),
          },
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          content: [{ type: 'text', text: `Error sending media: ${errorMessage}` }],
          details: { error: errorMessage },
        };
      }
    },
  } as any;
}
