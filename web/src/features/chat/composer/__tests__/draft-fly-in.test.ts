// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildDraftFlyInKeyframes,
  launchComposerDraftFlyIn,
} from '@/features/chat/composer/draft-fly-in';

describe('composer reverse draft fly-in', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  });

  afterEach(() => {
    document.querySelectorAll('[data-composer-draft-fly-in]').forEach((el) => el.remove());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete (HTMLElement.prototype as unknown as { animate?: typeof Element.prototype.animate }).animate;
  });

  it('builds a curved parabolic arc keyframe sequence from source to composer input', () => {
    const source = { left: 100, top: 200, width: 220, height: 36, right: 320, bottom: 236 } as DOMRect;
    const target = { left: 140, top: 620, width: 480, height: 48, right: 620, bottom: 668 } as DOMRect;
    const frames = buildDraftFlyInKeyframes(source, target);

    expect(frames.length).toBeGreaterThan(10);
    expect(frames[0]?.transform).toBe('translate3d(0px, 0px, 0) scale(1)');
    expect(frames[0]?.opacity).toBe(1);
    expect(frames.at(-1)?.opacity).toBe(0);
    expect(frames.at(-1)?.transform).toContain('48px');
  });

  it('launches a temporary flying capsule and commits text near landing before removing it', () => {
    const source = document.createElement('button');
    const composer = document.createElement('div');
    composer.dataset.chatComposerFrame = '';
    const textarea = document.createElement('textarea');
    composer.append(textarea);
    document.body.append(source, composer);

    source.getBoundingClientRect = () => ({ left: 80, top: 180, right: 280, bottom: 216, width: 200, height: 36 } as DOMRect);
    textarea.getBoundingClientRect = () => ({ left: 120, top: 600, right: 520, bottom: 648, width: 400, height: 48 } as DOMRect);

    let resolveAnim: (() => void) | undefined;
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value: vi.fn(() => {
        const finished = new Promise<void>((resolve) => { resolveAnim = resolve; });
        return { finished, cancel: vi.fn() } as unknown as Animation;
      }),
    });

    const onCommit = vi.fn();
    launchComposerDraftFlyIn({
      text: 'Summarize my recent notes',
      sourceElement: source,
      composerContainer: composer,
      onCommit,
    });

    expect(document.querySelector('[data-composer-draft-fly-in]')?.textContent).toBe('Summarize my recent notes');
    expect(onCommit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(420);
    expect(onCommit).toHaveBeenCalledTimes(1);

    resolveAnim?.();
    vi.advanceTimersByTime(250);
    expect(document.querySelector('[data-composer-draft-fly-in]')).toBeNull();
    expect(onCommit).toHaveBeenCalledTimes(1);

    source.remove();
    composer.remove();
  });

  it('commits immediately when reduced motion is enabled', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    const source = document.createElement('button');
    const onCommit = vi.fn();
    launchComposerDraftFlyIn({
      text: 'Instant commit',
      sourceElement: source,
      onCommit,
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-composer-draft-fly-in]')).toBeNull();
  });
});
