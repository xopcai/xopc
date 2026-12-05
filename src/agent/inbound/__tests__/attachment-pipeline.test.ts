import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SPACE_WORKBOOK_SELECTION_MIME, stripMediaClaimCheck, stripUserMessageForDisplay } from '@xopcai/gateway-contract';

import { readMediaReference } from '../../../media/media-reference.js';
import { saveMediaBuffer } from '../../../media/store.js';
import {
  assertTranscriptUserMessage,
  buildTranscriptUserMessage,
  hydrateUserTurnForLlm,
  setPendingTranscriptUserMessage,
  getActiveTranscriptUserText,
  clearPendingTranscriptUserMessage,
  transformUserMessageForPersistence,
} from '../attachment-pipeline.js';
import type { AgentInstanceGateway } from '../../agent-instance-gateway.js';

describe('attachment-pipeline', () => {
  it('retains only the current author turn after persistence and clears its read authorization at turn end', () => {
    const id = 'history-read-authorization';
    const first = { role: 'user' as const, content: '请从旧记录里恢复项目日期。', timestamp: Date.now() };
    setPendingTranscriptUserMessage(id, first);
    transformUserMessageForPersistence(id, first);
    expect(getActiveTranscriptUserText(id)).toBe(first.content);
    const second = { role: 'user' as const, content: '现在只总结负责人。', timestamp: Date.now() };
    setPendingTranscriptUserMessage(id, second);
    clearPendingTranscriptUserMessage(id, first);
    expect(getActiveTranscriptUserText(id)).toBe(second.content);
    clearPendingTranscriptUserMessage(id, second);
    expect(getActiveTranscriptUserText(id)).toBeUndefined();
  });

  let workDir = '';
  let prevStateDir: string | undefined;

  afterEach(async () => {
    if (workDir) {
      await rm(workDir, { recursive: true, force: true });
      workDir = '';
    }
    if (prevStateDir === undefined) {
      delete process.env.XOPC_STATE_DIR;
    } else {
      process.env.XOPC_STATE_DIR = prevStateDir;
    }
    vi.restoreAllMocks();
  });

  const agentManager = {
    getResolvedWorkspaceForSession: () => '/tmp/workspace',
    expandSkillUserText: (t: string) => t,
  } as unknown as AgentInstanceGateway;

  async function seedMedia(bytes: Buffer, name: string): Promise<string> {
    prevStateDir = process.env.XOPC_STATE_DIR;
    workDir = join(tmpdir(), `xopc-pipeline-${Date.now()}`);
    process.env.XOPC_STATE_DIR = workDir;
    await mkdir(workDir, { recursive: true });
    const saved = await saveMediaBuffer(bytes, {
      contentType: 'image/jpeg',
      originalFilename: name,
    });
    return saved.uri;
  }

  it('treats personal text attachments uniformly without forced delegation prompts', async () => {
    const read = vi.spyOn(await import('../../../media/media-reference.js'), 'readMediaReference')
      .mockResolvedValue({ buffer: Buffer.from('uploaded text'), path: '/tmp/notes.txt' });
    const ref = { id: 'text', bucket: 'inbound' as const, type: 'document', mimeType: 'text/plain',
      name: 'notes.txt', size: 7000, uri: 'media://inbound/notes.txt', path: '/tmp/notes.txt' };
    const message = await buildTranscriptUserMessage({ text: 'Summarize', prepared: [ref, { ...ref, id: 'large', size: 13000 }],
      conversationId: 'personal-chat', modelRef: 'openai/gpt-4o', config: undefined, agentManager });
    expect(read).not.toHaveBeenCalled();
    expect(message.content).not.toContain('delegate full reading and processing');
    expect(message.media).toHaveLength(2);
    expect(stripMediaClaimCheck(String(message.content))).toBe('Summarize');
  });

  it('buildTranscriptUserMessage keeps text-only content without media', async () => {
    const message = await buildTranscriptUserMessage({
      text: 'Hello',
      prepared: undefined,
      conversationId: 'agent:main:webchat:1',
      modelRef: 'openai/gpt-4o',
      config: undefined,
      agentManager,
    });

    expect(message.role).toBe('user');
    expect(message.content).toBe('Hello');
    expect(message.media).toBeUndefined();
    assertTranscriptUserMessage(message);
  });

  it('provides a workbook selection to any conversation without putting its data in the user bubble', async () => {
    const source = JSON.stringify({ sheet: 'Summary', range: 'A3:D5', values: [[2100]] });
    const read = vi.spyOn(await import('../../../media/media-reference.js'), 'readMediaReference')
      .mockResolvedValue({ buffer: Buffer.from(source), path: '/tmp/selection.txt' });
    const ref = { id: 'selection', bucket: 'inbound' as const, type: 'document', mimeType: SPACE_WORKBOOK_SELECTION_MIME,
      name: 'Selection.txt', size: source.length, uri: 'media://inbound/selection.txt', path: '/tmp/selection.txt' };
    const message = await buildTranscriptUserMessage({ text: 'Check the totals',
      prepared: [ref, { ...ref, mimeType: 'text/plain', uri: 'media://inbound/notes.txt' }], conversationId: 'ordinary-chat',
      modelRef: 'openai/gpt-4o', config: undefined, agentManager });
    expect(read).toHaveBeenCalledTimes(1);
    expect(message.content).toContain(source);
    expect(stripMediaClaimCheck(String(message.content))).toBe('Check the totals');
  });

  it('stores image metadata on media and omits inline image blocks for vision models', async () => {
    const uri = await seedMedia(Buffer.from('jpeg-bytes'), 'photo.jpg');

    const message = await buildTranscriptUserMessage({
      text: 'Check this',
      prepared: [
        {
          id: 'att-1',
          bucket: 'inbound',
          type: 'photo',
          mimeType: 'image/jpeg',
          name: 'photo.jpg',
          size: 10,
          uri,
          path: '/tmp/unused',
        },
      ],
      conversationId: 'agent:main:webchat:1',
      modelRef: 'openai/gpt-4o',
      config: undefined,
      agentManager,
    });

    expect(message.media).toHaveLength(1);
    expect(message.media![0]!.uri).toBe(uri);
    expect(message.content).toContain('Check this');
    assertTranscriptUserMessage(message);
  });

  it('uses display-stripped media metadata instead of English fallback prose for image-only turns', async () => {
    const uri = await seedMedia(Buffer.from('jpeg-bytes'), 'screenshot [1].jpg');

    const message = await buildTranscriptUserMessage({
      text: '',
      prepared: [
        {
          id: 'att-1',
          bucket: 'inbound',
          type: 'photo',
          mimeType: 'image/jpeg',
          name: 'screenshot [1].jpg',
          size: 10,
          uri,
          path: '/tmp/unused',
        },
      ],
      conversationId: 'agent:main:webchat:1',
      modelRef: 'openai/gpt-4o',
      config: undefined,
      agentManager,
    });

    expect(message.media).toHaveLength(1);
    expect(String(message.content)).toMatch(/^\[media attached: .+ \(image\/jpeg, 10 bytes\)\]$/);
    expect(String(message.content)).not.toContain('Please analyze');
    expect(stripMediaClaimCheck(String(message.content))).toBe('');
    expect(stripUserMessageForDisplay(String(message.content))).toBe('');
    assertTranscriptUserMessage(message);

    const turn = await hydrateUserTurnForLlm({ message, modelRef: 'openai/gpt-4o' });
    expect(turn.images).toHaveLength(1);
  });

  it('hydrateUserTurnForLlm loads image base64 for native vision models', async () => {
    const uri = await seedMedia(Buffer.from('img'), 'x.jpg');

    const turn = await hydrateUserTurnForLlm({
      message: {
        role: 'user',
        content: 'see',
        media: [
          {
            id: '1',
            bucket: 'inbound',
            type: 'image',
            mimeType: 'image/jpeg',
            name: 'x.jpg',
            size: 3,
            uri,
            path: '/tmp/x',
          },
        ],
      },
      modelRef: 'openai/gpt-4o',
    });

    expect(turn.images).toHaveLength(1);
    expect(turn.images[0]!.data).toBe(Buffer.from('img').toString('base64'));
  });

  it('hydrateUserTurnForLlm optimizes oversized images without replacing the original', async () => {
    const png = await sharp({
      create: { width: 32, height: 32, channels: 3, background: '#f00' },
    }).png().toBuffer();
    const original = Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]);
    expect(original.byteLength).toBeGreaterThan(2 * 1024 * 1024);
    const uri = await seedMedia(original, 'large.png');

    const turn = await hydrateUserTurnForLlm({
      message: {
        role: 'user',
        content: 'analyze',
        media: [{
          id: 'large',
          bucket: 'inbound',
          type: 'image',
          mimeType: 'image/png',
          name: 'large.png',
          size: original.byteLength,
          uri,
          path: '/tmp/large.png',
        }],
      },
      modelRef: 'openai/gpt-4o',
    });

    const optimized = Buffer.from(turn.images[0]!.data, 'base64');
    expect(turn.images[0]!.mimeType).toBe('image/webp');
    expect(optimized.byteLength).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(optimized.byteLength).toBeLessThan(original.byteLength);
    const stored = await readMediaReference(uri);
    expect(stored.buffer).toEqual(original);
  }, 15_000);

  it('hydrateUserTurnForLlm does not pass svg attachments to native vision models', async () => {
    const uri = await seedMedia(Buffer.from('<svg/>'), 'x.svg');

    const turn = await hydrateUserTurnForLlm({
      message: {
        role: 'user',
        content: 'see',
        media: [
          {
            id: '1',
            bucket: 'inbound',
            type: 'image',
            mimeType: 'image/svg+xml',
            name: 'x.svg',
            size: 6,
            uri,
            path: '/tmp/x.svg',
          },
        ],
      },
      modelRef: 'openai/gpt-4o',
    });

    expect(turn.images).toHaveLength(0);
  });

  it('buildTranscriptUserMessage keeps svg attachments as readable media refs', async () => {
    const uri = await seedMedia(Buffer.from('<svg/>'), 'icon.svg');

    const message = await buildTranscriptUserMessage({
      text: 'Check this',
      prepared: [
        {
          id: 'att-1',
          bucket: 'inbound',
          type: 'image',
          mimeType: 'image/svg+xml',
          name: 'icon.svg',
          size: 6,
          uri,
          path: '/tmp/icon.svg',
        },
      ],
      conversationId: 'agent:main:webchat:1',
      modelRef: 'openai/gpt-4o',
      config: undefined,
      agentManager,
    });

    expect(message.media).toHaveLength(1);
    expect(message.content).toContain('xopc-media-uri:');
    expect(message.content).toContain('Use the read_media tool');
  });

  it('keeps transcribed voice media without exposing a read_media hint to the LLM', async () => {
    const uri = await seedMedia(Buffer.from('voice'), 'voice.m4a');

    const message = await buildTranscriptUserMessage({
      text: '转写后的内容',
      prepared: [{
        id: 'voice-1',
        bucket: 'inbound',
        type: 'voice',
        mimeType: 'audio/mp4',
        name: 'voice.m4a',
        size: 5,
        uri,
        path: '/tmp/voice.m4a',
      }],
      conversationId: 'agent:main:webchat:1',
      modelRef: 'openai/gpt-4o',
      config: undefined,
      agentManager,
      suppressMediaPromptUris: new Set([uri]),
    });

    expect(message.media).toHaveLength(1);
    expect(message.MediaPaths).toEqual(['/tmp/voice.m4a']);
    expect(message.content).toBe('转写后的内容');
    expect(message.content).not.toContain('xopc-media-uri:');
    expect(message.content).not.toContain('read_media');
  });

  it('transformUserMessageForPersistence uses matching pending transcript row', () => {
    const pending = {
      role: 'user' as const,
      content: 'stored',
      timestamp: 1,
      media: [],
    };
    setPendingTranscriptUserMessage('sk', pending);
    const out = transformUserMessageForPersistence('sk', {
      role: 'user',
      content: [{ type: 'text', text: 'stored\n\n<context>runtime enrichment</context>' }],
    });
    expect(out).toEqual(pending);
  });

  it('transformUserMessageForPersistence does not consume stale pending rows', () => {
    const pending = {
      role: 'user' as const,
      content: 'old turn',
      timestamp: 1,
      media: [],
    };
    const runtime = {
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'new turn' }],
    };
    setPendingTranscriptUserMessage('sk-stale', pending);
    expect(transformUserMessageForPersistence('sk-stale', runtime)).toEqual(runtime);
  });

  it('persists the display-safe Note message when model context is also injected', () => {
    const noteEnvelope = [
      '<source_contexts>',
      '<source_context kind="note" id="note-1" version="42">',
      'Frozen note content',
      '</source_context>',
      '</source_contexts>',
    ].join('\n');
    const userText = '[2026-09-08 00:59 GMT+8] Complete the note';
    const pending = {
      role: 'user' as const,
      content: [{
        type: 'text' as const,
        text: `${noteEnvelope}\n\n<user_message>\n${userText}\n</user_message>`,
      }],
      metadata: {
        sourceContexts: [{ kind: 'note', sourceId: 'note-1', version: '42', title: 'Plan' }],
      },
      timestamp: 1,
    };
    setPendingTranscriptUserMessage('sk-note-context', pending);

    const runtime = {
      role: 'user' as const,
      content: [{
        type: 'text' as const,
        text: [
          '<xopc_task_execution>',
          'Task: Complete the bound Note',
          '</xopc_task_execution>',
          '',
          noteEnvelope,
          '',
          '<user_message>',
          '<user-context>',
          'Confirmed user context:',
          '- Prefers concise replies.',
          '</user-context>',
          '',
          userText,
          '</user_message>',
        ].join('\n'),
      }],
    };

    expect(transformUserMessageForPersistence('sk-note-context', runtime)).toEqual(pending);
  });
});
