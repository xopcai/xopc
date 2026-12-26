import { describe, expect, it } from 'vitest';

import {
  BROWSER_CONTROL_ENDPOINT_DESCRIPTOR,
  BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
  DESKTOP_CHROME_CONTROL_DESCRIPTOR,
  DESKTOP_CHROME_CONTROL_TOOL_NAME,
} from '@xopcai/browser-control-contract';

import {
  findChromeBrowserEndpointWithTool,
  matchesLocalChromeDomainPreference,
} from '../session-launcher.js';

describe('Hybrid Cloud-to-Local Chrome Routing (Phase 3)', () => {
  it('resolves direct browser extension endpoints and Electron-bridged desktop.chrome.control endpoints', () => {
    const desktopOnlyRuntime = {
      registry: {
        list: () => [
          {
            endpointId: 'mac-desktop:1',
            kind: 'desktop',
            tools: [{ descriptor: DESKTOP_CHROME_CONTROL_DESCRIPTOR, revision: 'r1' }],
          },
        ],
      },
    } as any;

    expect(findChromeBrowserEndpointWithTool(desktopOnlyRuntime)).toEqual({
      endpointId: 'mac-desktop:1',
      toolName: DESKTOP_CHROME_CONTROL_TOOL_NAME,
    });

    const directRuntime = {
      registry: {
        list: () => [
          {
            endpointId: 'chrome-ext:1',
            kind: 'browser',
            tools: [{ descriptor: BROWSER_CONTROL_ENDPOINT_DESCRIPTOR, revision: 'r2' }],
          },
        ],
      },
    } as any;

    expect(findChromeBrowserEndpointWithTool(directRuntime)).toEqual({
      endpointId: 'chrome-ext:1',
      toolName: BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
    });
  });

  it('matches exact and wildcard localChromeDomains rules accurately', () => {
    const rules = ['mp.weixin.qq.com', '*.corp.internal'];
    expect(matchesLocalChromeDomainPreference('https://mp.weixin.qq.com/cgi-bin/home', rules)).toBe(true);
    expect(matchesLocalChromeDomainPreference('https://jira.corp.internal/browse/X-1', rules)).toBe(true);
    expect(matchesLocalChromeDomainPreference('https://corp.internal/', rules)).toBe(true);
    expect(matchesLocalChromeDomainPreference('https://evilcorp.internal/', rules)).toBe(false);
    expect(matchesLocalChromeDomainPreference('https://example.com/', rules)).toBe(false);
  });
});
