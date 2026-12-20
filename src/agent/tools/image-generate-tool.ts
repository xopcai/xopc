import { randomBytes } from 'node:crypto';
import { readWorkspaceFile, writeWorkspaceFile } from '../sandbox/fileAccess.js';
import path from 'node:path';
import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import type { Config } from '../../config/schema.js';
import { getAgentDefaultImageGenerationModelConfig } from '../../config/schema.js';
import { isFailoverError } from '../failover-error.js';
import { buildSetupRecoveryHint } from '../../self-config/recovery.js';
import {
  imageAssetFromDataUrl,
  imageFileExtensionForMimeType,
  mimeTypeFromFileName,
  parseImageDataUrl,
  sniffImageMimeType,
} from '../image/generation/image-assets.js';
import {
  generateImage,
  listImageGenerationProvidersSummary,
} from '../image/generation/runtime.js';
import { getImageGenerationProvider } from '../image/generation/provider-registry.js';
import type {
  ImageGenerationBackground,
  ImageGenerationOutputFormat,
  ImageGenerationProviderOptions,
  ImageGenerationQuality,
  ImageGenerationResolution,
  ImageGenerationSourceImage,
} from '../image/generation/types.js';
import { applyImageGenerationModelConfigDefaults } from '../image/image-helpers.js';
import type { ToolModelConfig } from '../image/tool-model-config.js';
import { buildOutboundMediaMetadata, persistToolMedia } from './tool-media.js';
import { isExternalMessagingChannel } from '../../channels/internal-outbound.js';
import { buildCapabilityPlansForConfig } from '../../capabilities/readiness/index.js';
import type { MessageBus } from '../../infra/bus/index.js';

const DEFAULT_COUNT = 1;
const MAX_COUNT = 9;
const ALLOWED_QUALITIES: ImageGenerationQuality[] = ['low', 'medium', 'high', 'xhigh', 'max', 'auto'];
const ALLOWED_OUTPUT_FORMATS: ImageGenerationOutputFormat[] = ['png', 'jpeg', 'webp'];
const ALLOWED_BACKGROUNDS: ImageGenerationBackground[] = ['transparent', 'opaque', 'auto'];
const ALLOWED_RESOLUTIONS: ImageGenerationResolution[] = ['1K', '2K', '4K'];

const ImageGenerateToolSchema = Type.Object({
  action: Type.Optional(
    Type.String({
      description: 'Optional: "generate" (default) or "list" available image-generation providers.',
    }),
  ),
  prompt: Type.Optional(Type.String({ description: 'Image generation prompt.' })),
  model: Type.Optional(
    Type.String({
      description:
        'Optional provider/model override, e.g. openai/gpt-image-2.5-flare / dashscope/wan2.7-image-pro / minimax/image-01.',
    }),
  ),
  filename: Type.Optional(Type.String({ description: 'Optional basename hint for saved files.' })),
  size: Type.Optional(Type.String({ description: 'Optional pixel size, e.g. 1024x1024.' })),
  aspectRatio: Type.Optional(
    Type.String({ description: 'Optional aspect ratio, e.g. 16:9 / 9:16 / 1:1.' }),
  ),
  resolution: Type.Optional(
    Type.String({
      description: 'Optional resolution tier: 1K / 2K / 4K (provider-dependent).',
    }),
  ),
  count: Type.Optional(
    Type.Number({ minimum: 1, maximum: MAX_COUNT, description: `Number of images (1–${MAX_COUNT}).` }),
  ),
  quality: Type.Optional(
    Type.String({ description: 'Optional quality: low / medium / high / xhigh / max / auto.' }),
  ),
  outputFormat: Type.Optional(
    Type.String({ description: 'Optional output format: png / jpeg / webp.' }),
  ),
  background: Type.Optional(
    Type.String({ description: 'Optional background: transparent / opaque / auto.' }),
  ),
  inputImages: Type.Optional(
    Type.Array(
      Type.Object({
        source: Type.String({
          description: 'Workspace-relative file path or `data:image/...;base64,...` URL.',
        }),
      }),
      { description: 'Reference images for edit mode (provider must support edit).' },
    ),
  ),
  providerOptions: Type.Optional(
    Type.Object({
      openai: Type.Optional(
        Type.Object({
          moderation: Type.Optional(Type.String()),
          outputCompression: Type.Optional(Type.Number()),
          user: Type.Optional(Type.String()),
        }),
      ),
    }),
  ),
});

function readStringParam(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function readEnumParam<T extends string>(
  args: Record<string, unknown>,
  key: string,
  allowed: ReadonlyArray<T>,
): T | undefined {
  const raw = readStringParam(args, key);
  if (!raw) return undefined;
  const lower = raw.toLowerCase() as T;
  return allowed.includes(lower) ? lower : undefined;
}

function readResolutionParam(args: Record<string, unknown>): ImageGenerationResolution | undefined {
  const raw = readStringParam(args, 'resolution');
  if (!raw) return undefined;
  const upper = raw.toUpperCase();
  return (ALLOWED_RESOLUTIONS as ReadonlyArray<string>).includes(upper)
    ? (upper as ImageGenerationResolution)
    : undefined;
}

function readProviderOptions(args: Record<string, unknown>): ImageGenerationProviderOptions | undefined {
  const raw = args.providerOptions;
  if (!raw || typeof raw !== 'object') return undefined;
  const out: ImageGenerationProviderOptions = {};
  const oa = (raw as Record<string, unknown>).openai;
  if (oa && typeof oa === 'object') {
    const oaRec = oa as Record<string, unknown>;
    const moderation = typeof oaRec.moderation === 'string' ? oaRec.moderation.toLowerCase() : undefined;
    const outputCompression =
      typeof oaRec.outputCompression === 'number' && Number.isFinite(oaRec.outputCompression)
        ? oaRec.outputCompression
        : undefined;
    const user = typeof oaRec.user === 'string' && oaRec.user.trim() ? oaRec.user.trim() : undefined;
    out.openai = {
      ...(moderation === 'low' || moderation === 'auto' ? { moderation: moderation as 'low' | 'auto' } : {}),
      ...(outputCompression !== undefined ? { outputCompression } : {}),
      ...(user ? { user } : {}),
    };
    if (Object.keys(out.openai).length === 0) delete out.openai;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

class ToolInputError extends Error {}

async function loadInputImages(params: {
  workspace: string;
  sources: ReadonlyArray<{ source: string }>;
}): Promise<ImageGenerationSourceImage[]> {
  if (!params.sources?.length) return [];
  const out: ImageGenerationSourceImage[] = [];
  const workspaceAbs = path.resolve(params.workspace);
  for (const entry of params.sources) {
    const source = entry?.source;
    if (typeof source !== 'string' || !source.trim()) {
      throw new ToolInputError('inputImages[].source is required.');
    }
    const trimmed = source.trim();
    if (/^data:image\//i.test(trimmed)) {
      const parsed = imageAssetFromDataUrl(trimmed);
      if (!parsed) throw new ToolInputError('Invalid data URL in inputImages[].source.');
      out.push(parsed);
      continue;
    }
    if (/^https?:\/\//i.test(trimmed)) {
      throw new ToolInputError('Sandboxed image_generate does not allow remote URLs.');
    }
    const resolved = path.resolve(workspaceAbs, trimmed);
    if (resolved !== workspaceAbs && !resolved.startsWith(workspaceAbs + path.sep)) {
      throw new ToolInputError('inputImages[].source escapes workspace.');
    }
    let buffer: Buffer;
    try {
      buffer = readWorkspaceFile(params.workspace, resolved);
    } catch (e) {
      const em = e instanceof Error ? e.message : String(e);
      throw new ToolInputError(`inputImages[].source not readable: ${em}`);
    }
    const mimeType = mimeTypeFromFileName(resolved) ?? sniffImageMimeType(buffer).mimeType;
    out.push({ buffer, mimeType, fileName: path.basename(resolved) });
  }
  return out;
}

// Re-exported for callers / tests; no behavioural change vs imported helper.
export { parseImageDataUrl };

export function resolveImageGenerationModelConfigForTool(params: { cfg?: Config; agentId: string }): ToolModelConfig | null {
  const explicit = params.cfg
    ? getAgentDefaultImageGenerationModelConfig(params.agentId)
    : undefined;
  if (explicit?.primary?.trim()) {
    const plan = buildCapabilityPlansForConfig(params.cfg!)['image-generation'];
    const primarySlash = explicit.primary.indexOf('/');
    const primaryProvider = primarySlash > 0 ? explicit.primary.slice(0, primarySlash) : '';
    const managed = plan.primary
      ? [plan.primary, ...plan.fallbacks]
          .filter((candidate) => explicit.autoProviderFallback || candidate.provider === primaryProvider)
          .map((candidate) => `${candidate.provider}/${candidate.model}`)
      : [];
    const fallbacks = [...new Set([...(explicit.fallbacks ?? []), ...managed])]
      .filter((ref) => ref !== explicit.primary);
    return {
      primary: explicit.primary.trim(),
      ...(fallbacks.length ? { fallbacks } : {}),
      ...(explicit.timeoutMs ? { timeoutMs: explicit.timeoutMs } : {}),
      ...(explicit.autoProviderFallback ? { autoProviderFallback: true } : {}),
    };
  }

  let planned: ReturnType<typeof buildCapabilityPlansForConfig>['image-generation'] | undefined;
  if (params.cfg) {
    try {
      planned = buildCapabilityPlansForConfig(params.cfg)['image-generation'];
    } catch {
      planned = undefined;
    }
  }
  const plannedRefs = planned?.primary
    ? [planned.primary, ...planned.fallbacks].map((candidate) => `${candidate.provider}/${candidate.model}`)
    : [];

  const providers = listImageGenerationProvidersSummary();
  const candidates: string[] = [...plannedRefs];
  for (const providerSummary of providers) {
    const provider = getImageGenerationProvider(providerSummary.id);
    let configured = false;
    try {
      configured = provider?.isConfigured?.({ cfg: params.cfg, agentId: params.agentId }) ?? false;
    } catch {
      configured = false;
    }
    const modelRef = `${providerSummary.id}/${providerSummary.defaultModel ?? providerSummary.models[0] ?? ''}`;
    if (configured && /^[a-z0-9-]+\/.+/.test(modelRef) && !candidates.includes(modelRef)) {
      candidates.push(modelRef);
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  return {
    primary: candidates[0],
    ...(candidates.length > 1 ? { fallbacks: candidates.slice(1) } : {}),
  };
}

async function saveGeneratedImages(params: {
  workspace: string;
  images: Array<{ buffer: Buffer; mimeType: string; fileName?: string }>;
  filenameHint?: string;
}): Promise<string[]> {
  const dir = path.join(params.workspace, 'media', 'generated');
  const out: string[] = [];
  const random = randomBytes(4).toString('hex');
  let i = 0;
  for (const img of params.images) {
    i += 1;
    const ext = imageFileExtensionForMimeType(img.mimeType);
    const base = (params.filenameHint?.replace(/[^\w.-]/g, '') || 'image') + `-${random}`;
    const name = `${base}-${i}.${ext}`;
    const full = path.join(dir, name);
    writeWorkspaceFile(params.workspace, full, img.buffer);
    out.push(full);
  }
  return out;
}

export function createImageGenerateTool(options: {
  config?: Config;
  workspace: string;
  agentId: string;
  bus?: MessageBus;
  getContext?: () => { channel: string; chatId: string; metadata?: Record<string, unknown> } | null;
}): AgentTool<any, Record<string, unknown>> | null {
  const imageGenerationModelConfig = resolveImageGenerationModelConfigForTool({
    cfg: options.config,
    agentId: options.agentId,
  });
  if (!imageGenerationModelConfig) {
    return null;
  }

  const effectiveCfg =
    applyImageGenerationModelConfigDefaults(options.config, imageGenerationModelConfig) ??
    options.config;

  const primaryRef = imageGenerationModelConfig.primary;
  const primaryProvider = primaryRef ? getImageGenerationProvider(primaryRef.slice(0, primaryRef.indexOf('/'))) : undefined;
  const primaryModel = primaryRef?.slice(primaryRef.indexOf('/') + 1);
  const capabilities = primaryModel ? primaryProvider?.modelCapabilities?.[primaryModel] ?? primaryProvider?.capabilities : undefined;

  return {
    name: 'image_generation',
    label: 'Image Generation',
    description:
      `Generate and attach images with the configured image-generation model (${primaryRef}). ${capabilities ? `Configured model capabilities: ${JSON.stringify(capabilities)}. ` : ''}Omit optional image parameters unless needed. Keep the configured model unless the user asks for another provider/model. Use action="list" to see providers. Also saves files under workspace/media/generated/. Do not call send_media for generated images.`,
    parameters: ImageGenerateToolSchema,
    async execute(
      _toolCallId: string,
      args: Record<string, unknown>,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      const params = args as Record<string, unknown>;
      const action = (readStringParam(params, 'action') || 'generate').toLowerCase();
      if (action === 'list') {
        const providers = listImageGenerationProvidersSummary();
        const lines = providers.flatMap((p) => [
          `${p.id}${p.defaultModel ? ` (default ${p.defaultModel})` : ''}`,
          `  models: ${p.models.join(', ')}`,
        ]);
        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          details: { providers },
        };
      }
      if (action !== 'generate') {
        return {
          content: [{ type: 'text', text: 'action must be "generate" or "list".' }],
          details: { error: 'bad_action' },
        };
      }

      const prompt = readStringParam(params, 'prompt');
      if (!prompt) {
        return {
          content: [{ type: 'text', text: 'prompt is required for image generation.' }],
          details: { error: 'missing_prompt' },
        };
      }

      const modelOverride = readStringParam(params, 'model');
      const filename = readStringParam(params, 'filename');
      const size = readStringParam(params, 'size');
      const aspectRatio = readStringParam(params, 'aspectRatio');
      const resolution = readResolutionParam(params);
      const quality = readEnumParam(params, 'quality', ALLOWED_QUALITIES);
      const outputFormat = readEnumParam(params, 'outputFormat', ALLOWED_OUTPUT_FORMATS);
      const background = readEnumParam(params, 'background', ALLOWED_BACKGROUNDS);
      const providerOptions = readProviderOptions(params);

      const countRaw = params.count;
      const count =
        typeof countRaw === 'number' && Number.isFinite(countRaw)
          ? Math.min(MAX_COUNT, Math.max(1, Math.floor(countRaw)))
          : DEFAULT_COUNT;

      let inputImages: ImageGenerationSourceImage[] = [];
      try {
        inputImages = await loadInputImages({
          workspace: options.workspace,
          sources: (params.inputImages as Array<{ source: string }>) ?? [],
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return {
          content: [{ type: 'text', text: `Image generation failed: ${msg}` }],
          details: {
            error: e instanceof ToolInputError ? 'invalid_input_images' : 'generation_failed',
          },
        };
      }

      try {
        const result = await generateImage({
          cfg: effectiveCfg,
          agentId: options.agentId,
          modelConfig: imageGenerationModelConfig,
          prompt,
          ...(modelOverride ? { modelOverride } : {}),
          count,
          ...(size ? { size } : {}),
          ...(aspectRatio ? { aspectRatio } : {}),
          ...(resolution ? { resolution } : {}),
          ...(quality ? { quality } : {}),
          ...(outputFormat ? { outputFormat } : {}),
          ...(background ? { background } : {}),
          ...(inputImages.length > 0 ? { inputImages } : {}),
          ...(providerOptions ? { providerOptions } : {}),
          ...(imageGenerationModelConfig.timeoutMs ? { timeoutMs: imageGenerationModelConfig.timeoutMs } : {}),
          ...(imageGenerationModelConfig.autoProviderFallback
            ? { autoProviderFallback: true }
            : {}),
        });

        const paths = await saveGeneratedImages({
          workspace: options.workspace,
          images: result.images,
          ...(filename ? { filenameHint: filename } : {}),
        });

        const workspaceRelativePaths = paths.map((p) =>
          path.relative(options.workspace, p).split(path.sep).join('/'),
        );
        const media = await Promise.all(
          result.images.map((image, index) =>
            persistToolMedia({
              buffer: image.buffer,
              filePath: paths[index]!,
              mediaType: 'photo',
            }),
          ),
        );

        const deliveryCtx = options.getContext?.();
        let deliveredToChannel: string | undefined;
        if (options.bus && deliveryCtx && isExternalMessagingChannel(deliveryCtx.channel)) {
          for (let index = 0; index < result.images.length; index += 1) {
            const image = result.images[index]!;
            const item = media[index]!;
            const outboundMetadata = buildOutboundMediaMetadata(deliveryCtx.metadata, item.name);
            await options.bus.publishOutbound({
              channel: deliveryCtx.channel,
              chat_id: deliveryCtx.chatId,
              content: '',
              mediaUrl: `data:${item.mimeType};base64,${image.buffer.toString('base64')}`,
              mediaType: 'photo',
              ...(outboundMetadata ? { metadata: outboundMetadata } : {}),
            });
          }
          deliveredToChannel = deliveryCtx.channel;
        }

        const lines: string[] = [
          `Generated and published ${paths.length} image(s) with ${result.provider}/${result.model}.`,
          ...(deliveredToChannel ? [`Delivered ${paths.length} image(s) directly to ${deliveredToChannel}.`] : []),
          'In a Task, select the returned artifact IDs in publish_task_result.finalArtifactIds for final delivery. Publication alone does not confirm delivery to the originating chat.',
          ...paths.map((p) => `Saved: ${p}`),
        ];


        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          details: {
            provider: result.provider,
            model: result.model,
            paths,
            workspaceRelativePaths,
            media,
            artifacts: media.map((item, index) => ({
              artifactId: item.id,
              title: item.name,
              kind: 'image',
              mimeType: item.mimeType,
              sizeBytes: item.size,
              sha256: item.sha256,
              availability: 'available',
              location: 'artifact_store',
              capabilities: ['preview', 'download'],
              uri: item.uri,
              workspaceRelativePath: workspaceRelativePaths[index],
            })),
            attempts: result.attempts,
            ...(result.metadata ? { metadata: result.metadata } : {}),
          },
        };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const failoverFields = isFailoverError(e)
          ? {
              ...(e.reason !== undefined ? { reason: e.reason } : {}),
              ...(e.status !== undefined ? { status: e.status } : {}),
              ...(e.code !== undefined ? { code: e.code } : {}),
              ...(e.provider !== undefined ? { provider: e.provider } : {}),
              ...(e.model !== undefined ? { model: e.model } : {}),
              attempts: e.attempts,
            }
          : {};
        const isConfigMissing = /api[_ -]?key|not configured|no .*provider|unconfigured|auth|model.*not found/i.test(msg)
          || (isFailoverError(e) && (e.reason === 'auth' || e.reason === 'config' || e.reason === 'not_found'));
        const setupRecovery = isConfigMissing
          ? buildSetupRecoveryHint({
              scene: 'models',
              capability: 'image-generation',
              reason: msg,
              resumeObjective: prompt,
            })
          : undefined;
        return {
          content: [{
            type: 'text',
            text: setupRecovery
              ? `Image generation failed: ${msg}\n${setupRecovery.nextAction}`
              : `Image generation failed: ${msg}`,
          }],
          details: { error: 'generation_failed', ...failoverFields, ...(setupRecovery ? { setupRecovery } : {}) },
        };
      }
    },
  } as any;
}
