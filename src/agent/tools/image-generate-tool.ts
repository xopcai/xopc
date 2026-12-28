import { randomBytes } from 'node:crypto';
import { readWorkspaceFile, writeWorkspaceFile } from '../sandbox/fileAccess.js';
import path from 'node:path';
import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import type { Config } from '../../config/schema.js';
import { getAgentDefaultImageGenerationModelConfig } from '../../config/schema.js';
import { applyAigcComplianceToMediaBuffer } from '../../compliance/aigc-metadata.js';
import { resolveCompliancePolicy } from '../../compliance/profiles.js';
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
  formatImageCapabilitiesSummary,
  resolveImageModelCapabilities,
} from '../image/generation/option-adapter.js';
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
import { readMediaBuffer } from '../../media/store.js';
import { tryParseMediaUri } from '../../media/uri.js';
import { buildOutboundMediaMetadata, persistToolMedia } from './tool-media.js';
import {
  buildSharedImageGenerationProperties,
  IMAGE_BACKGROUNDS,
  IMAGE_OUTPUT_FORMATS,
  IMAGE_QUALITIES,
  IMAGE_RESOLUTIONS,
} from './image-generation-contract.js';
import { isExternalMessagingChannel } from '../../channels/internal-outbound.js';
import { buildCapabilityPlansForConfig } from '../../capabilities/readiness/index.js';
import type { MessageBus } from '../../infra/bus/index.js';

const DEFAULT_COUNT = 1;
const MAX_COUNT = 9;
const ALLOWED_QUALITIES: ImageGenerationQuality[] = [...IMAGE_QUALITIES];
const ALLOWED_OUTPUT_FORMATS: ImageGenerationOutputFormat[] = [...IMAGE_OUTPUT_FORMATS];
const ALLOWED_BACKGROUNDS: ImageGenerationBackground[] = [...IMAGE_BACKGROUNDS];
const ALLOWED_RESOLUTIONS: ImageGenerationResolution[] = [...IMAGE_RESOLUTIONS];

const ImageGenerateToolSchema = Type.Object({
  action: Type.Optional(Type.Union([Type.Literal('generate'), Type.Literal('inspect'), Type.Literal('list')])),
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 100, description: 'Optional short title or filename hint.' })),
  ...buildSharedImageGenerationProperties(MAX_COUNT),
  model: Type.Optional(Type.String({ description: 'Optional provider/model override.' })),
  filename: Type.Optional(Type.String({ description: 'Optional basename hint for saved files.' })),
  size: Type.Optional(Type.String({ description: 'Optional pixel size (e.g. 1024x1024).' })),
  imageUri: Type.Optional(Type.String({ description: 'Reference media:// URI, workspace path, or data:image/... URL for editing.' })),
  inputImages: Type.Optional(
    Type.Array(
      Type.Object({
        source: Type.String({ description: 'media:// URI, workspace-relative path, or data:image/... URL.' }),
      }),
      { description: 'Reference images for edit mode.' },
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
    if (/^media:\/\//i.test(trimmed)) {
      const parsed = tryParseMediaUri(trimmed);
      if (!parsed) throw new ToolInputError('Invalid media:// URI in inputImages[].source.');
      let loaded: { buffer: Buffer; path: string };
      try {
        loaded = await readMediaBuffer(parsed.id, parsed.bucket);
      } catch (e) {
        const em = e instanceof Error ? e.message : String(e);
        throw new ToolInputError(`inputImages[].source media not readable: ${em}`);
      }
      const mimeType = mimeTypeFromFileName(loaded.path) ?? sniffImageMimeType(loaded.buffer).mimeType;
      out.push({ buffer: loaded.buffer, mimeType, fileName: path.basename(loaded.path) });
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
  getConfig?: () => Config | undefined;
  workspace: string;
  agentId: string;
  bus?: MessageBus;
  allowUnconfigured?: boolean;
  getContext?: () => { channel: string; chatId: string; metadata?: Record<string, unknown> } | null;
}): AgentTool<any, Record<string, unknown>> | null {
  const resolveCfg = () => options.getConfig?.() ?? options.config;
  const initialModelConfig = resolveImageGenerationModelConfigForTool({
    cfg: resolveCfg(),
    agentId: options.agentId,
  });
  if (!initialModelConfig && !options.allowUnconfigured) {
    return null;
  }

  const primaryRef = initialModelConfig?.primary;
  const capabilities = resolveImageModelCapabilities(primaryRef);
  const capabilitySummary = capabilities ? formatImageCapabilitiesSummary(capabilities) : '';
  const modelHint = primaryRef
    ? ` with ${primaryRef}${capabilitySummary ? ` (${capabilitySummary})` : ''}`
    : '';

  return {
    name: 'image_generation',
    label: 'Image Generation',
    description:
      `Generate or edit images${modelHint}. Omit optional params (quality, resolution, outputFormat, background, aspectRatio) unless requested and supported; use action="list" to inspect providers. Saves under workspace/media/generated/ and attaches images directly to the reply—do not call send_media.`,
    parameters: ImageGenerateToolSchema,
    async execute(
      _toolCallId: string,
      args: Record<string, unknown>,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      const params = args as Record<string, unknown>;
      const action = (readStringParam(params, 'action') || 'generate').toLowerCase();
      const currentCfg = resolveCfg();
      const currentModelConfig = resolveImageGenerationModelConfigForTool({
        cfg: currentCfg,
        agentId: options.agentId,
      }) ?? initialModelConfig;
      if (action === 'list' || action === 'inspect') {
        const providers = listImageGenerationProvidersSummary();
        const activeRef = currentModelConfig?.primary ?? null;
        const activeCapabilities = resolveImageModelCapabilities(activeRef);
        const lines = providers.flatMap((p) => [
          `${p.id}${p.defaultModel ? ` (default ${p.defaultModel})` : ''}`,
          `  models: ${p.models.join(', ')}`,
        ]);
        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          details: {
            configured: Boolean(activeRef),
            modelRef: activeRef,
            ...(activeCapabilities ? { capabilities: activeCapabilities } : {}),
            providers,
          },
        };
      }
      if (action !== 'generate') {
        return {
          content: [{ type: 'text', text: 'action must be "generate", "inspect", or "list".' }],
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
      if (!currentModelConfig && !modelOverride) {
        const msg = 'No image generation model is configured.';
        const setupRecovery = buildSetupRecoveryHint({
          scene: 'models',
          capability: 'image-generation',
          reason: msg,
          resumeObjective: prompt,
        });
        return {
          content: [{
            type: 'text',
            text: `Image generation failed: ${msg}\n${setupRecovery.nextAction}`,
          }],
          details: { error: 'generation_failed', reason: 'config', setupRecovery },
        };
      }

      const effectiveCfg = currentModelConfig
        ? (applyImageGenerationModelConfigDefaults(currentCfg, currentModelConfig) ?? currentCfg)
        : currentCfg;

      const filename = readStringParam(params, 'filename') ?? readStringParam(params, 'title');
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
        const imageUri = readStringParam(params, 'imageUri');
        const sources = [
          ...((params.inputImages as Array<{ source: string }>) ?? []),
          ...(imageUri ? [{ source: imageUri }] : []),
        ];
        inputImages = await loadInputImages({
          workspace: options.workspace,
          sources,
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
          ...(currentModelConfig ? { modelConfig: currentModelConfig } : {}),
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
          ...(currentModelConfig?.timeoutMs ? { timeoutMs: currentModelConfig.timeoutMs } : {}),
          ...(currentModelConfig?.autoProviderFallback
            ? { autoProviderFallback: true }
            : {}),
        });

        const compliancePolicy = resolveCompliancePolicy(effectiveCfg);
        const batchId = randomBytes(8).toString('hex');
        const labeledImages = result.images.map((image, index) => ({
          ...image,
          buffer: applyAigcComplianceToMediaBuffer(image.buffer, image.mimeType, {
            policy: compliancePolicy,
            produceId: `image:${batchId}:${index}`,
            isCloudOrigin: result.provider === 'xopc-cloud',
            contentProducerOverride: result.provider,
          }).buffer,
        }));

        const paths = await saveGeneratedImages({
          workspace: options.workspace,
          images: labeledImages,
          ...(filename ? { filenameHint: filename } : {}),
        });

        const workspaceRelativePaths = paths.map((p) =>
          path.relative(options.workspace, p).split(path.sep).join('/'),
        );
        const media = await Promise.all(
          labeledImages.map((image, index) =>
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
          for (let index = 0; index < labeledImages.length; index += 1) {
            const image = labeledImages[index]!;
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
          'Generated images are attached directly to the reply automatically.',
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
