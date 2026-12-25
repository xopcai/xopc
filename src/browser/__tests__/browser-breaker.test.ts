import { afterEach, describe, expect, it } from 'vitest';

import {
  checkBrowserBeforeCall,
  checkPostBrowserBreakerBashBlock,
  clearConversationBrowserBreakers,
  createBrowserBreakerState,
  isBashBrowserLaunchBypass,
  isPureCooldownSleepCommand,
  observeBrowserAfterCall,
  resetBrowserProgressOnHandback,
} from '../browser-breaker.js';

describe('browser circuit breakers & bash bypass guard', () => {
  afterEach(() => {
    clearConversationBrowserBreakers();
  });

  it('opens conversation-scoped unreachable breaker after 2 consecutive driver failures and expires after 15 minutes', () => {
    const state = createBrowserBreakerState();
    const convId = 'conv-unreachable';
    const t0 = 1_000_000;

    const first = observeBrowserAfterCall(convId, state, {
      runId: 'run-1',
      isError: true,
      errorCode: 'DRIVER_UNAVAILABLE',
      nowMs: t0,
    });
    expect(first.trippedNote).toBeUndefined();
    expect(checkBrowserBeforeCall({ conversationId: convId, state, nowMs: t0 + 1000 }).block).toBe(false);

    const second = observeBrowserAfterCall(convId, state, {
      runId: 'run-1',
      isError: true,
      errorCode: 'DRIVER_UNAVAILABLE',
      nowMs: t0 + 2000,
    });
    expect(second.trippedNote).toContain('browser_unreachable_circuit_open');

    const blocked = checkBrowserBeforeCall({ conversationId: convId, state, nowMs: t0 + 5000 });
    expect(blocked.block).toBe(true);
    expect(blocked.code).toBe('browser_unreachable_circuit_open');

    // After 15 minutes, breaker expires.
    const afterExpiry = checkBrowserBeforeCall({
      conversationId: convId,
      state,
      nowMs: t0 + 2000 + 15 * 60 * 1000,
    });
    expect(afterExpiry.block).toBe(false);
  });

  it('tracks per-host hard blocks without blocking other healthy hosts', () => {
    const state = createBrowserBreakerState();
    observeBrowserAfterCall('conv-host', state, {
      runId: 'run-1',
      code: 'await page.goto("https://blocked.example/login");',
      url: 'https://blocked.example/login',
      isError: true,
      errorCode: 'CAPTCHA_BLOCKED',
    });

    const blockedDecision = checkBrowserBeforeCall({
      conversationId: 'conv-host',
      state,
      code: 'await page.goto("https://blocked.example/other");',
    });
    expect(blockedDecision.block).toBe(true);
    expect(blockedDecision.code).toBe('browser_host_blocked');

    const otherHostDecision = checkBrowserBeforeCall({
      conversationId: 'conv-host',
      state,
      code: 'await page.goto("https://healthy.example/search");',
    });
    expect(otherHostDecision.block).toBe(false);

    // Handback clears captcha_blocked for that host.
    resetBrowserProgressOnHandback(state, 'blocked.example');
    expect(checkBrowserBeforeCall({
      conversationId: 'conv-host',
      state,
      code: 'await page.goto("https://blocked.example/other");',
    }).block).toBe(false);
  });

  it('trips progress breaker on repeated identical script outputs and warns on no-progress streaks', () => {
    const state = createBrowserBreakerState();
    const convId = 'conv-progress';
    for (let i = 0; i < 3; i += 1) {
      observeBrowserAfterCall(convId, state, {
        runId: 'run-1',
        code: 'return await page.title();',
        url: 'https://example.com',
        title: 'Example',
        outputText: 'Example',
        isError: false,
      });
    }
    const fourth = observeBrowserAfterCall(convId, state, {
      runId: 'run-1',
      code: 'return await page.title();',
      url: 'https://example.com',
      title: 'Example',
      outputText: 'Example',
      isError: false,
    });
    expect(fourth.trippedNote).toContain('browser_progress_circuit_open');
    expect(checkBrowserBeforeCall({ conversationId: convId, state }).block).toBe(true);
  });

  it('blocks shell browser launch/install bypasses and cooldown sleeps ONLY when current run breaker is tripped', () => {
    const state = createBrowserBreakerState();
    const convId = 'conv-bash';

    // Before breaker trips, shell commands are unaffected.
    expect(checkPostBrowserBreakerBashBlock({
      conversationId: convId,
      runId: 'run-1',
      state,
      command: 'npx playwright open https://example.com',
    }).block).toBe(false);

    // Trip progress breaker.
    for (let i = 0; i < 4; i += 1) {
      observeBrowserAfterCall(convId, state, {
        runId: 'run-1',
        isError: true,
        errorCode: 'SCRIPT_ERROR',
      });
    }

    expect(checkPostBrowserBreakerBashBlock({
      conversationId: convId,
      runId: 'run-1',
      state,
      command: 'npx playwright open https://example.com',
    }).code).toBe('browser_bash_bypass_blocked');

    expect(checkPostBrowserBreakerBashBlock({
      conversationId: convId,
      runId: 'run-1',
      state,
      command: 'pnpm add playwright-core',
    }).code).toBe('browser_bash_bypass_blocked');

    expect(checkPostBrowserBreakerBashBlock({
      conversationId: convId,
      runId: 'run-1',
      state,
      command: 'sleep 30',
    }).code).toBe('browser_bash_sleep_blocked');

    // Legitimate workspace commands & `npx playwright test` stay allowed.
    expect(checkPostBrowserBreakerBashBlock({
      conversationId: convId,
      runId: 'run-1',
      state,
      command: 'npx playwright test tests/home.spec.ts',
    }).block).toBe(false);
    expect(checkPostBrowserBreakerBashBlock({
      conversationId: convId,
      runId: 'run-1',
      state,
      command: 'ls -la && git status',
    }).block).toBe(false);
  });

  it('accurately classifies shell bypass helpers', () => {
    expect(isBashBrowserLaunchBypass('FOO=1 chromium --headless https://a.com')).toBe(true);
    expect(isBashBrowserLaunchBypass('google-chrome --version')).toBe(false);
    expect(isBashBrowserLaunchBypass('python3 -c "from playwright.sync_api import sync_playwright"')).toBe(true);
    expect(isPureCooldownSleepCommand('sleep 15')).toBe(true);
    expect(isPureCooldownSleepCommand('sleep 2')).toBe(false);
    expect(isPureCooldownSleepCommand('sleep 15 && ls')).toBe(false);
  });
});
