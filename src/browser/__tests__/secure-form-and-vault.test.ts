import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyBrowserInputCategory,
  isBrowserInputSaveOffered,
  validateBrowserInputFieldValue,
} from '@xopcai/gateway-contract';

import { BrowserProtectedState } from '../protected-state.js';
import { parseElementRef } from '../engine/page-observer.js';
import { BrowserVaultError, BrowserVaultService } from '../vault/browser-vault.js';

describe('M1: browser-interactions contract, extended Vault, and Protected State', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeVault(): BrowserVaultService {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-vault-m1-'));
    tempDirs.push(dir);
    return new BrowserVaultService({ credentialsDir: dir });
  }

  it('validates email, date, choice, maxLength, and preserves password whitespace', () => {
    expect(validateBrowserInputFieldValue({ purpose: 'email' }, 'invalid-email').ok).toBe(false);
    expect(validateBrowserInputFieldValue({ purpose: 'email' }, 'a@@b.com').ok).toBe(false);
    expect(validateBrowserInputFieldValue({ purpose: 'email' }, 'user@example.com').ok).toBe(true);
    expect(validateBrowserInputFieldValue({ purpose: 'email' }, 'maple+qa@example.com').ok).toBe(true);

    expect(validateBrowserInputFieldValue({ purpose: 'password' }, '  pass with spaces  ').ok).toBe(true);
    expect(validateBrowserInputFieldValue({ purpose: 'password', maxLength: 4 }, '12345').code).toBe('value_too_long');

    expect(validateBrowserInputFieldValue({ purpose: 'date' }, '2026-12-31').ok).toBe(true);
    expect(validateBrowserInputFieldValue({ purpose: 'date' }, '31/12/2026').code).toBe('invalid_date');

    expect(validateBrowserInputFieldValue({ purpose: 'choice', options: ['A', 'B'] }, 'A').ok).toBe(true);
    expect(validateBrowserInputFieldValue({ purpose: 'choice', options: ['A', 'B'] }, 'C').code).toBe('invalid_choice');

    expect(classifyBrowserInputCategory(['account', 'password'])).toBe('credential');
    expect(classifyBrowserInputCategory(['phone', 'address'])).toBe('personal_info');
    expect(isBrowserInputSaveOffered([{ purpose: 'account' }, { purpose: 'password' }])).toBe(true);
    expect(isBrowserInputSaveOffered([{ purpose: 'otp' }])).toBe(false);
    expect(isBrowserInputSaveOffered([{ purpose: 'phone' }, { purpose: 'email' }])).toBe(true);
    expect(isBrowserInputSaveOffered([{ purpose: 'id_number' }])).toBe(false);
  });

  it('parses epoch-qualified and legacy element refs cleanly', () => {
    expect(parseElementRef('@s3:e12')).toEqual({ epoch: 3, id: 'e12', canonical: 's3:e12' });
    expect(parseElementRef('s2:e5')).toEqual({ epoch: 2, id: 'e5', canonical: 's2:e5' });
    expect(parseElementRef('@e7')).toEqual({ id: 'e7', canonical: 'e7' });
    expect(parseElementRef('9')).toEqual({ id: 'e9', canonical: 'e9' });
  });

  it('supports generic credentials with anti-phishing origin binding and personal info CRUD', () => {
    const vault = makeVault();

    // Generic credential lifecycle
    const cred = vault.createGenericCredential({
      title: '顺丰企业号',
      owner: '我',
      account: 'admin@sf.example.com',
      password: 'Secret#Password1',
      website: 'sf-express.com',
    });
    expect(cred.revision).toBe(1);
    expect(cred.boundOrigin).toBeUndefined();
    expect(vault.matchGenericCredentialsForOrigin('https://www.sf-express.com/login')).toHaveLength(1);

    const bound = vault.bindGenericCredentialToOrigin(cred.id, 'https://www.sf-express.com/login', 1);
    expect(bound.credential.boundOrigin).toBe('https://www.sf-express.com');
    expect(bound.loginEntry?.origin).toBe('https://www.sf-express.com');
    expect(bound.secret.password).toBe('Secret#Password1');

    // Cross-origin binding of an already bound credential is blocked
    expect(() => vault.bindGenericCredentialToOrigin(cred.id, 'https://evil.example.com')).toThrow(BrowserVaultError);

    // Personal info CRUD + deduplication + owner prioritization
    const p1 = vault.createPersonalInfo({ detailKind: 'phone', value: '18565767754', owner: '我' });
    const p2 = vault.createPersonalInfo({ detailKind: 'phone', value: '13200110475', owner: '妈妈' });
    expect(p1.valueHint).toBe('185••••7754');
    expect(() => vault.createPersonalInfo({ detailKind: 'phone', value: '18565767754', owner: '我' })).toThrow(BrowserVaultError);

    const momFirst = vault.matchPersonalInfo('phone', { preferOwner: '妈妈' });
    expect(momFirst[0]?.id).toBe(p2.id);

    const resolved = vault.resolvePersonalInfoValue(p1.id, 1);
    expect(resolved.value).toBe('18565767754');

    const updated = vault.updatePersonalInfo(p1.id, { revision: 1, value: '18600001111' });
    expect(updated.revision).toBe(2);
    expect(() => vault.resolvePersonalInfoValue(p1.id, 1)).toThrow(BrowserVaultError);
    expect(vault.deletePersonalInfo(p1.id, 2)).toBe(true);
  });

  it('blocks inputValue and value attribute reads while Protected State is active', () => {
    const shield = new BrowserProtectedState();
    shield.enter('https://example.com/login', ['SuperSecretPass!']);
    expect(() => shield.assertCommandAllowed('ref.inputValue', 'https://example.com/login')).toThrow(/FORM_PROTECTED/);
    expect(() => shield.assertCommandAllowed('locator.inputValue', 'https://example.com/login')).toThrow(/FORM_PROTECTED/);
    expect(() => shield.assertCommandAllowed('locator.getAttribute', 'https://example.com/login', ['value'])).toThrow(/FORM_PROTECTED/);
    expect(() => shield.assertCommandAllowed('locator.getAttribute', 'https://example.com/login', ['placeholder'])).not.toThrow();
  });
});
