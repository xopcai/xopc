import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { BrowserVaultService } from '../browser-vault.js';
import { generateTotpCode, parseTotpSecret } from '../totp.js';
import { isSensitiveFinancialOrigin } from '../vault-security.js';

const tempDirs: string[] = [];

function createVault() {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-vault-phase3-'));
  tempDirs.push(dir);
  return { dir, vault: new BrowserVaultService({ credentialsDir: dir }) };
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Browser Vault Phase 3 — Financial guardrails, TOTP 2FA, and CSV import', () => {
  it('enforces manual_only defaults and blocks silent auto-fill on financial/payment origins', () => {
    expect(isSensitiveFinancialOrigin('https://auth.alipay.com')).toBe(true);
    expect(isSensitiveFinancialOrigin('https://mybank.icbc.com.cn')).toBe(true);
    expect(isSensitiveFinancialOrigin('https://dashboard.stripe.com')).toBe(true);
    expect(isSensitiveFinancialOrigin('https://pay.vendor.example')).toBe(true);
    expect(isSensitiveFinancialOrigin('https://kyfw.12306.cn')).toBe(false);
    expect(isSensitiveFinancialOrigin('https://github.com')).toBe(false);

    const { vault } = createVault();
    const bank = vault.create({
      origin: 'https://mybank.icbc.com.cn/login',
      username: '622200001234',
      password: 'BankSecretPassword!',
    });
    expect(bank.sensitiveOrigin).toBe(true);
    expect(bank.policy).toBe('manual_only');

    expect(() => vault.create({
      origin: 'https://auth.alipay.com',
      username: 'user@example.com',
      password: 'PaySecretPassword!',
      policy: 'auto',
    })).toThrowError(expect.objectContaining({ code: 'VAULT_POLICY_RESTRICTED', status: 400 }));

    expect(() => vault.update(bank.id, { policy: 'auto' }))
      .toThrowError(expect.objectContaining({ code: 'VAULT_POLICY_RESTRICTED', status: 400 }));
  });

  it('generates RFC 6238 TOTP codes, supports otpauth:// URIs, and encrypts secrets at rest', () => {
    // RFC 6238 SHA-1 test vector ("12345678901234567890" -> Base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ) at t=59s -> 287082 (6-digit).
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    const generated = generateTotpCode(secret, 59_000);
    expect(generated.code).toBe('287082');
    expect(generated.remainingSeconds).toBe(1);

    const uri = `otpauth://totp/GitHub:alice?secret=${secret}&issuer=GitHub&digits=6&period=30`;
    expect(parseTotpSecret(uri)).toMatchObject({ secret, digits: 6, period: 30, algorithm: 'sha1' });
    expect(generateTotpCode(uri, 59_000).code).toBe('287082');

    const { dir, vault } = createVault();
    const entry = vault.create({
      origin: 'https://github.com/login',
      label: 'GitHub Work',
      username: 'alice@example.com',
      password: 'GitHubPassword#1',
      totpSecret: uri,
    });
    expect(entry.hasTotp).toBe(true);
    expect('totpSecret' in entry).toBe(false);

    const rawFile = readFileSync(join(dir, 'browser-vault.enc.json'), 'utf8');
    expect(rawFile).not.toContain(secret);
    expect(rawFile).not.toContain('GitHubPassword#1');

    const totp = vault.generateTotpForOrigin(entry.id, 'https://github.com/sessions/two-factor', 59_000);
    expect(totp.code).toBe('287082');

    expect(() => vault.generateTotpForOrigin(entry.id, 'https://evil-github.com/2fa', 59_000))
      .toThrowError(expect.objectContaining({ code: 'VAULT_ORIGIN_MISMATCH', status: 409 }));

    // Clearing TOTP secret via empty string removes 2FA while preserving password.
    const cleared = vault.update(entry.id, { totpSecret: '' });
    expect(cleared.hasTotp).toBe(false);
    expect(vault.resolveSecretForOrigin(entry.id, 'https://github.com').secret.password).toBe('GitHubPassword#1');
    expect(() => vault.generateTotpForOrigin(entry.id, 'https://github.com'))
      .toThrowError(expect.objectContaining({ code: 'VAULT_TOTP_NOT_CONFIGURED' }));
  });

  it('imports Chrome/Bitwarden CSV exports with deduplication, TOTP, and financial guardrails', () => {
    const { vault } = createVault();
    const csv = [
      '\uFEFFname,url,username,password,note,totp',
      '"12306 个人",https://kyfw.12306.cn/otn/resources/login.html,13812348888,"Pass,With""Comma",Rail account,',
      'Alipay,https://auth.alipay.com/login/index.htm,pay@example.com,AlipayPass!,,',
      'GitHub,https://github.com/login,dev@example.com,GhPass123!,Work,JBSWY3DPEHPK3PXP',
      'Insecure,http://insecure.example.com/login,bad,pass,,',
      'DuplicateRow,https://github.com/login,dev@example.com,GhPass123!,,',
    ].join('\r\n');

    const first = vault.importFromCsv(csv, { defaultPolicy: 'ask', onDuplicate: 'skip' });
    expect(first).toEqual({
      imported: 3,
      updated: 0,
      skipped: {
        invalidUrl: 1,
        missingCredentials: 0,
        duplicateInFile: 1,
        duplicateExisting: 0,
        limitReached: 0,
      },
    });

    const entries = vault.list();
    const rail = entries.find((e) => e.origin === 'https://kyfw.12306.cn')!;
    const alipay = entries.find((e) => e.origin === 'https://auth.alipay.com')!;
    const github = entries.find((e) => e.origin === 'https://github.com')!;

    expect(rail.policy).toBe('ask');
    expect(vault.resolveSecretForOrigin(rail.id, 'https://kyfw.12306.cn').secret.password).toBe('Pass,With"Comma');
    expect(alipay.sensitiveOrigin).toBe(true);
    expect(alipay.policy).toBe('manual_only');
    expect(github.hasTotp).toBe(true);

    // Re-importing with onDuplicate='skip' skips all 3 existing rows cleanly.
    const second = vault.importFromCsv(csv, { defaultPolicy: 'ask', onDuplicate: 'skip' });
    expect(second.imported).toBe(0);
    expect(second.skipped.duplicateExisting).toBe(3);

    // Re-importing with onDuplicate='update' updates existing entries without duplicating.
    const third = vault.importFromCsv(csv, { defaultPolicy: 'ask', onDuplicate: 'update' });
    expect(third.imported).toBe(0);
    expect(third.updated).toBe(3);
    expect(vault.list()).toHaveLength(3);
  });
});
