import { createHmac } from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export interface ParsedTotpConfig {
  secret: string;
  digits: number;
  period: number;
  algorithm: 'sha1' | 'sha256' | 'sha512';
}

/**
 * Normalize either a raw Base32 TOTP secret or an `otpauth://totp/...` URI.
 * Throws if the secret cannot be decoded as valid Base32.
 */
export function parseTotpSecret(raw: string): ParsedTotpConfig {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('TOTP secret must not be empty.');
  }
  if (/^otpauth:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error('Invalid otpauth:// TOTP URI.');
    }
    if (parsed.hostname.toLowerCase() !== 'totp') {
      throw new Error('Only otpauth://totp URIs are supported.');
    }
    const secretParam = parsed.searchParams.get('secret') ?? '';
    const secret = normalizeBase32(secretParam);
    const digitsRaw = Number(parsed.searchParams.get('digits') ?? '6');
    const periodRaw = Number(parsed.searchParams.get('period') ?? '30');
    const algRaw = (parsed.searchParams.get('algorithm') ?? 'SHA1').toLowerCase();
    const digits = digitsRaw === 8 ? 8 : 6;
    const period = Number.isInteger(periodRaw) && periodRaw >= 15 && periodRaw <= 120 ? periodRaw : 30;
    const algorithm = algRaw === 'sha256' || algRaw === 'sha512' ? algRaw : 'sha1';
    decodeBase32(secret);
    return { secret, digits, period, algorithm };
  }
  const secret = normalizeBase32(trimmed);
  decodeBase32(secret);
  return { secret, digits: 6, period: 30, algorithm: 'sha1' };
}

/**
 * Generate an RFC 6238 TOTP code and remaining validity window in seconds.
 */
export function generateTotpCode(
  rawSecret: string,
  nowMs = Date.now(),
): { code: string; remainingSeconds: number; period: number } {
  const config = parseTotpSecret(rawSecret);
  const key = decodeBase32(config.secret);
  const epochSeconds = Math.floor(nowMs / 1000);
  const counter = Math.floor(epochSeconds / config.period);
  const remainingSeconds = config.period - (epochSeconds % config.period);

  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const digest = createHmac(config.algorithm, key).update(counterBuf).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24)
    | ((digest[offset + 1]! & 0xff) << 16)
    | ((digest[offset + 2]! & 0xff) << 8)
    | (digest[offset + 3]! & 0xff);
  const modulo = 10 ** config.digits;
  const code = String(binary % modulo).padStart(config.digits, '0');
  return { code, remainingSeconds, period: config.period };
}

function normalizeBase32(input: string): string {
  const cleaned = input.replace(/[\s-]+/g, '').replace(/=+$/g, '').toUpperCase();
  if (cleaned.length < 8 || !/^[A-Z2-7]+$/.test(cleaned)) {
    throw new Error('Invalid Base32 TOTP secret.');
  }
  return cleaned;
}

function decodeBase32(clean: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid Base32 character in TOTP secret.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bytes.length < 5) {
    throw new Error('TOTP secret is too short.');
  }
  return Buffer.from(bytes);
}
