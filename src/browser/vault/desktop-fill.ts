import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export type DesktopFill = { origin: string; focusForSubmit?: boolean }
  & ({ username: string; password: string } | { code: string });

function key(secret: string, sessionId: string) {
  return hkdfSync('sha256', secret, sessionId, 'xopc/desktop-vault-fill/v1', 32);
}

// The generic endpoint transport only sees a short-lived, session-bound ciphertext.
export function sealDesktopFill(secret: string, sessionId: string, value: DesktopFill) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(secret, sessionId), iv);
  const body = cipher.update(JSON.stringify({ value, expires: Date.now() + 5000 }));
  return Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]).toString('base64url');
}

export class DesktopFillReceiver {
  private readonly used = new Map<string, number>();

  open(secret: string, sessionId: string, sealed: string): DesktopFill {
    const now = Date.now();
    for (const [nonce, expires] of this.used) if (expires <= now) this.used.delete(nonce);
    const bytes = Buffer.from(sealed, 'base64url');
    const iv = bytes.subarray(0, 12);
    const nonce = iv.toString('hex');
    const decipher = createDecipheriv('aes-256-gcm', key(secret, sessionId), iv);
    decipher.setAuthTag(bytes.subarray(-16));
    const plain = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
    const { expires, value } = JSON.parse(plain.toString('utf8'));
    if (!Number.isFinite(expires) || expires <= now || this.used.has(nonce)) throw new Error('Expired vault request');
    this.used.set(nonce, expires);
    return value;
  }
}
