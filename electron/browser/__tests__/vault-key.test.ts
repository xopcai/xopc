import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
}));

import { BrowserVaultService } from '../../../src/browser/vault/browser-vault.js';
import { ELECTRON_VAULT_KEY_ENV, resolveElectronVaultKeyEnv, type SafeStorageLike } from '../../vault-key.js';

function createFakeSafeStorage(available = true): SafeStorageLike {
  const prefix = 'wrapped:';
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (plainText: string) => Buffer.from(`${prefix}${plainText}`, 'utf8'),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString('utf8');
      if (!text.startsWith(prefix)) throw new Error('corrupt ciphertext');
      return text.slice(prefix.length);
    },
  };
}

describe('Electron safeStorage Browser Vault key wrapping', () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-electron-vault-key-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    delete process.env[ELECTRON_VAULT_KEY_ENV];
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates only browser-vault.key.enc on fresh install and never writes plaintext browser-vault.key', () => {
    const stateDir = makeDir();
    const storage = createFakeSafeStorage(true);

    const first = resolveElectronVaultKeyEnv(stateDir, storage);
    expect(first?.[ELECTRON_VAULT_KEY_ENV]).toBeTruthy();
    expect(Buffer.from(first![ELECTRON_VAULT_KEY_ENV]!, 'base64')).toHaveLength(32);

    const encPath = join(stateDir, 'credentials', 'browser-vault.key.enc');
    const rawPath = join(stateDir, 'credentials', 'browser-vault.key');
    expect(existsSync(encPath)).toBe(true);
    expect(existsSync(rawPath)).toBe(false);
    expect(readFileSync(encPath, 'utf8')).not.toContain(first![ELECTRON_VAULT_KEY_ENV]!);

    // Second launch decrypts the exact same key from OS keychain wrapper
    const second = resolveElectronVaultKeyEnv(stateDir, storage);
    expect(second).toEqual(first);
  });

  it('migrates legacy browser-vault.key into browser-vault.key.enc without losing existing vault data', () => {
    const stateDir = makeDir();
    const credsDir = join(stateDir, 'credentials');
    mkdirSync(credsDir, { recursive: true });
    const legacyKey = randomBytes(32).toString('base64');
    writeFileSync(join(credsDir, 'browser-vault.key'), legacyKey, 'utf8');

    const storage = createFakeSafeStorage(true);
    const env = resolveElectronVaultKeyEnv(stateDir, storage);
    expect(env?.[ELECTRON_VAULT_KEY_ENV]).toBe(legacyKey);
    expect(existsSync(join(credsDir, 'browser-vault.key.enc'))).toBe(true);
  });

  it('returns undefined when OS keychain is unavailable', () => {
    const stateDir = makeDir();
    expect(resolveElectronVaultKeyEnv(stateDir, createFakeSafeStorage(false))).toBeUndefined();
  });

  it('BrowserVaultService consumes XOPC_BROWSER_VAULT_MASTER_KEY once and strips it from process.env', () => {
    const stateDir = makeDir();
    const storage = createFakeSafeStorage(true);
    const env = resolveElectronVaultKeyEnv(stateDir, storage)!;
    process.env[ELECTRON_VAULT_KEY_ENV] = env[ELECTRON_VAULT_KEY_ENV];
    const prevStateDir = process.env.XOPC_STATE_DIR;
    process.env.XOPC_STATE_DIR = stateDir;
    try {
      const vault = new BrowserVaultService();
      expect(process.env[ELECTRON_VAULT_KEY_ENV]).toBeUndefined();
      expect(vault.getKeyProtection()).toEqual({
        backend: 'os_keychain',
        detail: 'AES-256-GCM wrapped by OS Keychain (Electron safeStorage)',
      });
      const entry = vault.create({
        origin: 'https://github.com',
        username: 'alice@example.com',
        password: 'SuperSecretPassword!1',
      });
      expect(vault.resolveSecretForOrigin(entry.id, 'https://github.com').secret.password).toBe('SuperSecretPassword!1');
      expect(existsSync(join(stateDir, 'credentials', 'browser-vault.key'))).toBe(false);
    } finally {
      if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
      else process.env.XOPC_STATE_DIR = prevStateDir;
    }
  });
});
