// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BROWSER_RAGE_CLICK_WINDOW_MS,
  BROWSER_RAGE_HINT_DISMISS_MS,
  useRageClickHint,
} from '../use-rage-click';

describe('P2 viewer polish: read-only canvas rage-click hint', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shows takeover hint on two canvas clicks within 5 seconds and auto-dismisses', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);

    let latestState: ReturnType<typeof useRageClickHint> | undefined;
    function Harness({ enabled }: { enabled: boolean }) {
      latestState = useRageClickHint(enabled);
      return (
        <div data-visible={String(latestState.hintVisible)} data-pulse={String(latestState.pulseCount)}>
          <button type="button" onClick={latestState.recordCanvasClick}>canvas</button>
        </div>
      );
    }

    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () => root.render(<Harness enabled />));
      expect(latestState?.hintVisible).toBe(false);

      // First click alone does not trigger hint.
      await act(async () => { latestState?.recordCanvasClick(); });
      expect(latestState?.hintVisible).toBe(false);

      // Second click within 5s window triggers hint + pulse.
      now += 1_500;
      await act(async () => { latestState?.recordCanvasClick(); });
      expect(latestState?.hintVisible).toBe(true);
      expect(latestState?.pulseCount).toBe(1);

      // Auto-dismisses after hint timeout.
      await act(async () => { vi.advanceTimersByTime(BROWSER_RAGE_HINT_DISMISS_MS + 10); });
      expect(latestState?.hintVisible).toBe(false);

      // Click outside 5s rolling window does not immediately trigger.
      now += BROWSER_RAGE_CLICK_WINDOW_MS + 500;
      await act(async () => { latestState?.recordCanvasClick(); });
      expect(latestState?.hintVisible).toBe(false);
    } finally {
      await act(async () => root.unmount());
    }
  });
});
