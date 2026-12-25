// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ImageStack } from '@/components/ui/image-stack';
import { parseChatMarkdownBlocks } from '@/features/chat/rendering/markdown/chat-math-blocks';
import { useLocaleStore } from '@/stores/locale-store';

type SampleItem = {
  id: string;
  label: string;
};

describe('ImageStack', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    useLocaleStore.setState({ language: 'en' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('mounts at most 3 visible cards, loops circularly via buttons and keyboard, and opens the active card', () => {
    const items: SampleItem[] = [
      { id: 'img-1', label: 'First' },
      { id: 'img-2', label: 'Second' },
      { id: 'img-3', label: 'Third' },
      { id: 'img-4', label: 'Fourth' },
    ];
    const onOpen = vi.fn();

    act(() => {
      root.render(
        <ImageStack
          items={items}
          getKey={(item) => item.id}
          getLabel={(item) => item.label}
          renderCard={(item) => <span data-card-id={item.id}>{item.label}</span>}
          onOpen={onOpen}
        />,
      );
    });

    const stack = container.querySelector<HTMLElement>('[data-image-stack]')!;
    expect(stack.dataset.imageStackCount).toBe('4');
    expect(stack.dataset.imageStackActive).toBe('0');
    expect(container.querySelectorAll('[data-image-stack-card]')).toHaveLength(3);
    expect(stack.textContent).toContain('4 images');
    expect(stack.textContent).toContain('1/4');

    const prevBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Previous image"]')!;
    const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Next image"]')!;

    // Wrap backwards from first to last.
    act(() => prevBtn.click());
    expect(stack.dataset.imageStackActive).toBe('3');
    expect(stack.textContent).toContain('4/4');

    // Wrap forwards from last back to first.
    act(() => nextBtn.click());
    expect(stack.dataset.imageStackActive).toBe('0');

    // Keyboard navigation.
    act(() => {
      stack.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(stack.dataset.imageStackActive).toBe('1');
    act(() => {
      stack.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(stack.dataset.imageStackActive).toBe('0');

    // Open active card.
    act(() => nextBtn.click());
    const activeBtn = container.querySelector<HTMLButtonElement>('[data-image-stack-active-card="true"] button')!;
    act(() => activeBtn.click());
    expect(onOpen).toHaveBeenCalledWith(items[1], 1);
  });

  it('renders localized Chinese count label', () => {
    useLocaleStore.setState({ language: 'zh' });
    const items: SampleItem[] = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ];

    act(() => {
      root.render(
        <ImageStack
          items={items}
          getKey={(item) => item.id}
          renderCard={(item) => <span>{item.label}</span>}
          onOpen={vi.fn()}
          compact
        />,
      );
    });

    expect(container.textContent).toContain('2 张图片');
    expect(container.textContent).toContain('1/2');
  });

  it('merges consecutive pure-image Markdown blocks for streaming stacks without merging prose', () => {
    const md = 'Intro text.\n\n![One](https://example.com/1.png)\n\n![Two](https://example.com/2.png)\n\nOutro text.';
    const blocks = parseChatMarkdownBlocks(md);
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toContain('Intro text.');
    expect(blocks[1]).toContain('![One](https://example.com/1.png)');
    expect(blocks[1]).toContain('![Two](https://example.com/2.png)');
    expect(blocks[2]).toContain('Outro text.');
  });
});
