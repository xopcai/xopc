export const IMAGE_OPTIMIZE_TARGET_BYTES: number = 2 * 1024 * 1024;
export const IMAGE_OPTIMIZE_SKIP_BYTES: number = 512 * 1024;
export const IMAGE_OPTIMIZE_MAX_DIMENSION: number = 2048;
export const IMAGE_OPTIMIZE_MAX_SOURCE_BYTES: number = 64 * 1024 * 1024;

export interface ImageDimensions {
  width: number;
  height: number;
}

export function normalizeImageMime(mimeType: string, fileName: string): string {
  const cleaned = mimeType.split(';')[0].trim().toLowerCase();
  if (cleaned.startsWith('image/')) return cleaned;
  const extension = fileName.toLowerCase().split('.').pop() ?? '';
  switch (extension) {
    case 'jpg': case 'jpeg': return 'image/jpeg';
    case 'png': return 'image/png';
    case 'webp': return 'image/webp';
    case 'gif': return 'image/gif';
    case 'svg': case 'svgz': return 'image/svg+xml';
    case 'heic': return 'image/heic';
    case 'heif': return 'image/heif';
    case 'bmp': return 'image/bmp';
    case 'tif': case 'tiff': return 'image/tiff';
    case 'avif': return 'image/avif';
    default: return cleaned;
  }
}

export function isWebSafeImageMime(mimeType: string): boolean {
  const lower = mimeType.toLowerCase();
  return lower === 'image/jpeg' || lower === 'image/png' || lower === 'image/webp';
}

export function isOptimizableRasterImage(mimeType: string, fileName: string): boolean {
  const normalized = normalizeImageMime(mimeType, fileName);
  if (normalized === 'image/gif' || normalized === 'image/svg+xml') return false;
  return normalized.startsWith('image/');
}

export function computeFitDimensions(width: number, height: number, maxDimension: number): ImageDimensions {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  const longest = Math.max(safeWidth, safeHeight);
  if (longest <= maxDimension) {
    return { width: safeWidth, height: safeHeight };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale))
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
    return trimmed.slice(0, dot) + ext;
  }
  return trimmed + ext;
}

export function shouldAdoptOptimizedImage(
  originalBytes: number,
  optimizedBytes: number,
  webSafeOriginal: boolean,
  hardMaxBytes: number
): boolean {
  if (optimizedBytes <= 0) return false;
  const mustConvert = !webSafeOriginal || originalBytes > hardMaxBytes;
  return mustConvert || optimizedBytes < originalBytes;
}
