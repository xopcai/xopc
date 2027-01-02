import { describe, expect, it } from 'vitest';
import { computeMessageMenuPlacement } from '../entry/src/main/ets/common/messageMenuPlacement.ets';

describe('computeMessageMenuPlacement', () => {
  it('places popover below short narrow assistant bubble aligned to leading edge', () => {
    const result = computeMessageMenuPlacement({
      anchor: { left: 16, top: 180, right: 236, bottom: 270 },
      menuWidth: 256,
      menuHeight: 260,
      containerWidth: 393,
      containerHeight: 852,
      viewportTop: 112,
      viewportBottom: 730,
      alignTrailing: false,
    });
    expect(result.x).toBe(16);
    expect(result.y).toBe(278);
  });

  it('flips near-bottom user bubble above the bubble while avoiding composer', () => {
    const result = computeMessageMenuPlacement({
      anchor: { left: 150, top: 650, right: 377, bottom: 714 },
      menuWidth: 256,
      menuHeight: 260,
      containerWidth: 393,
      containerHeight: 852,
      viewportTop: 112,
      viewportBottom: 730,
      alignTrailing: true,
    });
    expect(result.x).toBe(121);
    expect(result.y).toBe(382);
  });

  it('centers horizontally on wide tall assistant bubbles and anchors to tap point inside chat viewport', () => {
    const tapUpper = computeMessageMenuPlacement({
      anchor: { left: 16, top: -120, right: 346, bottom: 900 },
      menuWidth: 256,
      menuHeight: 330,
      containerWidth: 393,
      containerHeight: 852,
      viewportTop: 112,
      viewportBottom: 730,
      alignTrailing: false,
      tapPoint: { x: 140, y: 260 },
    });
    expect(tapUpper.x).toBe(53);
    expect(tapUpper.y).toBe(268);
    expect(tapUpper.y + 330).toBeLessThanOrEqual(730 - 12);

    const tapLower = computeMessageMenuPlacement({
      anchor: { left: 16, top: -120, right: 346, bottom: 900 },
      menuWidth: 256,
      menuHeight: 330,
      containerWidth: 393,
      containerHeight: 852,
      viewportTop: 112,
      viewportBottom: 730,
      alignTrailing: false,
      tapPoint: { x: 210, y: 640 },
    });
    expect(tapLower.x).toBe(53);
    expect(tapLower.y).toBe(302);
    expect(tapLower.y).toBeGreaterThanOrEqual(112 + 8);
    expect(tapLower.y + 330).toBeLessThanOrEqual(730 - 12);
  });
});
