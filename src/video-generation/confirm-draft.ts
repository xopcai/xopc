import { createHash } from 'node:crypto';
import { basename } from 'node:path';

import {
  isVideoDurationSupported,
  VIDEO_IMAGE_MAX_BYTES,
  VIDEO_MODEL_REFS,
  VIDEO_RESOLUTIONS,
  WAN_VIDEO_MODEL_REF,
  type VideoGenerationJob,
} from '@xopcai/gateway-contract';
import { z } from 'zod';

import { stripEnvelopeTimestampPrefix } from '../channels/envelope-timestamp.js';
import { readMediaReference } from '../media/media-reference.js';
import { tryParseMediaUri } from '../media/uri.js';
import { getCurrentTranscriptId } from '../storage/sqlite/session-repository.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { getVideoDraft } from './drafts.js';
import { getAvailableVideoModelRefs, getVideoProvider } from './providers.js';
import { enqueueVideoJob, getVideoJob } from './repository.js';
import { getVideoModelDefinition } from './settings.js';

const VIDEO_DRAFT_CONFIRMATION_RE =
  /^(就按这个生成|确认生成视频|确认生成|confirm video generation|generate this video)[。！.!]?$/iu;

const modelSchema = z.enum(VIDEO_MODEL_REFS);
const draftRequestSchema = z.object({
  id: z.string().uuid(),
  modelRef: modelSchema.default(WAN_VIDEO_MODEL_REF),
  transcriptId: z.string().min(1).max(128),
  prompt: z.string().trim().min(1).max(1_000),
  duration: z.coerce.number().int(),
  ratio: z.enum(['16:9', '9:16', 'adaptive']),
  resolution: z.enum(VIDEO_RESOLUTIONS),
  imageUri: z.string().startsWith('media://').max(512).nullable(),
});

export function isVideoDraftConfirmationText(text: string): boolean {
  return VIDEO_DRAFT_CONFIRMATION_RE.test(stripEnvelopeTimestampPrefix(text).trim());
}

export function hasPendingVideoDraft(conversationId: string, transcriptId?: string | null): boolean {
  const activeTranscriptId = transcriptId ?? getCurrentTranscriptId(conversationId);
  if (!activeTranscriptId) return false;
  const draft = getVideoDraft(conversationId, activeTranscriptId);
  return Boolean(draft && !getVideoJob(conversationId, draft.id));
}

export function detectVideoImageMime(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

export type ConfirmVideoDraftResult =
  | { ok: true; job: VideoGenerationJob }
  | { ok: false; status: 400 | 404 | 409 | 429 | 503; code: string; message: string };

export async function confirmPendingVideoDraft(options: {
  conversationId: string;
  transcriptId?: string;
  expected?: { id: string; revision: number };
  resolveImageUri?: (imageUri: string) => Promise<{ bytes: Buffer; imageName: string }>;
}): Promise<ConfirmVideoDraftResult> {
  const { conversationId, expected } = options;
  const transcriptId = options.transcriptId ?? getCurrentTranscriptId(conversationId);
  if (!transcriptId) {
    return { ok: false, status: 404, code: 'conversation_not_found', message: 'Conversation not found' };
  }

  const draft = getVideoDraft(conversationId, transcriptId);
  if (!draft || getVideoJob(conversationId, draft.id)) {
    if (expected) {
      return {
        ok: false,
        status: 409,
        code: 'draft_changed',
        message: 'The video draft changed. Review the current version before generating.',
      };
    }
    return {
      ok: false,
      status: 404,
      code: 'no_draft',
      message: 'There is no pending video draft to confirm.',
    };
  }

  if (expected && (draft.id !== expected.id || draft.revision !== expected.revision)) {
    return {
      ok: false,
      status: 409,
      code: 'draft_changed',
      message: 'The video draft changed. Review the current version before generating.',
    };
  }

  const parsed = draftRequestSchema.safeParse(draft);
  if (!parsed.success) {
    return { ok: false, status: 400, code: 'invalid_settings', message: 'Invalid video settings' };
  }

  const { imageUri, modelRef, ...request } = parsed.data;
  const model = getVideoModelDefinition(modelRef);
  const hasImage = Boolean(imageUri);
  if (
    !isVideoDurationSupported(model, request.duration)
    || !model.resolutions.includes(request.resolution)
    || (hasImage && !model.imageRatios.includes(request.ratio))
  ) {
    return {
      ok: false,
      status: 400,
      code: 'unsupported_settings',
      message: 'The selected model does not support these video settings',
    };
  }

  let bytes: Buffer | undefined;
  let imageName: string | null = null;
  if (imageUri) {
    try {
      if (options.resolveImageUri) {
        const resolved = await options.resolveImageUri(imageUri);
        bytes = resolved.bytes;
        imageName = resolved.imageName;
      } else {
        const loaded = await readMediaReference(imageUri, VIDEO_IMAGE_MAX_BYTES);
        bytes = loaded.buffer;
        imageName = tryParseMediaUri(imageUri)?.id ?? basename(loaded.path);
      }
    } catch {
      return {
        ok: false,
        status: 400,
        code: 'invalid_image',
        message: 'Reference image is unavailable in this conversation or exceeds 5 MiB',
      };
    }
  }

  const mime = bytes && detectVideoImageMime(bytes);
  if (bytes && !mime) {
    return { ok: false, status: 400, code: 'invalid_image_mime', message: 'Reference image must be PNG, JPEG or WebP' };
  }
  if (bytes && (model.provider === 'volcengine-ark' || modelRef.startsWith('xopc-cloud/video-seedance'))) {
    const { default: sharp } = await import('sharp');
    const size = await sharp(bytes, { limitInputPixels: 36_000_000 }).metadata().catch(() => undefined);
    const width = size?.autoOrient.width ?? 0;
    const height = size?.autoOrient.height ?? 0;
    if (width < 300 || height < 300 || width > 6_000 || height > 6_000 || width / height < 0.4 || width / height > 2.5) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_image_dimensions',
        message: 'Seedance requires a readable image with sides of 300–6000 px and an aspect ratio of 0.4–2.5',
      };
    }
  }

  if (!getAvailableVideoModelRefs().includes(modelRef)) {
    return { ok: false, status: 503, code: 'model_unavailable', message: 'XOPC Cloud video model is unavailable' };
  }
  const provider = getVideoProvider(modelRef);
  if (!(await provider.resolveKey().catch(() => undefined))) {
    return { ok: false, status: 503, code: 'credentials_missing', message: `Connect ${provider.name} on the Gateway` };
  }

  const hash = createHash('sha256').update(JSON.stringify({ ...request, imageName }));
  if (bytes) hash.update(bytes);
  const requestHash = hash.digest('hex');

  const result = runSqliteWriteTransaction(() => {
    const latest = getVideoDraft(conversationId, transcriptId);
    if (latest?.id !== draft.id || latest.revision !== draft.revision) {
      return { error: 'draft_changed' } as const;
    }
    return enqueueVideoJob(
      conversationId,
      { ...request, modelRef, imageName },
      requestHash,
      bytes && mime ? { bytes, mime } : undefined,
      draft,
    );
  });

  if (result.error === 'draft_changed') {
    return {
      ok: false,
      status: 409,
      code: 'draft_changed',
      message: 'The video draft changed. Review the current version before generating.',
    };
  }
  if (result.error === 'budget_exhausted') {
    return {
      ok: false,
      status: 429,
      code: 'budget_exhausted',
      message: 'The Gateway video generation budget for today has been reached.',
    };
  }
  if (result.error === 'queue_full') {
    return {
      ok: false,
      status: 429,
      code: 'queue_full',
      message: 'The video queue is full. Try again after a task completes.',
    };
  }
  if (result.error === 'model_changed') {
    return {
      ok: false,
      status: 409,
      code: 'model_changed',
      message: 'The video model changed. Review the updated model before submitting.',
    };
  }
  if (result.error || !result.job) {
    return {
      ok: false,
      status: 409,
      code: result.error ?? 'conflict',
      message: 'The conversation or video request changed. Review the current request and try again.',
    };
  }
  return { ok: true, job: result.job };
}

export function formatVideoDraftConfirmationReply(inputText: string, result: ConfirmVideoDraftResult): string {
  const zh = /[\u4e00-\u9fff]/.test(inputText);
  if (result.ok) {
    return zh
      ? '已确认视频草稿并开始生成，完成后会自动发给你。'
      : 'Video generation confirmed and queued. I will send the video here once it is ready.';
  }
  if (zh) {
    switch (result.code) {
      case 'credentials_missing':
        return '当前视频模型尚未配置凭证，请先在「模型与能力」中完成连接后再确认生成。';
      case 'budget_exhausted':
        return '今日视频生成预算已达上限，暂时无法提交新的视频任务。';
      case 'queue_full':
        return '视频生成队列已满，请等当前任务完成后再试。';
      case 'draft_changed':
      case 'model_changed':
        return '视频草稿或模型设置已发生变化，请确认最新版本后再生成。';
      default:
        return `暂时无法启动视频生成：${result.message}`;
    }
  }
  return `Could not start video generation: ${result.message}`;
}
