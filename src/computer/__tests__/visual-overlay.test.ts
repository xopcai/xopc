import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { buildVisualOverlaySvg, defaultGridStep, formatVisualOverlayHint, renderVisualOverlay } from '../visual-overlay.js';

describe('visual coordinate ruler and Set-of-Mark overlay', () => {
  it('selects 100px step for crops and 200px step for large screens', () => {
    expect(defaultGridStep(768, 768)).toBe(100);
    expect(defaultGridStep(1920, 1080)).toBe(200);
    expect(defaultGridStep(3456, 2234)).toBe(200);
  });

  it('builds numeric-only grid and Set-of-Mark SVG with origin offsets and box cap', () => {
    const boxes = Array.from({ length: 80 }, (_, index) => ({
      id: index + 1,
      bounds: { x: 100 + index * 5, y: 120, width: 40, height: 20 },
    }));
    const { svg, gridStep, boxCount } = buildVisualOverlaySvg(600, 400, {
      grid: true,
      originOffset: { x: 100, y: 100 },
      boxes,
    });
    expect(gridStep).toBe(100);
    expect(boxCount).toBe(64);
    expect(svg).toContain('>200<');
    expect(svg).toContain('>300,300<');
    expect(svg).toContain('>64<');
    expect(svg).not.toContain('>65<');
    expect(formatVisualOverlayHint({ gridStep, boxCount })).toContain('every 100px');
    expect(formatVisualOverlayHint({ gridStep, boxCount })).toContain('64 blue numbered anchor boxes');
  });

  it('composites the overlay onto a PNG while preserving exact pixel dimensions', async () => {
    const base = await sharp({
      create: { width: 800, height: 600, channels: 4, background: { r: 245, g: 247, b: 250, alpha: 1 } },
    }).png().toBuffer();
    const overlaid = await renderVisualOverlay(base, 800, 600, {
      grid: true,
      boxes: [{ id: 1, bounds: { x: 120, y: 80, width: 160, height: 40 } }],
    });
    try {
      const meta = await sharp(overlaid.bytes).metadata();
      expect(meta.width).toBe(800);
      expect(meta.height).toBe(600);
      expect(meta.format).toBe('png');
      expect(overlaid.gridStep).toBe(100);
      expect(overlaid.boxCount).toBe(1);
    } finally {
      overlaid.bytes.fill(0);
      base.fill(0);
    }
  });

  it('skips off-crop boxes and clips edge-crossing boxes accurately instead of clamping them to (0,0)', () => {
    const { svg, boxCount } = buildVisualOverlaySvg(400, 300, {
      originOffset: { x: 500, y: 500 },
      boxes: [
        { id: 1, bounds: { x: 100, y: 100, width: 80, height: 24 } }, // completely left/top of crop
        { id: 2, bounds: { x: 950, y: 600, width: 80, height: 24 } }, // completely right of crop
        { id: 3, bounds: { x: 480, y: 520, width: 60, height: 24 } }, // crosses left edge: clipped to x=0, width=40
      ],
    });
    expect(boxCount).toBe(1);
    expect(svg).not.toContain('>1<');
    expect(svg).not.toContain('>2<');
    expect(svg).toContain('>3<');
    expect(svg).toContain('x="0" y="20" width="40" height="24"');
  });
});
