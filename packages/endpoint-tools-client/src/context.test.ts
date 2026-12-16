import { afterEach, expect, it, vi } from 'vitest';

import { readBrowserEnvironment } from './context.js';

afterEach(() => vi.unstubAllGlobals());

it('reads current local settings without requesting a gateway baseline', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('navigator', { language: 'en-US' });
  expect(readBrowserEnvironment()).toEqual({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, locale: 'en-US' });
  vi.stubGlobal('navigator', { language: 'zh-CN' });
  expect(readBrowserEnvironment().locale).toBe('zh-CN');
  expect(fetch).not.toHaveBeenCalled();
});
