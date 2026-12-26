// Keep the same image point under the gesture focal point across zoom changes.
export function imageZoomOffset(focal: number, startOffset: number, startZoom: number, nextZoom: number): number {
  return focal - (focal - startOffset) * nextZoom / startZoom;
}

export function boundedImageOffset(offset: number, fittedExtent: number, viewportExtent: number, zoom: number): number {
  const limit = Math.max(0, (fittedExtent * zoom - viewportExtent) / 2);
  return Math.max(-limit, Math.min(limit, offset));
}

export function chatImageGridColumns(count: number): number {
  return count <= 1 ? 1 : count === 2 || count === 4 ? 2 : 3;
}

export function chatImageGridHeight(count: number, viewport: number, gap: number): number {
  if (count <= 0) return 0;
  const columns = chatImageGridColumns(count);
  const tile = Math.max(1, (viewport - (columns - 1) * gap) / columns);
  return Math.ceil(count / columns) * (tile + gap) - gap;
}

export const CHAT_IMAGE_MAX_VISIBLE = 9;
export const CHAT_IMAGE_COLLAGE_GAP_VP = 2;
export const CHAT_USER_MEDIA_INSET_VP = 0;
export const CHAT_USER_MULTI_PHOTO_VERTICAL_PADDING_VP = 8;
export const CHAT_USER_SINGLE_PHOTO_MIN_WIDTH_VP = 216;
export const CHAT_USER_MULTI_PHOTO_MIN_WIDTH_VP = 264;
export const CHAT_USER_PHOTO_MAX_WIDTH_VP = 268;
export const CHAT_CAPTIONED_SINGLE_PHOTO_MAX_HEIGHT_VP = 220;
export const CHAT_SINGLE_PHOTO_MAX_HEIGHT_VP = 280;
export const CHAT_SINGLE_PHOTO_MIN_HEIGHT_VP = 112;
export const CHAT_STANDALONE_PHOTO_MIN_WIDTH_VP = 156;
export const CHAT_STANDALONE_PHOTO_WIDTH_VP = 256;
export const CHAT_DEFAULT_PHOTO_ASPECT_RATIO = 4 / 3;
export const CHAT_TALL_PORTRAIT_ASPECT_THRESHOLD = 0.65;

export interface XopcChatImageSize {
  width: number;
  height: number;
}

export interface XopcChatCollageRow {
  startIndex: number;
  count: number;
  tileWidth: number;
  tileHeight: number;
}

export interface XopcChatCollagePlan {
  asymmetricThree: boolean;
  totalHeight: number;
  leftWidth: number;
  rightWidth: number;
  rightTileHeight: number;
  rows: XopcChatCollageRow[];
}

export function chatCollageOverflowCount(imageCount: number): number {
  return Math.max(0, imageCount - CHAT_IMAGE_MAX_VISIBLE);
}

export function prefersTopCropForChatPhoto(naturalRatio: number): boolean {
  return Number.isFinite(naturalRatio) && naturalRatio > 0 && naturalRatio < CHAT_TALL_PORTRAIT_ASPECT_THRESHOLD;
}

export function computeSingleChatImageSize(
  availableWidth: number,
  naturalRatio: number,
  fillWidth: boolean = true,
): XopcChatImageSize {
  const safeAvailable = Math.max(1, availableWidth);
  const validRatio = Number.isFinite(naturalRatio) && naturalRatio > 0 ? naturalRatio : 0;
  if (fillWidth) {
    const clamped = Math.min(1.95, Math.max(0.75, validRatio || CHAT_DEFAULT_PHOTO_ASPECT_RATIO));
    const height = Math.min(
      CHAT_CAPTIONED_SINGLE_PHOTO_MAX_HEIGHT_VP,
      Math.max(CHAT_SINGLE_PHOTO_MIN_HEIGHT_VP, safeAvailable / clamped),
    );
    return { width: safeAvailable, height };
  }
  const maxWidth = Math.min(safeAvailable, CHAT_STANDALONE_PHOTO_WIDTH_VP);
  const minWidth = Math.min(maxWidth, CHAT_STANDALONE_PHOTO_MIN_WIDTH_VP);
  if (!validRatio) {
    const width = Math.min(maxWidth, 232);
    const height = Math.min(
      CHAT_SINGLE_PHOTO_MAX_HEIGHT_VP,
      Math.max(CHAT_SINGLE_PHOTO_MIN_HEIGHT_VP, width / CHAT_DEFAULT_PHOTO_ASPECT_RATIO),
    );
    return { width, height };
  }
  const clamped = Math.min(1.85, Math.max(0.62, validRatio));
  if (clamped < 0.9) {
    const targetHeight = Math.min(CHAT_SINGLE_PHOTO_MAX_HEIGHT_VP, maxWidth / clamped);
    const width = Math.min(maxWidth, Math.max(minWidth, targetHeight * clamped));
    const height = Math.min(
      CHAT_SINGLE_PHOTO_MAX_HEIGHT_VP,
      Math.max(CHAT_SINGLE_PHOTO_MIN_HEIGHT_VP, width / clamped),
    );
    return { width, height };
  }
  if (clamped <= 1.15) {
    const width = Math.min(maxWidth, 228);
    const height = Math.min(
      CHAT_SINGLE_PHOTO_MAX_HEIGHT_VP,
      Math.max(CHAT_SINGLE_PHOTO_MIN_HEIGHT_VP, width / clamped),
    );
    return { width, height };
  }
  const height = Math.min(
    CHAT_SINGLE_PHOTO_MAX_HEIGHT_VP,
    Math.max(CHAT_SINGLE_PHOTO_MIN_HEIGHT_VP, maxWidth / clamped),
  );
  return { width: maxWidth, height };
}

export function computeChatCollagePlan(
  imageCount: number,
  availableWidth: number,
  gap: number = CHAT_IMAGE_COLLAGE_GAP_VP,
): XopcChatCollagePlan {
  const safeWidth = Math.max(2, availableWidth);
  const visible = Math.min(Math.max(0, imageCount), CHAT_IMAGE_MAX_VISIBLE);
  if (visible === 3) {
    const totalHeight = Math.min(240, Math.max(140, safeWidth * 0.72));
    const usableWidth = Math.max(2, safeWidth - gap);
    const leftWidth = usableWidth * 0.58;
    const rightWidth = Math.max(1, usableWidth - leftWidth);
    const rightTileHeight = Math.max(1, (totalHeight - gap) / 2);
    return {
      asymmetricThree: true,
      totalHeight,
      leftWidth,
      rightWidth,
      rightTileHeight,
      rows: [],
    };
  }
  let counts: number[] = [];
  if (visible === 1) counts = [1];
  else if (visible === 2) counts = [2];
  else if (visible === 4) counts = [2, 2];
  else if (visible === 5) counts = [2, 3];
  else if (visible === 6) counts = [3, 3];
  else if (visible === 7) counts = [2, 3, 2];
  else if (visible === 8) counts = [2, 3, 3];
  else if (visible >= 9) counts = [3, 3, 3];

  const rows: XopcChatCollageRow[] = [];
  let offset = 0;
  let totalHeight = 0;
  for (let i = 0; i < counts.length; i++) {
    const count = counts[i];
    const tileWidth = Math.max(1, (safeWidth - gap * (count - 1)) / count);
    let tileHeight: number;
    if (visible === 2) {
      tileHeight = Math.max(100, (safeWidth - gap) * 0.56);
    } else if (visible === 4) {
      tileHeight = Math.min(144, Math.max(96, tileWidth));
    } else if (count === 2 && visible === 5) {
      tileHeight = Math.max(92, (safeWidth - gap) * 0.46);
    } else if (count === 2) {
      tileHeight = Math.max(88, (safeWidth - gap) * 0.42);
    } else {
      tileHeight = Math.max(64, tileWidth);
    }
    rows.push({ startIndex: offset, count, tileWidth, tileHeight });
    totalHeight += tileHeight + (i > 0 ? gap : 0);
    offset += count;
  }
  return {
    asymmetricThree: false,
    totalHeight,
    leftWidth: 0,
    rightWidth: 0,
    rightTileHeight: 0,
    rows,
  };
}

export const CHAT_IMAGE_STACK_MAX_VISIBLE = 3;
export const CHAT_IMAGE_STACK_ASPECT_RATIO = 4 / 5;

export interface XopcChatImageStackLayer {
  offsetX: number;
  offsetY: number;
  rotate: number;
  scale: number;
  opacity: number;
  zIndex: number;
}

export function wrapChatImageStackIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  return ((index % count) + count) % count;
}

export function visibleChatImageStackIndices(activeIndex: number, count: number): number[] {
  if (count <= 0) return [];
  const visibleCount = Math.min(count, CHAT_IMAGE_STACK_MAX_VISIBLE);
  const active = wrapChatImageStackIndex(activeIndex, count);
  const result: number[] = [];
  for (let offset = 0; offset < visibleCount; offset++) {
    result.push(wrapChatImageStackIndex(active + offset, count));
  }
  return result;
}

export function chatImageStackLayer(offset: number, compact: boolean): XopcChatImageStackLayer {
  if (offset <= 0) {
    return { offsetX: 0, offsetY: 0, rotate: 0, scale: 1, opacity: 1, zIndex: 30 };
  }
  if (offset === 1) {
    return {
      offsetX: compact ? 10 : 13,
      offsetY: compact ? 5 : 6,
      rotate: compact ? 3.0 : 3.2,
      scale: 0.96,
      opacity: 0.96,
      zIndex: 20,
    };
  }
  return {
    offsetX: compact ? 18 : 22,
    offsetY: compact ? 9 : 11,
    rotate: compact ? 5.2 : 5.6,
    scale: 0.92,
    opacity: 0.84,
    zIndex: 10,
  };
}

export function computeChatImageStackCardSize(availableWidth: number, compact: boolean): XopcChatImageSize {
  const horizontalReserve = compact ? 44 : 52;
  const maxWidth = compact ? 196 : 236;
  const minWidth = compact ? 132 : 156;
  const width = Math.max(minWidth, Math.min(maxWidth, availableWidth - horizontalReserve));
  const height = Math.round(width / CHAT_IMAGE_STACK_ASPECT_RATIO);
  return { width, height };
}

export interface XopcChatImageMetrics {
  width: number;
  ratio: number;
}

const CHAT_IMAGE_METRICS_CACHE_LIMIT = 512;
const chatImageMetricsCache = new Map<string, XopcChatImageMetrics>();

export function getCachedChatImageMetrics(key: string): XopcChatImageMetrics | undefined {
  if (!key) return undefined;
  const hit = chatImageMetricsCache.get(key);
  if (!hit) return undefined;
  chatImageMetricsCache.delete(key);
  chatImageMetricsCache.set(key, hit);
  return hit;
}

export function rememberChatImageMetrics(
  key: string,
  width: number,
  height: number,
): XopcChatImageMetrics | undefined {
  if (!key || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined;
  }
  const metrics: XopcChatImageMetrics = { width, ratio: width / height };
  chatImageMetricsCache.delete(key);
  chatImageMetricsCache.set(key, metrics);
  while (chatImageMetricsCache.size > CHAT_IMAGE_METRICS_CACHE_LIMIT) {
    const oldest = Array.from(chatImageMetricsCache.keys())[0];
    if (!oldest) break;
    chatImageMetricsCache.delete(oldest);
  }
  return metrics;
}

export function clearChatImageMetricsCache(): void {
  chatImageMetricsCache.clear();
}

export function computeReadingImageWidth(
  availableWidth: number,
  pictureWidth: number,
  pictureRatio: number,
): number {
  const safeAvailable = Math.max(1, availableWidth);
  const safePictureWidth = Number.isFinite(pictureWidth) && pictureWidth > 0 ? pictureWidth : 320;
  const safeRatio = Number.isFinite(pictureRatio) && pictureRatio > 0 ? pictureRatio : 1;
  return Math.min(safeAvailable, safePictureWidth, 320, 280 * safeRatio);
}

export function computeReadingImageHeight(
  availableWidth: number,
  pictureWidth: number,
  pictureRatio: number,
  hasKnownMetrics: boolean,
): number {
  if (!hasKnownMetrics || !Number.isFinite(pictureRatio) || pictureRatio <= 0) return 180;
  return computeReadingImageWidth(availableWidth, pictureWidth, pictureRatio) / Math.max(0.01, pictureRatio);
}

export function computeNoteInlineImageHeight(
  pictureRatio: number,
  hasKnownMetrics: boolean,
): number {
  if (!hasKnownMetrics || !Number.isFinite(pictureRatio) || pictureRatio <= 0) return 160;
  return Math.max(220, Math.min(420, 320 / Math.max(0.2, pictureRatio)));
}
