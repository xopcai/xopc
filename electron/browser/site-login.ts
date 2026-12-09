import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { safeStorage } from 'electron';

import { writeTextAtomic } from '../../src/infra/write-file-atomic.js';

type SiteLogin = { username: string; password: string };

export class SiteLoginStore {
  constructor(private readonly root: string) {}

  available(): boolean {
    return safeStorage.isEncryptionAvailable()
      && !(process.platform === 'linux' && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()));
  }

  private path(profile: string, origin: string): string {
    return join(this.root, 'browser-site-logins', `${createHash('sha256').update(JSON.stringify([profile, origin])).digest('hex')}.bin`);
  }

  private load(profile: string, origin: string) {
    return readFile(this.path(profile, origin), 'utf-8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
  }

  async has(profile: string, origin: string): Promise<boolean> {
    return Boolean(await this.load(profile, origin));
  }

  async save(profile: string, origin: string, login: SiteLogin): Promise<void> {
    if (!this.available()) throw new Error('The operating system credential store is unavailable.');
    const ciphertext = safeStorage.encryptString(JSON.stringify({ origin, profile, login }));
    await writeTextAtomic(this.path(profile, origin), ciphertext.toString('base64'), { ensureDirMode: 0o700 });
  }

  async get(profile: string, origin: string): Promise<SiteLogin | undefined> {
    if (!this.available()) throw new Error('The operating system credential store is unavailable.');
    const data = await this.load(profile, origin);
    if (!data) return undefined;
    const value = JSON.parse(safeStorage.decryptString(Buffer.from(data, 'base64'))) as { origin: string; profile: string; login: SiteLogin };
    return value.origin === origin && value.profile === profile ? value.login : undefined;
  }

  async forget(profile: string, origin: string): Promise<void> {
    await rm(this.path(profile, origin), { force: true });
  }
}

export function fillSiteLogin(origin: string, documentUrl: string, login: SiteLogin): boolean {
  if (location.origin !== origin || location.href !== documentUrl || window !== window.top) return false;
  const visible = (field: HTMLInputElement) => !field.disabled && !field.readOnly && field.getClientRects().length > 0
    && getComputedStyle(field).visibility === 'visible';
  const passwordFields = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"][autocomplete~="current-password"]')).filter(visible);
  if (passwordFields.length !== 1) return false;
  const password = passwordFields[0]!;
  const form = password.form;
  if (!form || form.method.toLowerCase() !== 'post' || new URL(form.action).origin !== origin
    || form.querySelector('input[autocomplete~="new-password"]')) return false;
  const names = Array.from(form.querySelectorAll<HTMLInputElement>('input[autocomplete~="username"],input[type="email"]')).filter(visible);
  if (names.length !== 1) return false;
  const username = names[0]!;
  if (!['text', 'email', 'tel'].includes(username.type)) return false;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!set) return false;
  set.call(username, login.username);
  set.call(password, login.password);
  username.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  password.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  return true;
}
