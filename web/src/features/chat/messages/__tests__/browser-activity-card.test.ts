import { describe, expect, it } from 'vitest';

import { browserActivityForTurn, browserTargetForTurn } from '../browser-activity-card';

describe('browser activity targets', () => {
  const live = { available: true, runId: 'run-1', browserSessionId: 'browser-1' };

  it('can open the browser before the delegated tool returns, using only the current run', () => {
    expect(browserTargetForTurn(live, undefined, true, 'run-1')).toBe(live);
    expect(browserTargetForTurn(live, undefined, true, 'run-2')).toBeUndefined();
    expect(browserTargetForTurn(live, undefined, false, 'run-1')).toBeUndefined();
  });

  it('keeps the handoff in history and requires both the wait and the browser to match', () => {
    const activity = browserActivityForTurn([{
      type: 'tool_use', id: 'tool-1', name: 'delegate_subagent', status: 'done',
      details: {
        kind: 'browser_assistance_required', waitId: 'wait-1', browserSessionId: 'browser-1',
        browserActivity: { sessionId: 'browser-1', driver: 'cdp', site: 'example.org' },
      },
    }]);
    const waiting = { ...live, assistanceId: 'wait-1', status: 'needs_user' as const };
    expect(activity).toMatchObject({ running: false, driver: 'cdp', site: 'example.org', waitId: 'wait-1' });
    expect(browserTargetForTurn(waiting, activity, false)).toBe(waiting);
    expect(browserTargetForTurn({ ...waiting, assistanceId: 'wait-2' }, activity, false)).toBeUndefined();
    expect(browserTargetForTurn({ ...waiting, browserSessionId: 'browser-2' }, activity, false)).toBeUndefined();
  });

  it('keeps manual takeover targets attached to their owning turn while streaming is paused', () => {
    const manual = { ...live, status: 'human' as const, mode: 'managed' as const };
    expect(browserTargetForTurn(manual, undefined, false, 'run-1')).toBe(manual);
    expect(browserTargetForTurn(manual, undefined, false, 'run-2')).toBeUndefined();
  });

  it('recognizes MCP browser tools (xopc_browser_read / xopc_browser_act) and preserves takeover waits in history', () => {
    const activity = browserActivityForTurn([
      {
        type: 'tool_use',
        id: 'tool-nav',
        name: 'mcp__xopc__xopc_browser_read',
        status: 'done',
        details: {
          browserActivity: { sessionId: 'browser-1', driver: 'desktop', site: 'github.com', verified: true },
        },
      },
      {
        type: 'tool_use',
        id: 'tool-takeover',
        name: 'mcp__xopc__xopc_browser_act',
        status: 'done',
        details: {
          kind: 'browser_assistance_required',
          waitId: 'wait-mcp-1',
          browserSessionId: 'browser-1',
          browserActivity: { sessionId: 'browser-1', driver: 'desktop', site: 'github.com' },
        },
      },
    ]);
    const waiting = { ...live, assistanceId: 'wait-mcp-1', status: 'needs_user' as const, mode: 'managed' as const };
    expect(activity).toMatchObject({
      running: false,
      sessionId: 'browser-1',
      driver: 'desktop',
      site: 'github.com',
      waitId: 'wait-mcp-1',
    });
    expect(browserTargetForTurn(waiting, activity, false, 'run-1')).toBe(waiting);

    const fromRawJson = browserActivityForTurn([{
      type: 'tool_use',
      id: 'tool-raw',
      name: 'xopc_browser_act',
      status: 'done',
      result: JSON.stringify({
        ok: true,
        kind: 'browser_assistance_required',
        waitId: 'wait-json-1',
        browserSessionId: 'browser-1',
        browserActivity: { sessionId: 'browser-1', driver: 'playwright', site: 'example.com' },
      }),
    }]);
    expect(fromRawJson).toMatchObject({
      sessionId: 'browser-1',
      driver: 'playwright',
      site: 'example.com',
      waitId: 'wait-json-1',
    });
  });
});
