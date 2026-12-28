// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NextTurnSuggestionChip } from '@/features/chat/messages/next-turn-suggestion-chip';

describe('NextTurnSuggestionChip', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('renders the prompt outside the composer and accepts on click', () => {
    const onAccept = vi.fn();
    act(() => {
      root.render(
        <NextTurnSuggestionChip
          prompt="把刚才的结果拆成三个步骤"
          language="zh"
          onAccept={onAccept}
        />,
      );
    });

    const button = container.querySelector('button');
    expect(button?.textContent).toContain('把刚才的结果拆成三个步骤');
    expect(button?.getAttribute('aria-label')).toBe('填入建议：把刚才的结果拆成三个步骤');

    act(() => button?.click());
    expect(onAccept).toHaveBeenCalledTimes(1);
  });

  it('respects disabled state and English label', () => {
    const onAccept = vi.fn();
    act(() => {
      root.render(
        <NextTurnSuggestionChip
          prompt="Break this into three steps"
          language="en"
          disabled
          onAccept={onAccept}
        />,
      );
    });

    const button = container.querySelector('button');
    expect(button?.getAttribute('aria-label')).toBe('Insert suggestion: Break this into three steps');
    expect(button?.disabled).toBe(true);
    act(() => button?.click());
    expect(onAccept).not.toHaveBeenCalled();
  });
});
