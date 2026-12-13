import { readMobilePairingInvitation } from './protocol';

export interface PairingQrScanCandidate {
  originalValue?: string;
}

export const PAIRING_QR_IMAGE_SUFFIX_FILTERS: string[] = [
  '.png,.jpg,.jpeg,.webp,.bmp,.gif,.heic,.heif',
];

const SAFE_IMAGE_EXTENSIONS: string[] = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.bmp',
  '.gif',
  '.heic',
  '.heif',
];

/** Extracts a safe temporary file extension for a picked image URI. */
export function safeQrTempExtension(uri: string): string {
  const clean = uri.split('?')[0].split('#')[0].toLowerCase();
  for (let i = 0; i < SAFE_IMAGE_EXTENSIONS.length; i++) {
    const ext = SAFE_IMAGE_EXTENSIONS[i];
    if (clean.endsWith(ext)) return ext;
  }
  return '.img';
}

/**
 * Selects the best QR payload from ScanKit results.
 * When a screenshot contains multiple QR codes, prefers a valid xopc pairing invitation;
 * otherwise falls back to the first non-empty QR value so the caller can report an invalid-link error.
 */
export function selectPairingQrCandidate(
  results: PairingQrScanCandidate[],
  nowMs: number = Date.now(),
): string | undefined {
  let fallback: string | undefined;
  for (let i = 0; i < results.length; i++) {
    const raw = results[i]?.originalValue;
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      readMobilePairingInvitation(trimmed, nowMs);
      return trimmed;
    } catch {
      if (fallback === undefined) fallback = trimmed;
    }
  }
  return fallback;
}
