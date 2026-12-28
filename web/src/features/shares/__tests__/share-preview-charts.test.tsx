// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SharePreviewPage } from '@/pages/share-preview-page';

vi.mock('../../preview-runtime/file-preview', () => ({
  FilePreview: ({ descriptor }: { descriptor: { fileName: string } }) => (
    <div data-testid="file-preview">{descriptor.fileName}</div>
  ),
}));

describe('local private share preview page', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function flushAsync() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it('renders private file preview when metadata kind is file', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/meta')) {
        return new Response(
          JSON.stringify({
            kind: 'file',
            fileName: 'report.txt',
            fileSize: 12,
            mimeType: 'text/plain',
            description: null,
            expiresAt: '2027-01-01T00:00:00Z',
            remainingViews: null,
            valid: true,
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('hello report', { headers: { 'content-type': 'text/plain' } });
    }));

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/s/local-file/preview']}>
          <Routes>
            <Route path="/s/:token/preview" element={<SharePreviewPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flushAsync();

    expect(container.querySelector('[data-testid="file-preview"]')?.textContent).toBe('report.txt');
  });

  it.each(['note', 'session'] as const)('rejects retired local %s snapshot metadata kinds', async (retiredKind) => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(
        JSON.stringify({
          kind: retiredKind,
          fileName: 'Legacy',
          fileSize: 1,
          valid: true,
          expiresAt: '2027-01-01T00:00:00Z',
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
    ));

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/s/legacy/preview']}>
          <Routes>
            <Route path="/s/:token/preview" element={<SharePreviewPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flushAsync();

    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });

  it.each([404, 410, 503, 200])('recovers from unavailable share responses without exposing parser details (HTTP %s)', async (status) => {
    const fetchMock = vi.fn(async () => new Response('<!doctype html>private diagnostic', { status }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/s/public/preview']}>
          <Routes>
            <Route path="/s/:token/preview" element={<SharePreviewPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flushAsync();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).not.toMatch(/Unexpected token|private diagnostic|SyntaxError/);
    const retry = container.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    expect(retry).not.toBeNull();
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ kind: 'directory', fileName: 'Recovered', valid: true, fileSize: 0, expiresAt: '2027-01-01' })),
    );
    await act(async () => retry.click());
    await flushAsync();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain('Recovered');
  });
});
