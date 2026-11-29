import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  open: vi.fn(),
  stat: vi.fn(),
  read: vi.fn(),
  close: vi.fn(),
  fileName: 'sample.png',
  getImageInfo: vi.fn(),
  createPixelMap: vi.fn(),
  packToData: vi.fn(),
  sourceRelease: vi.fn(),
  pixelRelease: vi.fn(),
  packerRelease: vi.fn(),
}));
vi.mock('@kit.AbilityKit', () => ({}));
vi.mock('@kit.CoreFileKit', () => ({
  picker: { DocumentSelectOptions: class {}, DocumentViewPicker: class { select = mocks.select; } },
  fileUri: { FileUri: class { get name() { return mocks.fileName; } } },
  fileIo: { OpenMode: { READ_ONLY: 0 }, open: mocks.open, stat: mocks.stat, read: mocks.read, close: mocks.close },
}));
vi.mock('@kit.ArkTS', () => ({ util: { Base64Helper: class { async encodeToString(data: Uint8Array) { return Buffer.from(data).toString('base64'); } } } }));
vi.mock('@kit.ImageKit', () => ({
  image: {
    createImageSource: vi.fn(() => ({
      getImageInfo: mocks.getImageInfo,
      createPixelMap: mocks.createPixelMap,
      release: mocks.sourceRelease,
    })),
    createImagePacker: vi.fn(() => ({
      packToData: mocks.packToData,
      release: mocks.packerRelease,
    })),
  },
}));
import { pickChatAttachment } from '../entry/src/main/ets/service/chatAttachmentPicker.ets';
describe('native attachment picker', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.fileName = 'sample.png';
    mocks.select.mockResolvedValue(['file://selected']);
    mocks.open.mockResolvedValue({ fd: 1 });
    mocks.stat.mockResolvedValue({ size: 3 });
    mocks.read.mockImplementation(async (_fd, data) => { new Uint8Array(data).set([1, 2, 3]); return 3; });
    mocks.getImageInfo.mockResolvedValue({ size: { width: 4000, height: 3000 } });
    mocks.createPixelMap.mockResolvedValue({ release: mocks.pixelRelease });
    mocks.packToData.mockResolvedValue(new Uint8Array([9, 8, 7, 6]).buffer);
  });
  it('reads only the selected URI, closes it, and emits standard base64 without local paths', async () => {
    expect(await pickChatAttachment({} as never, [])).toEqual({ name: 'sample.png', mimeType: 'image/png', type: 'image', size: 3, data: 'AQID' });
    expect(mocks.open).toHaveBeenCalledWith('file://selected', 0); expect(mocks.close).toHaveBeenCalledOnce();
  });
  it('does nothing when the system picker is cancelled', async () => {
    mocks.select.mockResolvedValue([]); expect(await pickChatAttachment({} as never, [])).toBeUndefined();
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it('closes an oversized non-image file before reading or encoding it', async () => {
    mocks.fileName = 'archive.pdf';
    mocks.stat.mockResolvedValue({ size: 21 * 1024 * 1024 });
    await expect(pickChatAttachment({} as never, [])).rejects.toThrow('ATTACHMENT_LIMIT_20_MB');
    expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.close).toHaveBeenCalledOnce();
  });
  it('compresses oversized raster images on device before base64 encoding', async () => {
    const rawSize = 5 * 1024 * 1024;
    mocks.fileName = 'camera.png';
    mocks.stat.mockResolvedValue({ size: rawSize });
    mocks.read.mockResolvedValue(rawSize);
    const result = await pickChatAttachment({} as never, []);
    expect(result).toEqual({ name: 'camera.jpg', mimeType: 'image/jpeg', type: 'image', size: 4, data: 'CQgHBg==' });
    expect(mocks.createPixelMap).toHaveBeenCalledWith({ desiredSize: { width: 2048, height: 1536 } });
    expect(mocks.sourceRelease).toHaveBeenCalledOnce();
    expect(mocks.pixelRelease).toHaveBeenCalledOnce();
    expect(mocks.packerRelease).toHaveBeenCalledOnce();
  });
  it('rejects truncated reads and still closes the file', async () => {
    mocks.read.mockResolvedValue(2); await expect(pickChatAttachment({} as never, [])).rejects.toThrow('INCOMPLETE_FILE_READ');
    expect(mocks.close).toHaveBeenCalledOnce();
  });
});
