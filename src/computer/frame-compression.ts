import sharp from 'sharp';
import { COMPUTER_FRAME_MAX_PIXELS } from '@xopcai/computer-control-contract';

export interface CompressedFrame {
  bytes: Uint8Array;
  mimeType: 'image/png' | 'image/jpeg';
  compressed: boolean;
}

const DEFAULT_MAX_BYTES = 512 * 1024;
const JPEG_LADDER: ReadonlyArray<readonly [number, '4:4:4' | '4:2:0']> = [
  [88, '4:4:4'],
  [76, '4:4:4'],
  [62, '4:4:4'],
  [62, '4:2:0'],
  [48, '4:2:0'],
  [34, '4:2:0'],
  [28, '4:2:0'],
];

/**
 * Progressively compress oversized screenshots to JPEG while preserving the exact
 * pixel grid so click/zoom coordinates require zero inverse scaling.
 */
export async function compressComputerFrameIfNeeded(
  bytes: Uint8Array,
  mimeType: 'image/png' | 'image/jpeg',
  maxBytes = DEFAULT_MAX_BYTES,
): Promise<CompressedFrame> {
  if (bytes.byteLength <= maxBytes) {
    return { bytes, mimeType, compressed: false };
  }
  const source = sharp(bytes, { limitInputPixels: COMPUTER_FRAME_MAX_PIXELS });
  for (const [quality, chromaSubsampling] of JPEG_LADDER) {
    const candidate = await source
      .clone()
      .jpeg({ quality, chromaSubsampling, mozjpeg: true })
      .toBuffer();
    if (candidate.byteLength <= maxBytes) {
      return { bytes: candidate, mimeType: 'image/jpeg', compressed: true };
    }
    candidate.fill(0);
  }
  const lowest = await source
    .clone()
    .jpeg({ quality: 24, chromaSubsampling: '4:2:0', mozjpeg: true })
    .toBuffer();
  return { bytes: lowest, mimeType: 'image/jpeg', compressed: true };
}

/** Reject frames that cannot fit without resizing the coordinate space. */
export async function compressComputerFrameWithinBudget(
  bytes: Uint8Array,
  mimeType: 'image/png' | 'image/jpeg',
  maxBytes = DEFAULT_MAX_BYTES,
): Promise<CompressedFrame | undefined> {
  if (maxBytes <= 0) return undefined;
  const encoded = await compressComputerFrameIfNeeded(bytes, mimeType, maxBytes);
  if (encoded.bytes.byteLength <= maxBytes) return encoded;
  encoded.bytes.fill(0);
  return undefined;
}
