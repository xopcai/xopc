import { common } from '@kit.AbilityKit';
import { fileIo as fs, fileUri, picker } from '@kit.CoreFileKit';
import { detectBarcode, scanBarcode, scanCore } from '@kit.ScanKit';
import {
  PAIRING_QR_IMAGE_SUFFIX_FILTERS,
  PairingQrScanCandidate,
  safeQrTempExtension,
  selectPairingQrCandidate,
} from '../common/pairingQrSelection';

const MAX_QR_IMAGE_BYTES: number = 25 * 1024 * 1024;

/** Opens the system file picker filtered to local image files. */
export async function pickLocalPairingQrImageUri(context: common.Context): Promise<string | undefined> {
  const options = new picker.DocumentSelectOptions();
  options.maxSelectNumber = 1;
  options.fileSuffixFilters = PAIRING_QR_IMAGE_SUFFIX_FILTERS;
  const uris = await new picker.DocumentViewPicker(context).select(options);
  return uris.length > 0 ? uris[0] : undefined;
}

async function copyUriToTempFile(context: common.Context, sourceUri: string): Promise<string | undefined> {
  const ext = safeQrTempExtension(sourceUri);
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const tempPath = `${context.cacheDir}/pairing-qr-${suffix}${ext}`;
  let src: fs.File | undefined;
  let dst: fs.File | undefined;
  try {
    src = await fs.open(sourceUri, fs.OpenMode.READ_ONLY);
    const stat = await fs.stat(src.fd);
    if (!Number.isSafeInteger(stat.size) || stat.size <= 0 || stat.size > MAX_QR_IMAGE_BYTES) {
      return undefined;
    }
    dst = await fs.open(tempPath, fs.OpenMode.CREATE | fs.OpenMode.TRUNC | fs.OpenMode.WRITE_ONLY);
    const buffer = new ArrayBuffer(64 * 1024);
    let remaining = stat.size;
    while (remaining > 0) {
      const readLen = await fs.read(src.fd, buffer);
      if (readLen <= 0) break;
      await fs.write(dst.fd, buffer, { length: readLen });
      remaining -= readLen;
    }
    return tempPath;
  } catch {
    try { await fs.unlink(tempPath); } catch { /* ignore cleanup error */ }
    return undefined;
  } finally {
    if (dst !== undefined) {
      try { await fs.close(dst); } catch { /* ignore close error */ }
    }
    if (src !== undefined) {
      try { await fs.close(src); } catch { /* ignore close error */ }
    }
  }
}

/**
 * Decodes a QR code locally from a picked image file URI using ScanKit.
 * Pairing invitations and picked file URIs must never be logged or persisted here.
 */
export async function decodePairingQrFromImageUri(
  context: common.Context,
  sourceUri: string,
): Promise<string | undefined> {
  if (!canIUse('SystemCapability.Multimedia.Scan.ScanBarcode')) {
    throw new Error('SCAN_UNAVAILABLE');
  }
  const options: scanBarcode.ScanOptions = {
    scanTypes: [scanCore.ScanType.QR_CODE],
    enableMultiMode: true,
    enableAlbum: false,
  };
  const tempPath = await copyUriToTempFile(context, sourceUri);
  try {
    const targetUri = tempPath ? fileUri.getUriFromPath(tempPath) : sourceUri;
    const inputImage: detectBarcode.InputImage = { uri: targetUri };
    const results: Array<scanBarcode.ScanResult> = await detectBarcode.decode(inputImage, options);
    const candidates: PairingQrScanCandidate[] = results.map((item: scanBarcode.ScanResult): PairingQrScanCandidate => {
      return { originalValue: item.originalValue };
    });
    return selectPairingQrCandidate(candidates, Date.now());
  } finally {
    if (tempPath) {
      try { await fs.unlink(tempPath); } catch { /* ignore cleanup error */ }
    }
  }
}
