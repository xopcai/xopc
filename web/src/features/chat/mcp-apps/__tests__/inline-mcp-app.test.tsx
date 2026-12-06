// @vitest-environment jsdom
import {
  MCP_APPS_PROTOCOL_V1,
  type McpAppPresentation,
} from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  fetchJson: vi.fn(),
}));

vi.mock('@/lib/fetch', () => ({
  apiFetch: mock.apiFetch,
  fetchJson: mock.fetchJson,
}));
vi.mock('@/lib/url', () => ({
  apiUrl: (path: string) => path,
}));

import { UiSurfaceSidepaneHost } from '@/features/chat/ui-surface/ui-surface-sidepane-host';
import { useUiSurfaceStore } from '@/features/chat/ui-surface/ui-surface-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { useThemeStore } from '@/stores/theme-store';

import {
  __resetMcpAppRegistryForTests,
  ensureMcpAppSidepaneRendererRegistered,
  InlineMcpApp,
} from '../inline-mcp-app';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function buildPresentation(surfaceId = 'surf_mcp_linear_1'): McpAppPresentation {
  return {
    kind: 'mcp_app',
    surfaceId,
    protocolVersion: MCP_APPS_PROTOCOL_V1,
    serverName: 'linear',
    toolName: 'list_issues',
    resourceUri: 'ui://linear/issue-board',
    title: 'Linear Issue Board',
    preferredDisplayMode: 'inline',
    preferredHeight: 460,
    status: 'active',
    fallbackMarkdown: 'Fallback summary: ENG-101 Fix auth refresh, ENG-102 Upgrade sandbox',
  };
}

function makeHtmlResponse(html: string, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Bad Gateway',
    text: async () => html,
    json: async () => ({ ok: false, error: 'Resource proxy failed' }),
  } as unknown as Response;
}

async function flushUi() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetMcpAppRegistryForTests();
  useRightWorkspaceStore.getState().reset();
  useUiSurfaceStore.getState().reset();
  useThemeStore.setState({ preference: 'light', resolved: 'light' });
  ensureMcpAppSidepaneRendererRegistered();

  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  container.remove();
});

describe('InlineMcpApp', () => {
  it('fetches authenticated HTML into a srcDoc sandboxed iframe strictly without allow-same-origin', async () => {
    const html = '<!doctype html><html><body><h1>Linear Board</h1></body></html>';
    mock.apiFetch.mockResolvedValue(makeHtmlResponse(html));
    mock.fetchJson.mockResolvedValue({
      ok: true,
      surface: {
        surfaceId: 'surf_mcp_linear_1',
        status: 'active',
        uiMeta: {
          toolInput: { team: 'ENG' },
          structuredContent: { issues: [{ id: 'ENG-101' }] },
        },
      },
    });

    const presentation = buildPresentation();
    await act(async () => {
      root.render(
        <InlineMcpApp
          presentation={presentation}
          conversationId="conv_1"
          language="en"
          mode="inline"
        />,
      );
    });
    await flushUi();

    expect(mock.apiFetch).toHaveBeenCalledWith(
      '/api/mcp-apps/surf_mcp_linear_1/resource',
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'text/html' },
      }),
    );
    expect(mock.fetchJson).toHaveBeenCalledWith(
      '/api/ui-surfaces/surf_mcp_linear_1',
      expect.any(Object),
    );

    const iframe = container.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('srcdoc')).toBe(html);
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe?.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe?.getAttribute('referrerpolicy')).toBe('no-referrer');

    const badge = container.querySelector('[data-sandboxed-frame-badge="true"]');
    expect(badge?.textContent).toBe('MCP · linear');
  });

  it('toggles into sidepane placeholder bar, renders via UiSurfaceSidepaneHost, and returns inline', async () => {
    const html = '<!doctype html><html><body><p>Interactive Widget</p></body></html>';
    mock.apiFetch.mockImplementation(() => Promise.resolve(makeHtmlResponse(html)));
    mock.fetchJson.mockResolvedValue({
      ok: true,
      surface: {
        surfaceId: 'surf_mcp_sidepane',
        status: 'active',
        uiMeta: {},
      },
    });

    const presentation = buildPresentation('surf_mcp_sidepane');

    function Harness() {
      const workspaceTab = useRightWorkspaceStore((s) =>
        (s.panes[s.scope]?.tabs ?? []).find(
          (t) => t.kind === 'ui-surface' && t.surfaceId === presentation.surfaceId,
        ),
      );
      return (
        <div>
          <InlineMcpApp
            presentation={presentation}
            conversationId="conv_sidepane"
            language="en"
            mode="inline"
          />
          {workspaceTab && workspaceTab.kind === 'ui-surface' ? (
            <UiSurfaceSidepaneHost
              tab={workspaceTab}
              scope={useRightWorkspaceStore.getState().scope}
              zh={false}
              onClose={() =>
                useRightWorkspaceStore.getState().closeUiSurface(presentation.surfaceId)
              }
            />
          ) : null}
        </div>
      );
    }

    await act(async () => {
      root.render(<Harness />);
    });
    await flushUi();

    const expandButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open in side workspace"]',
    );
    expect(expandButton).not.toBeNull();

    await act(async () => {
      expandButton?.click();
    });
    await flushUi();

    // Inline area switches to the compact placeholder bar
    const placeholder = container.querySelector(
      '[data-mcp-app-sidepane-placeholder="surf_mcp_sidepane"]',
    );
    expect(placeholder).not.toBeNull();
    expect(placeholder?.textContent).toContain('Opened in side workspace');
    expect(placeholder?.textContent).toContain('Focus');
    expect(placeholder?.textContent).toContain('Return inline');

    // Sidepane renders the registered mcp_app iframe
    const sidepaneHost = container.querySelector('[data-ui-surface-sidepane="surf_mcp_sidepane"]');
    expect(sidepaneHost).not.toBeNull();
    const sidepaneIframe = sidepaneHost?.querySelector('iframe');
    expect(sidepaneIframe).not.toBeNull();
    expect(sidepaneIframe?.getAttribute('sandbox')).toBe('allow-scripts');

    // Clicking "Return inline" restores inline rendering
    const returnButton = Array.from(placeholder?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.includes('Return inline'),
    );
    expect(returnButton).toBeDefined();

    await act(async () => {
      returnButton?.click();
    });
    await flushUi();

    expect(
      container.querySelector('[data-mcp-app-sidepane-placeholder="surf_mcp_sidepane"]'),
    ).toBeNull();
    expect(container.querySelector('[data-mcp-app-mode="inline"] iframe')).not.toBeNull();
  });

  it('displays error banner, fallbackMarkdown, and working Retry button on resource fetch failure', async () => {
    const html = '<!doctype html><html><body>Recovered</body></html>';
    mock.apiFetch
      .mockResolvedValueOnce(makeHtmlResponse('', 502))
      .mockResolvedValueOnce(makeHtmlResponse(html, 200));
    mock.fetchJson.mockRejectedValue(new Error('not found'));

    const presentation = buildPresentation('surf_mcp_err');
    await act(async () => {
      root.render(
        <InlineMcpApp
          presentation={presentation}
          conversationId="conv_err"
          language="en"
          mode="inline"
        />,
      );
    });
    await flushUi();

    const errorBanner = container.querySelector('[data-sandboxed-frame-error="true"]');
    expect(errorBanner).not.toBeNull();
    expect(errorBanner?.textContent).toContain('Resource proxy failed');

    const fallback = container.querySelector('[data-sandboxed-frame-fallback="true"]');
    expect(fallback?.textContent).toContain(presentation.fallbackMarkdown);
    expect(container.querySelector('iframe')).toBeNull();

    const retryButton = Array.from(errorBanner?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.includes('Retry'),
    );
    expect(retryButton).toBeDefined();

    await act(async () => {
      retryButton?.click();
    });
    await flushUi();

    expect(container.querySelector('[data-sandboxed-frame-error="true"]')).toBeNull();
    expect(container.querySelector('iframe')?.getAttribute('srcdoc')).toBe(html);
  });

  it('shows timeout banner and fallbackMarkdown if iframe does not complete bridge boot within 8s', async () => {
    vi.useFakeTimers();
    const html = '<!doctype html><html><body>Slow App</body></html>';
    mock.apiFetch.mockResolvedValue(makeHtmlResponse(html));
    mock.fetchJson.mockResolvedValue({
      ok: true,
      surface: { surfaceId: 'surf_mcp_timeout', status: 'active', uiMeta: {} },
    });

    const presentation = buildPresentation('surf_mcp_timeout');
    await act(async () => {
      root.render(
        <InlineMcpApp
          presentation={presentation}
          conversationId="conv_timeout"
          language="en"
          mode="inline"
        />,
      );
    });
    await flushUi();

    expect(container.querySelector('[data-sandboxed-frame-error="true"]')).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(8_000);
    });

    const errorBanner = container.querySelector('[data-sandboxed-frame-error="true"]');
    expect(errorBanner).not.toBeNull();
    expect(errorBanner?.textContent).toContain('timed out');
    expect(container.querySelector('[data-sandboxed-frame-fallback="true"]')?.textContent).toContain(
      presentation.fallbackMarkdown,
    );
  });

  it('does not re-fetch or reload iframe when UI language toggles', async () => {
    const html = '<!doctype html><html><body><h1>Locale Stable</h1></body></html>';
    mock.apiFetch.mockResolvedValue(makeHtmlResponse(html));
    mock.fetchJson.mockResolvedValue({
      ok: true,
      surface: { surfaceId: 'surf_mcp_lang', status: 'active', uiMeta: {} },
    });

    const presentation = buildPresentation('surf_mcp_lang');
    await act(async () => {
      root.render(
        <InlineMcpApp
          presentation={presentation}
          conversationId="conv_lang"
          language="en"
          mode="inline"
        />,
      );
    });
    await flushUi();

    expect(mock.apiFetch).toHaveBeenCalledTimes(1);
    const iframeBefore = container.querySelector('iframe');
    expect(iframeBefore).not.toBeNull();

    await act(async () => {
      root.render(
        <InlineMcpApp
          presentation={presentation}
          conversationId="conv_lang"
          language="zh"
          mode="inline"
        />,
      );
    });
    await flushUi();

    expect(mock.apiFetch).toHaveBeenCalledTimes(1);
    expect(container.querySelector('iframe')).toBe(iframeBefore);
  });
});
