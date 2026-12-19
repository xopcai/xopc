import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { safeStorage } from 'electron';

import { writeTextAtomicSync } from '../src/infra/write-file-atomic.js';

export const ELECTRON_VAULT_KEY_ENV = 'XOPC_BROWSER_VAULT_MASTER_KEY';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

function isOsKeychainAvailable(storage: SafeStorageLike): boolean {
  if (!storage.isEncryptionAvailable()) return false;
  if (process.platform === 'linux' && typeof storage.getSelectedStorageBackend === 'function') {
    const backend = storage.getSelectedStorageBackend();
    if (backend === 'basic_text' || backend === 'unknown') return false;
  }
  return true;
}

/**
 * Resolves the 32-byte Browser Vault master key wrapped by Electron's OS Keychain (`safeStorage`).
 * - Fresh desktop installs store ONLY `browser-vault.key.enc` (OS-keychain-encrypted), never a raw key file.
 * - Existing installs with a legacy `browser-vault.key` are transparently mirrored into `browser-vault.key.enc`
 *   so existing vault entries remain readable without breaking CLI compatibility.
 * - Returns `undefined` when OS Keychain encryption is unavailable (Gateway falls back to its 0600 file key).
 */
export function resolveElectronVaultKeyEnv(
  stateDir: string,
  storage: SafeStorageLike = safeStorage,
): Record<string, string> | undefined {
  if (!isOsKeychainAvailable(storage)) return undefined;

  const credentialsDir = join(stateDir, 'credentials');
  const wrappedPath = join(credentialsDir, 'browser-vault.key.enc');
  const legacyPath = join(credentialsDir, 'browser-vault.key');

  try {
    if (existsSync(wrappedPath)) {
      const cipherB64 = readFileSync(wrappedPath, 'utf8').trim();
      const plainB64 = storage.decryptString(Buffer.from(cipherB64, 'base64')).trim();
      const key = Buffer.from(plainB64, 'base64');
      if (key.length === 32) {
        return { [ELECTRON_VAULT_KEY_ENV]: plainB64 };
      }
      return undefined;
    }

    let keyB64: string;
    if (existsSync(legacyPath)) {
      const existing = readFileSync(legacyPath, 'utf8').trim();
      if (Buffer.from(existing, 'base64').length !== 32) return undefined;
      keyB64 = existing;
    } else {
      keyB64 = randomBytes(32).toString('base64');
    }

    mkdirSync(credentialsDir, { recursive: true, mode: 0o700 });
    const encrypted = storage.encryptString(keyB64).toString('base64');
    writeTextAtomicSync(wrappedPath, encrypted, { mode: 0o600, ensureDirMode: 0o700 });
    return { [ELECTRON_VAULT_KEY_ENV]: keyB64 };
  } catch {
    return undefined;
  }
}
