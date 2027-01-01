// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { queries, request, credentialState, copy, loadState, retryLoad } = vi.hoisted(() => ({ queries: [] as URLSearchParams[], request: vi.fn(), credentialState: { configured: false }, copy: vi.fn(async () => true), loadState: { failed: false, lastError: '' }, retryLoad: vi.fn(async () => {}) }));
vi.mock('@/lib/copy-to-clipboard', () => ({ copyTextToClipboard: copy }));
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: (selector: (state: { language: string }) => unknown) => selector({ language: 'en' }) }));
vi.mock('../tracing-api', () => ({ traceUrl: (path: string) => `http://localhost/api/observability/${path}`, traceRequest: request }));
vi.mock('@/components/ui/popover-select', () => ({
  PopoverSelect: ({ value, options, onChange }: { value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) => <select value={value} onChange={event => onChange(event.target.value)}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>,
}));
function resolveTracePage(key: string) {
  const url = new URL(key);
  queries.push(url.searchParams);
  const start = Number(url.searchParams.get('cursor') ?? '0');
  const count = Number(url.searchParams.get('limit'));
  return {
    traces: Array.from({ length: Math.min(count, 25 - start) }, (_, offset) => ({
      traceId: String(start + offset),
      spanId: 'test',
      name: `Run ${start + offset + 1}`,
      type: 'agent',
      status: 'success',
      startedAt: 1000,
      endedAt: 1100,
      attributes: {},
      stats: { generations: 1, tokens: 10, knownCostUsd: 0, unknownCostCalls: start + offset === 0 ? 1 : 0 },
    })),
    nextCursor: start + count < 25 ? String(start + count) : null,
  };
}
vi.mock('swr', () => ({ default: (key: string | null) => {
  if (!key) return { data: undefined };
  const url = new URL(key);
  let data: unknown;
  if (url.pathname.endsWith('/settings')) {
    data = { config: { enabled: true, capture: 'redacted', local: { retentionDays: 7, maxStoreMiB: 256, maxTraces: 10000, maxSpans: 100000, maxTraceKiB: 1024, maxWriteMiBPerMinute: 2 }, langfuse: { enabled: false, baseUrl: 'https://cloud.langfuse.com' } }, credentials: { publicKeyConfigured: credentialState.configured, secretKeyConfigured: credentialState.configured, publicKeySource: 'none', secretKeySource: 'none', baseUrlSource: 'config' } };
  } else {
    data = { local: { physicalBytes: 0, bytes: 0, traces: 25, spans: 25, lastError: loadState.lastError }, langfuse: { state: 'disabled', pending: 0, dropped: 0 } };
  }
  return { data, isValidating: false, mutate: retryLoad };
} }));
vi.mock('swr/infinite', () => ({
  default: (getKey: (index: number, previous: { traces: unknown[]; nextCursor: string | null } | null) => string | null) => {
    const [size, setSize] = useState(1);
    if (loadState.failed) {
      return { data: undefined, error: new Error('Tracing service unavailable'), isLoading: false, isValidating: false, size, setSize, mutate: retryLoad };
    }
    const pages: Array<{ traces: unknown[]; nextCursor: string | null }> = [];
    let previous: { traces: unknown[]; nextCursor: string | null } | null = null;
    for (let index = 0; index < size; index += 1) {
      const key = getKey(index, previous);
      if (!key) break;
      const page = resolveTracePage(key);
      pages.push(page);
      previous = page;
    }
    return {
      data: pages,
      error: undefined,
      isLoading: false,
      isValidating: false,
      size,
      setSize: (next: number) => { setSize(next); return Promise.resolve(pages); },
      mutate: retryLoad,
    };
  },
}));

import { TracingSettingsPage } from '../tracing-settings-page';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let onIntersect: IntersectionObserverCallback | null = null;
function renderPage() {
  act(() => root.render(<MemoryRouter><TracingSettingsPage /></MemoryRouter>));
}
function triggerScrollLoad() {
  act(() => {
    onIntersect?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
  });
}
function button(label: string) {
  const result = [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label);
  if (!result) throw new Error(`Missing button: ${label}`);
  return result;
}
const results = () => container.querySelector('[aria-label="Execution results"]')!;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  onIntersect = null;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { onIntersect = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  queries.length = 0;
  credentialState.configured = false;
  loadState.failed = false;
  loadState.lastError = '';
  retryLoad.mockClear();
  copy.mockClear();
  request.mockReset();
  request.mockImplementation(async (_path: string, method: string, body: unknown) => method === 'PATCH' ? { config: body } : { ok: true });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  renderPage();
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('tracing records navigation', () => {
  it('keeps a recorder failure distinct from task results and retains diagnostics behind details', () => {
    loadState.lastError = 'Trace worker stopped';
    renderPage();
    act(() => button('Capture settings').click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Trace recording is unavailable');
    const diagnostic = [...container.querySelectorAll('details')].find(item => item.textContent?.includes('Trace worker stopped'))!;
    expect(diagnostic.open).toBe(false);
    act(() => button('Refresh recording status').click());
    expect(retryLoad).toHaveBeenCalledOnce();
  });
  it('explains a failed load without calling it an empty result and retries the same list', () => {
    loadState.failed = true;
    renderPage();
    expect(results().textContent).toContain('Unable to load execution records');
    expect(results().textContent).not.toContain('Tracing service unavailable');
    expect(results().textContent).not.toContain('No traces in this range');
    act(() => button('Retry loading records').click());
    expect(retryLoad).toHaveBeenCalledOnce();
  });
  it('automatically appends subsequent pages on scroll while keeping cutoff stable', () => {
    expect(results().querySelectorAll('button')).toHaveLength(10);
    expect(results().className).toContain('overflow-y-auto');
    expect(results().className).toContain('h-[24rem]');
    const cutoff = queries.at(-1)!.get('to');
    triggerScrollLoad();
    expect(results().querySelectorAll('button')).toHaveLength(20);
    expect(results().textContent).toContain('Run 11');
    expect(queries.at(-1)!.get('to')).toBe(cutoff);
    triggerScrollLoad();
    expect(results().querySelectorAll('button')).toHaveLength(25);
    expect(results().textContent).toContain('Run 25');
  });
  it('resets the cursor when page size or filters change', () => {
    triggerScrollLoad();
    expect(results().querySelectorAll('button')).toHaveLength(20);
    const pageSize = [...container.querySelectorAll<HTMLSelectElement>('select')].find(select => [...select.options].some(option => option.text === '20 records'))!;
    act(() => { pageSize.value = '20'; pageSize.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(results().querySelectorAll('button')).toHaveLength(20);
    expect(queries.at(-1)!.get('cursor')).toBeNull();
    triggerScrollLoad();
    expect(results().querySelectorAll('button')).toHaveLength(25);
    const status = container.querySelector('select')!;
    act(() => { status.value = 'error'; status.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(queries.at(-1)!.get('status')).toBe('error');
    expect(queries.at(-1)!.get('cursor')).toBeNull();
  });
  it('separates execution records from editable capture settings', () => {
    expect(container.querySelector('a[href="/debug"]')?.textContent).toBe('Open Debug Workbench');
    expect(container.textContent).not.toContain('Storage budget (MiB)');
    act(() => button('Capture settings').click());
    expect(container.textContent).toContain('Storage budget (MiB)');
    expect(container.querySelector('[aria-label="Execution results"]')).toBeNull();
    expect([...container.querySelectorAll('button')].some(item => item.textContent === 'Save')).toBe(false);
    expect(container.textContent).toContain('Changes save automatically');
    act(() => button('Execution records').click());
    expect(results()).not.toBeNull();
    expect(container.textContent).not.toContain('Storage budget (MiB)');
  });
});


describe('tracing autosave', () => {
  it('persists config edits automatically without a save button', async () => {
    vi.useFakeTimers();
    act(() => button('Capture settings').click());
    act(() => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(request).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(750); });
    expect(request).toHaveBeenCalledWith('tracing/settings', 'PATCH', expect.objectContaining({ enabled: false }));
    expect(container.textContent).toContain('Saved automatically');
  });
  it('automatically saves entered credentials and clears them after success', async () => {
    vi.useFakeTimers();
    act(() => button('Capture settings').click());
    const secret = container.querySelector<HTMLInputElement>('#langfuse-secretKey')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(secret, 'sk-lf-test-key'); secret.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(request).toHaveBeenCalledWith('tracing/langfuse/credentials', 'PUT', { secretKey: 'sk-lf-test-key' });
    expect(container.querySelector<HTMLInputElement>('#langfuse-secretKey')!.value).toBe('');
  });
  it('preserves newer edits while an earlier automatic save is still in flight', async () => {
    vi.useFakeTimers();
    let finishFirst!: (value: unknown) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }));
    act(() => button('Capture settings').click());
    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => checkbox.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(750); });
    const first = request.mock.calls[0][2];
    act(() => checkbox.click());
    await act(async () => { finishFirst({ config: first }); await Promise.resolve(); });
    expect(checkbox.checked).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(750); });
    expect(request).toHaveBeenLastCalledWith('tracing/settings', 'PATCH', expect.objectContaining({ enabled: true }));
  });
  it('keeps failed edits visible and exposes an automatic-save retry', async () => {
    vi.useFakeTimers(); request.mockRejectedValue(new Error('Connection unavailable'));
    act(() => button('Capture settings').click());
    act(() => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(750); });
    expect(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
    expect(container.textContent).toContain('Connection unavailable');
    expect(button('Retry autosave')).toBeDefined();
  });
});


describe('Langfuse key viewing and copying', () => {
  it.each(['publicKey', 'secretKey'] as const)('reveals, hides and copies configured %s without saving it', async field => {
    credentialState.configured = true;
    const label = field === 'publicKey' ? 'Public Key' : 'Secret Key';
    request.mockResolvedValue({ key: 'configured-test-key' });
    act(() => button('Capture settings').click());
    const input = () => container.querySelector<HTMLInputElement>(`#langfuse-${field}`)!;
    expect(input().type).toBe('password');
    expect(request).not.toHaveBeenCalled();
    await act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="Copy ${label}"]`)!.click());
    expect(copy).toHaveBeenCalledWith('configured-test-key');
    expect(input().type).toBe('password');
    expect(input().value).not.toBe('configured-test-key');
    await act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="Show ${label}"]`)!.click());
    expect(input().type).toBe('text');
    expect(input().value).toBe('configured-test-key');
    act(() => container.querySelector<HTMLButtonElement>(`button[aria-label="Hide ${label}"]`)!.click());
    expect(input().type).toBe('password');
    expect(request.mock.calls).toEqual([[`tracing/langfuse/credentials/${field}/reveal`, 'POST']]);
  });
  it('shows reveal failures without copying a masked placeholder', async () => {
    credentialState.configured = true;
    request.mockRejectedValue(new Error('Reveal unavailable'));
    act(() => button('Capture settings').click());
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Copy Secret Key"]')!.click());
    expect(copy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Reveal unavailable');
  });
});

it('shows pending cost as the primary state while preserving a confirmed zero', () => {
  const rows = results().querySelectorAll('button');
  expect(rows[0].textContent).toContain('Cost pending');
  expect(rows[0].textContent).not.toContain('$0.0000');
  expect(rows[1].textContent).toContain('$0.0000');
  expect(rows[1].textContent).not.toContain('Cost pending');
});
