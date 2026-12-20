import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { AgentToolsFactory } from '../../agent/tools/factory.js';
import type { OutboundMessage } from '../../channels/transport-types.js';
import { ConfigSchema } from '../../config/schema.js';
import { NextTurnSuggestionService } from '../../gateway/next-turn-suggestions/service.js';
import { saveImageArtifact } from '../../image-generation/artifact.js';
import { claimImageJob, enqueueImageJob, updateImageJob } from '../../image-generation/repository.js';
import type { MessageBus } from '../../infra/bus/index.js';
import { musicArtifactPath } from '../../music-generation/artifact.js';
import { claimMusicJob, enqueueMusicJob, updateMusicJob } from '../../music-generation/repository.js';
import {
  claimNextSessionInput,
  closeXopcDatabase,
  finishSessionInputRun,
  getCurrentTranscriptId,
  insertSessionInput,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { confirmPendingVideoDraft, isVideoDraftConfirmationText } from '../../video-generation/confirm-draft.js';
import { prepareVideoDraft } from '../../video-generation/drafts.js';
import { MediaGenerationDeliveryService } from '../generation-delivery.js';
import { buildMediaGenerationContextPrompt } from '../generation-prompt-context.js';

function createFactory(dir: string, currentContext: { channel: string; chatId: string; conversationId: string } | null = null) {
  return new AgentToolsFactory({
    workspace: dir,
    bus: {} as MessageBus,
    getCurrentContext: () => currentContext,
    getConfig: () => ConfigSchema.parse({}),
    getPrimaryModel: () => ({ provider: 'test', id: 'fast', input: ['text'] }) as never,
  });
}

describe('unified media generation across channels', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-unified-media-'));
    vi.stubEnv('XOPC_STATE_DIR', dir);
    vi.stubEnv('XOPC_LOG_FILE', 'false');
    resetXopcDatabaseSingletonForTest();
    const catalog = initializeTestAgentCatalog();
    const { defaults, revision } = catalog.getSettings();
    catalog.updateDefaults({
      ...defaults,
      models: {
        ...defaults.models,
        imageGeneration: { primary: 'openai/gpt-image-1', fallbacks: [] },
      },
    }, revision);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('registers async media tools and hides duplicate image_generate across webchat, telegram, and weixin chat sessions', () => {
    for (const channel of ['webchat', 'telegram', 'weixin']) {
      const conv = createConversation({
        agentId: 'main',
        sourceChannel: channel,
        sourceChatId: `${channel}-user-1`,
      }, dir);
      const factory = createFactory(dir, { channel, chatId: `${channel}-user-1`, conversationId: conv.key });
      const names = factory.createCoreTools({ conversationId: conv.key, agentId: 'main' }).map(tool => tool.name);
      expect(names).toEqual(expect.arrayContaining(['image_generation', 'music_generation', 'video_draft']));
      expect(names).not.toContain('image_generate');
    }
  });

  it('keeps synchronous image_generation and omits async media tools for cli, cron, heartbeat, and automationSetup sessions', () => {
    const cases = [
      createConversation({ agentId: 'main', sourceChannel: 'cli', sessionType: 'chat' }, dir),
      createConversation({ agentId: 'main', sourceChannel: 'webchat', sessionType: 'cron' }, dir),
      createConversation({ agentId: 'main', sourceChannel: 'webchat', sessionType: 'heartbeat' }, dir),
      createConversation({ agentId: 'main', sourceChannel: 'webchat', sessionType: 'chat', customData: { automationSetup: true } }, dir),
    ];
    for (const conv of cases) {
      const factory = createFactory(dir);
      const names = factory.createCoreTools({ conversationId: conv.key, agentId: 'main' }).map(tool => tool.name);
      expect(names).toContain('image_generation');
      expect(names).not.toContain('image_generate');
      expect(names).not.toContain('music_generation');
      expect(names).not.toContain('video_draft');
    }
  });

  it('matches video draft confirmation phrases (including envelope timestamps) and confirms pending drafts on the backend', async () => {
    expect(isVideoDraftConfirmationText('就按这个生成')).toBe(true);
    expect(isVideoDraftConfirmationText('[2026-12-04 16:50 CST] 就按这个生成。')).toBe(true);
    expect(isVideoDraftConfirmationText('Confirm video generation!')).toBe(true);
    expect(isVideoDraftConfirmationText('就按这个生成，顺便改竖屏')).toBe(false);

    vi.stubEnv('DASHSCOPE_API_KEY', 'sk-test-video-key');
    const conv = createConversation({
      agentId: 'main',
      sourceChannel: 'telegram',
      sourceChatId: 'tg-1001',
    }, dir);
    const draft = prepareVideoDraft(conv.key, {
      action: 'create',
      prompt: 'A quiet lantern floating over a mountain lake at dusk',
      summary: '山湖黄昏漂浮的灯笼',
    });
    expect(draft.id).toBeTruthy();

    const first = await confirmPendingVideoDraft({ conversationId: conv.key });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.job.id).toBe(draft.id);
      expect(first.job.state).toBe('queued');
    }

    const replay = await confirmPendingVideoDraft({ conversationId: conv.key });
    expect(replay.ok).toBe(false);
    if (!replay.ok) {
      expect(replay.code).toBe('no_draft');
    }
  });

  it('delivers terminal media results to external channels idempotently and refreshes webchat via realtime without duplicate files', async () => {
    vi.stubEnv('MUREKA_CN_API_KEY', 'mureka-test-key');
    const delivered: OutboundMessage[] = [];
    const realtimeEvents: Array<{ topic: string; event: string; data: Record<string, unknown> }> = [];
    const service = new MediaGenerationDeliveryService({
      publishRealtime: (topic, event, data) => {
        realtimeEvents.push({ topic, event, data });
      },
      deliverOutbound: async (msg) => {
        delivered.push(msg);
      },
    });
    service.start();

    try {
      // 1) External channel (telegram): completed music + failed image
      const tg = createConversation({
        agentId: 'main',
        sourceChannel: 'telegram',
        sourceChatId: 'tg-chat-9',
        routing: {
          agentId: 'main',
          source: 'telegram',
          accountId: 'personal',
          peerKind: 'direct',
          peerId: 'tg-chat-9',
        },
      }, dir);
      const tgTranscript = tg.transcriptId!;

      const musicRes = await enqueueMusicJob(tg.key, tgTranscript, 'tool-music-1', {
        title: '晚风轻拂',
        mode: 'instrumental',
        prompt: 'warm acoustic guitar and soft lo-fi beat',
      });
      expect(musicRes.job).toBeDefined();
      const musicClaimed = claimMusicJob();
      expect(musicClaimed?.row.id).toBe(musicRes.job!.id);

      const mp3Path = musicArtifactPath(musicRes.job!.id);
      mkdirSync(dirname(mp3Path), { recursive: true });
      writeFileSync(mp3Path, Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]));
      updateMusicJob(musicRes.job!.id, musicClaimed!.token, 'completed', { durationMs: 92_000 });

      const imgRes = enqueueImageJob(tg.key, tgTranscript, 'tool-img-1', {
        title: '星空下的猫',
        prompt: 'A cat looking at the milky way',
        model: 'openai/gpt-image-1',
      });
      const imgClaimed = claimImageJob();
      updateImageJob(imgRes.job!.id, imgClaimed!.token, 'failed', {
        error: 'Rate limit exceeded',
        errorCode: 'provider_rate_limited',
      });

      // 2) Webchat: completed image triggers realtime refresh, never deliverOutbound
      const web = createConversation({ agentId: 'main', sourceChannel: 'webchat' }, dir);
      const webImg = enqueueImageJob(web.key, web.transcriptId!, 'tool-web-img', {
        title: 'Morning Coffee',
        prompt: 'Minimalist ceramic cup on oak table',
        model: 'openai/gpt-image-1',
      });
      const webClaimed = claimImageJob();
      const uri = await saveImageArtifact(webImg.job!.id, 0, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]), 'image/png');
      updateImageJob(webImg.job!.id, webClaimed!.token, 'completed', {
        artifacts: [{ index: 0, mediaUri: uri, mimeType: 'image/png' }],
      });

      await service.stop();

      expect(delivered).toHaveLength(2);
      const audioMsg = delivered.find(m => m.mediaType === 'audio');
      const errorMsg = delivered.find(m => !m.mediaType);
      expect(audioMsg).toMatchObject({
        channel: 'telegram',
        chat_id: 'tg-chat-9',
        mediaType: 'audio',
        content: '晚风轻拂',
        metadata: expect.objectContaining({ accountId: 'personal', conversationId: tg.key }),
      });
      expect(audioMsg?.mediaUrl).toMatch(/^data:audio\/mpeg;base64,/);

      expect(errorMsg).toMatchObject({
        channel: 'telegram',
        chat_id: 'tg-chat-9',
      });
      expect(errorMsg?.content).toContain('星空下的猫');
      expect(errorMsg?.content).toContain('Rate limit exceeded');

      expect(realtimeEvents.some(e => e.event === 'session.updated' && e.data.conversationId === web.key)).toBe(true);
    } finally {
      await service.stop();
    }
  });

  it('builds silent dynamic media context for the Agent without polluting transcript history', async () => {
    vi.stubEnv('MUREKA_CN_API_KEY', 'mureka-test-key');
    const conv = createConversation({ agentId: 'main', sourceChannel: 'webchat' }, dir);
    const transcriptId = conv.transcriptId!;

    expect(buildMediaGenerationContextPrompt(conv.key)).toBe('');

    const imgRes = enqueueImageJob(conv.key, transcriptId, 'ctx-img-1', {
      title: 'Cyberpunk Alley',
      prompt: 'Neon rainy alley at midnight',
      model: 'openai/gpt-image-1',
    });
    const claimed = claimImageJob();
    updateImageJob(imgRes.job!.id, claimed!.token, 'failed', {
      error: 'Content safety policy blocked this prompt',
      errorCode: 'provider_rejected',
    });

    prepareVideoDraft(conv.key, {
      action: 'create',
      prompt: 'Slow drone shot over autumn forest',
      summary: '航拍秋日森林',
    });

    const contextPrompt = buildMediaGenerationContextPrompt(conv.key);
    expect(contextPrompt).toContain('## Recent Media Generation Status');
    expect(contextPrompt).toContain('[image] v1 "Cyberpunk Alley"');
    expect(contextPrompt).toContain('failed');
    expect(contextPrompt).toContain('errorCode=provider_rejected');
    expect(contextPrompt).toContain('[video draft]');
    expect(contextPrompt).toContain('awaiting user confirmation');
  });

  it('recomputes next-turn suggestions when an image_generation job transitions from pending to failed/completed', async () => {
    const conv = createConversation({ agentId: 'main', sourceChannel: 'webchat' }, dir);
    const transcriptId = getCurrentTranscriptId(conv.key)!;
    const runId = randomUUID();

    insertSessionInput({
      id: randomUUID(),
      conversationId: conv.key,
      clientMessageId: randomUUID(),
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      expectedTranscriptId: transcriptId,
      content: '画一张日落下的小猫',
      origin: { type: 'endpoint', endpointId: 'web-1' },
      status: 'queued',
    });
    claimNextSessionInput(conv.key, runId);
    appendTranscriptEntry(conv.key, { role: 'user', content: '画一张日落下的小猫', timestamp: Date.now() - 2000 }, { transcriptId });
    appendTranscriptEntry(conv.key, { role: 'assistant', content: [{ type: 'text', text: '好的，正在帮你生成这张图片。' }] } as never, { transcriptId });
    finishSessionInputRun(conv.key, runId, 'completed');

    const img = enqueueImageJob(conv.key, transcriptId, 'nts-img-1', {
      title: '日落小猫',
      prompt: 'Cute cat at sunset',
      model: 'openai/gpt-image-1',
    });

    const emitted: string[] = [];
    const seenSnapshots: Array<{ media: unknown }> = [];
    const svc = new NextTurnSuggestionService({
      getConfig: () => ConfigSchema.parse({}),
      emit: (id) => emitted.push(id),
      isAcceptingInput: () => false,
      resolveModel: () => 'openai/gpt-4o-mini',
      generate: async (snapshot) => {
        seenSnapshots.push({ media: snapshot.media });
        const imgMedia = snapshot.media.find(m => m.kind === 'image');
        if (imgMedia?.phase === 'pending') return '帮我再准备一个竖屏构图方案';
        if (imgMedia?.phase === 'failed') return '看看这张图为什么生成失败了';
        return '把这张图的色调再调暖一点';
      },
    });

    try {
      expect(svc.get(conv.key, 'zh')).toEqual({ status: 'pending' });
      await vi.waitFor(() => {
        expect(svc.get(conv.key, 'zh')).toMatchObject({ status: 'ready', suggestion: { prompt: '帮我再准备一个竖屏构图方案' } });
      });

      const claimed = claimImageJob();
      updateImageJob(img.job!.id, claimed!.token, 'failed', {
        error: 'Rate limited',
        errorCode: 'provider_rate_limited',
      });

      expect(emitted).toContain(conv.key);
      // Cache invalidated because image phase & errorCode changed
      expect(svc.get(conv.key, 'zh')).toEqual({ status: 'pending' });
      await vi.waitFor(() => {
        expect(svc.get(conv.key, 'zh')).toMatchObject({ status: 'ready', suggestion: { prompt: '看看这张图为什么生成失败了' } });
      });
      expect(seenSnapshots.at(-1)?.media).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'image',
            phase: 'failed',
            errorCode: 'provider_rate_limited',
          }),
        ]),
      );
    } finally {
      svc.dispose();
    }
  });
});
