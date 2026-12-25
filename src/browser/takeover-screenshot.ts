import type { ManagedBrowserLiveHandle } from './drivers/browser-driver.js';

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

export interface TakeoverScreenshotResult {
  data: Buffer;
  mimeType: 'image/jpeg';
  bytes: number;
}

/**
 * Best-effort viewport screenshot capture for external IM takeover notifications
 * (e.g. Telegram / Weixin) so users can scan QR codes or inspect verification gates
 * directly in chat. Fails closed (returns null) when protected or over budget.
 */
export async function captureTakeoverViewportScreenshot(
  handle: Pick<ManagedBrowserLiveHandle, 'captureThumbnail'> | undefined,
  options?: {
    protectedStateActive?: boolean;
    timeoutMs?: number;
    maxBytes?: number;
  },
): Promise<TakeoverScreenshotResult | null> {
  if (!handle?.captureThumbnail || options?.protectedStateActive) return null;
  const timeoutMs = Math.max(500, Math.min(10_000, options?.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const bytes = await Promise.race([
      handle.captureThumbnail(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > maxBytes) return null;
    const raw = Buffer.from(bytes);
    return {
      data: raw,
      mimeType: 'image/jpeg',
      bytes: raw.byteLength,
    };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
