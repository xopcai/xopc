import { describe, expect, it } from 'vitest';
import {
  computeFitDimensions,
  isOptimizableRasterImage,
  replaceImageExtension,
  shouldAdoptOptimizedImage,
} from '../entry/src/main/ets/common/imageOptimization.ets';

describe('Harmony image upload optimization helpers', () => {
  it('identifies optimizable raster formats and skips GIF/SVG/documents', () => {
    expect(isOptimizableRasterImage('image/jpeg', 'photo.jpg')).toBe(true);
    expect(isOptimizableRasterImage('image/png', 'shot.png')).toBe(true);
    expect(isOptimizableRasterImage('image/heic', 'IMG.HEIC')).toBe(true);
    expect(isOptimizableRasterImage('', 'photo.webp')).toBe(true);

    expect(isOptimizableRasterImage('image/gif', 'anim.gif')).toBe(false);
    expect(isOptimizableRasterImage('image/svg+xml', 'icon.svg')).toBe(false);
    expect(isOptimizableRasterImage('application/pdf', 'doc.pdf')).toBe(false);
  });

  it('fits dimensions within max edge without upscaling', () => {
    expect(computeFitDimensions(4000, 3000, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(computeFitDimensions(1200, 2400, 2048)).toEqual({ width: 1024, height: 2048 });
    expect(computeFitDimensions(800, 600, 2048)).toEqual({ width: 800, height: 600 });
  });

  it('updates extension and enforces non-inflation guard for web-safe originals', () => {
    expect(replaceImageExtension('photo.PNG', 'image/jpeg')).toBe('photo.jpg');
    expect(shouldAdoptOptimizedImage(4 * 1024 * 1024, 1 * 1024 * 1024, true, 20 * 1024 * 1024)).toBe(true);
    expect(shouldAdoptOptimizedImage(1 * 1024 * 1024, 2 * 1024 * 1024, true, 20 * 1024 * 1024)).toBe(false);
    expect(shouldAdoptOptimizedImage(3 * 1024 * 1024, 3 * 1024 * 1024, false, 20 * 1024 * 1024)).toBe(true);
  });
});
