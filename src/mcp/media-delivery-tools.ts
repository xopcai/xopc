import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

import {
  TurnOutcomeDeliverableSchema,
  type TurnOutcomeDeliverable,
} from '@xopcai/gateway-contract';
import { z } from 'zod';

import { ensureExternalSessionWorkspaceCwd } from '../agent/external/workspace.js';
import { createCreateShareTool, isShareToolAvailable } from '../agent/tools/create-share-tool.js';
import { createImageGenerateTool } from '../agent/tools/image-generate-tool.js';
import {
  IMAGE_BACKGROUNDS,
  IMAGE_OUTPUT_FORMATS,
  IMAGE_QUALITIES,
  IMAGE_RESOLUTIONS,
} from '../agent/tools/image-generation-contract.js';
import { createMusicGenerationTool } from '../agent/tools/music-generation-tool.js';
import { publishArtifactPaths } from '../agent/tools/publish-artifacts.js';
import { createSendMediaTool, type SendMediaToolOptions } from '../agent/tools/send-media.js';
import { resolvePathUnderWorkspace } from '../agent/tools/tool-paths.js';
import { createTextToSpeechTool } from '../agent/tools/tts-tool.js';
import {
  CapabilityError,
  defineAtomicCapability,
  defineExternalCapability,
  type CapabilityContext,
  type CapabilityDispatcher,
} from '../capabilities/runtime/dispatcher.js';
import { ExternalEffectNotAppliedError } from '../capabilities/runtime/external-operations.js';
import type { Config } from '../config/schema.js';
import { fileResourceId, fileSpaceId, parseFileResourceId } from '../files/file-service.js';
import type { MessageBus } from '../infra/bus/index.js';
import { musicDurationSeconds } from '../music-generation/provider.js';
import { getSessionMetadata } from '../storage/sqlite/session-read-repository.js';
import { getCurrentTranscriptId } from '../storage/sqlite/session-repository.js';
import { getUserProfileSnapshot } from '../user-model/index.js';
import { getVideoDraft, prepareVideoDraft, videoDraftImages } from '../video-generation/drafts.js';
import { getVideoJob } from '../video-generation/repository.js';

export interface McpMediaDeliveryDeps {
  getConfig: () => Config;
  getMessageBus?: () => MessageBus | undefined;
  resolveEndpointFile?: SendMediaToolOptions['resolveEndpointFile'];
}

const MediaRefOutputSchema = z.object({
  id: z.string(),
  bucket: z.string().optional(),
  type: z.string(),
  mimeType: z.string(),
  name: z.string(),
  size: z.number().optional(),
  sha256: z.string().optional(),
  uri: z.string(),
  path: z.string().optional(),
});

const ImageGenerateInputSchema = z.strictObject({
  action: z.enum(['generate', 'inspect', 'list']).optional().describe(
    'Action to perform: "generate" (default), "inspect", or "list" configured image generation providers/models.',
  ),
  prompt: z.string().min(1).max(16_000).optional().describe(
    'Detailed image generation or editing prompt. Required when action is "generate" (default).',
  ),
  title: z.string().min(1).max(100).optional().describe('Optional short title or filename hint.'),
  filename: z.string().min(1).max(100).optional().describe('Optional basename hint for saved files.'),
  model: z.string().min(1).max(200).optional().describe('Optional provider/model override.'),
  count: z.number().int().min(1).max(9).optional().describe('Number of images to generate (1-9).'),
  size: z.string().min(1).max(40).optional().describe('Optional pixel size (e.g. 1024x1024).'),
  aspectRatio: z.string().min(1).max(20).optional().describe('Optional aspect ratio (e.g. 1:1, 16:9, 9:16).'),
  resolution: z.enum(IMAGE_RESOLUTIONS).optional().describe('Optional resolution tier (1K, 2K, 4K).'),
  quality: z.enum(IMAGE_QUALITIES).optional().describe('Optional quality setting (low, medium, high, auto).'),
  outputFormat: z.enum(IMAGE_OUTPUT_FORMATS).optional().describe('Optional output image format (png, jpeg, webp).'),
  background: z.enum(IMAGE_BACKGROUNDS).optional().describe('Optional background mode (transparent, opaque, auto).'),
  imageUri: z.string().min(1).max(2_000).optional().describe(
    'Optional reference media:// URI, workspace path, or data:image/... URL for image editing.',
  ),
  inputImages: z.array(z.strictObject({
    source: z.string().min(1).max(2_000).describe('media:// URI, workspace-relative path, or data:image/... URL.'),
  })).max(10).optional().describe('Optional reference images for image editing.'),
  providerOptions: z.strictObject({
    openai: z.strictObject({
      moderation: z.string().optional(),
      outputCompression: z.number().optional(),
      user: z.string().optional(),
    }).optional(),
  }).optional(),
});

const ImageGenerateOutputSchema = z.object({
  ok: z.boolean(),
  text: z.string(),
  provider: z.string().optional(),
  model: z.string().optional(),
  paths: z.array(z.string()).optional(),
  workspaceRelativePaths: z.array(z.string()).optional(),
  media: z.array(MediaRefOutputSchema).optional(),
  artifacts: z.array(TurnOutcomeDeliverableSchema).optional(),
  configured: z.boolean().optional(),
  modelRef: z.string().nullable().optional(),
  capabilities: z.record(z.string(), z.unknown()).optional(),
  providers: z.array(z.record(z.string(), z.unknown())).optional(),
  error: z.string().optional(),
  reason: z.string().optional(),
  setupRecovery: z.record(z.string(), z.unknown()).optional(),
});

const SendMediaInputSchema = z.strictObject({
  filePath: z.string().trim().min(1).max(2_000).describe(
    'Workspace path (relative or absolute inside workspace), conversation media:// URI, or endpoint-file://<fileId> handle to deliver to the user.',
  ),
  mediaType: z.enum(['photo', 'video', 'audio', 'document']).optional().describe(
    'Optional media type override (auto-detected from file bytes/extension if omitted).',
  ),
  caption: z.string().max(4_000).optional().describe('Optional caption for the delivered media.'),
});

const SendMediaOutputSchema = z.object({
  ok: z.literal(true),
  text: z.string(),
  media: z.array(MediaRefOutputSchema),
  artifacts: z.array(TurnOutcomeDeliverableSchema),
  caption: z.string().optional(),
});

const PublishArtifactsInputSchema = z.strictObject({
  paths: z.array(z.string().trim().min(1).max(2_000)).min(1).max(50).describe(
    'Completed user-facing workspace file paths to publish into xopc artifact storage for inline preview, download, and Space saving.',
  ),
});

const PublishArtifactsOutputSchema = z.object({
  ok: z.literal(true),
  text: z.string(),
  publishedCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  artifacts: z.array(TurnOutcomeDeliverableSchema),
});

const CreateShareInputSchema = z.strictObject({
  filePath: z.string().trim().min(1).max(2_000).describe(
    'Workspace file or folder path to share (relative or absolute inside workspace).',
  ),
  audience: z.enum(['friend', 'colleague', 'public']).optional().describe(
    'Recipient profile controlling default expiry/view caps: friend (3d), colleague (7d), public (24h, 100 views).',
  ),
  delivery: z.enum(['auto', 'hosted', 'private_local']).optional().describe(
    'Delivery target: "auto" (default, prefers hosted public links), "hosted", or "private_local".',
  ),
  title: z.string().trim().min(1).max(200).optional().describe('Optional title shown on the share card.'),
  description: z.string().trim().min(1).max(500).optional().describe('Optional one-line description for the share card.'),
  mode: z.enum(['auto', 'force-file', 'force-site', 'force-zip']).optional().describe(
    'Optional share routing override (e.g. "force-site" for a standalone HTML page).',
  ),
  ttlMs: z.number().int().positive().optional().describe('Optional custom time-to-live in milliseconds.'),
  maxViews: z.number().int().positive().nullable().optional().describe('Optional view cap (null for unlimited).'),
});

const CreateShareOutputSchema = z.object({
  ok: z.literal(true),
  text: z.string(),
  kind: z.string(),
  delivery: z.string(),
  shareUrl: z.string(),
  thumbnailUrl: z.string().optional(),
  reachability: z.string().optional(),
  reachabilityHint: z.string().nullable().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  expiresAt: z.string().optional(),
  maxViews: z.number().nullable().optional(),
  artifacts: z.array(TurnOutcomeDeliverableSchema),
});

const TtsInputSchema = z.strictObject({
  text: z.string().trim().min(1).max(8_192).describe(
    'Plain natural-language text to convert to speech and attach as a voice message (avoid markdown fences and raw URLs).',
  ),
  voice: z.string().trim().min(1).max(120).optional().describe('Optional provider-specific voice ID override.'),
  speed: z.number().min(0.25).max(4).optional().describe('Optional speech speed multiplier (0.25-4.0).'),
});

const TtsOutputSchema = z.object({
  ok: z.boolean(),
  text: z.string(),
  provider: z.string().optional(),
  format: z.string().optional(),
  media: z.array(MediaRefOutputSchema).optional(),
  error: z.string().optional(),
  setupRecovery: z.record(z.string(), z.unknown()).optional(),
});

const MusicGenerationInputSchema = z.strictObject({
  action: z.enum(['generate', 'inspect']).describe(
    '"generate" to enqueue an asynchronous song/instrumental in this conversation, or "inspect" to check capabilities/status/versions.',
  ),
  title: z.string().trim().min(1).max(100).optional().describe('Title for the generated track.'),
  mode: z.enum(['song', 'instrumental']).optional().describe('"song" (with lyrics) or "instrumental" (without lyrics).'),
  prompt: z.string().trim().min(1).max(5_000).optional().describe('Music style / arrangement prompt.'),
  lyrics: z.string().trim().min(1).max(12_000).optional().describe('Full lyrics when mode is "song".'),
  duration: z.number().int().min(musicDurationSeconds.min).max(musicDurationSeconds.max).optional().describe(
    'Requested duration in whole seconds. Omit if unspecified.',
  ),
  parentId: z.string().regex(/^[0-9a-f]{64}$/).optional().describe(
    'Parent job ID (64-hex) when revising or inspecting a specific earlier version.',
  ),
});

const MusicGenerationOutputSchema = z.record(z.string(), z.unknown());

const VideoDraftInputSchema = z.strictObject({
  action: z.enum(['create', 'update', 'revise', 'inspect']).describe(
    '"create", "update", "revise" a video generation draft in this conversation, or "inspect" current draft and recent images.',
  ),
  prompt: z.string().max(1_000).optional().describe('Full video generation prompt.'),
  summary: z.string().max(180).optional().describe('Short scene summary in the user’s language.'),
  duration: z.number().int().optional().describe('Video duration in seconds (or -1 for auto).'),
  ratio: z.enum(['16:9', '9:16', 'adaptive']).optional().describe('Aspect ratio.'),
  resolution: z.enum(['480P', '720P', '1080P']).optional().describe('Output resolution.'),
  image: z.enum(['current', 'none']).optional().describe('Use "current" to bind the latest user image or "none" to clear.'),
  imageUri: z.string().max(512).optional().describe('Specific conversation media:// image URI to use as reference.'),
});

const VideoDraftOutputSchema = z.record(z.string(), z.unknown());

export const mcpMediaDeliveryTools = {
  'xopc.media.generate_image': {
    scope: 'sessions.write' as const,
    output: ImageGenerateOutputSchema,
    description:
      'Generate or edit images using xopc’s configured image generation model, save them under workspace/media/generated/, and attach them directly inline in the CURRENT conversation (and outbound messaging channels). Prefer this over coding scripts when the user asks to draw or generate pictures. Use action="list" to inspect available providers.',
  },
  'xopc.media.send': {
    scope: 'sessions.write' as const,
    output: SendMediaOutputSchema,
    description:
      'Deliver a workspace media file (image, audio, video, or document), conversation media:// URI, or endpoint-file://<id> handle inline to the CURRENT conversation (and native messaging channels like Telegram/Weixin). Always call this after generating charts, diagrams, images, audio, or videos via scripts/commands so the user sees them rendered directly in chat.',
  },
  'xopc.artifacts.publish': {
    scope: 'sessions.write' as const,
    output: PublishArtifactsOutputSchema,
    description:
      'Publish completed user-facing workspace files (images, PDFs, HTML reports, DOCX/PPTX/XLSX, archives, etc.) into xopc’s artifact store so they appear as rich inline previews, downloadable deliverables, and Space-savable items at the end of the turn. Exclude temporary files and routine source-code edits.',
  },
  'xopc.share.create': {
    scope: 'sessions.write' as const,
    output: CreateShareOutputSchema,
    description:
      'Create a shareable link (hosted public xopc-share link or private local link) for a workspace file, folder, or standalone HTML site. Returns shareUrl, thumbnailUrl, expiry, and attaches a deliverable card.',
  },
  'xopc.media.tts': {
    scope: 'sessions.write' as const,
    output: TtsOutputSchema,
    description:
      'Convert plain natural-language text to speech and attach/send it as a playable voice message in the CURRENT conversation.',
  },
  'xopc.media.music_generation': {
    scope: 'sessions.write' as const,
    output: MusicGenerationOutputSchema,
    description:
      'Generate a song or instrumental asynchronously in the CURRENT conversation (action="generate") or inspect configured defaults/existing jobs (action="inspect"). Renders a native music player card in the chat timeline once ready.',
  },
  'xopc.media.video_draft': {
    scope: 'sessions.write' as const,
    output: VideoDraftOutputSchema,
    description:
      'Prepare, update, revise, or inspect a video generation draft in the CURRENT conversation. Renders an interactive confirmation card in chat; cannot start paid generation until the user confirms.',
  },
} as const;

const NOOP_BUS = {
  async publishOutbound() {},
} as unknown as MessageBus;

function firstText(content: ReadonlyArray<{ type: string; text?: string }> | undefined): string {
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseDeliverables(raw: unknown): TurnOutcomeDeliverable[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const parsed = TurnOutcomeDeliverableSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

function parseMediaRefs(raw: unknown): Array<z.infer<typeof MediaRefOutputSchema>> {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const parsed = MediaRefOutputSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

function throwNotApplied(error: CapabilityError): never {
  throw new ExternalEffectNotAppliedError(error.message, { cause: error });
}

function requireActiveSession(context: CapabilityContext, externalWrite: boolean) {
  const conversationId = context.conversationId?.trim();
  if (!conversationId) {
    const err = new CapabilityError('FORBIDDEN', 'Media and delivery tools are only available inside an active xopc conversation.');
    if (externalWrite) throwNotApplied(err);
    throw err;
  }
  const session = getSessionMetadata(conversationId);
  const transcriptId = session?.transcriptId?.trim();
  if (!session || !transcriptId) {
    const err = new CapabilityError('NOT_FOUND', 'Active conversation transcript not found.');
    if (externalWrite) throwNotApplied(err);
    throw err;
  }
  return { conversationId, transcriptId, session };
}

async function resolveConversationContext(context: CapabilityContext) {
  const { conversationId, transcriptId, session } = requireActiveSession(context, true);
  let workspace: string;
  try {
    workspace = await ensureExternalSessionWorkspaceCwd({
      conversationId,
      agentId: session.agentId,
    });
  } catch (error) {
    throwNotApplied(new CapabilityError('UNAVAILABLE', error instanceof Error ? error.message : String(error)));
  }
  const channel = session.sourceChannel?.trim() || 'webchat';
  const chatId = session.sourceChatId?.trim() || conversationId;
  const routingMeta = session.routing && typeof session.routing === 'object'
    ? (session.routing as unknown as Record<string, unknown>)
    : {};
  const deliveryContext = {
    channel,
    chatId,
    conversationId,
    metadata: {
      ...routingMeta,
      conversationId,
    },
  };
  return {
    conversationId,
    transcriptId,
    agentId: session.agentId?.trim() || 'main',
    workspace,
    deliveryContext,
  };
}

async function resolveWorkspacePathMetadata(
  rawPath: string,
  workspace: string,
): Promise<{ workspaceRelativePath?: string; sourceFileId?: string }> {
  const trimmed = rawPath.trim();
  if (!trimmed || /^(?:media|endpoint-file):\/\//i.test(trimmed)) return {};
  try {
    const resolved = resolvePathUnderWorkspace(trimmed, workspace);
    const [canonicalRoot, canonicalTarget] = await Promise.all([
      realpath(workspace).catch(() => null),
      realpath(resolved).catch(() => null),
    ]);
    if (!canonicalRoot || !canonicalTarget) return {};
    const rel = relative(canonicalRoot, canonicalTarget);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return {};
    const workspaceRelativePath = rel.split(sep).join('/');
    return {
      workspaceRelativePath,
      sourceFileId: fileResourceId(fileSpaceId(canonicalRoot), workspaceRelativePath),
    };
  } catch {
    return {};
  }
}

function enrichPublishArtifactPaths(artifacts: TurnOutcomeDeliverable[]): TurnOutcomeDeliverable[] {
  return artifacts.map((artifact) => {
    if (artifact.workspaceRelativePath || !artifact.sourceFileId || artifact.sourceFileId.startsWith('host-file:')) {
      return artifact;
    }
    try {
      const parsed = parseFileResourceId(artifact.sourceFileId);
      if (parsed.relativePath) {
        return { ...artifact, workspaceRelativePath: parsed.relativePath };
      }
    } catch {
      // Non-workspace source file id.
    }
    return artifact;
  });
}

function resolveUserLocale(cfg: Config | undefined): string | undefined {
  try {
    const locale = getUserProfileSnapshot().locale?.trim();
    if (locale) return locale;
  } catch {
    // Fallback to config locale below.
  }
  return cfg?.voice?.language;
}

export function registerMediaDeliveryTools(
  dispatcher: CapabilityDispatcher,
  deps: McpMediaDeliveryDeps,
): void {
  dispatcher.register(defineExternalCapability({
    id: 'xopc.media.generate_image',
    majorVersion: 1,
    description: mcpMediaDeliveryTools['xopc.media.generate_image'].description,
    effect: 'external-write',
    recovery: 'manual',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: ImageGenerateInputSchema,
    output: ImageGenerateOutputSchema,
    async execute(input, context) {
      const resolved = await resolveConversationContext(context);
      const tool = createImageGenerateTool({
        getConfig: deps.getConfig,
        workspace: resolved.workspace,
        agentId: resolved.agentId,
        bus: deps.getMessageBus?.(),
        allowUnconfigured: true,
        getContext: () => resolved.deliveryContext,
      });
      if (!tool) {
        throwNotApplied(new CapabilityError('UNAVAILABLE', 'Image generation tool is unavailable.'));
      }
      const result = await tool.execute(`mcp-img-${randomUUID()}`, input, context.signal);
      const text = firstText(result.content);
      const details = asRecord(result.details);
      const errorCode = typeof details.error === 'string' ? details.error : undefined;
      if (errorCode === 'bad_action' || errorCode === 'missing_prompt' || errorCode === 'invalid_input_images') {
        throwNotApplied(new CapabilityError('INVALID_INPUT', text || `Invalid image generation request (${errorCode}).`));
      }
      if (errorCode) {
        return {
          ok: false,
          text: text || 'Image generation failed.',
          error: errorCode,
          ...(typeof details.reason === 'string' ? { reason: details.reason } : {}),
          ...(details.setupRecovery && typeof details.setupRecovery === 'object'
            ? { setupRecovery: details.setupRecovery as Record<string, unknown> }
            : {}),
        };
      }
      const media = parseMediaRefs(details.media);
      const artifacts = parseDeliverables(details.artifacts);
      return {
        ok: true,
        text: text || 'Completed image generation.',
        ...(typeof details.provider === 'string' ? { provider: details.provider } : {}),
        ...(typeof details.model === 'string' ? { model: details.model } : {}),
        ...(Array.isArray(details.paths) ? { paths: details.paths.filter((v): v is string => typeof v === 'string') } : {}),
        ...(Array.isArray(details.workspaceRelativePaths)
          ? { workspaceRelativePaths: details.workspaceRelativePaths.filter((v): v is string => typeof v === 'string') }
          : {}),
        ...(media.length > 0 ? { media } : {}),
        ...(artifacts.length > 0 ? { artifacts } : {}),
        ...(typeof details.configured === 'boolean' ? { configured: details.configured } : {}),
        ...(details.modelRef === null || typeof details.modelRef === 'string' ? { modelRef: details.modelRef } : {}),
        ...(details.capabilities && typeof details.capabilities === 'object'
          ? { capabilities: details.capabilities as Record<string, unknown> }
          : {}),
        ...(Array.isArray(details.providers) ? { providers: details.providers as Array<Record<string, unknown>> } : {}),
      };
    },
  }));

  dispatcher.register(defineExternalCapability({
    id: 'xopc.media.send',
    majorVersion: 1,
    description: mcpMediaDeliveryTools['xopc.media.send'].description,
    effect: 'external-write',
    recovery: 'manual',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: SendMediaInputSchema,
    output: SendMediaOutputSchema,
    async execute(input, context) {
      const resolved = await resolveConversationContext(context);
      const bus = deps.getMessageBus?.() ?? NOOP_BUS;
      const tool = createSendMediaTool(
        resolved.workspace,
        bus,
        () => resolved.deliveryContext,
        deps.resolveEndpointFile ? { resolveEndpointFile: deps.resolveEndpointFile } : undefined,
      );
      const result = await tool.execute(`mcp-media-${randomUUID()}`, input, context.signal);
      const text = firstText(result.content);
      const details = asRecord(result.details);
      if (text.startsWith('🚫')) {
        throwNotApplied(new CapabilityError('FORBIDDEN', text.replace(/^🚫\s*/, '').trim() || 'File access blocked by safety policy.'));
      }
      if (typeof details.error === 'string' && details.error.trim()) {
        throwNotApplied(new CapabilityError('INVALID_INPUT', details.error.trim()));
      }
      const media = parseMediaRefs(details.media);
      const rawArtifacts = parseDeliverables(details.artifacts);
      if (media.length === 0 || rawArtifacts.length === 0) {
        throwNotApplied(new CapabilityError('INVALID_INPUT', text || 'Failed to attach media file.'));
      }
      const wsMeta = await resolveWorkspacePathMetadata(input.filePath, resolved.workspace);
      const artifacts = rawArtifacts.map((artifact) => ({
        ...artifact,
        ...(wsMeta.sourceFileId && !artifact.sourceFileId ? { sourceFileId: wsMeta.sourceFileId } : {}),
        ...(wsMeta.workspaceRelativePath && !artifact.workspaceRelativePath
          ? { workspaceRelativePath: wsMeta.workspaceRelativePath }
          : {}),
      }));
      return {
        ok: true as const,
        text: text || `Media attached: ${media[0]!.name}`,
        media,
        artifacts,
        ...(typeof details.caption === 'string' && details.caption ? { caption: details.caption } : {}),
      };
    },
  }));

  dispatcher.register(defineExternalCapability({
    id: 'xopc.artifacts.publish',
    majorVersion: 1,
    description: mcpMediaDeliveryTools['xopc.artifacts.publish'].description,
    effect: 'external-write',
    recovery: 'manual',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: PublishArtifactsInputSchema,
    output: PublishArtifactsOutputSchema,
    async execute(input, context) {
      const resolved = await resolveConversationContext(context);
      const paths = [...new Set(input.paths.map((value) => value.trim()).filter(Boolean))];
      if (paths.length === 0) {
        throwNotApplied(new CapabilityError('INVALID_INPUT', 'At least one artifact path is required.'));
      }
      const artifacts = enrichPublishArtifactPaths(await publishArtifactPaths({
        paths,
        baseDir: resolved.workspace,
        workspaceRoot: resolved.workspace,
        toolCallId: `mcp-pub-${randomUUID()}`,
      }));
      const publishedCount = artifacts.filter((item) => item.availability === 'available').length;
      const failedCount = artifacts.length - publishedCount;
      const text = [
        `${publishedCount} artifact${publishedCount === 1 ? '' : 's'} published`,
        failedCount > 0 ? `${failedCount} failed` : '',
        artifacts.map((item) => item.title).join(', '),
      ].filter(Boolean).join(': ');
      return {
        ok: true as const,
        text,
        publishedCount,
        failedCount,
        artifacts,
      };
    },
  }));

  dispatcher.register(defineExternalCapability({
    id: 'xopc.share.create',
    majorVersion: 1,
    description: mcpMediaDeliveryTools['xopc.share.create'].description,
    effect: 'external-write',
    recovery: 'manual',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: CreateShareInputSchema,
    output: CreateShareOutputSchema,
    async execute(input, context) {
      const resolved = await resolveConversationContext(context);
      const cfg = deps.getConfig();
      if (!isShareToolAvailable(cfg)) {
        throwNotApplied(new CapabilityError('FORBIDDEN', 'Sharing is disabled in xopc configuration.'));
      }
      const tool = createCreateShareTool({
        workspace: resolved.workspace,
        getConfig: deps.getConfig,
        getAgentId: () => resolved.agentId,
        getLocale: () => resolveUserLocale(cfg),
      });
      const result = await tool.execute(`mcp-share-${randomUUID()}`, input, context.signal);
      const text = firstText(result.content);
      const details = asRecord(result.details);
      if (typeof details.error === 'string' && details.error.trim()) {
        throwNotApplied(new CapabilityError('INVALID_INPUT', details.error.trim()));
      }
      const shareUrl = typeof details.shareUrl === 'string' ? details.shareUrl : '';
      if (!shareUrl) {
        throwNotApplied(new CapabilityError('INTERNAL', text || 'Share creation did not return a shareUrl.'));
      }
      return {
        ok: true as const,
        text: text || shareUrl,
        kind: typeof details.kind === 'string' ? details.kind : 'file',
        delivery: typeof details.delivery === 'string' ? details.delivery : 'hosted',
        shareUrl,
        ...(typeof details.thumbnailUrl === 'string' ? { thumbnailUrl: details.thumbnailUrl } : {}),
        ...(typeof details.reachability === 'string' ? { reachability: details.reachability } : {}),
        ...(details.reachabilityHint === null || typeof details.reachabilityHint === 'string'
          ? { reachabilityHint: details.reachabilityHint }
          : {}),
        ...(typeof details.title === 'string' ? { title: details.title } : {}),
        ...(typeof details.description === 'string' ? { description: details.description } : {}),
        ...(typeof details.expiresAt === 'string' ? { expiresAt: details.expiresAt } : {}),
        ...(details.maxViews === null || typeof details.maxViews === 'number' ? { maxViews: details.maxViews } : {}),
        artifacts: parseDeliverables(details.artifacts),
      };
    },
  }));

  dispatcher.register(defineExternalCapability({
    id: 'xopc.media.tts',
    majorVersion: 1,
    description: mcpMediaDeliveryTools['xopc.media.tts'].description,
    effect: 'external-write',
    recovery: 'manual',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: TtsInputSchema,
    output: TtsOutputSchema,
    async execute(input, context) {
      const resolved = await resolveConversationContext(context);
      const bus = deps.getMessageBus?.() ?? NOOP_BUS;
      const tool = createTextToSpeechTool({
        bus,
        getContext: () => resolved.deliveryContext,
        getConfig: deps.getConfig,
      });
      const result = await tool.execute(`mcp-tts-${randomUUID()}`, input, context.signal);
      const text = firstText(result.content);
      const details = asRecord(result.details);
      if (typeof details.error === 'string' && details.error.trim()) {
        return {
          ok: false,
          text: text || details.error.trim(),
          error: details.error.trim(),
          ...(details.setupRecovery && typeof details.setupRecovery === 'object'
            ? { setupRecovery: details.setupRecovery as Record<string, unknown> }
            : {}),
        };
      }
      const media = parseMediaRefs(details.media);
      return {
        ok: true,
        text: text || 'Voice audio generated.',
        ...(typeof details.provider === 'string' ? { provider: details.provider } : {}),
        ...(typeof details.format === 'string' ? { format: details.format } : {}),
        ...(media.length > 0 ? { media } : {}),
      };
    },
  }));

  dispatcher.register(defineExternalCapability({
    id: 'xopc.media.music_generation',
    majorVersion: 1,
    description: mcpMediaDeliveryTools['xopc.media.music_generation'].description,
    effect: 'external-write',
    recovery: 'manual',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: MusicGenerationInputSchema,
    output: MusicGenerationOutputSchema,
    async execute(input, context) {
      const resolved = await resolveConversationContext(context);
      const tool = createMusicGenerationTool(() => resolved.conversationId);
      try {
        const result = await tool.execute(`mcp-music:${context.idempotencyKey}`, input, context.signal);
        const details = asRecord(result.details);
        const hasError = typeof details.error === 'string' && details.error.trim().length > 0;
        return { ok: !hasError, ...details };
      } catch (error) {
        if (error instanceof ExternalEffectNotAppliedError) throw error;
        if (error instanceof CapabilityError) throwNotApplied(error);
        throwNotApplied(new CapabilityError('INVALID_INPUT', error instanceof Error ? error.message : String(error)));
      }
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.media.video_draft',
    majorVersion: 1,
    description: mcpMediaDeliveryTools['xopc.media.video_draft'].description,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: VideoDraftInputSchema,
    output: VideoDraftOutputSchema,
    execute(input, context) {
      const { conversationId } = requireActiveSession(context, false);
      try {
        if (input.action === 'inspect') {
          const transcriptId = getCurrentTranscriptId(conversationId);
          const draft = transcriptId ? getVideoDraft(conversationId, transcriptId) : undefined;
          const { recent } = videoDraftImages(conversationId);
          return {
            ok: true,
            draft,
            submitted: Boolean(draft && getVideoJob(conversationId, draft.id)),
            images: recent.slice(0, 12).map(({ uri, name }) => ({ uri, name })),
          };
        }
        const { action, ...rest } = input;
        const draft = prepareVideoDraft(conversationId, { action, ...rest });
        return {
          ok: true,
          ...draft,
          id: draft.id,
        };
      } catch (error) {
        if (error instanceof CapabilityError) throw error;
        throw new CapabilityError('INVALID_INPUT', error instanceof Error ? error.message : String(error));
      }
    },
  }));
}
