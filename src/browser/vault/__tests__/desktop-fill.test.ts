import { afterEach, expect, it, vi } from 'vitest';

import { DesktopFillReceiver, sealDesktopFill } from '../desktop-fill.js';

afterEach(() => vi.useRealTimers());

it('only opens a desktop fill once in its original launch and browser session', () => {
  const receiver = new DesktopFillReceiver();
  const login = { origin: 'https://example.test', username: 'fixture', password: 'fixture-only' };
  const sealed = sealDesktopFill('launch', 'session', login);
  expect(sealed).not.toContain(login.password);
  expect(() => receiver.open('other', 'session', sealed)).toThrow();
  expect(() => receiver.open('launch', 'other', sealed)).toThrow();
  const bytes = Buffer.from(sealed, 'base64url');
  bytes[18] = bytes[18]! ^ 1;
  expect(() => receiver.open('launch', 'session', bytes.toString('base64url'))).toThrow();
  expect(receiver.open('launch', 'session', sealed)).toEqual(login);
  expect(() => receiver.open('launch', 'session', sealed)).toThrow();
});

it('rejects a delayed desktop code without forwarding it to the page', () => {
  vi.useFakeTimers();
  const sealed = sealDesktopFill('launch', 'session', { origin: 'https://example.test', code: '123456' });
  vi.advanceTimersByTime(5100);
  expect(() => new DesktopFillReceiver().open('launch', 'session', sealed)).toThrow();
});
