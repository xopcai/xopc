import sharp from 'sharp';
import { COMPUTER_FRAME_MAX_PIXELS, type ComputerBounds } from '@xopcai/computer-control-contract';

import { compressComputerFrameWithinBudget, type CompressedFrame } from './frame-compression.js';

export interface VisualOverlayBox {
  id: number;
  bounds: ComputerBounds;
}

export interface VisualOverlayOptions {
  grid?: boolean;
  gridStep?: number;
  originOffset?: { x: number; y: number };
  boxes?: readonly VisualOverlayBox[];
}

export interface VisualOverlayResult {
  bytes: Buffer;
  mimeType: 'image/png';
  gridStep?: number;
  boxCount: number;
}

const MAX_OVERLAY_BOXES = 64;

export function defaultGridStep(width: number, height: number): number {
  const longest = Math.max(width, height);
  if (longest <= 1000) return 100;
  return 200;
}

/**
 * Build a pure numeric/geometric SVG overlay (coordinate ruler grid + numbered
 * Set-of-Mark anchor boxes). Untrusted screen text is never interpolated into SVG.
 */
export function buildVisualOverlaySvg(
  width: number,
  height: number,
  options: VisualOverlayOptions,
): { svg: string; gridStep?: number; boxCount: number } {
  const parts: string[] = [];
  const ox = Math.round(options.originOffset?.x ?? 0);
  const oy = Math.round(options.originOffset?.y ?? 0);
  const fontSize = Math.max(width, height) > 1600 ? 15 : 11;
  const padX = Math.max(3, Math.round(fontSize * 0.35));
  const pillH = Math.round(fontSize * 1.35);

  let gridStep: number | undefined;
  if (options.grid) {
    gridStep = Math.max(50, Math.min(1000, Math.round(options.gridStep ?? defaultGridStep(width, height))));
    for (let x = gridStep; x < width; x += gridStep) {
      parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="#dc2626" stroke-opacity="0.28" stroke-width="1" stroke-dasharray="4 4"/>`);
      const label = String(x + ox);
      const pillW = Math.round(label.length * fontSize * 0.62 + padX * 2);
      const rx = Math.max(0, Math.min(width - pillW, x - Math.floor(pillW / 2)));
      parts.push(`<rect x="${rx}" y="2" width="${pillW}" height="${pillH}" rx="3" fill="#dc2626" fill-opacity="0.78"/>`);
      parts.push(`<text x="${rx + Math.floor(pillW / 2)}" y="${2 + Math.round(pillH * 0.76)}" text-anchor="middle" font-family="monospace" font-size="${fontSize}" font-weight="700" fill="#ffffff">${label}</text>`);
    }
    for (let y = gridStep; y < height; y += gridStep) {
      parts.push(`<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="#dc2626" stroke-opacity="0.28" stroke-width="1" stroke-dasharray="4 4"/>`);
      const label = String(y + oy);
      const pillW = Math.round(label.length * fontSize * 0.62 + padX * 2);
      const ry = Math.max(0, Math.min(height - pillH, y - Math.floor(pillH / 2)));
      parts.push(`<rect x="2" y="${ry}" width="${pillW}" height="${pillH}" rx="3" fill="#dc2626" fill-opacity="0.78"/>`);
      parts.push(`<text x="${2 + Math.floor(pillW / 2)}" y="${ry + Math.round(pillH * 0.76)}" text-anchor="middle" font-family="monospace" font-size="${fontSize}" font-weight="700" fill="#ffffff">${label}</text>`);
    }
    // Add compact intersection markers every 2x grid step so mid-screen targets have local anchors.
    const major = gridStep * 2;
    const minorFont = Math.max(10, fontSize - 2);
    const minorH = Math.round(minorFont * 1.3);
    for (let x = major; x < width - 40; x += major) {
      for (let y = major; y < height - 24; y += major) {
        const tag = `${x + ox},${y + oy}`;
        const tagW = Math.round(tag.length * minorFont * 0.6 + 6);
        parts.push(`<rect x="${x + 2}" y="${y + 2}" width="${tagW}" height="${minorH}" rx="2" fill="#dc2626" fill-opacity="0.58"/>`);
        parts.push(`<text x="${x + 2 + Math.floor(tagW / 2)}" y="${y + 2 + Math.round(minorH * 0.76)}" text-anchor="middle" font-family="monospace" font-size="${minorFont}" font-weight="600" fill="#ffffff">${tag}</text>`);
      }
    }
  }

  let boxCount = 0;
  if (options.boxes?.length) {
    const tagFont = Math.max(10, fontSize - 1);
    const tagH = Math.round(tagFont * 1.3);
    for (const box of options.boxes.slice(0, MAX_OVERLAY_BOXES)) {
      if (!Number.isInteger(box.id) || box.id < 1) continue;
      const rawX1 = Math.round(box.bounds.x - ox);
      const rawY1 = Math.round(box.bounds.y - oy);
      const rawX2 = Math.round(box.bounds.x + box.bounds.width - ox);
      const rawY2 = Math.round(box.bounds.y + box.bounds.height - oy);
      const x = Math.max(0, rawX1);
      const y = Math.max(0, rawY1);
      const x2 = Math.min(width, rawX2);
      const y2 = Math.min(height, rawY2);
      const w = x2 - x;
      const h = y2 - y;
      if (w < 2 || h < 2) continue;
      const idStr = String(box.id);
      const tagW = Math.round(idStr.length * tagFont * 0.65 + 6);
      const ty = y >= tagH ? y - tagH : y;
      parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#2563eb" stroke-opacity="0.82" stroke-width="1.5"/>`);
      parts.push(`<rect x="${x}" y="${ty}" width="${tagW}" height="${tagH}" rx="2" fill="#2563eb" fill-opacity="0.88"/>`);
      parts.push(`<text x="${x + Math.floor(tagW / 2)}" y="${ty + Math.round(tagH * 0.78)}" text-anchor="middle" font-family="monospace" font-size="${tagFont}" font-weight="700" fill="#ffffff">${idStr}</text>`);
      boxCount++;
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`;
  return { svg, gridStep, boxCount };
}

/**
 * Composite an ephemeral coordinate ruler and/or numbered Set-of-Mark boxes onto a
 * screenshot while preserving exact pixel dimensions.
 */
export async function renderVisualOverlay(
  image: Uint8Array,
  width: number,
  height: number,
  options: VisualOverlayOptions,
): Promise<VisualOverlayResult> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('COMPUTER_INVALID_INPUT');
  }
  const { svg, gridStep, boxCount } = buildVisualOverlaySvg(width, height, options);
  const svgBuffer = Buffer.from(svg, 'utf8');
  try {
    const bytes = await sharp(image, { limitInputPixels: COMPUTER_FRAME_MAX_PIXELS })
      .composite([{ input: svgBuffer, top: 0, left: 0 }])
      .png()
      .toBuffer();
    return { bytes, mimeType: 'image/png', gridStep, boxCount };
  } finally {
    svgBuffer.fill(0);
  }
}

export async function renderVisualOverlayWithinBudget(
  image: Uint8Array,
  width: number,
  height: number,
  options: VisualOverlayOptions,
  maxBytes?: number,
): Promise<(CompressedFrame & Pick<VisualOverlayResult, 'gridStep' | 'boxCount'>) | undefined> {
  const overlay = await renderVisualOverlay(image, width, height, options);
  let encoded: CompressedFrame | undefined;
  try {
    encoded = await compressComputerFrameWithinBudget(overlay.bytes, overlay.mimeType, maxBytes);
    if (!encoded) return undefined;
    return { ...encoded, gridStep: overlay.gridStep, boxCount: overlay.boxCount };
  } finally {
    if (encoded?.bytes !== overlay.bytes) overlay.bytes.fill(0);
  }
}

export function formatVisualOverlayHint(params: { gridStep?: number; boxCount?: number }): string {
  const hints: string[] = [];
  if (params.gridStep) {
    hints.push(`A red coordinate ruler grid is overlaid every ${params.gridStep}px with pixel labels along the top/left edges and major (x,y) intersections—use it to measure exact pixel coordinates.`);
  }
  if (params.boxCount && params.boxCount > 0) {
    hints.push(`${params.boxCount} blue numbered anchor boxes are overlaid to help localize text/controls.`);
  }
  return hints.join(' ');
}
