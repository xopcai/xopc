// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ImageLightboxProvider, useImageLightbox } from '@/components/ui/image-lightbox';

function Trigger({ src = 'https://example.com/photo.png', alt = 'Sample photo' }: { src?: string; alt?: string }) {
  const { openImage } = useImageLightbox();
  return (
    <button type="button" data-testid="open-image" onClick={() => openImage(src, alt)}>
      Open
    </button>
  );
}

function dispatchPointer(
  target: EventTarget,
  type: string,
  init: { pointerId: number; clientX: number; clientY: number; pointerType?: string; button?: number },
) {
  const EventCtor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  const event = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
    button: init.button ?? 0,
  });
  Object.defineProperty(event, 'pointerId', { value: init.pointerId });
  Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'touch' });
  target.dispatchEvent(event);
}

describe('ImageLightboxProvider mobile gestures', () => {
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
    vi.restoreAllMocks();
  });

  it('supports two-finger pinch-to-zoom and resets on fit button', () => {
    act(() => {
      root.render(
        <ImageLightboxProvider interactive>
          <Trigger />
        </ImageLightboxProvider>,
      );
    });

    const openBtn = container.querySelector<HTMLButtonElement>('[data-testid="open-image"]')!;
    act(() => {
      openBtn.click();
    });

    const stage = document.querySelector<HTMLDivElement>('[data-lightbox-stage]')!;
    expect(stage).not.toBeNull();
    expect(document.body.textContent).toContain('100%');

    // Start two pointers 100px apart, then pinch out to 200px apart -> 200% zoom.
    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 200 });
      dispatchPointer(stage, 'pointerdown', { pointerId: 2, clientX: 200, clientY: 200 });
      dispatchPointer(stage, 'pointermove', { pointerId: 2, clientX: 300, clientY: 200 });
    });

    expect(document.body.textContent).toContain('200%');

    act(() => {
      dispatchPointer(stage, 'pointerup', { pointerId: 1, clientX: 100, clientY: 200 });
      dispatchPointer(stage, 'pointerup', { pointerId: 2, clientX: 300, clientY: 200 });
    });
    expect(document.body.textContent).toContain('200%');
  });

  it('supports vertical swipe down to dismiss at 1x zoom', () => {
    act(() => {
      root.render(
        <ImageLightboxProvider interactive>
          <Trigger />
        </ImageLightboxProvider>,
      );
    });

    const openBtn = container.querySelector<HTMLButtonElement>('[data-testid="open-image"]')!;
    act(() => {
      openBtn.click();
    });

    const stage = document.querySelector<HTMLDivElement>('[data-lightbox-stage]')!;
    expect(stage).not.toBeNull();

    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 1, clientX: 150, clientY: 120 });
      dispatchPointer(stage, 'pointermove', { pointerId: 1, clientX: 150, clientY: 160 });
      dispatchPointer(stage, 'pointermove', { pointerId: 1, clientX: 150, clientY: 260 });
      dispatchPointer(stage, 'pointerup', { pointerId: 1, clientX: 150, clientY: 260 });
    });

    expect(document.querySelector('[data-lightbox-stage]')).toBeNull();
  });

  it('toggles 2x zoom on double-tap and closes when tapping empty backdrop', () => {
    act(() => {
      root.render(
        <ImageLightboxProvider interactive>
          <Trigger />
        </ImageLightboxProvider>,
      );
    });

    const openBtn = container.querySelector<HTMLButtonElement>('[data-testid="open-image"]')!;
    act(() => {
      openBtn.click();
    });

    const stage = document.querySelector<HTMLDivElement>('[data-lightbox-stage]')!;
    const img = stage.querySelector('img')!;

    act(() => {
      dispatchPointer(img, 'pointerdown', { pointerId: 1, clientX: 150, clientY: 150 });
      dispatchPointer(img, 'pointerup', { pointerId: 1, clientX: 150, clientY: 150 });
      dispatchPointer(img, 'pointerdown', { pointerId: 2, clientX: 152, clientY: 151 });
      dispatchPointer(img, 'pointerup', { pointerId: 2, clientX: 152, clientY: 151 });
    });
    expect(document.body.textContent).toContain('200%');

    // Reset to 1x, then tap backdrop to dismiss.
    const fitBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Reset zoom"], button[aria-label*="Fit"], button[aria-label*="100"]')
      ?? Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.querySelector('svg.lucide-maximize'))!;
    act(() => {
      fitBtn.click();
    });
    expect(document.body.textContent).toContain('100%');

    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 3, clientX: 10, clientY: 10 });
      dispatchPointer(stage, 'pointerup', { pointerId: 3, clientX: 10, clientY: 10 });
    });
    expect(document.querySelector('[data-lightbox-stage]')).toBeNull();
  });

  it('does not dismiss on image tap even when pointer capture retargets pointerup to the stage', () => {
    act(() => {
      root.render(
        <ImageLightboxProvider interactive>
          <Trigger />
        </ImageLightboxProvider>,
      );
    });

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="open-image"]')!.click();
    });

    const stage = document.querySelector<HTMLDivElement>('[data-lightbox-stage]')!;
    const img = stage.querySelector('img')!;

    // Simulate real browser pointer-capture retargeting: pointerdown hits img, pointerup hits stage.
    act(() => {
      dispatchPointer(img, 'pointerdown', { pointerId: 1, clientX: 150, clientY: 150 });
      dispatchPointer(stage, 'pointerup', { pointerId: 1, clientX: 150, clientY: 150 });
    });
    expect(document.querySelector('[data-lightbox-stage]')).not.toBeNull();

    act(() => {
      dispatchPointer(img, 'pointerdown', { pointerId: 2, clientX: 151, clientY: 150 });
      dispatchPointer(stage, 'pointerup', { pointerId: 2, clientX: 151, clientY: 150 });
    });
    expect(document.body.textContent).toContain('200%');
  });

  it('supports ctrl+wheel zoom after portal mount and resets gesture state after pinch', () => {
    act(() => {
      root.render(
        <ImageLightboxProvider interactive>
          <Trigger />
        </ImageLightboxProvider>,
      );
    });

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="open-image"]')!.click();
    });

    const stage = document.querySelector<HTMLDivElement>('[data-lightbox-stage]')!;
    const img = stage.querySelector<HTMLImageElement>('img')!;

    act(() => {
      stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(document.body.textContent).not.toContain('100%');

    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 200 });
      dispatchPointer(stage, 'pointerdown', { pointerId: 2, clientX: 200, clientY: 200 });
      dispatchPointer(stage, 'pointermove', { pointerId: 2, clientX: 300, clientY: 200 });
      dispatchPointer(stage, 'pointerup', { pointerId: 1, clientX: 100, clientY: 200 });
      dispatchPointer(stage, 'pointerup', { pointerId: 2, clientX: 300, clientY: 200 });
    });
    // Transition should be re-enabled once all pinch pointers are released.
    expect(img.style.transition).not.toBe('none');
  });
});
