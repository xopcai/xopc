import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ request: vi.fn(), destroy: vi.fn(), transferAuth: vi.fn(), gateway: vi.fn(), save: vi.fn(), open: vi.fn(),
  write: vi.fn(), read: vi.fn(), stat: vi.fn(), mkdir: vi.fn(), unlink: vi.fn(), close: vi.fn(), assertConnection: vi.fn() }));
vi.mock('@kit.AbilityKit', () => ({ wantConstant: { Flags: { FLAG_AUTH_READ_URI_PERMISSION: 1 } } }));
vi.mock('@kit.ArkTS', () => ({ util: { generateRandomUUID: () => 'uuid',
  Base64Helper: class { decodeSync(source: string) { return new Uint8Array(Buffer.from(source, 'base64')); } } } }));
vi.mock('@kit.CoreFileKit', () => ({ fileIo: { open: mocks.open, write: mocks.write, read: mocks.read, stat: mocks.stat, mkdir: mocks.mkdir,
  unlink: mocks.unlink, close: mocks.close, OpenMode: { READ_ONLY: 0, WRITE_ONLY: 1, CREATE: 2, TRUNC: 4 } },
  fileUri: { getUriFromPath: (path: string): string => 'file://' + path }, picker: { DocumentViewPicker: class { save = mocks.save; } } }));
vi.mock('@kit.NetworkKit', () => ({ http: { createHttp: () => ({ request: mocks.request, destroy: mocks.destroy }),
  RequestMethod: { GET: 'GET' }, HttpDataType: { ARRAY_BUFFER: 'buffer' } } }));
vi.mock('../entry/src/main/ets/service/transport.ets', () => ({ XopcHttpError: class extends Error { constructor(code: number) { super(`HTTP_${code}`); } } }));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: { transferAuth: mocks.transferAuth, request: mocks.gateway,
  connectionRevision: () => 1, assertConnection: mocks.assertConnection, currentProfile: () => ({ gatewayId: 'gateway-1' }) } }));
import { readChatMedia, saveChatMedia, clearChatMediaCache, seedChatMediaCache, openChatMedia } from '../entry/src/main/ets/service/chatMedia.ets';
import { getCachedChatImageMetrics, rememberChatImageMetrics } from '../entry/src/main/ets/common/chatImageViewport.ets';
const file = { id: 'f', name: 'f.png', type: 'image', mimeType: 'image/png', size: 5, uri: 'xopc-file:f' };
describe('authenticated chat media transport', () => {
  beforeEach(() => { clearChatMediaCache(); vi.resetAllMocks(); mocks.transferAuth.mockResolvedValue({ origin: 'https://gateway.test', token: 'fixture-token' });
    mocks.request.mockResolvedValue({ responseCode: 200, result: new ArrayBuffer(5) }); });
  it('does not resolve an old workspace path against a newly activated Gateway', async () => {
    mocks.gateway.mockResolvedValueOnce(JSON.stringify({ space: { id: 'old-space' } }));
    mocks.assertConnection.mockImplementationOnce(() => { throw new Error('OPERATION_CANCELLED'); });
    await expect(readChatMedia({ ...file, uri: '', workspaceRelativePath: 'out/report.png' }, 'old-chat')).rejects.toThrow('OPERATION_CANCELLED');
    expect(mocks.gateway).not.toHaveBeenCalled(); expect(mocks.transferAuth).not.toHaveBeenCalled();
  });
  it('deduplicates concurrent reads and returns independent buffers from bounded cache', async () => {
    const file = { id: 'f', name: 'f.png', type: 'image', mimeType: 'image/png', size: 5, uri: 'media://inbound/f' };
    const [one, two] = await Promise.all([readChatMedia(file, 'c'), readChatMedia(file, 'c')]);
    new Uint8Array(one)[0] = 42;
    expect(new Uint8Array(two)[0]).toBe(0);
    expect(new Uint8Array(await readChatMedia(file, 'c'))[0]).toBe(0);
    expect(mocks.request).toHaveBeenCalledOnce();
    await readChatMedia(file, 'different-session'); expect(mocks.request).toHaveBeenCalledTimes(2);
  });
  it('does not cache failed requests and clears retained bytes explicitly', async () => {
    mocks.request.mockRejectedValueOnce(new Error('OFFLINE'));
    await expect(readChatMedia(file, 'c')).rejects.toThrow('OFFLINE');
    rememberChatImageMetrics('c:xopc-file:f::image/png', 640, 320);
    expect(getCachedChatImageMetrics('c:xopc-file:f::image/png')).toEqual({ width: 640, ratio: 2 });
    await readChatMedia(file, 'c'); clearChatMediaCache(); await readChatMedia(file, 'c');
    expect(getCachedChatImageMetrics('c:xopc-file:f::image/png')).toBeUndefined();
    expect(mocks.request).toHaveBeenCalledTimes(3);
  });
  it('seeds a sent voice recording and reuses it for the persisted history media', async () => {
    const bytes = Buffer.from('voice');
    mocks.open.mockResolvedValueOnce({ fd: 21 });
    mocks.write.mockResolvedValueOnce(bytes.byteLength);
    await seedChatMediaCache({ cacheDir: '/cache' } as never, {
      type: 'voice', name: 'voice.m4a', mimeType: 'audio/mp4', size: bytes.byteLength, data: bytes.toString('base64')
    }, 'conversation-1');
    expect(mocks.mkdir).toHaveBeenCalledWith('/cache/xopc-chat-media', true);
    expect(mocks.open.mock.calls[0][0]).toMatch(/^\/cache\/xopc-chat-media\/[a-f0-9]{16}\.audio$/);

    clearChatMediaCache();
    mocks.open.mockResolvedValueOnce({ fd: 22 });
    mocks.stat.mockResolvedValueOnce({ size: bytes.byteLength });
    mocks.read.mockImplementationOnce(async (_fd: number, output: ArrayBuffer): Promise<number> => {
      new Uint8Array(output).set(bytes); return bytes.byteLength;
    });
    const result = await readChatMedia({ id: 'server-media', type: 'audio', name: 'voice.m4a', mimeType: 'audio/mp4',
      size: bytes.byteLength, uri: 'media://inbound/server-id' }, 'conversation-1', { cacheDir: '/cache' } as never);
    expect(Buffer.from(result).toString()).toBe('voice');
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it('uses bounded authenticated requests for registered artifacts', async () => {
    await readChatMedia(file, 'c');
    expect(mocks.request).toHaveBeenCalledWith('https://gateway.test/api/files/f/content', expect.objectContaining({ maxRedirects: 0,
      maxLimit: 16 * 1024 * 1024, header: expect.objectContaining({
        Authorization: 'Bearer fixture-token',
        'X-Xopc-Client-Kind': 'harmony',
        'X-Xopc-Client-Platform': 'harmonyos',
      }) }));
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });
  it('never sends credentials or obtains a gateway token for external images', async () => {
    await readChatMedia({ ...file, uri: 'https://external.test/image.png' }, 'c');
    expect(mocks.transferAuth).not.toHaveBeenCalled(); expect(mocks.request.mock.calls[0][1].header).toBeUndefined();
  });
  it('resolves workspace files only within the current session file space', async () => {
    mocks.gateway.mockResolvedValueOnce(JSON.stringify({ space: { id: 'space' } })).mockResolvedValueOnce(JSON.stringify({ resource: { id: 'resolved' } }));
    await readChatMedia({ ...file, uri: '', workspaceRelativePath: 'out/report.png' }, 'c/d');
    expect(mocks.gateway.mock.calls).toEqual([['/api/files/contexts/session/c%2Fd'], ['/api/files/resolve', 'POST', JSON.stringify({ spaceId: 'space', path: 'out/report.png' })]]);
    expect(mocks.request.mock.calls[0][0]).toBe('https://gateway.test/api/files/resolved/content');
  });
  it('releases HTTP resources on errors and never decodes an error response as an image', async () => {
    mocks.request.mockResolvedValueOnce({ responseCode: 404, result: new ArrayBuffer(1) });
    await expect(readChatMedia(file, 'c')).rejects.toThrow('HTTP_404'); expect(mocks.destroy).toHaveBeenCalledOnce();
  });
  it('rejects oversized metadata before HTTP and decodes embedded media offline', async () => {
    await expect(readChatMedia({ ...file, size: 17000000 }, 'c')).rejects.toThrow('INVALID_MEDIA_OR_TOO_LARGE');
    expect(await readChatMedia({ ...file, uri: 'data:image/png;base64,YQ==' }, '')).toEqual(new Uint8Array([97]).buffer);
    expect(mocks.request).not.toHaveBeenCalled(); expect(mocks.transferAuth).not.toHaveBeenCalled();
  });
  it('does not create or truncate a document when its download fails', async () => {
    mocks.request.mockRejectedValueOnce(new Error('OFFLINE'));
    await expect(saveChatMedia({} as never, file, 'c')).rejects.toThrow('OFFLINE');
    expect(mocks.save).not.toHaveBeenCalled(); expect(mocks.open).not.toHaveBeenCalled();
  });
  it('honors picker cancellation without opening a destination', async () => {
    mocks.save.mockResolvedValueOnce([]);
    await saveChatMedia({} as never, file, 'c');
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it('closes the destination and reports incomplete writes', async () => {
    mocks.save.mockResolvedValueOnce(['file://selected']); mocks.open.mockResolvedValueOnce({ fd: 17 }); mocks.write.mockResolvedValueOnce(2);
    await expect(saveChatMedia({} as never, file, 'c')).rejects.toThrow('INCOMPLETE_FILE_WRITE');
    expect(mocks.close).toHaveBeenCalledWith({ fd: 17 });
  });
  it('materializes a bounded cache file and grants read access to a system viewer', async () => {
    const startAbility = vi.fn().mockResolvedValue(undefined);
    mocks.mkdir.mockResolvedValue(undefined); mocks.open.mockResolvedValueOnce({ fd: 31 });
    mocks.write.mockResolvedValue(5);
    await openChatMedia({ cacheDir: '/cache', startAbility } as never,
      { ...file, name: 'report.pdf', mimeType: 'application/octet-stream' }, 'c');
    expect(mocks.mkdir.mock.calls[0][0]).toMatch(/^\/cache\/xopc-open-files\/[a-f0-9]{16}$/);
    expect(mocks.open.mock.calls[0][0]).toMatch(/^\/cache\/xopc-open-files\/[a-f0-9]{16}\/report\.pdf$/);
    expect(startAbility).toHaveBeenCalledWith(expect.objectContaining({ action: 'ohos.want.action.viewData', type: 'application/pdf', flags: 1 }));
  });
  it('does not reuse stale memory or disk bytes for editable managed documents', async () => {
    await readChatMedia(file, 'c', { cacheDir: '/cache' } as never);
    await readChatMedia(file, 'c', { cacheDir: '/cache' } as never);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it('rejects invalid or oversized HTTP bodies even when metadata claims a small file', async () => {
    for (const body of ['wrong type', new ArrayBuffer(16 * 1024 * 1024 + 1)]) {
      mocks.request.mockResolvedValueOnce({ responseCode: 200, result: body });
      await expect(readChatMedia(file, 'c')).rejects.toThrow('INVALID_MEDIA_OR_TOO_LARGE');
    }
    expect(mocks.destroy).toHaveBeenCalledTimes(2);
  });
});
