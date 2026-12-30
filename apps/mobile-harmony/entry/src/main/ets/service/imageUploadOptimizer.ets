import { image } from '@kit.ImageKit';
import { adaptivePolicyForQuality, NetworkQuality, xopcNetBridge } from './xopcNetBridge';
import {
  computeFitDimensions,
  IMAGE_OPTIMIZE_MAX_DIMENSION,
  IMAGE_OPTIMIZE_MAX_SOURCE_BYTES,
  IMAGE_OPTIMIZE_SKIP_BYTES,
  IMAGE_OPTIMIZE_TARGET_BYTES,
  isOptimizableRasterImage,
  isWebSafeImageMime,
  normalizeImageMime,
  replaceImageExtension,
  shouldAdoptOptimizedImage
} from '../common/imageOptimization';

export interface OptimizedHarmonyImage {
  name: string;
  mimeType: string;
  data: ArrayBuffer;
  optimized: boolean;
}

interface CompressionAttempt {
  dimension: number;
  quality: number;
}

export async function optimizeImageForQuality(
  data: ArrayBuffer,
  name: string,
  mimeType: string,
  hardMaxBytes: number,
  quality: NetworkQuality = xopcNetBridge.currentQuality()
): Promise<OptimizedHarmonyImage> {
  const target = adaptivePolicyForQuality(quality).imageTarget;
  const effectiveTargetBytes = Math.min(target.targetBytes, hardMaxBytes);
  const skipBelow = quality === 'poor' ? Math.min(IMAGE_OPTIMIZE_SKIP_BYTES, effectiveTargetBytes) : IMAGE_OPTIMIZE_SKIP_BYTES;
  return optimizeImageForUpload(data, name, mimeType, hardMaxBytes, effectiveTargetBytes, target.maxDimension, skipBelow);
}

export async function optimizeImageForUpload(
  data: ArrayBuffer,
  name: string,
  mimeType: string,
  hardMaxBytes: number,
  targetBytes: number = IMAGE_OPTIMIZE_TARGET_BYTES,
  maxDimension: number = IMAGE_OPTIMIZE_MAX_DIMENSION,
  skipBelowBytes: number = IMAGE_OPTIMIZE_SKIP_BYTES
): Promise<OptimizedHarmonyImage> {
  const originalSize = data.byteLength;
  const normalized = normalizeImageMime(mimeType, name);
  if (originalSize <= 0 || originalSize > IMAGE_OPTIMIZE_MAX_SOURCE_BYTES || !isOptimizableRasterImage(normalized, name)) {
    return { name, mimeType, data, optimized: false };
  }

  const webSafe = isWebSafeImageMime(normalized);
  if (webSafe && skipBelowBytes > 0 && originalSize <= skipBelowBytes && originalSize <= targetBytes) {
    return { name, mimeType: normalized, data, optimized: false };
  }

  const source = image.createImageSource(data);
  if (!source) {
    return { name, mimeType, data, optimized: false };
  }

  try {
    const info = await source.getImageInfo();
    const longest = Math.max(info.size.width, info.size.height);
    if (webSafe && originalSize <= targetBytes && longest > 0 && longest <= maxDimension) {
      return { name, mimeType: normalized, data, optimized: false };
    }

    const attempts: CompressionAttempt[] = [
      { dimension: maxDimension, quality: 85 },
      { dimension: maxDimension, quality: 74 },
      { dimension: Math.max(512, Math.round(maxDimension * 0.75)), quality: 68 },
      { dimension: Math.max(512, Math.round(maxDimension * 0.6)), quality: 60 },
      { dimension: Math.max(384, Math.round(maxDimension * 0.5)), quality: 50 },
      { dimension: Math.max(256, Math.round(maxDimension * 0.35)), quality: 42 }
    ];

    const packer = image.createImagePacker();
    let best: ArrayBuffer | undefined;
    try {
      for (const attempt of attempts) {
        const fitted = computeFitDimensions(info.size.width, info.size.height, attempt.dimension);
        const pixelMap = await source.createPixelMap({
          desiredSize: { width: fitted.width, height: fitted.height }
        });
        try {
          const packOptions: image.PackingOption = { format: 'image/jpeg', quality: attempt.quality };
          const packed = await packer.packToData(pixelMap, packOptions);
          if (packed.byteLength > 0 && (!best || packed.byteLength < best.byteLength)) {
            best = packed;
          }
          if (packed.byteLength > 0 && packed.byteLength <= targetBytes) {
            break;
          }
        } finally {
          await pixelMap.release();
        }
      }
    } finally {
      await packer.release();
    }

    if (!best || !shouldAdoptOptimizedImage(originalSize, best.byteLength, webSafe, hardMaxBytes)) {
      return { name, mimeType: normalized, data, optimized: false };
    }

    return {
      name: replaceImageExtension(name, 'image/jpeg'),
      mimeType: 'image/jpeg',
      data: best,
      optimized: true
    };
  } catch (_error) {
    return { name, mimeType, data, optimized: false };
  } finally {
    await source.release();
  }
}
