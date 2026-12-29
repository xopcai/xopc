import { describe, expect, it } from 'vitest';

import {
  classifyBrowserScriptError,
  EVAL_WRITE_GUARD_OK_KEY,
  EVAL_WRITE_GUARD_VIOLATION_KEY,
  sanitizeBrowserStatusText,
  wrapEvaluateWithWriteGuard,
} from '../script-diagnostics.js';

describe('script-diagnostics', () => {
  describe('classifyBrowserScriptError', () => {
    it('classifies outer sandbox DOM globals with actionable page.evaluate hint', () => {
      const diag = classifyBrowserScriptError('ReferenceError: document is not defined');
      expect(diag.errorMeta).toEqual({
        api: 'document',
        reason: 'outer_dom_reference',
        kind: 'sandbox',
      });
      expect(diag.hint).toContain('page.evaluate');
    });

    it('classifies strict mode, pointer interception, stale ref, and write guard blocks', () => {
      expect(classifyBrowserScriptError('strict mode violation: locator resolved to 3 elements').errorMeta).toEqual({
        reason: 'strict_mode',
        kind: 'locator',
      });
      expect(classifyBrowserScriptError('subtree intercepts pointer events').errorMeta).toEqual({
        reason: 'pointer_intercepted',
        kind: 'locator',
      });
      expect(classifyBrowserScriptError('Unknown ref @e14: element is not attached to the DOM').errorMeta).toEqual({
        reason: 'stale_ref',
        kind: 'locator',
      });
      expect(classifyBrowserScriptError('Duplicate submit blocked', { code: 'WRITE_GUARD_BLOCKED' }).errorMeta).toEqual({
        reason: 'write_guard_blocked',
        kind: 'policy',
      });
    });

    it('detects credential protected state errors', () => {
      const diag = classifyBrowserScriptError('page.evaluate is blocked while vault credentials are active', {
        formProtected: true,
      });
      expect(diag.errorMeta).toEqual({ reason: 'protected_state', kind: 'policy' });
      expect(diag.hint).toContain('Credential protection');
    });
  });

  describe('sanitizeBrowserStatusText', () => {
    it('allows concise clean progress updates including safe dates and flight/train numbers', () => {
      expect(sanitizeBrowserStatusText('Searching flights for 2026-12-25')).toBe('Searching flights for 2026-12-25');
      expect(sanitizeBrowserStatusText('正在查询 G1234 次列车余票')).toBe('正在查询 G1234 次列车余票');
      expect(sanitizeBrowserStatusText('Checking MU5101 fare options')).toBe('Checking MU5101 fare options');
      expect(sanitizeBrowserStatusText('正在打开 12306 筛选车次')).toBe('正在打开 12306 筛选车次');
    });

    it('rejects URLs, emails, CSS selectors, @refs, secrets, and raw numeric IDs/OTPs', () => {
      expect(sanitizeBrowserStatusText('Opening https://example.com/checkout')).toBeNull();
      expect(sanitizeBrowserStatusText('Clicking #submit-btn > span')).toBeNull();
      expect(sanitizeBrowserStatusText('Clicking @e12 now')).toBeNull();
      expect(sanitizeBrowserStatusText('Logging in as alice@example.com')).toBeNull();
      expect(sanitizeBrowserStatusText('Entering password for account')).toBeNull();
      expect(sanitizeBrowserStatusText('输入验证码 2026')).toBeNull();
      expect(sanitizeBrowserStatusText('Order 984729184 confirmation')).toBeNull();
      expect(sanitizeBrowserStatusText('Phone 138-0013-8000')).toBeNull();
      expect(sanitizeBrowserStatusText('Using key sk-proj-abc123456789')).toBeNull();
      expect(sanitizeBrowserStatusText('Using token ghp_AbcDef123456')).toBeNull();
      expect(sanitizeBrowserStatusText('AWS key AKIAIOSFODNN7EXAMPLE')).toBeNull();
      expect(sanitizeBrowserStatusText('A'.repeat(60))).toBeNull();
    });
  });

  describe('wrapEvaluateWithWriteGuard', () => {
    it('blocks programmatic payment and consequential clicks even when caught inside try/catch', async () => {
      const origHtmlElement = (globalThis as Record<string, unknown>).HTMLElement;
      const origHtmlForm = (globalThis as Record<string, unknown>).HTMLFormElement;
      const clicks: string[] = [];

      class FakeHtmlElement {
        tagName = 'BUTTON';
        type = 'button';
        innerText = '';
        click() {
          clicks.push(this.innerText);
        }
      }
      class FakeHtmlForm {
        submit() {
          clicks.push('form.submit');
        }
        requestSubmit() {
          clicks.push('form.requestSubmit');
        }
      }

      (globalThis as Record<string, unknown>).HTMLElement = FakeHtmlElement;
      (globalThis as Record<string, unknown>).HTMLFormElement = FakeHtmlForm;

      try {
        const payRe = /\b(pay now|checkout)\b/i;
        const consRe = /\b(submit|delete)\b/i;

        // Swallowed payment click inside try/catch still surfaces violation
        const payBtn = new FakeHtmlElement();
        payBtn.innerText = 'Pay Now';
        (globalThis as Record<string, unknown>).__testPayBtn = payBtn;
        const wrappedPay = wrapEvaluateWithWriteGuard(
          '(() => { try { globalThis.__testPayBtn.click(); } catch {} return "swallowed"; })()',
          { paymentPattern: payRe, consequentialPattern: consRe, blockConsequential: true },
        );
        const payRes = await (0, eval)(wrappedPay) as Record<string, unknown>;
        expect(payRes[EVAL_WRITE_GUARD_VIOLATION_KEY]).toMatchObject({ kind: 'payment', label: 'Pay Now' });
        expect(clicks).toEqual([]);

        // Non-consequential read/click succeeds and prototypes are cleanly restored
        const normalBtn = new FakeHtmlElement();
        normalBtn.innerText = 'Expand Details';
        (globalThis as Record<string, unknown>).__testNormalBtn = normalBtn;
        const wrappedNormal = wrapEvaluateWithWriteGuard(
          '(() => { globalThis.__testNormalBtn.click(); return 42; })()',
          { paymentPattern: payRe, consequentialPattern: consRe, blockConsequential: true },
        );
        const normalRes = await (0, eval)(wrappedNormal) as Record<string, unknown>;
        expect(normalRes).toEqual({ [EVAL_WRITE_GUARD_OK_KEY]: true, value: 42 });
        expect(clicks).toEqual(['Expand Details']);

        // Swallowed form.submit() still surfaces consequential violation
        (globalThis as Record<string, unknown>).__testForm = new FakeHtmlForm();
        const wrappedForm = wrapEvaluateWithWriteGuard(
          '(() => { try { globalThis.__testForm.submit(); } catch {} return "ok"; })()',
          { paymentPattern: payRe, consequentialPattern: consRe, blockConsequential: true },
        );
        const formRes = await (0, eval)(wrappedForm) as Record<string, unknown>;
        expect(formRes[EVAL_WRITE_GUARD_VIOLATION_KEY]).toMatchObject({ kind: 'consequential', label: 'form.submit()' });
        expect(clicks).toEqual(['Expand Details']);

        // Multi-statement raw script body (isExpression: false) executes cleanly
        const wrappedStatements = wrapEvaluateWithWriteGuard(
          'const x = 10; const y = 32; return x + y;',
          { paymentPattern: payRe, consequentialPattern: consRe, blockConsequential: true, isExpression: false },
        );
        const stmtRes = await (0, eval)(wrappedStatements) as Record<string, unknown>;
        expect(stmtRes).toEqual({ [EVAL_WRITE_GUARD_OK_KEY]: true, value: 42 });
      } finally {
        delete (globalThis as Record<string, unknown>).__testPayBtn;
        delete (globalThis as Record<string, unknown>).__testNormalBtn;
        delete (globalThis as Record<string, unknown>).__testForm;
        if (origHtmlElement === undefined) delete (globalThis as Record<string, unknown>).HTMLElement;
        else (globalThis as Record<string, unknown>).HTMLElement = origHtmlElement;
        if (origHtmlForm === undefined) delete (globalThis as Record<string, unknown>).HTMLFormElement;
        else (globalThis as Record<string, unknown>).HTMLFormElement = origHtmlForm;
      }
    });
  });
});
