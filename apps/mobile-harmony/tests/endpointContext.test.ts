import { expect, it, vi } from 'vitest';

import { XopcEndpointEnvironment } from '../entry/src/main/ets/service/endpointContext';

const settings = vi.hoisted(() => ({ timezone: 'Asia/Shanghai', locale: 'zh-CN' }));
vi.mock('@kit.LocalizationKit', () => ({ i18n: {
  getTimeZone: () => ({ getID: () => settings.timezone }), System: { getSystemLocale: () => settings.locale },
} }));

it('includes changed settings until acknowledged on the current foreground connection', () => {
  const context = new XopcEndpointEnvironment();
  expect(context.ping(false)).toEqual({ availability: 'background' });
  expect(context.ping(true).environment).toEqual({ sequence: 1, ...settings });
  expect(context.ping(true).environment?.sequence).toBe(1);
  context.acknowledge(1);
  expect(context.ping(true).environment).toBeUndefined();
  settings.locale = 'en-US';
  expect(context.ping(true).environment).toEqual({ sequence: 2, ...settings });
  context.acknowledge(1);
  expect(context.ping(true).environment?.sequence).toBe(2);
  context.acknowledge(2);
  expect(context.ping(true).environment).toBeUndefined();
  expect(new XopcEndpointEnvironment().ping(true).environment?.sequence).toBe(1);
});
