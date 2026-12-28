import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  BrowserVaultError,
  BrowserVaultService,
  maskVaultUsername,
  normalizeVaultOrigin,
} from '../browser-vault.js';

const tempDirs: string[] = [];

function createVault() {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-browser-vault-'));
  tempDirs.push(dir);
  return { dir, vault: new BrowserVaultService({ credentialsDir: dir }) };
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('BrowserVaultService', () => {
  it('normalizes origins strictly and masks usernames safely', () => {
    expect(normalizeVaultOrigin('https://kyfw.12306.cn/otn/resources/login.html')).toBe('https://kyfw.12306.cn');
    expect(normalizeVaultOrigin('kyfw.12306.cn')).toBe('https://kyfw.12306.cn');
    expect(normalizeVaultOrigin('http://localhost:3000/login')).toBe('http://localhost:3000');
    expect(() => normalizeVaultOrigin('http://insecure.example.com/login')).toThrow(BrowserVaultError);
    expect(() => normalizeVaultOrigin('https://user:pass@example.com')).toThrow(BrowserVaultError);

    expect(() => normalizeVaultOrigin('ftp://example.org')).toThrow(BrowserVaultError);
    expect(() => normalizeVaultOrigin('file:///tmp/test')).toThrow(BrowserVaultError);
    expect(normalizeVaultOrigin('example.org:8443/login')).toBe('https://example.org:8443');

    expect(maskVaultUsername('13812348888')).toBe('138****8888');
    expect(maskVaultUsername('alice@example.com')).toBe('al***@example.com');
    expect(maskVaultUsername('micjoyce')).toBe('mi***ce');
  });

  it('never overwrites an unsupported vault or imports truncated login records', () => {
    const { dir, vault } = createVault();
    for (const row of ['https://example.org,alice,"unfinished', 'example.org,alice,' + 'a'.repeat(4097)]) {
      expect(() => vault.importFromCsv('url,username,password\n' + row)).toThrow(BrowserVaultError);
    }
    const path = join(dir, 'browser-vault.enc.json');
    const original = JSON.stringify({ schemaVersion: 2, entries: [] });
    writeFileSync(path, original);
    expect(() => vault.create({ origin: 'example.org', username: 'alice', password: 'sample' })).toThrow(BrowserVaultError);
    expect(vault.matchOrigin('https://example.org')).toEqual([]);
    expect(readFileSync(path, 'utf8')).toBe(original);
  });

  it('encrypts passwords at rest with AES-256-GCM, persists across reloads, and binds secrets to exact origin', () => {
    const { dir, vault } = createVault();
    const created = vault.create({
      origin: 'https://kyfw.12306.cn/otn/resources/login.html',
      label: '12306 Personal',
      username: '13812348888',
      password: 'SuperSecretPassword!2026',
      policy: 'ask',
      notes: 'Requires QR or SMS',
    });

    expect(created.origin).toBe('https://kyfw.12306.cn');
    expect(created.usernameHint).toBe('138****8888');
    expect('password' in created).toBe(false);

    // Encrypted disk file must never contain plaintext password.
    const rawFile = readFileSync(join(dir, 'browser-vault.enc.json'), 'utf8');
    expect(rawFile).not.toContain('SuperSecretPassword!2026');

    // Fresh service instance reads and decrypts cleanly on exact origin.
    const reloaded = new BrowserVaultService({ credentialsDir: dir });
    expect(reloaded.matchOrigin('https://kyfw.12306.cn/otn/leftTicket/init')).toHaveLength(1);
    expect(reloaded.matchOrigin('https://evil.12306.cn/login')).toHaveLength(0);

    const resolved = reloaded.resolveSecretForOrigin(created.id, 'https://kyfw.12306.cn/otn/resources/login.html');
    expect(resolved.secret).toEqual({ username: '13812348888', password: 'SuperSecretPassword!2026' });
    expect(resolved.meta.lastUsedAt).toBeTypeOf('number');

    // Cross-origin resolve is strictly rejected.
    expect(() => reloaded.resolveSecretForOrigin(created.id, 'https://phish.example.com/login'))
      .toThrowError(expect.objectContaining({ code: 'VAULT_ORIGIN_MISMATCH', status: 409 }));

    // Update password & metadata, verify re-encryption.
    const updated = reloaded.update(created.id, { password: 'RotatedPassword#99', policy: 'manual_only' });
    expect(updated.policy).toBe('manual_only');
    expect(reloaded.resolveSecretForOrigin(created.id, 'https://kyfw.12306.cn').secret.password).toBe('RotatedPassword#99');

    // Tampering origin in stored JSON breaks AAD authentication.
    const tampered = JSON.parse(readFileSync(join(dir, 'browser-vault.enc.json'), 'utf8'));
    tampered.entries[0].origin = 'https://attacker.example.com';
    writeFileSync(join(dir, 'browser-vault.enc.json'), JSON.stringify(tampered), 'utf8');
    expect(() => reloaded.resolveSecretForOrigin(created.id, 'https://attacker.example.com'))
      .toThrowError(expect.objectContaining({ code: 'VAULT_DECRYPT_FAILED' }));

    expect(reloaded.delete(created.id)).toBe(true);
    expect(reloaded.list()).toHaveLength(0);
  });

  it('resolves live op:// 1Password password and TOTP references on demand', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-browser-vault-op-'));
    tempDirs.push(dir);
    const resolveSingle = async (ref: { provider: string; reference: string }) => {
      if (ref.provider === 'onepassword' && ref.reference === 'op://Personal/GitHub/password') {
        return 'LiveResolved1PasswordSecret!';
      }
      if (ref.provider === 'onepassword' && ref.reference === 'op://Personal/GitHub/otp') {
        return 'JBSWY3DPEHPK3PXP';
      }
      throw new Error('Unexpected reference');
    };
    const vault = new BrowserVaultService({
      credentialsDir: dir,
      secretResolver: { resolveSingle } as never,
    });
    expect(() => vault.create({
      origin: 'https://github.com',
      label: 'Bad OP Ref',
      username: 'alice@example.com',
      password: 'op://invalid',
      policy: 'ask',
    })).toThrow(BrowserVaultError);

    const entry = vault.create({
      origin: 'https://github.com',
      label: 'GitHub (1Password)',
      username: 'alice@example.com',
      password: 'op://Personal/GitHub/password',
      totpSecret: 'op://Personal/GitHub/otp',
      policy: 'ask',
    });

    // Stored ciphertext never contains the live password or resolved TOTP seed.
    const raw = readFileSync(join(dir, 'browser-vault.enc.json'), 'utf8');
    expect(raw).not.toContain('LiveResolved1PasswordSecret!');
    expect(raw).not.toContain('JBSWY3DPEHPK3PXP');

    const resolved = await vault.resolveSecretForOriginAsync(entry.id, 'https://github.com/login');
    expect(resolved.secret.username).toBe('alice@example.com');
    expect(resolved.secret.password).toBe('LiveResolved1PasswordSecret!');

    const totp = await vault.generateTotpForOriginAsync(entry.id, 'https://github.com/sessions/two-factor');
    expect(totp.code).toMatch(/^\d{6}$/);
  });
});
