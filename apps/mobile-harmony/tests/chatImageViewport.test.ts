import { describe, expect, it } from 'vitest';
import {
  CHAT_CAPTIONED_SINGLE_PHOTO_MAX_HEIGHT_VP,
  CHAT_IMAGE_COLLAGE_GAP_VP,
  CHAT_IMAGE_STACK_ASPECT_RATIO,
  CHAT_SINGLE_PHOTO_MAX_HEIGHT_VP,
  boundedImageOffset,
  chatCollageOverflowCount,
  chatImageGridColumns,
  chatImageGridHeight,
  chatImageStackLayer,
  clearChatImageMetricsCache,
  computeChatCollagePlan,
  computeChatImageStackCardSize,
  computeNoteInlineImageHeight,
  computeReadingImageHeight,
  computeReadingImageWidth,
  computeSingleChatImageSize,
  getCachedChatImageMetrics,
  imageZoomOffset,
  prefersTopCropForChatPhoto,
  rememberChatImageMetrics,
  visibleChatImageStackIndices,
  wrapChatImageStackIndex,
} from '../entry/src/main/ets/common/chatImageViewport.ets';
import { markdownBlocks } from '../entry/src/main/ets/common/markdown.ets';
import {
  isMarkdownGroupedSecondaryImage,
  markdownImageGroupAt,
  markdownReadingBlocks,
} from '../entry/src/main/ets/common/markdownLayout.ets';

describe('image preview focal point', () => {
  it('keeps an off-center image point under the fingers through repeated pinches', () => {
    const focal = 80;
    const firstOffset = imageZoomOffset(focal, 0, 1, 2);
    expect(firstOffset).toBe(-80);
    expect((focal - firstOffset) / 2).toBe(80);
    const secondOffset = imageZoomOffset(focal, firstOffset, 2, 3);
    expect(secondOffset).toBe(-160);
    expect((focal - secondOffset) / 3).toBe(80);
    expect(imageZoomOffset(focal, secondOffset, 3, 1)).toBe(0);
  });

  it('centers letterboxed axes and prevents dragging an image outside the viewport', () => {
    expect(boundedImageOffset(100, 200, 400, 1)).toBe(0);
    expect(boundedImageOffset(100, 200, 400, 2)).toBe(0);
    expect(boundedImageOffset(500, 400, 400, 2)).toBe(200);
    expect(boundedImageOffset(-500, 400, 400, 2)).toBe(-200);
    expect(boundedImageOffset(35, 400, 400, 2)).toBe(35);
  });
});

describe('message image grid', () => {
  it('fits three thumbnails in one row and nine in three rows without horizontal overflow', () => {
    expect(chatImageGridColumns(3)).toBe(3);
    expect(chatImageGridHeight(3, 300, 6)).toBe(96);
    expect(chatImageGridHeight(9, 300, 6)).toBe(300);
    expect(chatImageGridHeight(6, 300, 6)).toBe(198);
  });
  it('uses two columns for pairs and four-image groups and handles empty content', () => {
    expect(chatImageGridColumns(2)).toBe(2);
    expect(chatImageGridHeight(2, 300, 6)).toBe(147);
    expect(chatImageGridHeight(4, 300, 6)).toBe(300);
    expect(chatImageGridHeight(0, 300, 6)).toBe(0);
    expect(chatImageGridHeight(1, 300, 6)).toBe(300);
  });
});

describe('Telegram-style chat photo sizing and collage layout', () => {
  it('fills full bubble width for captioned portrait screenshots without horizontal void', () => {
    const size = computeSingleChatImageSize(268, 9 / 20, true);
    expect(size.width).toBe(268);
    expect(size.height).toBe(CHAT_CAPTIONED_SINGLE_PHOTO_MAX_HEIGHT_VP);
    expect(prefersTopCropForChatPhoto(9 / 20)).toBe(true);
    expect(prefersTopCropForChatPhoto(3 / 4)).toBe(false);
    expect(prefersTopCropForChatPhoto(16 / 9)).toBe(false);
    expect(prefersTopCropForChatPhoto(0)).toBe(false);

    const standalone = computeSingleChatImageSize(310, 9 / 20, false);
    expect(standalone.width).toBeGreaterThanOrEqual(168);
    expect(standalone.width).toBeLessThanOrEqual(182);
    expect(standalone.height).toBe(CHAT_SINGLE_PHOTO_MAX_HEIGHT_VP);
  });

  it('uses an asymmetric hero-plus-stack layout for three images and zero-hole rows for 2..9+', () => {
    const three = computeChatCollagePlan(3, 274, CHAT_IMAGE_COLLAGE_GAP_VP);
    expect(three.asymmetricThree).toBe(true);
    expect(three.leftWidth).toBeGreaterThan(three.rightWidth);
    expect(three.leftWidth + three.rightWidth).toBeCloseTo(274 - CHAT_IMAGE_COLLAGE_GAP_VP, 2);
    expect(three.rightTileHeight * 2 + CHAT_IMAGE_COLLAGE_GAP_VP).toBeCloseTo(three.totalHeight, 2);

    const expected: Record<number, number[]> = {
      2: [2],
      4: [2, 2],
      5: [2, 3],
      6: [3, 3],
      7: [2, 3, 2],
      8: [2, 3, 3],
      9: [3, 3, 3],
      12: [3, 3, 3],
    };
    for (const [count, shape] of Object.entries(expected)) {
      const plan = computeChatCollagePlan(Number(count), 274);
      expect(plan.asymmetricThree).toBe(false);
      expect(plan.rows.map((r) => r.count)).toEqual(shape);
    }
    expect(chatCollageOverflowCount(9)).toBe(0);
    expect(chatCollageOverflowCount(12)).toBe(3);
  });
});

describe('circular stacked photo deck and Markdown image grouping', () => {
  it('wraps circularly and limits visible stack layers to three', () => {
    expect(wrapChatImageStackIndex(-1, 4)).toBe(3);
    expect(wrapChatImageStackIndex(4, 4)).toBe(0);
    expect(visibleChatImageStackIndices(0, 2)).toEqual([0, 1]);
    expect(visibleChatImageStackIndices(3, 4)).toEqual([3, 0, 1]);
    expect(visibleChatImageStackIndices(0, 10)).toHaveLength(3);

    const top = chatImageStackLayer(0, false);
    const second = chatImageStackLayer(1, false);
    const third = chatImageStackLayer(2, false);
    expect(top.rotate).toBe(0);
    expect(top.zIndex).toBeGreaterThan(second.zIndex);
    expect(second.rotate).toBeGreaterThan(0);
    expect(third.rotate).toBeGreaterThan(second.rotate);

    const standard = computeChatImageStackCardSize(320, false);
    const compact = computeChatImageStackCardSize(264, true);
    expect(standard.width).toBeGreaterThan(compact.width);
    expect(standard.width / standard.height).toBeCloseTo(CHAT_IMAGE_STACK_ASPECT_RATIO, 2);
  });

  it('groups consecutive Markdown image blocks while keeping single images standalone', () => {
    const blocks = markdownReadingBlocks(
      markdownBlocks('![A](https://example.com/a.png)\n\n![B](https://example.com/b.png)\n\nMiddle\n\n![C](https://example.com/c.png)'),
    );
    expect(markdownImageGroupAt(blocks, 0)).toHaveLength(2);
    expect(isMarkdownGroupedSecondaryImage(blocks, 0)).toBe(false);
    expect(isMarkdownGroupedSecondaryImage(blocks, 1)).toBe(true);
    expect(markdownImageGroupAt(blocks, 1)).toEqual([]);
    expect(markdownImageGroupAt(blocks, 3)).toHaveLength(1);
  });
});

describe('chat image metrics cache and placeholder stability', () => {
  it('caches image metrics with bounded LRU eviction and rejects invalid dimensions', () => {
    clearChatImageMetricsCache();
    expect(rememberChatImageMetrics('', 100, 100)).toBeUndefined();
    expect(rememberChatImageMetrics('zero', 0, 100)).toBeUndefined();
    expect(rememberChatImageMetrics('nan', Number.NaN, 100)).toBeUndefined();

    const stored = rememberChatImageMetrics('img-1', 640, 1280);
    expect(stored).toEqual({ width: 640, ratio: 0.5 });
    expect(getCachedChatImageMetrics('img-1')).toEqual({ width: 640, ratio: 0.5 });

    for (let i = 0; i < 520; i++) {
      rememberChatImageMetrics(`bulk-${i}`, 200, 100);
    }
    expect(getCachedChatImageMetrics('img-1')).toBeUndefined();
    expect(getCachedChatImageMetrics('bulk-519')).toEqual({ width: 200, ratio: 2 });

    clearChatImageMetricsCache();
    expect(getCachedChatImageMetrics('bulk-519')).toBeUndefined();
  });

  it('matches reading and note placeholder heights to final decoded heights when metrics are cached', () => {
    const portraitRatio = 0.5;
    const width = computeReadingImageWidth(300, 600, portraitRatio);
    expect(width).toBe(140);
    expect(computeReadingImageHeight(300, 600, portraitRatio, false)).toBe(180);
    expect(computeReadingImageHeight(300, 600, portraitRatio, true)).toBeCloseTo(width / portraitRatio, 4);

    expect(computeNoteInlineImageHeight(portraitRatio, false)).toBe(160);
    expect(computeNoteInlineImageHeight(portraitRatio, true)).toBe(420);
    expect(computeNoteInlineImageHeight(1.2, true)).toBeCloseTo(320 / 1.2, 4);
  });
});
