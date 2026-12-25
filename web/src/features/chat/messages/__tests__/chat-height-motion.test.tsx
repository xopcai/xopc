// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ChatHeightMotion } from '@/features/chat/messages/chat-height-motion';

describe('ChatHeightMotion', () => {
  let container: HTMLDivElement;
  let root: Root;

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

  it('keeps mounted children inert and hidden when collapsed and exposes them when open', () => {
    act(() => {
      root.render(
        <ChatHeightMotion open={false}>
          <div data-testid="inner">Steps</div>
        </ChatHeightMotion>,
      );
    });

    const slot = container.querySelector<HTMLElement>('[data-chat-height-motion]')!;
    expect(slot.getAttribute('data-open')).toBe('false');
    expect(slot.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('[data-testid="inner"]')).not.toBeNull();

    act(() => {
      root.render(
        <ChatHeightMotion open={true}>
          <div data-testid="inner">Steps</div>
        </ChatHeightMotion>,
      );
    });

    expect(slot.getAttribute('data-open')).toBe('true');
    expect(slot.getAttribute('aria-hidden')).toBeNull();
  });
});
