import { describe, expect, it } from 'vitest';

import {
  formatDisplayBrowserSite,
  resolveDeterministicBrowserCardState,
  resolveBrowserSite,
} from '../browser-activity-presentation';

describe('browser activity presentation P0 polish', () => {
  it('strips noisy technical subdomain prefixes while keeping meaningful hosts intact', () => {
    expect(formatDisplayBrowserSite('https://kyfw.12306.cn/otn/leftTicket/init')).toBe('12306.cn');
    expect(formatDisplayBrowserSite('https://passport.jd.com/new/login.aspx')).toBe('jd.com');
    expect(formatDisplayBrowserSite('https://m.ctrip.com/webapp/hotel')).toBe('ctrip.com');
    expect(formatDisplayBrowserSite('https://www.github.com/xopcai/xopc')).toBe('github.com');
    expect(formatDisplayBrowserSite('https://docs.github.com/en')).toBe('docs.github.com');
    expect(formatDisplayBrowserSite('http://localhost:3000/dashboard')).toBe('localhost');
    expect(resolveBrowserSite({ available: true, url: 'https://login.accounts.example.com/auth' })).toBe('example.com');
  });

  it('caps card status into 5 deterministic states', () => {
    expect(resolveDeterministicBrowserCardState(undefined, false).phase).toBe('starting');
    expect(resolveDeterministicBrowserCardState({ available: true, status: 'running', url: 'about:blank' }, false).phase).toBe('starting');
    expect(resolveDeterministicBrowserCardState({ available: true, status: 'running', url: 'https://github.com', actionLabel: 'Clicking element' }, false).phase).toBe('working');
    expect(resolveDeterministicBrowserCardState({ available: true, status: 'needs_user', url: 'https://github.com' }, false).phase).toBe('needs_user');
    expect(resolveDeterministicBrowserCardState({ available: true, status: 'ended', url: 'https://github.com' }, false).phase).toBe('completed');
    expect(resolveDeterministicBrowserCardState({ available: true, status: 'running', stopped: true, url: 'https://github.com' }, false).phase).toBe('stopped');
  });
});
