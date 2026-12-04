import { readFile, stat } from 'node:fs/promises';

import { imageFileExtensionForMimeType } from '../agent/image/generation/image-assets.js';
import { isExternalMessagingChannel } from '../channels/internal-outbound.js';
import type { OutboundMessage } from '../channels/transport-types.js';
import { getImageJob, parseImageJobArtifacts } from '../image-generation/repository.js';
import { musicArtifactPath } from '../music-generation/artifact.js';
import { getMusicJob } from '../music-generation/repository.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { getConversationRouting } from '../storage/sqlite/conversation-repository.js';
import { DurableState } from '../storage/sqlite/durable-state.js';
import { getSessionMetadata } from '../storage/sqlite/session-repository.js';
import { createLogger } from '../utils/logger.js';
import { videoArtifactPath } from '../video-generation/artifact.js';
import { getVideoJob } from '../video-generation/repository.js';
import {
  onMediaGenerationChanged,
  type MediaGenerationChangeEvent,
  type MediaGenerationKind,
} from './generation-changes.js';
import { readMediaBuffer } from './store.js';
import { tryParseMediaUri } from './uri.js';

const log = createLogger('MediaGenerationDelivery');
const deliveredJobs = new DurableState<Record<string, number>>('media-generation-delivered');

const MAX_EXTERNAL_AUDIO_BYTES = 24 * 1024 * 1024;
const MAX_EXTERNAL_IMAGE_BYTES = 24 * 1024 * 1024;
const MAX_EXTERNAL_VIDEO_BYTES = 45 * 1024 * 1024;
const MAX_STORED_RECEIPTS_PER_SESSION = 200;

export interface MediaGenerationDeliveryDeps {
  publishRealtime?: (topic: string, event: string, data: Record<string, unknown>) => void;
  deliverOutbound?: (message: OutboundMessage) => Promise<void>;
}

function isTerminalPhase(phase: MediaGenerationChangeEvent['phase']): phase is 'completed' | 'failed' | 'submission_unknown' {
  return phase === 'completed' || phase === 'failed' || phase === 'submission_unknown';
}

function sanitizeFileName(raw: string, fallback: string, ext: string): string {
  const cleaned = raw.trim().replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').slice(0, 60).trim();
  return `${cleaned || fallback}.${ext}`;
}

function isDelivered(conversationId: string, key: string): boolean {
  const map = deliveredJobs.get(conversationId);
  return Boolean(map && typeof map[key] === 'number');
}

function markDelivered(conversationId: string, key: string): void {
  deliveredJobs.update(conversationId, current => {
    const next: Record<string, number> = { ...(current ?? {}), [key]: Date.now() };
    const entries = Object.entries(next);
    const trimmed = entries.length <= MAX_STORED_RECEIPTS_PER_SESSION
      ? next
      : Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_STORED_RECEIPTS_PER_SESSION));
    return { value: trimmed, result: undefined };
  });
}

function formatFailureMessage(
  kind: MediaGenerationKind,
  phase: 'failed' | 'submission_unknown',
  title: string | undefined,
  error: string | null | undefined,
): string {
  const zh = Boolean(title && /[\u4e00-\u9fff]/.test(title)) || Boolean(error && /[\u4e00-\u9fff]/.test(error));
  const kindZh = kind === 'music' ? '音乐' : kind === 'video' ? '视频' : '图片';
  const kindEn = kind === 'music' ? 'Music' : kind === 'video' ? 'Video' : 'Image';
  const label = title ? `「${title}」` : '';
  const enLabel = title ? ` "${title}"` : '';
  if (phase === 'submission_unknown') {
    return zh
      ? `${kindZh}${label}的提交结果待确认，服务商可能已受理请求，请稍后核对后再决定是否重新生成。`
      : `${kindEn}${enLabel} submission could not be confirmed. The provider may have accepted it; check before retrying.`;
  }
  const reason = error?.trim();
  if (zh) {
    return reason
      ? `${kindZh}${label}生成失败：${reason}`
      : `${kindZh}${label}生成失败，请稍后重试。`;
  }
  return reason
    ? `${kindEn}${enLabel} generation failed: ${reason}`
    : `${kindEn}${enLabel} generation failed.`;
}

async function readLocalFileWithCap(filePath: string, maxBytes: number): Promise<{ buffer?: Buffer; tooLarge: boolean; sizeBytes?: number }> {
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile() || info.size <= 0) return { tooLarge: false };
  if (info.size > maxBytes) return { tooLarge: true, sizeBytes: info.size };
  const buffer = await readFile(filePath);
  return { buffer, tooLarge: false, sizeBytes: info.size };
}

export class MediaGenerationDeliveryService {
  private unsubscribe?: () => void;
  private readonly inFlight = new Set<string>();
  private readonly pendingTasks = new Set<Promise<void>>();

  constructor(private readonly deps: MediaGenerationDeliveryDeps) {}

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = onMediaGenerationChanged((conversationId, transcriptId, event) => {
      if (!event) return;
      const task = this.handleChange(conversationId, transcriptId, event)
        .catch(err => {
          log.warn(
            { err, conversationId, transcriptId, kind: event.kind, jobId: event.jobId, phase: event.phase },
            `Media generation delivery failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        })
        .finally(() => {
          this.pendingTasks.delete(task);
        });
      this.pendingTasks.add(task);
    });
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    await Promise.allSettled([...this.pendingTasks]);
  }

  private async handleChange(
    conversationId: string,
    _transcriptId: string,
    event: MediaGenerationChangeEvent,
  ): Promise<void> {
    if (!isXopcDatabaseOpen()) return;
    const session = getSessionMetadata(conversationId);
    if (!session) return;

    // Web and mobile sessions render rich interactive cards natively; push a realtime refresh
    // on terminal or draft updates instead of sending duplicate plain-file messages.
    if (session.sourceChannel === 'webchat') {
      if (event.phase === 'draft' || isTerminalPhase(event.phase)) {
        this.deps.publishRealtime?.('sessions', 'session.updated', {
          key: conversationId,
          conversationId,
        });
      }
      return;
    }

    const terminalPhase = event.phase;
    if (!isExternalMessagingChannel(session.sourceChannel) || !isTerminalPhase(terminalPhase)) {
      return;
    }
    if (!this.deps.deliverOutbound) return;

    const deliveryKey = `${event.kind}:${event.jobId}`;
    const lockKey = `${conversationId}:${deliveryKey}`;
    if (this.inFlight.has(lockKey) || isDelivered(conversationId, deliveryKey)) return;

    const routing = getConversationRouting(conversationId);
    const channel = routing?.source || session.sourceChannel;
    const chatId = routing?.peerId || session.sourceChatId;
    if (!channel || !chatId) return;

    const baseMetadata: Record<string, unknown> = {
      conversationId,
      ...(routing?.accountId ? { accountId: routing.accountId } : {}),
      ...(routing?.threadId ? { threadId: routing.threadId } : {}),
    };

    this.inFlight.add(lockKey);
    try {
      if (isDelivered(conversationId, deliveryKey)) return;
      const messages = await this.buildExternalMessages(
        conversationId,
        { ...event, phase: terminalPhase },
        channel,
        chatId,
        baseMetadata,
      );
      if (messages.length === 0) return;
      for (const msg of messages) {
        await this.deps.deliverOutbound(msg);
      }
      markDelivered(conversationId, deliveryKey);
      log.info(
        { conversationId, channel, kind: event.kind, jobId: event.jobId, phase: event.phase, messageCount: messages.length },
        `Delivered ${event.kind} generation ${event.phase} result to ${channel}`,
      );
    } finally {
      this.inFlight.delete(lockKey);
    }
  }

  private async buildExternalMessages(
    conversationId: string,
    event: MediaGenerationChangeEvent & { phase: 'completed' | 'failed' | 'submission_unknown' },
    channel: string,
    chatId: string,
    baseMetadata: Record<string, unknown>,
  ): Promise<OutboundMessage[]> {
    if (event.kind === 'music') {
      const job = getMusicJob(conversationId, event.jobId);
      if (!job) return [];
      if (event.phase !== 'completed') {
        return [{
          channel,
          chat_id: chatId,
          content: formatFailureMessage('music', event.phase, job.title, job.error),
          metadata: baseMetadata,
        }];
      }
      const loaded = await readLocalFileWithCap(musicArtifactPath(job.id), MAX_EXTERNAL_AUDIO_BYTES);
      if (loaded.tooLarge || !loaded.buffer) {
        return [{
          channel,
          chat_id: chatId,
          content: `音乐「${job.title}」已生成完成，但音频文件超过当前渠道传输限制，请在 xopc Web 或桌面端播放下载。`,
          metadata: baseMetadata,
        }];
      }
      return [{
        channel,
        chat_id: chatId,
        content: job.title,
        mediaUrl: `data:audio/mpeg;base64,${loaded.buffer.toString('base64')}`,
        mediaType: 'audio',
        metadata: { ...baseMetadata, fileName: sanitizeFileName(job.title, 'music', 'mp3') },
      }];
    }

    if (event.kind === 'video') {
      const job = getVideoJob(conversationId, event.jobId);
      if (!job) return [];
      if (event.phase !== 'completed') {
        return [{
          channel,
          chat_id: chatId,
          content: formatFailureMessage('video', event.phase, undefined, job.error),
          metadata: baseMetadata,
        }];
      }
      const loaded = await readLocalFileWithCap(videoArtifactPath(job.id), MAX_EXTERNAL_VIDEO_BYTES);
      if (loaded.tooLarge || !loaded.buffer) {
        const sizeMb = loaded.sizeBytes ? `${(loaded.sizeBytes / (1024 * 1024)).toFixed(1)} MB` : '';
        return [{
          channel,
          chat_id: chatId,
          content: sizeMb
            ? `视频已生成完成（${sizeMb}），超过当前渠道直接发送上限，请在 xopc Web 或桌面端查看和下载。`
            : '视频已生成完成，请在 xopc Web 或桌面端查看和下载。',
          metadata: baseMetadata,
        }];
      }
      return [{
        channel,
        chat_id: chatId,
        content: '',
        mediaUrl: `data:video/mp4;base64,${loaded.buffer.toString('base64')}`,
        mediaType: 'video',
        metadata: { ...baseMetadata, fileName: sanitizeFileName('generated-video', 'video', 'mp4') },
      }];
    }

    const job = getImageJob(conversationId, event.jobId);
    if (!job) return [];
    if (event.phase !== 'completed') {
      return [{
        channel,
        chat_id: chatId,
        content: formatFailureMessage('image', event.phase, job.title, job.error),
        metadata: baseMetadata,
      }];
    }
    const artifacts = parseImageJobArtifacts(job.artifacts_json);
    const messages: OutboundMessage[] = [];
    for (let i = 0; i < artifacts.length; i++) {
      const artifact = artifacts[i]!;
      const parsed = tryParseMediaUri(artifact.mediaUri);
      if (!parsed) continue;
      const loaded = await readMediaBuffer(parsed.id, parsed.bucket).catch(() => null);
      if (!loaded || loaded.buffer.length === 0 || loaded.buffer.length > MAX_EXTERNAL_IMAGE_BYTES) continue;
      const ext = imageFileExtensionForMimeType(artifact.mimeType);
      messages.push({
        channel,
        chat_id: chatId,
        content: i === 0 ? job.title : '',
        mediaUrl: `data:${artifact.mimeType};base64,${loaded.buffer.toString('base64')}`,
        mediaType: 'photo',
        metadata: { ...baseMetadata, fileName: sanitizeFileName(job.title, `image-${i + 1}`, ext) },
      });
    }
    if (messages.length === 0) {
      return [{
        channel,
        chat_id: chatId,
        content: `图片「${job.title}」已生成完成，但未能直接发送附件，请在 xopc Web 或桌面端查看。`,
        metadata: baseMetadata,
      }];
    }
    return messages;
  }
}
