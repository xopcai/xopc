import { COMPUTER_FRAME_MAX_BYTES, COMPUTER_FRAME_MAX_PIXELS } from '@xopcai/computer-control-contract';

const PANEL_WIDTH = 400;
const PANEL_HEIGHT = 230;
const SEPARATOR_WIDTH = 4;
const MAX_BYTES = 32 * 1024;

/** Build a bounded comparison while the caller retains ownership of both input frames. */
export async function computerTransitionImage(before: Uint8Array, after: Uint8Array, width: number, height: number,
  point?: { x: number; y: number }): Promise<Buffer | undefined> {
  if (before.byteLength > COMPUTER_FRAME_MAX_BYTES || after.byteLength > COMPUTER_FRAME_MAX_BYTES
    || width * height > COMPUTER_FRAME_MAX_PIXELS) return;
  try {
    const { default: sharp } = await import('sharp');
    const frames = [before, after].map(bytes => sharp(bytes, { limitInputPixels: COMPUTER_FRAME_MAX_PIXELS }));
    const metadata = await Promise.all(frames.map(frame => frame.metadata()));
    if (metadata.some(frame => frame.width !== width || frame.height !== height)) return;

    if (point) {
      const left = Math.max(0, Math.floor(point.x - width * 0.35));
      const top = Math.max(0, Math.floor(point.y - height * 0.22));
      const right = Math.min(width, Math.ceil(point.x + width * 0.08));
      const bottom = Math.min(height, Math.ceil(point.y + height * 0.05));
      if (right <= left || bottom <= top) return;
      for (const frame of frames) frame.extract({ left, top, width: right - left, height: bottom - top });
    }

    const panels = [];
    try {
      for (const frame of frames) {
        panels.push(await frame.resize({ width: PANEL_WIDTH, height: PANEL_HEIGHT, fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#fff' }).raw().toBuffer({ resolveWithObject: true }));
      }
      const { width: panelWidth, height: panelHeight, channels } = panels[0].info;
      if (channels !== 3 || panels[1].info.channels !== channels) return;
      const comparison = sharp({ create: { width: 2 * panelWidth + SEPARATOR_WIDTH, height: panelHeight,
        channels: 3, background: '#aaa' } }).composite(panels.map(({ data, info }, index) => ({
        input: data, raw: { width: info.width, height: info.height, channels: 3 },
        left: index * (panelWidth + SEPARATOR_WIDTH), top: 0,
      })));
      for (const quality of [78, 60, 42]) {
        const jpeg = await comparison.clone().jpeg({ quality, mozjpeg: true }).toBuffer();
        if (jpeg.length <= MAX_BYTES) return jpeg;
        jpeg.fill(0);
      }
    } finally {
      for (const panel of panels) panel.data.fill(0);
    }
  } catch {
    // An optional image failure must not erase a completed input receipt.
    return undefined;
  }
}
