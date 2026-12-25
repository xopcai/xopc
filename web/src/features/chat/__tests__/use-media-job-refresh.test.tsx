// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useMediaJobRefresh } from '../use-media-job-refresh';

describe('useMediaJobRefresh', () => {
  let root: ReturnType<typeof createRoot>;
  const mutate = vi.fn(async () => undefined);
  function Host({ id, busy }: { id: string; busy: boolean }) {
    useMediaJobRefresh(id, busy, mutate);
    return null;
  }
  function render(id: string, busy = false) {
    act(() => root.render(<Host id={id} busy={busy} />));
  }
  function update(id: string, type = 'session-updated') {
    window.dispatchEvent(new CustomEvent(type, { detail: { conversationId: id } }));
  }
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    root = createRoot(document.createElement('div'));
    mutate.mockClear();
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('refreshes immediately and once at the end of an update burst', () => {
    render('a');
    update('b');
    expect(mutate).not.toHaveBeenCalled();
    update('a');
    for (let i = 0; i < 8; i++) {
      vi.advanceTimersByTime(50);
      update('a', 'session-transcript-updated');
    }
    expect(mutate).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(100);
    expect(mutate).toHaveBeenCalledTimes(2);
    update('a');
    render('b');
    vi.advanceTimersByTime(500);
    expect(mutate).toHaveBeenCalledTimes(2);
    update('b');
    expect(mutate).toHaveBeenCalledTimes(3);
  });

  it('refreshes only when the same session becomes idle', () => {
    render('a', true);
    render('b');
    expect(mutate).not.toHaveBeenCalled();
    render('b', true);
    render('b');
    expect(mutate).toHaveBeenCalledTimes(1);
  });
});
