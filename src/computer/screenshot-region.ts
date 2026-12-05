import { COMPUTER_FRAME_MAX_BYTES, COMPUTER_FRAME_MAX_PIXELS } from '@xopcai/computer-control-contract';
import { z } from 'zod';

export const ComputerScreenshotRegionSchema = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().min(1).max(512),
  height: z.number().int().min(1).max(512),
}).strict();

export type ComputerScreenshotRegion = z.infer<typeof ComputerScreenshotRegionSchema>;

export async function cropComputerScreenshot(frame: Uint8Array, width: number, height: number, region: ComputerScreenshotRegion) {
  if (region.x + region.width > width || region.y + region.height > height) throw new Error('COMPUTER_INVALID_INPUT');
  if (frame.length > COMPUTER_FRAME_MAX_BYTES || width * height > COMPUTER_FRAME_MAX_PIXELS) throw new Error('COMPUTER_FRAME_REQUIRED');
  try {
    const { default: sharp } = await import('sharp');
    const image = sharp(frame, { limitInputPixels: COMPUTER_FRAME_MAX_PIXELS });
    const metadata = await image.metadata();
    if (metadata.width === width && metadata.height === height) {
      return await image.extract({ left: region.x, top: region.y, width: region.width, height: region.height }).png().toBuffer();
    }
  } catch {
    // The caller can take a fresh observation if the frame cannot be decoded.
  }
  throw new Error('COMPUTER_FRAME_REQUIRED');
}
