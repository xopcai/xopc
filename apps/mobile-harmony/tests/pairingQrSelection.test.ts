import { describe, expect, it } from 'vitest';
import {
  PAIRING_QR_IMAGE_SUFFIX_FILTERS,
  safeQrTempExtension,
  selectPairingQrCandidate,
} from '../entry/src/main/ets/common/pairingQrSelection';
import { formatMobilePairingInvitation } from '../entry/src/main/ets/common/protocol';

describe('HarmonyOS local image pairing QR selection', () => {
  const validInvitation = formatMobilePairingInvitation({
    version: 4,
    pairingToken: 'xopc_pair_12345678-1234-1234-1234-123456789012_' + 'A'.repeat(43),
    gatewayId: '87654321-4321-4321-8321-210987654321',
    gatewayPublicKey: Buffer.alloc(32).toString('base64url'),
    origins: ['https://gateway.example'],
    expiresAt: 2_000_000_000_000,
  });

  it('prefers a valid xopc pairing invitation when multiple QR codes are decoded', () => {
    const selected = selectPairingQrCandidate(
      [
        { originalValue: 'https://example.com/decoy' },
        { originalValue: `  ${validInvitation}  ` },
      ],
      1_900_000_000_000,
    );
    expect(selected).toBe(validInvitation);
  });

  it('falls back to the first non-empty QR payload when none is a valid pairing invitation', () => {
    const selected = selectPairingQrCandidate(
      [
        { originalValue: '   ' },
        { originalValue: 'https://example.com/other-qr' },
      ],
      1_900_000_000_000,
    );
    expect(selected).toBe('https://example.com/other-qr');
  });

  it('returns undefined when no QR payload is found', () => {
    expect(selectPairingQrCandidate([], 1_900_000_000_000)).toBeUndefined();
    expect(selectPairingQrCandidate([{ originalValue: '' }, {}], 1_900_000_000_000)).toBeUndefined();
  });

  it('extracts safe image extensions and defines concise DocumentViewPicker suffix filters', () => {
    expect(safeQrTempExtension('file://docs/storage/Download/qr.PNG?token=1')).toBe('.png');
    expect(safeQrTempExtension('file://media/Photo/1/IMG_001.jpeg')).toBe('.jpeg');
    expect(safeQrTempExtension('file://docs/storage/Download/noext')).toBe('.img');
    expect(PAIRING_QR_IMAGE_SUFFIX_FILTERS.length).toBe(1);
    expect(PAIRING_QR_IMAGE_SUFFIX_FILTERS[0].length).toBeLessThanOrEqual(100);
  });
});
