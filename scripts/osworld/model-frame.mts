import { COMPUTER_FRAME_MAX_PIXELS } from '@xopcai/computer-control-contract';
import sharp from 'sharp';

import { compressComputerFrameWithinBudget } from '../../src/computer/frame-compression.js';
import { renderVisualOverlayWithinBudget } from '../../src/computer/visual-overlay.js';

const MAX_REQUEST_IMAGE_BYTES = 512 * 1024;

export async function prepareOsworldModelFrame(input: {
  image: Uint8Array;
  mimeType: 'image/png' | 'image/jpeg';
  gridMode?: string;
  requireBudget: boolean;
  feedbackBytes?: number;
}): Promise<{ bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg'; gridStep?: number }> {
  const frameBudget = MAX_REQUEST_IMAGE_BYTES - (input.feedbackBytes ?? 0);
  let addGrid = false;
  if (input.gridMode === '1' || input.gridMode === 'auto') {
    const { width, height } = await sharp(input.image, { limitInputPixels: COMPUTER_FRAME_MAX_PIXELS }).metadata();
    addGrid = input.gridMode === '1' || width > 1280 || height > 1280;
    if (addGrid) {
      const overlaid = await renderVisualOverlayWithinBudget(input.image, width, height, { grid: true }, frameBudget);
      if (overlaid) return overlaid;
    }
  }

  if (addGrid || input.requireBudget) {
    const clean = await compressComputerFrameWithinBudget(input.image, input.mimeType, frameBudget);
    if (!clean) throw new Error('OSWORLD_CLOUD_FRAME_LIMIT');
    return clean;
  }
  return { bytes: input.image, mimeType: input.mimeType };
}
