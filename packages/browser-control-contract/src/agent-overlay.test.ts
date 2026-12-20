// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AGENT_OVERLAY_HOST_ID,
  AGENT_OVERLAY_PICK_BINDING,
  AGENT_OVERLAY_PICK_EVENT,
  AGENT_OVERLAY_STOP_BINDING,
  AGENT_OVERLAY_STOP_EVENT,
  AGENT_OVERLAY_TAKEOVER_BINDING,
  AGENT_OVERLAY_TAKEOVER_EVENT,
  AGENT_PICKER_HOST_ID,
  buildAgentOverlayDockRectsScript,
  buildAgentOverlayScript,
  buildAgentOverlayVisibilityScript,
  buildElementPickerScript,
} from './agent-overlay.js';
import { buildEmbeddedDomScript } from './observe-script.js';

describe('agent-overlay scripts', () => {
  afterEach(() => {
    document.getElementById(AGENT_OVERLAY_HOST_ID)?.remove();
    document.getElementById(AGENT_PICKER_HOST_ID)?.remove();
    delete (globalThis as Record<string, unknown>)[AGENT_OVERLAY_STOP_BINDING];
    delete (globalThis as Record<string, unknown>)[AGENT_OVERLAY_TAKEOVER_BINDING];
    delete (globalThis as Record<string, unknown>)[AGENT_OVERLAY_PICK_BINDING];
  });

  it('mounts calm thinking overlay with steady frame, no fake cursor, no scan shimmer, and no redundant default dock', () => {
    const script = buildAgentOverlayScript({
      phase: 'thinking',
      label: 'Thinking...',
      x: 240,
      y: 180,
      stopLabel: 'Stop',
    });
    const ok = (0, eval)(script);
    expect(ok).toBe(true);

    const host = document.getElementById(AGENT_OVERLAY_HOST_ID);
    expect(host).not.toBeNull();
    expect(host?.getAttribute('aria-hidden')).toBe('true');

    const shadow = host?.shadowRoot;
    expect(shadow?.getElementById('frame')?.getAttribute('data-phase')).toBe('thinking');
    expect(shadow?.getElementById('scan-line')).toBeNull();
    expect(shadow?.getElementById('spark')).toBeNull();
    expect(shadow?.getElementById('cursor')?.getAttribute('data-hidden')).toBe('1');
    expect(shadow?.getElementById('target-box')?.getAttribute('data-visible')).toBe('0');
    expect(shadow?.getElementById('stop-wrap')?.style.display).toBe('none');
    // Viewport frame uses a steady border without pulsing or scan keyframes so low-FPS captures never flicker.
    const cssText = shadow?.querySelector('style')?.textContent ?? '';
    expect(cssText).not.toContain('xopcGlowPulse');
    expect(cssText).not.toContain('xopcScanSweep');
    expect(cssText).not.toContain('xopcSparkleSpin');
    expect(cssText).not.toMatch(/\.frame\[data-phase="thinking"\][^}]*animation:/);
    expect(cssText).not.toMatch(/\.frame\[data-phase="needs_user"\][^}]*animation:/);
    // Trusted Types CSP safety: must never use innerHTML.
    expect(script).not.toContain('innerHTML');
  });

  it('highlights target bounding box, emits single restrained ripple, flips pill near right edge, and shows explicit dock', () => {
    const script = buildAgentOverlayScript({
      phase: 'acting',
      label: '点击导出账单',
      x: 700,
      y: 260,
      targetRect: { x: 580, y: 240, width: 160, height: 36 },
      ripple: true,
      showStop: true,
      showTakeover: true,
      takeoverLabel: '我来操作',
    });
    expect((0, eval)(script)).toBe(true);

    const shadow = document.getElementById(AGENT_OVERLAY_HOST_ID)!.shadowRoot!;
    const box = shadow.getElementById('target-box')!;
    expect(box.getAttribute('data-visible')).toBe('1');
    expect(box.style.width).toBe('160px');
    expect(box.style.height).toBe('36px');
    expect(box.style.transform).toContain('translate3d(580px, 240px, 0)');
    expect(shadow.getElementById('cursor')?.getAttribute('data-hidden')).toBe('0');
    expect(shadow.getElementById('cursor')?.getAttribute('data-flip')).toBe('1');
    expect(shadow.getElementById('pill')?.textContent).toBe('点击导出账单');
    expect(shadow.querySelectorAll('.ripple-ring')).toHaveLength(1);
    expect(shadow.querySelectorAll('.ripple-ring-outer')).toHaveLength(0);
    expect(shadow.getElementById('stop-wrap')?.style.display).toBe('block');

    const bindingSpy = vi.fn();
    const eventSpy = vi.fn();
    (globalThis as Record<string, unknown>)[AGENT_OVERLAY_TAKEOVER_BINDING] = bindingSpy;
    window.addEventListener(AGENT_OVERLAY_TAKEOVER_EVENT, eventSpy, { once: true });

    const takeoverBtn = shadow.getElementById('takeover-btn') as HTMLButtonElement;
    expect(takeoverBtn.getAttribute('data-visible')).toBe('1');
    expect(shadow.getElementById('takeover-text')?.textContent).toBe('我来操作');
    takeoverBtn.click();
    expect(bindingSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(bindingSpy.mock.calls[0][0] as string)).toMatchObject({ reason: 'user_takeover' });
    expect(eventSpy).toHaveBeenCalledTimes(1);

    vi.spyOn(takeoverBtn, 'getBoundingClientRect').mockReturnValue(new DOMRect(280, 740, 72, 24));
    const stopBtn = shadow.getElementById('stop-btn') as HTMLButtonElement;
    vi.spyOn(stopBtn, 'getBoundingClientRect').mockReturnValue(new DOMRect(358, 740, 56, 24));
    const dockRects = (0, eval)(buildAgentOverlayDockRectsScript());
    expect(dockRects).toEqual({
      takeover: { x: 280, y: 740, width: 72, height: 24 },
      stop: { x: 358, y: 740, width: 56, height: 24 },
    });
  });

  it('observes site controls and excludes the app overlay Stop button', () => {
    (0, eval)(buildAgentOverlayScript({ phase: 'acting', showStop: true }));
    const stop = document.getElementById(AGENT_OVERLAY_HOST_ID)!.shadowRoot!.getElementById('stop-btn')!;
    vi.spyOn(stop, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 32, 32));

    const host = document.createElement('div');
    const siteButton = document.createElement('button');
    siteButton.textContent = 'Continue to site';
    vi.spyOn(siteButton, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 32, 32));
    host.attachShadow({ mode: 'open' }).append(siteButton);
    document.body.append(host);
    try {
      const observation = (0, eval)(buildEmbeddedDomScript({ op: 'observe' })) as { nodes: Array<{ name: string }> };
      expect(observation.nodes.map(node => node.name)).toEqual(['Continue to site']);
    } finally {
      host.remove();
    }
  });

  it('invokes CDP stop binding and DOM event when Stop button is clicked', () => {
    const bindingSpy = vi.fn();
    const eventSpy = vi.fn();
    (globalThis as Record<string, unknown>)[AGENT_OVERLAY_STOP_BINDING] = bindingSpy;
    window.addEventListener(AGENT_OVERLAY_STOP_EVENT, eventSpy, { once: true });

    (0, eval)(buildAgentOverlayScript({ phase: 'acting', label: 'Clicking Comment', x: 100, y: 120, ripple: true, showStop: true }));
    const host = document.getElementById(AGENT_OVERLAY_HOST_ID);
    const btn = host?.shadowRoot?.getElementById('stop-btn') as HTMLButtonElement | null;
    expect(btn).not.toBeNull();

    btn?.click();
    expect(bindingSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(bindingSpy.mock.calls[0][0] as string)).toMatchObject({ reason: 'user_stop' });
    expect(eventSpy).toHaveBeenCalledTimes(1);
    expect(btn?.disabled).toBe(true);
  });

  it('hides cursor, shows amber waiting chip in needs_user phase, and removes overlay on idle', () => {
    (0, eval)(buildAgentOverlayScript({ phase: 'needs_user', label: 'Please sign in' }));
    const host = document.getElementById(AGENT_OVERLAY_HOST_ID);
    expect(host?.shadowRoot?.getElementById('cursor')?.getAttribute('data-hidden')).toBe('1');
    expect(host?.shadowRoot?.getElementById('target-box')?.getAttribute('data-visible')).toBe('0');
    expect(host?.shadowRoot?.getElementById('waiting-chip')?.getAttribute('data-visible')).toBe('1');
    expect(host?.shadowRoot?.getElementById('waiting-text')?.textContent).toBe('Please sign in');
    expect(host?.shadowRoot?.getElementById('stop-wrap')?.style.display).toBe('none');

    (0, eval)(buildAgentOverlayScript({ phase: 'idle' }));
    expect(document.getElementById(AGENT_OVERLAY_HOST_ID)).toBeNull();
  });

  it('toggles overlay visibility cleanly for screenshot capture', () => {
    (0, eval)(buildAgentOverlayScript({ phase: 'thinking', label: 'Thinking...' }));
    const host = document.getElementById(AGENT_OVERLAY_HOST_ID)!;

    (0, eval)(buildAgentOverlayVisibilityScript(false));
    expect(host.style.display).toBe('none');

    (0, eval)(buildAgentOverlayVisibilityScript(true));
    expect(host.style.display).toBe('block');
  });

  it('element picker captures clicked element descriptor and cleans up', () => {
    const target = document.createElement('button');
    target.id = 'submit-comment';
    target.setAttribute('aria-label', 'Submit comment');
    target.textContent = 'Comment';
    document.body.appendChild(target);

    const pickSpy = vi.fn();
    const eventSpy = vi.fn();
    (globalThis as Record<string, unknown>)[AGENT_OVERLAY_PICK_BINDING] = pickSpy;
    window.addEventListener(AGENT_OVERLAY_PICK_EVENT, eventSpy, { once: true });

    // jsdom does not implement elementFromPoint by default
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => target;

    (0, eval)(buildElementPickerScript(true));
    expect(document.getElementById(AGENT_PICKER_HOST_ID)).not.toBeNull();

    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 20, clientY: 20 }));
    window.dispatchEvent(new MouseEvent('click', { clientX: 20, clientY: 20, cancelable: true }));

    expect(pickSpy).toHaveBeenCalledTimes(1);
    const picked = JSON.parse(pickSpy.mock.calls[0][0] as string);
    expect(picked).toMatchObject({
      tag: 'button',
      name: 'Submit comment',
      selector: '#submit-comment',
      text: 'Comment',
    });
    expect(eventSpy).toHaveBeenCalledTimes(1);
    expect(document.getElementById(AGENT_PICKER_HOST_ID)).toBeNull();

    target.remove();
  });
});
