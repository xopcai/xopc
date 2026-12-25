// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLocaleStore } from '@/stores/locale-store';

import type { ManagedBrowserStatus, useManagedBrowserControl } from '../managed-browser-control';
import { ManagedBrowserSurface } from '../managed-browser-view';

vi.mock('../use-managed-browser-media', () => ({
  useManagedBrowserMedia: () => ({
    videoRef: { current: null },
    playing: false,
    privacy: false,
    remoteFocus: {
      editable: true,
      inputType: 'text',
      rect: { x: 0.2, y: 0.3, width: 0.4, height: 0.06 },
    },
    telemetry: { transport: 'snapshot', quality: 'normal' },
    sendInput: () => false,
  }),
}));

function makeControl(status: ManagedBrowserStatus): ReturnType<typeof useManagedBrowserControl> {
  return {
    status,
    resolved: true,
    clientId: '00000000-0000-4000-8000-000000000001',
    statusRef: { current: status },
    refresh: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
    changeControl: vi.fn(async () => {}),
    setViewportPreset: vi.fn(async () => {}),
    stopTask: vi.fn(async () => {}),
    busy: false,
    error: '',
  };
}

describe('Muse ManagedBrowserSurface UI & direct takeover input', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    useLocaleStore.setState({ language: 'en' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders Muse top Action Header + multi-tab strip and removes bottom footer clutter', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const status: ManagedBrowserStatus = {
      available: true,
      mode: 'managed',
      interactive: true,
      status: 'needs_user',
      browserSessionId: 'sess-1',
      url: 'https://www.marriott.com/default.mi',
      title: 'Marriott',
      viewport: { width: 1280, height: 720, version: 1, preset: 'desktop' },
      ownControl: false,
      controlEpoch: 1,
      privacyPaused: false,
      tabs: [
        { id: 'tab-1', url: 'https://www.marriott.com/default.mi', title: 'Marriott', active: true },
        { id: 'tab-2', url: 'https://kyfw.12306.cn/otn/resources/login.html', title: '12306', active: false },
      ],
    };
    const control = makeControl(status);

    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={control} />));

    const header = container.querySelector('[data-muse-browser-header]');
    expect(header).not.toBeNull();
    expect(header?.textContent).toContain('Action needed');
    expect(header?.textContent).toContain('marriott.com');
    expect(header?.textContent).toContain('Stop');
    expect(header?.textContent).toContain('Take over');

    const tabStrip = container.querySelector('[data-muse-browser-tabs]');
    expect(tabStrip).not.toBeNull();
    expect(tabStrip?.textContent).toContain('marriott.com');
    expect(tabStrip?.textContent).toContain('kyfw.12306.cn');

    // Click primary CTA -> triggers takeover
    const takeControlBtn = Array.from(header!.querySelectorAll('button')).find((b) => /Take over/.test(b.textContent ?? ''));
    expect(takeControlBtn).toBeDefined();
    await act(async () => takeControlBtn!.click());
    expect(control.changeControl).toHaveBeenCalledWith('takeover');
  });

  it('supports direct IME typing, modifier shortcuts, serialized HTTP input, editable URL bar, and tab switching during takeover', async () => {
    const sentBodies: Array<{ seq: number; event: Record<string, unknown> }> = [];
    let releaseFirstInput!: () => void;
    let inputCallCount = 0;

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/frame?')) {
        return new Promise<Response>(() => {});
      }
      if (url.includes('/input')) {
        const body = JSON.parse(String(init?.body)) as { seq: number; event: Record<string, unknown> };
        sentBodies.push({ seq: body.seq, event: body.event });
        inputCallCount += 1;
        if (inputCallCount === 1) {
          await new Promise<void>((resolve) => { releaseFirstInput = resolve; });
        }
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 204 });
    }));

    const status: ManagedBrowserStatus = {
      available: true,
      mode: 'managed',
      interactive: true,
      status: 'human',
      browserSessionId: 'sess-1',
      url: 'https://www.marriott.com/default.mi',
      title: 'Marriott',
      viewport: { width: 1280, height: 720, version: 1, preset: 'desktop' },
      ownControl: true,
      controlEpoch: 2,
      privacyPaused: false,
      tabs: [
        { id: 'tab-1', url: 'https://www.marriott.com/default.mi', title: 'Marriott', active: true },
        { id: 'tab-2', url: 'https://kyfw.12306.cn', title: '12306', active: false },
      ],
    };
    const control = makeControl(status);

    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={control} />));

    const header = container.querySelector('[data-muse-browser-header]');
    expect(header?.textContent).toContain("You're in control");
    expect(header?.textContent).toContain('Hand back');

    const imeInput = container.querySelector<HTMLInputElement>('input[aria-label="Remote browser keyboard input"]');
    expect(imeInput).not.toBeNull();
    expect(document.activeElement).toBe(imeInput);

    // Fire two rapid shortcuts/inputs: second MUST wait for first HTTP call so seq never arrives out-of-order.
    await act(async () => {
      imeInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true }));
      imeInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]).toEqual({ seq: 1, event: { kind: 'key', key: 'a', modifiers: ['Meta'] } });

    await act(async () => {
      releaseFirstInput();
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(sentBodies).toHaveLength(2));
    expect(sentBodies[1]).toEqual({ seq: 2, event: { kind: 'key', key: 'Tab', modifiers: ['Shift'] } });

    // Direct Chinese IME composition commits cleanly as text input
    await act(async () => {
      imeInput!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      imeInput!.value = '北京南';
      imeInput!.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '北京南' }));
    });
    await vi.waitFor(() => expect(sentBodies).toHaveLength(3));
    expect(sentBodies[2]).toEqual({ seq: 3, event: { kind: 'text', text: '北京南' } });

    // Editable address bar navigates directly on submit
    const addressInput = container.querySelector<HTMLInputElement>('input[aria-label="Enter URL"]');
    expect(addressInput).not.toBeNull();
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      valueSetter.call(addressInput, 'kyfw.12306.cn');
      addressInput!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      addressInput!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(sentBodies).toHaveLength(4));
    expect(sentBodies[3]).toEqual({ seq: 4, event: { kind: 'navigate', action: 'goto', url: 'https://kyfw.12306.cn' } });

    // Clicking inactive tab in Muse tab strip dispatches tab activate
    const secondTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-muse-browser-tabs] [role="tab"]'))[1];
    expect(secondTab).toBeDefined();
    await act(async () => secondTab?.click());
    await vi.waitFor(() => expect(sentBodies).toHaveLength(5));
    expect(sentBodies[4]).toEqual({ seq: 5, event: { kind: 'tab', action: 'activate', tabId: 'tab-2' } });
  });

  it('coalesces rapid HTTP text typing while a request is in flight and keeps IME input focused on stage mousedown', async () => {
    const sentBodies: Array<{ seq: number; event: Record<string, unknown> }> = [];
    let releaseFirst!: () => void;

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/frame?')) return new Promise<Response>(() => {});
      if (url.includes('/input')) {
        const body = JSON.parse(String(init?.body)) as { seq: number; event: Record<string, unknown> };
        sentBodies.push({ seq: body.seq, event: body.event });
        if (sentBodies.length === 1) {
          await new Promise<void>((resolve) => { releaseFirst = resolve; });
        }
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 204 });
    }));

    const status: ManagedBrowserStatus = {
      available: true,
      mode: 'managed',
      interactive: true,
      driver: 'extension',
      status: 'human',
      browserSessionId: 'sess-2',
      url: 'https://kyfw.12306.cn/otn/leftTicket/init',
      title: '12306',
      viewport: { width: 1280, height: 720, version: 1, preset: 'desktop' },
      ownControl: true,
      controlEpoch: 1,
      privacyPaused: false,
    };
    const control = makeControl(status);

    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-2" control={control} />));

    const imeInput = container.querySelector<HTMLInputElement>('input[aria-label="Remote browser keyboard input"]')!;
    const stage = container.querySelector<HTMLDivElement>('[data-managed-browser-stage]')!;
    expect(imeInput.type).toBe('text');

    // Clicking the gray stage padding re-focuses the hidden IME input.
    imeInput.blur();
    await act(async () => {
      stage.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(imeInput);

    // Rapid typing queues the first request and coalesces subsequent characters into a single HTTP POST.
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      valueSetter.call(imeInput, '1');
      imeInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]).toEqual({ seq: 1, event: { kind: 'text', text: '1' } });

    await act(async () => {
      valueSetter.call(imeInput, '3');
      imeInput.dispatchEvent(new Event('input', { bubbles: true }));
      valueSetter.call(imeInput, '8');
      imeInput.dispatchEvent(new Event('input', { bubbles: true }));
      valueSetter.call(imeInput, '0');
      imeInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(sentBodies).toHaveLength(1);

    await act(async () => {
      releaseFirst();
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(sentBodies).toHaveLength(2));
    expect(sentBodies[1]).toEqual({ seq: 2, event: { kind: 'text', text: '380' } });
  });
});
