import { describe, expect, it } from 'vitest';

import {
  SecureFormError,
  SecureFormManager,
  secureFormFillScript,
  validateSecureFormFieldValue,
} from '../secure-form.js';

describe('P2 generic field-level secure form manager', () => {
  it('validates email syntax strictly before touching the page without echoing invalid values', () => {
    for (const bad of ['invalid-email', 'a@@b.com', '@example.com', 'a@', 'alice @example.com', 'a@b\n.com']) {
      expect(() => validateSecureFormFieldValue('email', bad)).toThrow(SecureFormError);
      try {
        validateSecureFormFieldValue('email', bad);
      } catch (err) {
        expect((err as SecureFormError).code).toBe('INVALID_EMAIL');
        expect((err as Error).message).not.toContain(bad.trim());
      }
    }
    expect(() => validateSecureFormFieldValue('email', 'maple+qa@example.com')).not.toThrow();
    expect(() => validateSecureFormFieldValue('username', 'not-an-email')).not.toThrow();
  });

  it('issues one-time token + opaque handles, enforces idempotency and single-use staleness', () => {
    const manager = new SecureFormManager();
    const form = manager.issue({
      sessionId: 'sess-1',
      origin: 'https://forms.example.com',
      documentUrl: 'https://forms.example.com/checkout',
      fields: [
        { ref: '@s1:e1', purpose: 'email', label: 'Contact Email' },
        { ref: '@s1:e2', purpose: 'id_number', label: 'ID Number', maxLength: 18 },
      ],
      submitRef: '@s1:e5',
    });

    expect(form.fillToken.startsWith('ft_')).toBe(true);
    expect(form.fields).toHaveLength(2);
    expect(form.fields[0]!.handle.startsWith('h_')).toBe(true);

    // Invalid email is rejected BEFORE consuming the form so the user can correct and retry!
    expect(() => manager.prepareFill({
      sessionId: 'sess-1',
      fillToken: form.fillToken,
      operationId: 'op-bad',
      currentOrigin: 'https://forms.example.com',
      currentDocumentUrl: 'https://forms.example.com/checkout',
      valuesByHandle: [
        { handle: form.fields[0]!.handle, value: 'invalid-email' },
        { handle: form.fields[1]!.handle, value: '110101199001011234' },
      ],
    })).toThrow(SecureFormError);
    expect(form.used).toBe(false);

    // Valid fill succeeds and records operationId.
    const prepared = manager.prepareFill({
      sessionId: 'sess-1',
      fillToken: form.fillToken,
      operationId: 'op-1',
      currentOrigin: 'https://forms.example.com',
      currentDocumentUrl: 'https://forms.example.com/checkout',
      valuesByHandle: [
        { handle: form.fields[0]!.handle, value: 'user@example.com' },
        { handle: form.fields[1]!.handle, value: '110101199001011234' },
      ],
      submitHandle: form.submitHandle,
    });
    expect(prepared.replay).toBe(false);
    if (!prepared.replay) {
      expect(prepared.submitRef).toBe('@s1:e5');
      expect(prepared.resolvedFields.map((f) => f.ref)).toEqual(['@s1:e1', '@s1:e2']);
    }
    manager.recordFillOutcome('sess-1', 'op-1', 'submitted');

    // Replaying same operationId returns recorded stage idempotently.
    const replay = manager.prepareFill({
      sessionId: 'sess-1',
      fillToken: form.fillToken,
      operationId: 'op-1',
      currentOrigin: 'https://forms.example.com',
      currentDocumentUrl: 'https://forms.example.com/checkout',
      valuesByHandle: [{ handle: form.fields[0]!.handle, value: 'ignored' }],
    });
    expect(replay).toEqual({ replay: true, stage: 'submitted' });

    // A different operationId on the already-used form is rejected as FORM_STALE.
    expect(() => manager.prepareFill({
      sessionId: 'sess-1',
      fillToken: form.fillToken,
      operationId: 'op-2',
      currentOrigin: 'https://forms.example.com',
      currentDocumentUrl: 'https://forms.example.com/checkout',
      valuesByHandle: [
        { handle: form.fields[0]!.handle, value: 'user@example.com' },
        { handle: form.fields[1]!.handle, value: '110101199001011234' },
      ],
    })).toThrow(/stale/i);
  });

  it('rejects forms issued on pages with prior model script execution or navigated documents', () => {
    const manager = new SecureFormManager();
    const scripted = manager.issue({
      sessionId: 'sess-2',
      origin: 'https://forms.example.com',
      documentUrl: 'https://forms.example.com/login',
      scriptExecuted: true,
      fields: [{ ref: '@s1:e1', purpose: 'password' }],
    });
    expect(scripted.stale).toBe(true);
    expect(() => manager.prepareFill({
      sessionId: 'sess-2',
      fillToken: scripted.fillToken,
      operationId: 'op-scripted',
      currentOrigin: 'https://forms.example.com',
      currentDocumentUrl: 'https://forms.example.com/login',
      valuesByHandle: [{ handle: scripted.fields[0]!.handle, value: 'secret' }],
    })).toThrow(/stale/i);

    const script = secureFormFillScript('https://forms.example.com', [{ selector: '#email', value: 'a@b.com' }]);
    expect(script).toContain("setAttribute('autocomplete', 'off')");
  });
});
