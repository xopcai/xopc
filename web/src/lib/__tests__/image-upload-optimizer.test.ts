import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  computeFitDimensions,
  isOptimizableRasterImage,
  optimizeImageForUpload,
  replaceImageExtension,
} from '../image-upload-optimizer';

describe('image-upload-optimizer helpers', () => {
  it('identifies optimizable raster images and skips GIF/SVG/non-images', () => {
    expect(isOptimizableRasterImage('image/jpeg', 'photo.jpg')).toBe(true);
    expect(isOptimizableRasterImage('image/png', 'screenshot.png')).toBe(true);
    expect(isOptimizableRasterImage('image/webp', 'pic.webp')).toBe(true);
    expect(isOptimizableRasterImage('image/heic', 'IMG_001.HEIC')).toBe(true);
    expect(isOptimizableRasterImage('', 'photo.jpg')).toBe(true);

    expect(isOptimizableRasterImage('image/gif', 'anim.gif')).toBe(false);
    expect(isOptimizableRasterImage('image/svg+xml', 'icon.svg')).toBe(false);
    expect(isOptimizableRasterImage('application/pdf', 'doc.pdf')).toBe(false);
  });

  it('scales dimensions down while preserving aspect ratio without upscaling', () => {
    expect(computeFitDimensions(4000, 3000, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(computeFitDimensions(1000, 3000, 2048)).toEqual({ width: 683, height: 2048 });
    expect(computeFitDimensions(1200, 800, 2048)).toEqual({ width: 1200, height: 800 });
  });

  it('replaces image extension when MIME type changes', () => {
    expect(replaceImageExtension('photo.PNG', 'image/webp')).toBe('photo.webp');
    expect(replaceImageExtension('IMG_1.heic', 'image/jpeg')).toBe('IMG_1.jpg');
    expect(replaceImageExtension('clipboard', 'image/webp')).toBe('clipboard.webp');
  });
});

describe('optimizeImageForUpload', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('skips small web-safe images without decoding', async () => {
    const createBitmap = vi.fn();
    vi.stubGlobal('createImageBitmap', createBitmap);

    const file = new File([new Uint8Array(100 * 1024)], 'small.png', { type: 'image/png' });
    const result = await optimizeImageForUpload(file);

    expect(result.optimized).toBe(false);
    expect(result.file).toBe(file);
    expect(createBitmap).not.toHaveBeenCalled();
  });

  it('skips GIF and SVG files regardless of size', async () => {
    const createBitmap = vi.fn();
    vi.stubGlobal('createImageBitmap', createBitmap);

    const gif = new File([new Uint8Array(4 * 1024 * 1024)], 'anim.gif', { type: 'image/gif' });
    const result = await optimizeImageForUpload(gif);

    expect(result.optimized).toBe(false);
    expect(result.file).toBe(gif);
    expect(createBitmap).not.toHaveBeenCalled();
  });

  it('downscales and re-encodes oversized raster images via OffscreenCanvas', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close })));

    const drawImage = vi.fn();
    const convertToBlob = vi.fn(async ({ type }: { type: string }) => new Blob([new Uint8Array(256 * 1024)], { type }));
    class FakeOffscreenCanvas {
      width: number;
      height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
      }
      getContext() {
        return { drawImage, fillRect: vi.fn(), fillStyle: '' };
      }
      convertToBlob = convertToBlob;
    }
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);

    const file = new File([new Uint8Array(6 * 1024 * 1024)], 'huge.png', { type: 'image/png' });
    const result = await optimizeImageForUpload(file, { targetBytes: 2 * 1024 * 1024, maxDimension: 2048 });

    expect(result.optimized).toBe(true);
    expect(result.file.name).toBe('huge.webp');
    expect(result.file.type).toBe('image/webp');
    expect(result.file.size).toBe(256 * 1024);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2048, 1536);
    expect(close).toHaveBeenCalledOnce();
  });

  it('falls back to JPEG when browser returns image/png for unsupported WebP', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 3000, height: 2000, close })));

    const convertToBlob = vi.fn(async ({ type }: { type: string }) => {
      if (type === 'image/webp') {
        return new Blob([new Uint8Array(3 * 1024 * 1024)], { type: 'image/png' });
      }
      return new Blob([new Uint8Array(400 * 1024)], { type: 'image/jpeg' });
    });
    class FakeOffscreenCanvas {
      constructor(public width: number, public height: number) {}
      getContext() {
        return { drawImage: vi.fn(), fillRect: vi.fn(), fillStyle: '' };
      }
      convertToBlob = convertToBlob;
    }
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);

    const file = new File([new Uint8Array(5 * 1024 * 1024)], 'camera.png', { type: 'image/png' });
    const result = await optimizeImageForUpload(file);

    expect(result.optimized).toBe(true);
    expect(result.file.type).toBe('image/jpeg');
    expect(result.file.name).toBe('camera.jpg');
    expect(result.file.size).toBe(400 * 1024);
  });
});
