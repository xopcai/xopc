import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { CapabilityDispatcher, type CapabilityContext } from '../../capabilities/runtime/dispatcher.js';
import { ConfigSchema, type Config } from '../../config/schema.js';
import type { MessageBus, OutboundMessage } from '../../infra/bus/index.js';
import { ProjectStore } from '../../projects/project-store.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { mcpMediaDeliveryTools, registerMediaDeliveryTools } from '../media-delivery-tools.js';

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  closeXopcDatabase();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createHarness(options: {
  sourceChannel?: string;
  sourceChatId?: string;
  cfgOverride?: Partial<Config>;
} = {}) {
  const root = makeTempDir('xopc-mcp-media-');
  const workspace = makeTempDir('xopc-mcp-media-ws-');
  openXopcDatabase({ path: join(root, 'xopc.db') });
  initializeTestAgentCatalog();

  const project = new ProjectStore().create({ name: 'Media Project', workspaceRoot: workspace });
  const conv = createConversation({
    agentId: 'main',
    projectId: project.id,
    sourceChannel: options.sourceChannel ?? 'webchat',
    sourceChatId: options.sourceChatId ?? 'chat-42',
  }, root);

  const publishedOutbound: OutboundMessage[] = [];
  const bus = {
    publishOutbound: vi.fn(async (msg: OutboundMessage) => {
      publishedOutbound.push(msg);
    }),
  } as unknown as MessageBus;

  const baseCfg = ConfigSchema.parse({});
  const cfg: Config = {
    ...baseCfg,
    ...options.cfgOverride,
  };

  const dispatcher = new CapabilityDispatcher();
  registerMediaDeliveryTools(dispatcher, {
    getConfig: () => cfg,
    getMessageBus: () => bus,
  });
  for (const [id, tool] of Object.entries(mcpMediaDeliveryTools)) {
    dispatcher.exposeToMcp(id, tool);
  }

  const capabilityIds = Object.keys(mcpMediaDeliveryTools);
  const ctx: CapabilityContext = {
    principalId: 'mcp:test',
    actor: { kind: 'integration', id: 'mcp:test' },
    surface: 'mcp',
    allowedCapabilities: capabilityIds,
    conversationId: conv.key,
    scopes: ['sessions.write'],
    authorize: () => true,
  };

  const call = (id: string, input: unknown, key: string, overrideCtx?: Partial<CapabilityContext>) => {
    const activeCtx = overrideCtx ? { ...ctx, ...overrideCtx } : ctx;
    return dispatcher.call(id, input, activeCtx, {
      ...dispatcher.describe(id, activeCtx),
      idempotencyKey: key,
    });
  };

  return { workspace, conv, bus, publishedOutbound, dispatcher, ctx, call };
}

describe('MCP media & delivery tools parity', () => {
  it('delivers workspace images inline via xopc.media.send and pushes to external messaging channels', async () => {
    const h = createHarness({ sourceChannel: 'telegram', sourceChatId: 'tg-999' });
    writeFileSync(join(h.workspace, 'cat.png'), TINY_PNG);

    const res = await h.call('xopc.media.send', {
      filePath: 'cat.png',
      caption: 'A sleeping orange cat',
    }, 'send-cat-1') as {
      ok: true;
      media: Array<{ uri: string; type: string; mimeType: string; name: string }>;
      artifacts: Array<{ kind: string; uri: string; availability: string }>;
      caption?: string;
    };

    expect(res.ok).toBe(true);
    expect(res.caption).toBe('A sleeping orange cat');
    expect(res.media).toHaveLength(1);
    expect(res.media[0]).toMatchObject({
      type: 'photo',
      mimeType: 'image/png',
      name: 'cat.png',
    });
    expect(res.media[0]!.uri).toMatch(/^media:\/\/outbound\//);
    expect(res.artifacts).toHaveLength(1);
    expect(res.artifacts[0]).toMatchObject({
      kind: 'image',
      availability: 'available',
      uri: res.media[0]!.uri,
      workspaceRelativePath: 'cat.png',
    });
    expect(typeof (res.artifacts[0] as { sourceFileId?: unknown }).sourceFileId).toBe('string');
    expect(h.publishedOutbound).toHaveLength(1);
    expect(h.publishedOutbound[0]).toMatchObject({
      channel: 'telegram',
      chat_id: 'tg-999',
      mediaType: 'photo',
      content: 'A sleeping orange cat',
    });
  });

  it('publishes completed deliverables via xopc.artifacts.publish', async () => {
    const h = createHarness();
    writeFileSync(join(h.workspace, 'chart.png'), TINY_PNG);
    writeFileSync(join(h.workspace, 'report.html'), '<html><body>Hello</body></html>', 'utf8');

    const res = await h.call('xopc.artifacts.publish', {
      paths: ['chart.png', 'report.html'],
    }, 'pub-1') as {
      ok: true;
      publishedCount: number;
      failedCount: number;
      artifacts: Array<{ title: string; kind: string; availability: string; uri?: string }>;
    };

    expect(res.ok).toBe(true);
    expect(res.publishedCount).toBe(2);
    expect(res.failedCount).toBe(0);
    expect(res.artifacts).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'chart.png', kind: 'image', availability: 'available', workspaceRelativePath: 'chart.png' }),
      expect.objectContaining({ title: 'report.html', kind: 'site', availability: 'available', workspaceRelativePath: 'report.html' }),
    ]));
  });

  it('supports xopc.media.generate_image list/inspect and graceful unconfigured recovery', async () => {
    const h = createHarness();
    const listed = await h.call('xopc.media.generate_image', { action: 'list' }, 'img-list-1') as {
      ok: boolean;
      providers?: unknown[];
    };
    expect(listed.ok).toBe(true);
    expect(Array.isArray(listed.providers)).toBe(true);

    const missingPrompt = h.call('xopc.media.generate_image', { action: 'generate' }, 'img-bad-1');
    await expect(missingPrompt).rejects.toThrow(/prompt is required/i);
  });

  it('supports xopc.media.tts recovery when disabled and xopc.media.music_generation / video_draft inspect & create', async () => {
    const baseCfg = ConfigSchema.parse({});
    const h = createHarness({
      cfgOverride: {
        messages: {
          ...baseCfg.messages,
          tts: {
            ...baseCfg.messages?.tts,
            enabled: false,
          },
        },
      },
    });
    const ttsRes = await h.call('xopc.media.tts', { text: 'Hello from external agent' }, 'tts-1') as {
      ok: boolean;
      error?: string;
      setupRecovery?: Record<string, unknown>;
    };
    expect(ttsRes.ok).toBe(false);
    expect(ttsRes.error).toBe('tts_disabled');
    expect(ttsRes.setupRecovery).toBeTruthy();

    const musicInspect = await h.call('xopc.media.music_generation', { action: 'inspect' }, 'music-1') as {
      ok: boolean;
      jobs?: unknown[];
    };
    expect(musicInspect.ok).toBe(true);
    expect(Array.isArray(musicInspect.jobs)).toBe(true);

    const musicFailed = await h.call('xopc.media.music_generation', {
      action: 'generate',
      mode: 'instrumental',
      title: 'Test Track',
      prompt: 'Warm lo-fi piano beat',
    }, 'music-fail-1') as {
      ok: boolean;
      error?: string;
    };
    expect(musicFailed.ok).toBe(false);
    expect(typeof musicFailed.error).toBe('string');

    const videoDraft = await h.call('xopc.media.video_draft', {
      action: 'create',
      prompt: 'An orange cat napping in warm sunlight on a wooden windowsill',
      summary: '窗台上晒太阳打盹的小橘猫',
      duration: 5,
      ratio: '16:9',
    }, 'video-1') as {
      ok: boolean;
      id?: string;
    };
    expect(videoDraft.ok).toBe(true);
    expect(typeof videoDraft.id).toBe('string');

    const videoInspect = await h.call('xopc.media.video_draft', { action: 'inspect' }, 'video-2') as {
      ok: boolean;
      draft?: { id?: string };
    };
    expect(videoInspect.ok).toBe(true);
    expect(videoInspect.draft?.id).toBe(videoDraft.id);
  });

  it('creates a private local share deliverable via xopc.share.create and rejects when sharing is disabled', async () => {
    const h = createHarness();
    writeFileSync(join(h.workspace, 'diagram.png'), TINY_PNG);

    const shared = await h.call('xopc.share.create', {
      filePath: 'diagram.png',
      delivery: 'private_local',
      title: 'Architecture Diagram',
    }, 'share-1') as {
      ok: true;
      shareUrl: string;
      artifacts: Array<{ shareUrl?: string; title: string }>;
    };
    expect(shared.ok).toBe(true);
    expect(shared.shareUrl).toMatch(/^http/);
    expect(shared.artifacts[0]).toMatchObject({
      title: 'Architecture Diagram',
      shareUrl: shared.shareUrl,
    });

    const baseCfg = ConfigSchema.parse({});
    const disabledHarness = createHarness({
      cfgOverride: {
        gateway: {
          ...baseCfg.gateway,
          share: { enabled: false },
          siteShare: { enabled: false },
        } as Config['gateway'],
      },
    });
    writeFileSync(join(disabledHarness.workspace, 'diagram.png'), TINY_PNG);
    await expect(
      disabledHarness.call('xopc.share.create', { filePath: 'diagram.png', delivery: 'private_local' }, 'share-2'),
    ).rejects.toThrow(/disabled/i);
  });

  it('rejects media and delivery tools outside an active conversation', async () => {
    const h = createHarness();
    await expect(
      h.call('xopc.media.send', { filePath: 'cat.png' }, 'no-conv-1', { conversationId: undefined }),
    ).rejects.toThrow(/active xopc conversation/i);
  });
});
