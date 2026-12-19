// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AGENT_OVERLAY_HOST_ID,
  AGENT_OVERLAY_PICK_BINDING,
  AGENT_OVERLAY_PICK_EVENT,
  AGENT_OVERLAY_STOP_BINDING,
  AGENT_OVERLAY_STOP_EVENT,
  AGENT_PICKER_HOST_ID,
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
    delete (globalThis as Record<string, unknown>)[AGENT_OVERLAY_PICK_BINDING];
  });

  it('mounts thinking overlay with glowing frame, cursor pill, and Stop button', () => {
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
    expect(shadow?.getElementById('pill')?.textContent).toBe('Thinking...');
    expect(shadow?.getElementById('stop-text')?.textContent).toBe('Stop');
    expect(shadow?.getElementById('stop-wrap')?.style.display).toBe('block');
    expect(shadow?.getElementById('spark')?.querySelector('svg')).not.toBeNull();
    // Trusted Types CSP safety: must never use innerHTML.
    expect(script).not.toContain('innerHTML');
  });

  it('observes site controls and excludes the app overlay Stop button', () => {
    (0, eval)(buildAgentOverlayScript({ phase: 'acting' }));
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

    (0, eval)(buildAgentOverlayScript({ phase: 'acting', label: 'Clicking Comment', x: 100, y: 120, ripple: true }));
    const host = document.getElementById(AGENT_OVERLAY_HOST_ID);
    const btn = host?.shadowRoot?.getElementById('stop-btn') as HTMLButtonElement | null;
    expect(btn).not.toBeNull();

    btn?.click();
    expect(bindingSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(bindingSpy.mock.calls[0][0] as string)).toMatchObject({ reason: 'user_stop' });
    expect(eventSpy).toHaveBeenCalledTimes(1);
    expect(btn?.disabled).toBe(true);
  });

  it('hides cursor in needs_user phase and removes overlay on idle', () => {
    (0, eval)(buildAgentOverlayScript({ phase: 'needs_user', label: 'Please sign in' }));
    const host = document.getElementById(AGENT_OVERLAY_HOST_ID);
    expect(host?.shadowRoot?.getElementById('cursor')?.getAttribute('data-hidden')).toBe('1');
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
