import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { ChatStreamMapper } from '../../../gateway/chat-stream/mapper.js';
import { turnOutcomeReferencesMediaUri } from '../../../media/session-references.js';
import { ProjectStore } from '../../../projects/project-store.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../storage/sqlite/connection.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { loadTranscriptRowsForSession } from '../../../storage/sqlite/transcript-repository.js';
import { activeRuns } from '../active-turns.js';
import { buildExternalWarmContextBrief } from '../context-brief.js';
import { collectFallbackExternalMediaDeliverables } from '../fallback-deliverables.js';
import { runExternalProjectTurn } from '../turn-runner.js';
import type { ExternalAgentDriver } from '../types.js';

const mockDriverState = vi.hoisted(() => ({
  runTurn: undefined as ExternalAgentDriver['runTurn'] | undefined,
}));

vi.mock('../registry.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../registry.js')>();
  return {
    ...actual,
    getExternalAgentDriver: (kind: Parameters<typeof actual.getExternalAgentDriver>[0]) => {
      const driver = actual.getExternalAgentDriver(kind);
      if (kind === 'codex' && mockDriverState.runTurn) {
        return {
          ...driver,
          runTurn: mockDriverState.runTurn,
        };
      }
      return driver;
    },
  };
});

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

function initGitRepo(dir: string): void {
  const git = (args: string[]) => execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  git(['init']);
  writeFileSync(join(dir, 'README.md'), '# test\n', 'utf8');
  git(['add', 'README.md']);
  git(['commit', '-m', 'init']);
}

afterEach(() => {
  mockDriverState.runTurn = undefined;
  closeXopcDatabase();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('external agent media & deliverable parity', () => {
  it('merges Gateway-side PendingMcpDeliverables into toolResult and turn_outcome.deliverables even when runtime truncates MCP output', async () => {
    const root = makeTempDir('xopc-ext-deliv-db-');
    const workspace = makeTempDir('xopc-ext-deliv-ws-');
    openXopcDatabase({ path: join(root, 'xopc.db') });
    initializeTestAgentCatalog();
    const project = new ProjectStore().create({ name: 'Art Project', workspaceRoot: workspace });
    const conv = createConversation({ agentId: 'main', projectId: project.id, sourceChannel: 'webchat' }, root);

    const artifact = {
      artifactId: 'cat-art-1',
      title: 'cat.png',
      kind: 'image' as const,
      mimeType: 'image/png',
      sizeBytes: TINY_PNG.length,
      availability: 'available' as const,
      location: 'artifact_store' as const,
      capabilities: ['preview', 'download'] as const,
      uri: 'media://outbound/cat-art-1.png',
      workspaceRelativePath: 'cat.png',
    };

    mockDriverState.runTurn = async ({ conversationId, emit }) => {
      emit({
        type: 'tool_start',
        tool: { id: 'call-1', toolName: 'mcp__xopc__xopc_media_send', args: { filePath: 'cat.png', idempotencyKey: 'k-1' } },
      });
      // Simulate Gateway MCP bridge recording full deliverable metadata while external runtime truncates tool output.
      activeRuns.get(conversationId)?.pendingMcpDeliverables.record('xopc.media.send', 'k-1', {
        ok: true,
        media: [{ id: 'cat-art-1', type: 'photo', mimeType: 'image/png', name: 'cat.png', uri: 'media://outbound/cat-art-1.png' }],
        artifacts: [artifact],
      });
      emit({
        type: 'tool_end',
        result: {
          id: 'call-1',
          isError: false,
          content: [{ type: 'text', text: '[truncated by external runtime]' }],
          details: {},
        },
      });
      emit({ type: 'text_done', itemId: 'msg-1', text: '已经把小橘猫图片发给你了。' });
      emit({ type: 'turn_done', status: 'completed' });
    };

    const events = await Array.fromAsync(runExternalProjectTurn({
      conversationId: conv.key,
      transcriptId: conv.transcriptId!,
      agentId: 'main',
      execution: { kind: 'codex' },
      content: '帮我画一张小猫的图',
      hasAttachmentsOrContext: false,
      runId: 'run-mcp-deliv',
      signal: new AbortController().signal,
      workspaceOverride: workspace,
    }));

    const outcome = events.find((e) => e.type === 'turn_outcome')?.outcome as {
      status?: string;
      deliverables?: Array<{ artifactId: string; uri?: string; kind?: string }>;
    };
    expect(outcome?.status).toBe('succeeded');
    expect(outcome?.deliverables).toEqual([expect.objectContaining({
      artifactId: 'cat-art-1',
      kind: 'image',
      uri: 'media://outbound/cat-art-1.png',
    })]);

    const rows = loadTranscriptRowsForSession(conv.key);
    const toolRow = rows.find((row) => (row as { role?: string }).role === 'toolResult') as {
      details?: { media?: unknown[]; artifacts?: unknown[] };
    };
    expect(toolRow?.details?.artifacts).toHaveLength(1);
    expect(toolRow?.details?.media).toHaveLength(1);
    expect(turnOutcomeReferencesMediaUri(conv.key, 'media://outbound/cat-art-1.png')).toBe(true);
  });

  it('auto-promotes workspace images referenced by xopc://workspace/file links when MCP media tools were not called', async () => {
    const root = makeTempDir('xopc-ext-fb-link-db-');
    const workspace = makeTempDir('xopc-ext-fb-link-ws-');
    openXopcDatabase({ path: join(root, 'xopc.db') });
    initializeTestAgentCatalog();
    const project = new ProjectStore().create({ name: 'Draw', workspaceRoot: workspace });
    const conv = createConversation({ agentId: 'main', projectId: project.id, sourceChannel: 'webchat' }, root);

    mockDriverState.runTurn = async ({ cwd, emit }) => {
      writeFileSync(join(cwd, 'orange-cat.png'), TINY_PNG);
      emit({
        type: 'text_done',
        itemId: 'msg-1',
        text: '刚才那张小橘猫原图已放到工作区。[点这里打开 PNG 原图](xopc://workspace/file?path=orange-cat.png)。',
      });
      emit({ type: 'turn_done', status: 'completed' });
    };

    const events = await Array.fromAsync(runExternalProjectTurn({
      conversationId: conv.key,
      transcriptId: conv.transcriptId!,
      agentId: 'main',
      execution: { kind: 'codex' },
      content: '把照片发我',
      hasAttachmentsOrContext: false,
      runId: 'run-fb-link',
      signal: new AbortController().signal,
      workspaceOverride: workspace,
    }));

    const outcome = events.find((e) => e.type === 'turn_outcome')?.outcome as {
      deliverables?: Array<{ title: string; kind: string; uri?: string; workspaceRelativePath?: string }>;
    };
    expect(outcome?.deliverables).toHaveLength(1);
    expect(outcome?.deliverables?.[0]).toMatchObject({
      title: 'orange-cat.png',
      kind: 'image',
      workspaceRelativePath: 'orange-cat.png',
    });
    const uri = outcome?.deliverables?.[0]?.uri ?? '';
    expect(uri).toMatch(/^media:\/\/outbound\//);
    expect(turnOutcomeReferencesMediaUri(conv.key, uri)).toBe(true);
  });

  it('auto-promotes newly created images in pure-media git turns even without links, but ignores unreferenced images in coding turns', async () => {
    const pureRepo = makeTempDir('xopc-ext-pure-media-');
    initGitRepo(pureRepo);
    writeFileSync(join(pureRepo, 'cat.png'), TINY_PNG);

    const pureDeliverables = await collectFallbackExternalMediaDeliverables({
      cwd: pureRepo,
      assistantTexts: ['画了一只在窗台上晒着太阳打盹的小橘猫。🐾'],
      checkpointFiles: [{ path: 'cat.png', status: 'added' }],
    });
    expect(pureDeliverables).toHaveLength(1);
    expect(pureDeliverables[0]).toMatchObject({
      title: 'cat.png',
      kind: 'image',
      workspaceRelativePath: 'cat.png',
    });

    const codingRepo = makeTempDir('xopc-ext-coding-repo-');
    initGitRepo(codingRepo);
    writeFileSync(join(codingRepo, 'icon.png'), TINY_PNG);
    writeFileSync(join(codingRepo, 'app.ts'), 'export const x = 1;\n', 'utf8');

    const codingDeliverables = await collectFallbackExternalMediaDeliverables({
      cwd: codingRepo,
      assistantTexts: ['Updated the login component and styling.'],
      checkpointFiles: [
        { path: 'app.ts', status: 'modified' },
        { path: 'icon.png', status: 'added' },
      ],
    });
    expect(codingDeliverables).toEqual([]);
  });

  it('auto-promotes newly created images in non-git workspaces even without links and handles URL-encoded/angle-bracket paths', async () => {
    const root = makeTempDir('xopc-ext-nongit-db-');
    const workspace = makeTempDir('xopc-ext-nongit-ws-');
    openXopcDatabase({ path: join(root, 'xopc.db') });
    initializeTestAgentCatalog();
    const project = new ProjectStore().create({ name: 'NonGit', workspaceRoot: workspace });
    const conv = createConversation({ agentId: 'main', projectId: project.id, sourceChannel: 'webchat' }, root);

    mockDriverState.runTurn = async ({ cwd, emit }) => {
      writeFileSync(join(cwd, 'window-cat.png'), TINY_PNG);
      emit({
        type: 'text_done',
        itemId: 'msg-1',
        text: '画了一只在窗台上晒着太阳打盹的小橘猫。🐾',
      });
      emit({ type: 'turn_done', status: 'completed' });
    };

    const events = await Array.fromAsync(runExternalProjectTurn({
      conversationId: conv.key,
      transcriptId: conv.transcriptId!,
      agentId: 'main',
      execution: { kind: 'codex' },
      content: '帮我画一张小猫的图',
      hasAttachmentsOrContext: false,
      runId: 'run-nongit-turn1',
      signal: new AbortController().signal,
      workspaceOverride: workspace,
    }));

    const outcomeEvent = events.find((e) => e.type === 'turn_outcome');
    const outcome = outcomeEvent?.outcome as {
      deliverables?: Array<{ title: string; kind: string; workspaceRelativePath?: string }>;
    };
    expect(outcome?.deliverables).toHaveLength(1);
    expect(outcome?.deliverables?.[0]).toMatchObject({
      title: 'window-cat.png',
      kind: 'image',
      workspaceRelativePath: 'window-cat.png',
    });
    expect(Array.isArray(outcomeEvent?.fallbackDeliverables)).toBe(true);

    // Also verify URL-encoded and angle-bracket markdown image paths with spaces & CJK
    writeFileSync(join(workspace, 'my cat.png'), TINY_PNG);
    writeFileSync(join(workspace, '小橘猫.png'), TINY_PNG);
    const encodedDeliverables = await collectFallbackExternalMediaDeliverables({
      cwd: workspace,
      assistantTexts: ['![cat](<my cat.png>)\n![橘猫](%E5%B0%8F%E6%A9%98%E7%8C%AB.png)'],
    });
    expect(encodedDeliverables.map((d) => d.workspaceRelativePath)).toEqual(['my cat.png', '小橘猫.png']);
  });

  it('maps xopc_media_tts tool completions to tts_audio realtime stream events', () => {
    const mapper = new ChatStreamMapper({
      runId: 'run-tts',
      conversationId: 'conv-tts',
      channel: 'webchat',
    });
    const events = mapper.map({
      type: 'tool_execution_end',
      toolCallId: 'tc-tts',
      toolName: 'mcp__xopc__xopc_media_tts',
      isError: false,
      result: {
        content: [{ type: 'text', text: 'Attached voice message' }],
        details: {
          media: [{
            id: 'tts-1',
            type: 'voice',
            mimeType: 'audio/mpeg',
            name: 'reply.mp3',
            uri: 'media://tts/reply.mp3',
          }],
        },
      },
    });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'tts_audio',
        payload: expect.objectContaining({
          uri: 'media://tts/reply.mp3',
          mimeType: 'audio/mpeg',
          name: 'reply.mp3',
        }),
      }),
    ]));
  });

  it('includes media delivery and inline image instructions in external warm context brief', () => {
    const root = makeTempDir('xopc-ext-brief-');
    openXopcDatabase({ path: join(root, 'xopc.db') });
    initializeTestAgentCatalog();
    const conv = createConversation({ agentId: 'main', sourceChannel: 'webchat' }, root);

    const brief = buildExternalWarmContextBrief({
      conversationId: conv.key,
      contextAccess: 'read_write',
      builtInMcpMounted: true,
    });
    expect(brief).toContain('xopc_media_generate_image');
    expect(brief).toContain('xopc_media_send');
    expect(brief).toContain('xopc_artifacts_publish');
    expect(brief).toContain('xopc_share_create');
    expect(brief).toContain('xopc_media_tts');
    expect(brief).toContain('xopc_media_music_generation');
    expect(brief).toContain('xopc_media_video_draft');
    expect(brief).toContain('![caption](xopc://workspace/file?path=<url-encoded-relative-path>)');
  });
});
