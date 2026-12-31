import { fetchPublicResponse } from "@xopcai/xopc/agent/tools/fetch-text.js";

import { decryptAesEcb } from "./aes-ecb.js";
import { buildCdnDownloadUrl, ENABLE_CDN_URL_FALLBACK } from "./cdn-url.js";
import { logger } from "../util/logger.js";

const MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024 + 16;

const ALLOWED_WEIXIN_CDN_SUFFIXES = [
  "cdn.weixin.qq.com",
  "weixin.qq.com",
  "qpic.cn",
  "qlogo.cn",
  "wechat.com",
  "myqcloud.com",
  "gtimg.cn",
] as const;

export function assertAllowedWeixinCdnUrl(rawUrl: string, cdnBaseUrl?: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid Weixin CDN URL`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Blocked Weixin CDN URL: only https is allowed (got ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Blocked Weixin CDN URL: credentials in URL are not allowed`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) {
    throw new Error(`Blocked Weixin CDN URL: missing hostname`);
  }
  if (cdnBaseUrl) {
    try {
      const base = new URL(cdnBaseUrl);
      if (base.protocol === "https:" && base.hostname.toLowerCase() === host) {
        return;
      }
    } catch {
      // Ignore invalid cdnBaseUrl; fall back to standard Tencent CDN allowlist.
    }
  }
  const allowed = ALLOWED_WEIXIN_CDN_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
  if (!allowed) {
    throw new Error(`Blocked Weixin CDN URL: hostname "${host}" is not an allowed Tencent CDN domain`);
  }
}

async function fetchCdnBytes(
  url: string,
  cdnBaseUrl: string,
  label: string,
  parent?: AbortSignal,
): Promise<Buffer> {
  assertAllowedWeixinCdnUrl(url, cdnBaseUrl);
  try {
    const fetched = await fetchPublicResponse(url, undefined, parent, MAX_DOWNLOAD_BYTES);
    assertAllowedWeixinCdnUrl(fetched.url, cdnBaseUrl);
    return fetched.buffer;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`${label}: CDN download failed (${detail})`, { cause: err });
  }
}

/**
 * Parse CDNMedia.aes_key into a raw 16-byte AES key.
 *
 * Two encodings are seen in the wild:
 *   - base64(raw 16 bytes)          → images (aes_key from media field)
 *   - base64(hex string of 16 bytes) → file / voice / video
 *
 * In the second case, base64-decoding yields 32 ASCII hex chars which must
 * then be parsed as hex to recover the actual 16-byte key.
 */
function parseAesKey(aesKeyBase64: string, label: string): Buffer {
  const decoded = Buffer.from(aesKeyBase64, "base64");
  if (decoded.length === 16) {
    return decoded;
  }
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(decoded.toString("ascii"))) {
    return Buffer.from(decoded.toString("ascii"), "hex");
  }
  const msg = `${label}: aes_key must decode to 16 raw bytes or 32-char hex string, got ${decoded.length} bytes`;
  logger.error(msg);
  throw new Error(msg);
}

/**
 * Download and AES-128-ECB decrypt a CDN media file. Returns plaintext Buffer.
 * aesKeyBase64: CDNMedia.aes_key JSON field (see parseAesKey for supported formats).
 */
export async function downloadAndDecryptBuffer(
  encryptedQueryParam: string,
  aesKeyBase64: string,
  cdnBaseUrl: string,
  label: string,
  fullUrl?: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const key = parseAesKey(aesKeyBase64, label);
  let url: string;
  if (fullUrl) {
    url = fullUrl;
  } else if (ENABLE_CDN_URL_FALLBACK) {
    url = buildCdnDownloadUrl(encryptedQueryParam, cdnBaseUrl);
  } else {
    throw new Error(`${label}: fullUrl is required (CDN URL fallback is disabled)`);
  }
  const encrypted = await fetchCdnBytes(url, cdnBaseUrl, label, signal);
  logger.debug(`${label}: downloaded ${encrypted.byteLength} bytes, decrypting`);
  const decrypted = decryptAesEcb(encrypted, key);
  logger.debug(`${label}: decrypted ${decrypted.length} bytes`);
  return decrypted;
}

/**
 * Download plain (unencrypted) bytes from the CDN. Returns the raw Buffer.
 */
export async function downloadPlainCdnBuffer(
  encryptedQueryParam: string,
  cdnBaseUrl: string,
  label: string,
  fullUrl?: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  let url: string;
  if (fullUrl) {
    url = fullUrl;
  } else if (ENABLE_CDN_URL_FALLBACK) {
    url = buildCdnDownloadUrl(encryptedQueryParam, cdnBaseUrl);
  } else {
    throw new Error(`${label}: fullUrl is required (CDN URL fallback is disabled)`);
  }
  return fetchCdnBytes(url, cdnBaseUrl, label, signal);
}
