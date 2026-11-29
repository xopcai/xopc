export const CLIENT_IMAGE_TARGET_BYTES = 2 * 1024 * 1024;
export const CLIENT_IMAGE_SKIP_BYTES = 512 * 1024;
export const CLIENT_IMAGE_MAX_DIMENSION = 2048;
export const CLIENT_IMAGE_SOURCE_MAX_BYTES = 64 * 1024 * 1024;

const WEB_SAFE_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const SKIP_IMAGE_MIMES = new Set(['image/gif', 'image/svg+xml']);
const OPTIMIZABLE_EXT_RE = /\.(jpe?g|png|webp|bmp|avif|heic|heif|tiff?)$/i;
const SKIP_EXT_RE = /\.(gif|svgz?)$/i;

export interface ImageOptimizationOptions {
  /** Desired upper bound in bytes after compression (default: 2 MiB). */
  targetBytes?: number;
  /** Maximum width or height in pixels (default: 2048). */
  maxDimension?: number;
  /** Maximum raw input bytes accepted for client-side decoding (default: 64 MiB). */
  maxSourceBytes?: number;
  /** Hard byte limit for upload acceptance; forces adopting smaller output even above target. */
  hardMaxBytes?: number;
  /** Skip decoding small web-safe images below this byte size (default: 512 KiB). */
  skipBelowBytes?: number;
  /** Preferred output MIME types in order (default: ['image/webp', 'image/jpeg']). */
  preferredMimeTypes?: readonly string[];
}

export interface OptimizedImageResult {
  file: File;
  optimized: boolean;
  originalSize: number;
}

export function normalizeImageMime(mimeType: string | undefined, fileName?: string): string {
  const normalized = (mimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (normalized.startsWith('image/')) return normalized;
  if (fileName) {
    if (SKIP_EXT_RE.test(fileName)) {
      return /\.gif$/i.test(fileName) ? 'image/gif' : 'image/svg+xml';
    }
    const ext = fileName.split('.').pop()?.toLowerCase();
    switch (ext) {
      case 'jpg':
      case 'jpeg':
        return 'image/jpeg';
      case 'png':
        return 'image/png';
      case 'webp':
        return 'image/webp';
      case 'bmp':
        return 'image/bmp';
      case 'avif':
        return 'image/avif';
      case 'heic':
        return 'image/heic';
      case 'heif':
        return 'image/heif';
      case 'tif':
      case 'tiff':
        return 'image/tiff';
      default:
        break;
    }
  }
  return normalized;
}

export function isWebSafeImageMime(mimeType: string): boolean {
  return WEB_SAFE_IMAGE_MIMES.has(mimeType.toLowerCase());
}

export function isOptimizableRasterImage(mimeType: string | undefined, fileName?: string): boolean {
  const mime = normalizeImageMime(mimeType, fileName);
  if (SKIP_IMAGE_MIMES.has(mime)) return false;
  if (fileName && SKIP_EXT_RE.test(fileName)) return false;
  if (mime.startsWith('image/')) return true;
  return Boolean(fileName && OPTIMIZABLE_EXT_RE.test(fileName));
}

export function computeFitDimensions(
  width: number,
  height: number,
  maxDimension: number,
): { width: number; height: number } {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  const longest = Math.max(safeWidth, safeHeight);
  if (longest <= maxDimension) {
    return { width: safeWidth, height: safeHeight };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

export function replaceImageExtension(fileName: string, targetMimeType: string): string {
  const ext = targetMimeType === 'image/webp'
    ? '.webp'
    : targetMimeType === 'image/jpeg'
      ? '.jpg'
      : targetMimeType === 'image/png'
        ? '.png'
        : '';
  if (!ext) return fileName;
  const trimmed = fileName.trim() || 'image';
  const dot = trimmed.lastIndexOf('.');
  if (dot > 0 && dot < trimmed.length - 1) {
    return `${trimmed.slice(0, dot)}${ext}`;
  }
  return `${trimmed}${ext}`;
}

interface DecodedRasterImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

function hasCanvasEncoder(): boolean {
  if (typeof OffscreenCanvas !== 'undefined') return true;
  if (typeof document === 'undefined') return false;
  try {
    const probe = document.createElement('canvas');
    return typeof probe.toBlob === 'function' && probe.getContext('2d') !== null;
  } catch {
    return false;
  }
}

async function decodeRasterImage(file: Blob): Promise<DecodedRasterImage | null> {
  if (!hasCanvasEncoder()) {
    return null;
  }
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          release: () => bitmap.close(),
        };
      }
      bitmap.close();
    } catch {
      // Fall through to HTMLImageElement decoding when createImageBitmap fails.
    }
  }

  if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const timer = setTimeout(() => reject(new Error('Image decode timed out')), 10_000);
      el.onload = () => { clearTimeout(timer); resolve(el); };
      el.onerror = () => { clearTimeout(timer); reject(new Error('Image decode failed')); };
      el.src = objectUrl;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) {
      URL.revokeObjectURL(objectUrl);
      return null;
    }
    return {
      source: img,
      width,
      height,
      release: () => URL.revokeObjectURL(objectUrl),
    };
  } catch {
    URL.revokeObjectURL(objectUrl);
    return null;
  }
}

async function renderCanvasBlob(
  source: CanvasImageSource,
  width: number,
  height: number,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        if (mimeType === 'image/jpeg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, width, height);
        }
        ctx.drawImage(source, 0, 0, width, height);
        const blob = await canvas.convertToBlob({ type: mimeType, quality });
        if (blob.size > 0) return blob;
      }
    } catch {
      // Fall through to HTMLCanvasElement.
    }
  }

  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  if (mimeType === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(source, 0, 0, width, height);
  return await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob && blob.size > 0 ? blob : null), mimeType, quality);
  });
}

/**
 * Downscale and re-encode large raster images in the browser before upload so photos
 * upload faster and stay within model/gateway size budgets while leaving small or
 * non-raster assets (GIF, SVG) untouched.
 */
export async function optimizeImageForUpload(
  file: File,
  options: ImageOptimizationOptions = {},
): Promise<OptimizedImageResult> {
  const originalSize = file.size;
  const targetBytes = options.targetBytes ?? CLIENT_IMAGE_TARGET_BYTES;
  const maxDimension = options.maxDimension ?? CLIENT_IMAGE_MAX_DIMENSION;
  const maxSourceBytes = options.maxSourceBytes ?? CLIENT_IMAGE_SOURCE_MAX_BYTES;
  const hardMaxBytes = options.hardMaxBytes ?? targetBytes;
  const skipBelowBytes = options.skipBelowBytes ?? CLIENT_IMAGE_SKIP_BYTES;
  const preferredMimeTypes = options.preferredMimeTypes ?? ['image/webp', 'image/jpeg'];

  const mime = normalizeImageMime(file.type, file.name);
  if (
    originalSize <= 0
    || originalSize > maxSourceBytes
    || !isOptimizableRasterImage(mime, file.name)
  ) {
    return { file, optimized: false, originalSize };
  }

  const webSafe = isWebSafeImageMime(mime);
  if (webSafe && skipBelowBytes > 0 && originalSize <= skipBelowBytes && originalSize <= targetBytes) {
    return { file, optimized: false, originalSize };
  }

  const decoded = await decodeRasterImage(file);
  if (!decoded) {
    return { file, optimized: false, originalSize };
  }

  try {
    const longestEdge = Math.max(decoded.width, decoded.height);
    if (webSafe && originalSize <= targetBytes && longestEdge <= maxDimension) {
      return { file, optimized: false, originalSize };
    }

    const attempts: Array<{ dimension: number; quality: number }> = [
      { dimension: maxDimension, quality: 0.85 },
      { dimension: maxDimension, quality: 0.74 },
      { dimension: Math.max(512, Math.round(maxDimension * 0.75)), quality: 0.68 },
      { dimension: Math.max(512, Math.round(maxDimension * 0.6)), quality: 0.6 },
      { dimension: Math.max(384, Math.round(maxDimension * 0.5)), quality: 0.5 },
      { dimension: Math.max(256, Math.round(maxDimension * 0.35)), quality: 0.42 },
    ];

    let activeMime = preferredMimeTypes[0] ?? 'image/jpeg';
    let bestBlob: Blob | null = null;

    for (const attempt of attempts) {
      const fitted = computeFitDimensions(decoded.width, decoded.height, attempt.dimension);
      let candidate = await renderCanvasBlob(decoded.source, fitted.width, fitted.height, activeMime, attempt.quality);

      // Safari/older engines may silently fall back to image/png when image/webp is unsupported.
      if (
        (!candidate || (candidate.type && candidate.type !== activeMime))
        && preferredMimeTypes.length > 1
        && activeMime === preferredMimeTypes[0]
      ) {
        activeMime = preferredMimeTypes[1]!;
        candidate = await renderCanvasBlob(decoded.source, fitted.width, fitted.height, activeMime, attempt.quality);
      }

      if (!candidate) continue;
      if (!bestBlob || candidate.size < bestBlob.size) {
        bestBlob = candidate;
      }
      if (candidate.size <= targetBytes) {
        break;
      }
    }

    if (!bestBlob) {
      return { file, optimized: false, originalSize };
    }

    const mustConvert = !webSafe || originalSize > hardMaxBytes;
    if (!mustConvert && bestBlob.size >= originalSize) {
      return { file, optimized: false, originalSize };
    }

    const outputMime = bestBlob.type || activeMime;
    const outputFile = new File(
      [bestBlob],
      replaceImageExtension(file.name, outputMime),
      { type: outputMime, lastModified: file.lastModified || Date.now() },
    );

    return {
      file: outputFile,
      optimized: true,
      originalSize,
    };
  } finally {
    decoded.release();
  }
}
