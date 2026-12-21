import { beforeEach, describe, expect, it, vi } from 'vitest';

const { readMediaReference } = vi.hoisted(() => ({
  readMediaReference: vi.fn(),
}));

vi.mock('../../../media/media-reference.js', () => ({ readMediaReference }));

vi.mock('../../../media/store.js', () => ({
  MEDIA_MAX_BYTES: 5 * 1024 * 1024,
  mimeTypeFromMediaPath: vi.fn(() => 'text/plain'),
}));

import { mimeTypeFromMediaPath } from '../../../media/store.js';
import { createReadFileTool } from '../read.js';

// Minimal valid 1x1 PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

describe('read_file media:// and image support', () => {
  beforeEach(() => {
    vi.mocked(mimeTypeFromMediaPath).mockReturnValue('text/plain');
    readMediaReference.mockReset();
    readMediaReference.mockResolvedValue({
      buffer: Buffer.from('hello'),
      path: '/tmp/message.txt',
    });
  });

  it('bounds personal text output and never emits binary Base64', async () => {
    readMediaReference.mockResolvedValue({ buffer: Buffer.from('x'.repeat(20000)), path: '/tmp/file' });
    const tool = createReadFileTool('/tmp', { maxOutputBytes: 8000, maxReadBytes: 256 * 1024 });
    const text = await tool.execute('text', { path: 'media://inbound/file' });
    expect(text.details).toMatchObject({ truncated: true });
    expect((text.content[0] as { text: string }).text.length).toBeLessThanOrEqual(8000);
    vi.mocked(mimeTypeFromMediaPath).mockReturnValue('application/octet-stream');
    const binary = await tool.execute('binary', { path: 'media://inbound/file' });
    expect(binary.details).toMatchObject({ requiresSpecialist: true });
    expect(JSON.stringify(binary.content)).not.toContain('base64');
    expect(JSON.stringify(binary.content).length).toBeLessThan(300);
  });

  it('delegates oversized personal attachments with their original reference and size', async () => {
    readMediaReference.mockRejectedValue(Object.assign(new Error('Too large'), { code: 'MEDIA_READ_LIMIT', size: 900000 }));
    const result = await createReadFileTool('/tmp', { maxOutputBytes: 8000, maxReadBytes: 12000 })
      .execute('large', { path: 'media://inbound/large.txt' });
    expect(readMediaReference).toHaveBeenCalledWith('media://inbound/large.txt', 12000);
    expect(result.details).toMatchObject({ requiresSpecialist: true, reason: 'large_attachment', size: 900000, uri: 'media://inbound/large.txt' });
    expect((result.content[0] as { text: string }).text).toContain('Tell the user briefly');
  });

  it('keeps missing-file errors distinct from large attachments', async () => {
    readMediaReference.mockRejectedValue(new Error('ENOENT'));
    const result = await createReadFileTool('/tmp', { maxReadBytes: 12000 }).execute('missing', { path: 'media://inbound/missing' });
    expect(result.details).toMatchObject({ ok: false });
    expect(result.details).not.toHaveProperty('requiresSpecialist');
  });

  it('reads up to 5 MiB by default for media:// URIs', async () => {
    const tool = createReadFileTool('/tmp');

    const result = await tool.execute('call-1', { path: 'media://inbound/message.txt' });

    expect(readMediaReference).toHaveBeenCalledWith(
      'media://inbound/message.txt',
      5 * 1024 * 1024,
    );
    expect(result.details).toMatchObject({ ok: true, size: 5 });
  });

  it('returns native image content blocks for vision-capable models', async () => {
    readMediaReference.mockResolvedValue({ buffer: TINY_PNG, path: '/tmp/photo.png' });
    const tool = createReadFileTool('/tmp', { modelHasVision: true });
    const result = await tool.execute('img-1', { path: 'media://inbound/photo.png' });
    expect(result.details).toMatchObject({ ok: true, kind: 'image', mimeType: 'image/png' });
    expect(result.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'image', mimeType: 'image/png' }),
    ]));
  });

  it('reads SVG media:// attachments as text, caps large text attachments by default, and handles malformed file:// URIs safely', async () => {
    vi.mocked(mimeTypeFromMediaPath).mockReturnValue('image/svg+xml');
    readMediaReference.mockResolvedValue({ buffer: Buffer.from('<svg><rect /></svg>'), path: '/tmp/icon.svg' });
    const tool = createReadFileTool('/tmp');
    const svg = await tool.execute('svg-1', { path: 'media://inbound/icon.svg' });
    expect(svg.details).toMatchObject({ ok: true, kind: 'text' });
    expect((svg.content[0] as { text: string }).text).toContain('<svg>');

    vi.mocked(mimeTypeFromMediaPath).mockReturnValue('text/plain');
    readMediaReference.mockResolvedValue({ buffer: Buffer.from('a'.repeat(120_000)), path: '/tmp/huge.log' });
    const huge = await tool.execute('huge-1', { path: 'media://inbound/huge.log' });
    expect(huge.details).toMatchObject({ ok: true, truncated: true });
    expect((huge.content[0] as { text: string }).text.length).toBeLessThanOrEqual(50 * 1024);

    const badUri = await tool.execute('bad-uri', { path: 'file://relative/not-valid' });
    expect(badUri.details).toMatchObject({ status: 'failed' });
  });
});
