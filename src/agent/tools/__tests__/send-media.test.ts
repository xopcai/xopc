import { readWorkspaceFile } from '../../sandbox/fileAccess.js';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const saveMediaBufferMock = vi.fn();
const readMediaBufferMock = vi.fn();
const imageGenerationReferencesMediaUriMock = vi.fn();
const browserScreenshotReferencesMediaUriMock = vi.fn();

vi.mock('../../sandbox/fileAccess.js', () => ({ readWorkspaceFile: vi.fn() }));

vi.mock('../../../media/store.js', () => ({
  MEDIA_MAX_BYTES: 5 * 1024 * 1024,
  MEDIA_ARTIFACT_MAX_BYTES: 50 * 1024 * 1024,
  mimeTypeFromMediaPath: (filePath: string) =>
    filePath.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream',
  saveMediaBuffer: (...args: unknown[]) => saveMediaBufferMock(...args),
  readMediaBuffer: (...args: unknown[]) => readMediaBufferMock(...args),
}));

vi.mock('../../../media/session-references.js', () => ({
  imageGenerationReferencesMediaUri: (...args: unknown[]) => imageGenerationReferencesMediaUriMock(...args),
  browserScreenshotReferencesMediaUri: (...args: unknown[]) => browserScreenshotReferencesMediaUriMock(...args),
}));

import { createSendMediaTool } from '../send-media.js';

const readFileMock = vi.mocked(readWorkspaceFile);

function savedMedia(contentType: string) {
  return {
    id: 'photo---id.webp',
    bucket: 'outbound' as const,
    contentType,
    path: '/state/media/outbound/photo---id.webp',
    size: 12,
    uri: 'media://outbound/photo---id.webp',
  };
}

describe('send_media', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    imageGenerationReferencesMediaUriMock.mockReturnValue(false);
    browserScreenshotReferencesMediaUriMock.mockReturnValue(false);
  });

  it('persists Webchat media in the tool result without publishing to a channel adapter', async () => {
    const webp = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.alloc(4),
      Buffer.from('WEBP'),
    ]);
    readFileMock.mockReturnValue(webp);
    saveMediaBufferMock.mockResolvedValue(savedMedia('image/webp'));
    const publishOutbound = vi.fn();
    const tool = createSendMediaTool(
      '/tmp/workspace',
      { publishOutbound } as any,
      () => ({ channel: 'webchat', chatId: 'chat-1' }),
    );

    const result = await tool.execute('call-1', {
      filePath: '/tmp/workspace/generated.jpeg',
      caption: 'Generated image',
    });

    expect(publishOutbound).not.toHaveBeenCalled();
    expect(saveMediaBufferMock).toHaveBeenCalledWith(
      webp,
      expect.objectContaining({ bucket: 'outbound', contentType: 'image/webp' }),
    );
    expect(result.details).toMatchObject({
      caption: 'Generated image',
      media: [{
        type: 'photo',
        mimeType: 'image/webp',
        uri: 'media://outbound/photo---id.webp',
      }],
      artifacts: [{
        artifactId: 'photo---id.webp',
        kind: 'image',
        location: 'artifact_store',
        uri: 'media://outbound/photo---id.webp',
      }],
    });
    expect(result.content[0]?.text).toContain('Media attached');
  });

  it('still dispatches persisted media to configured non-Webchat channels', async () => {
    const svg = Buffer.from('<svg/>');
    readFileMock.mockReturnValue(svg);
    saveMediaBufferMock.mockResolvedValue(savedMedia('image/svg+xml'));
    const publishOutbound = vi.fn().mockResolvedValue(undefined);
    const tool = createSendMediaTool(
      '/tmp/workspace',
      { publishOutbound } as any,
      () => ({
        channel: 'telegram',
        chatId: '123456',
        metadata: { accountId: 'personal', threadId: '42', channelReplyId: 'msg-9' },
      }),
    );

    const result = await tool.execute('call-1', { filePath: '/tmp/workspace/icon.svg' });

    expect(publishOutbound).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'telegram',
      mediaType: 'document',
      mediaUrl: expect.stringMatching(/^data:image\/svg\+xml;base64,/),
      metadata: {
        accountId: 'personal',
        threadId: '42',
        channelReplyId: 'msg-9',
        mediaFileName: 'icon.svg',
      },
    }));
    expect(result.details).toMatchObject({
      media: [{ uri: 'media://outbound/photo---id.webp' }],
      artifacts: [{ kind: 'image', uri: 'media://outbound/photo---id.webp' }],
    });
  });

  it('returns an error when no conversation context is active', async () => {
    const tool = createSendMediaTool(
      '/tmp/workspace',
      { publishOutbound: vi.fn() } as any,
      () => null,
    );

    const result = await tool.execute('call-1', { filePath: 'image.png' });

    expect(result.content[0]?.text).toContain('No active conversation context');
    expect(readFileMock).not.toHaveBeenCalled();
  });

  it('sends a conversation-scoped generated media:// URI without requiring a workspace path', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const id = `image-${'a'.repeat(64)}-0.png`;
    const uri = `media://outbound/${id}`;
    imageGenerationReferencesMediaUriMock.mockReturnValue(true);
    readMediaBufferMock.mockResolvedValue({ buffer: png, path: `/state/media/outbound/${id}` });
    const publishOutbound = vi.fn();
    const tool = createSendMediaTool(
      '/tmp/workspace',
      { publishOutbound } as any,
      () => ({ channel: 'webchat', chatId: 'chat-1', conversationId: 'conv-1' }),
    );

    const result = await tool.execute('call-media-uri', { filePath: uri });

    expect(imageGenerationReferencesMediaUriMock).toHaveBeenCalledWith('conv-1', uri);
    expect(readFileMock).not.toHaveBeenCalled();
    expect(result.details).toMatchObject({
      media: [{ id, bucket: 'outbound', type: 'photo', mimeType: 'image/png', uri }],
      artifacts: [{ artifactId: id, kind: 'image', mimeType: 'image/png', uri }],
    });
  });

  it('rejects a media:// URI that does not belong to the active conversation', async () => {
    imageGenerationReferencesMediaUriMock.mockReturnValue(false);
    browserScreenshotReferencesMediaUriMock.mockReturnValue(false);
    const tool = createSendMediaTool(
      '/tmp/workspace',
      { publishOutbound: vi.fn() } as any,
      () => ({ channel: 'webchat', chatId: 'chat-1', conversationId: 'conv-1' }),
    );

    const result = await tool.execute('call-unowned', { filePath: 'media://outbound/other.png' });

    expect(result.content[0]?.text).toContain('not available in this conversation');
    expect(readMediaBufferMock).not.toHaveBeenCalled();
  });

  it('sends a conversation-scoped saved browser screenshot media:// URI to external channels', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const id = 'browser-shot-order---123.jpg';
    const uri = `media://outbound/${id}`;
    browserScreenshotReferencesMediaUriMock.mockReturnValue(true);
    readMediaBufferMock.mockResolvedValue({ buffer: jpeg, path: `/state/media/outbound/${id}` });
    const publishOutbound = vi.fn().mockResolvedValue(undefined);
    const tool = createSendMediaTool(
      '/tmp/workspace',
      { publishOutbound } as any,
      () => ({ channel: 'telegram', chatId: '98765', conversationId: 'conv-shot' }),
    );

    const result = await tool.execute('call-browser-shot', { filePath: uri, caption: 'Order confirmation' });

    expect(browserScreenshotReferencesMediaUriMock).toHaveBeenCalledWith('conv-shot', uri);
    expect(publishOutbound).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'telegram',
      chat_id: '98765',
      content: 'Order confirmation',
      mediaType: 'photo',
      mediaUrl: expect.stringMatching(/^data:image\/jpeg;base64,/),
    }));
    expect(result.details).toMatchObject({
      caption: 'Order confirmation',
      media: [{ id, type: 'photo', mimeType: 'image/jpeg', uri }],
    });
  });

  it('sends a conversation-scoped endpoint-file:// photo handle and persists it as outbound media', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const fileId = 'fd63756c-c98f-4d98-9330-def141bb11de';
    saveMediaBufferMock.mockResolvedValue({
      id: 'photo---endpoint.jpg',
      bucket: 'outbound' as const,
      contentType: 'image/jpeg',
      path: '/state/media/outbound/photo---endpoint.jpg',
      size: jpeg.length,
      uri: 'media://outbound/photo---endpoint.jpg',
    });
    const resolveEndpointFile = vi.fn().mockReturnValue({
      file: { fileId, name: 'screenshot.jpg', mimeType: 'image/jpeg', size: jpeg.length },
      bytes: new Uint8Array(jpeg),
    });
    const publishOutbound = vi.fn();
    const tool = createSendMediaTool(
      '/tmp/workspace',
      { publishOutbound } as any,
      () => ({ channel: 'webchat', chatId: 'chat-1', conversationId: 'conv-1' }),
      { resolveEndpointFile },
    );

    const result = await tool.execute('call-endpoint-file', {
      filePath: `endpoint-file://${fileId}`,
      mediaType: 'photo',
      caption: 'Photo 1',
    });

    expect(resolveEndpointFile).toHaveBeenCalledWith(fileId, { conversationId: 'conv-1' });
    expect(readFileMock).not.toHaveBeenCalled();
    expect(publishOutbound).not.toHaveBeenCalled();
    expect(result.details).toMatchObject({
      caption: 'Photo 1',
      media: [{ id: 'photo---endpoint.jpg', type: 'photo', mimeType: 'image/jpeg', uri: 'media://outbound/photo---endpoint.jpg' }],
      artifacts: [{ artifactId: 'photo---endpoint.jpg', kind: 'image', uri: 'media://outbound/photo---endpoint.jpg' }],
    });
  });

  it('accepts bucketless media://<uuid> when the uuid resolves to a conversation-scoped endpoint file', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const fileId = '2cd809fc-7c28-463b-bdab-8f58b56fe555';
    saveMediaBufferMock.mockResolvedValue({
      id: 'photo---fallback.jpg',
      bucket: 'outbound' as const,
      contentType: 'image/jpeg',
      path: '/state/media/outbound/photo---fallback.jpg',
      size: jpeg.length,
      uri: 'media://outbound/photo---fallback.jpg',
    });
    const resolveEndpointFile = vi.fn().mockReturnValue({
      file: { fileId, name: 'photo.jpg', mimeType: 'image/jpeg', size: jpeg.length },
      bytes: new Uint8Array(jpeg),
    });
    const tool = createSendMediaTool(
      '/tmp/workspace',
      { publishOutbound: vi.fn() } as any,
      () => ({ channel: 'webchat', chatId: 'chat-1', conversationId: 'conv-1' }),
      { resolveEndpointFile },
    );

    const result = await tool.execute('call-guessed-media', { filePath: `media://${fileId}` });

    expect(resolveEndpointFile).toHaveBeenCalledWith(fileId, { conversationId: 'conv-1' });
    expect(result.details).toMatchObject({
      media: [{ uri: 'media://outbound/photo---fallback.jpg' }],
    });
  });

  it('rejects endpoint-file:// handles outside the active conversation scope', async () => {
    const fileId = 'cd2eb3e2-3f25-461d-aabc-17caaefa513c';
    const resolveEndpointFile = vi.fn().mockReturnValue(undefined);
    const tool = createSendMediaTool(
      '/tmp/workspace',
      { publishOutbound: vi.fn() } as any,
      () => ({ channel: 'webchat', chatId: 'chat-1', conversationId: 'conv-1' }),
      { resolveEndpointFile },
    );

    const result = await tool.execute('call-foreign', { filePath: `endpoint-file://${fileId}` });

    expect(result.content[0]?.text).toContain('Endpoint file is not available in this conversation');
    expect(readFileMock).not.toHaveBeenCalled();
  });
});
