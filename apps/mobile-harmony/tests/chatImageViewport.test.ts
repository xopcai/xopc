import { describe, expect, it } from 'vitest';
import {
  CHAT_IMAGE_COLLAGE_GAP_VP,
  CHAT_SINGLE_PHOTO_MAX_HEIGHT_VP,
  boundedImageOffset,
  chatCollageOverflowCount,
  chatImageGridColumns,
  chatImageGridHeight,
  computeChatCollagePlan,
  computeSingleChatImageSize,
  imageZoomOffset,
} from '../entry/src/main/ets/common/chatImageViewport.ets';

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
    const size = computeSingleChatImageSize(274, 9 / 20, true);
    expect(size.width).toBe(274);
    expect(size.height).toBe(CHAT_SINGLE_PHOTO_MAX_HEIGHT_VP);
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
