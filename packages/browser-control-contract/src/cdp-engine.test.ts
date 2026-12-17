import { describe, expect, it, vi } from 'vitest';

import {
  cdpCaptureCleanScreenshot,
  cdpDispatchDrag,
  cdpDispatchMouseClick,
  cdpFillFocusedElement,
  cdpObservePiercedAxNodes,
  cdpPressKey,
  cdpUploadViaFileChooser,
  type CdpTransport,
} from './cdp-engine.js';

function createMockTransport(overrides?: Partial<CdpTransport>) {
  const calls: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = [];
  const listeners = new Set<(method: string, params: unknown, sessionId?: string) => void>();
  const transport: CdpTransport = {
    send: vi.fn(async (method: string, params?: Record<string, unknown>, sessionId?: string) => {
      calls.push({ method, params, sessionId });
      if (overrides?.send) return overrides.send(method, params, sessionId);
      return {};
    }) as CdpTransport['send'],
    onEvent: (handler) => {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
  };
  const emit = (method: string, params: unknown, sessionId?: string) => {
    for (const listener of [...listeners]) listener(method, params, sessionId);
  };
  return { transport, calls, emit };
}

describe('cdp-engine', () => {
  it('dispatches real mouse click sequence', async () => {
    const { transport, calls } = createMockTransport();
    await cdpDispatchMouseClick(transport, 120.4, 80.7);
    expect(calls.map((c) => c.params?.type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased']);
    expect(calls[1]?.params).toMatchObject({ x: 120, y: 81, button: 'left', buttons: 1, clickCount: 1 });
  });

  it('dispatches interpolated multi-step drag', async () => {
    const { transport, calls } = createMockTransport();
    await cdpDispatchDrag(transport, 10, 20, 110, 120, { steps: 4 });
    // move start + press + 4 intermediate moves + release = 7 events
    expect(calls).toHaveLength(7);
    expect(calls[0]?.params).toMatchObject({ type: 'mouseMoved', x: 10, y: 20 });
    expect(calls[1]?.params).toMatchObject({ type: 'mousePressed', x: 10, y: 20 });
    expect(calls[5]?.params).toMatchObject({ type: 'mouseMoved', x: 110, y: 120, buttons: 1 });
    expect(calls[6]?.params).toMatchObject({ type: 'mouseReleased', x: 110, y: 120 });
  });

  it('fills focused element via SelectAll + Backspace + Input.insertText + Enter', async () => {
    const { transport, calls } = createMockTransport();
    await cdpFillFocusedElement(transport, 'Hello\nWorld', { isMac: true, submit: true });

    const insertCall = calls.find((c) => c.method === 'Input.insertText');
    expect(insertCall?.params).toEqual({ text: 'Hello\nWorld' });

    const selectAllCalls = calls.filter(
      (c) => c.method === 'Input.dispatchKeyEvent' && c.params?.type === 'rawKeyDown' && c.params?.key === 'a',
    );
    expect(selectAllCalls).toHaveLength(1);
    expect(selectAllCalls[0]?.params?.modifiers).toBe(4); // Meta only

    const enterCharCall = calls.find((c) => c.method === 'Input.dispatchKeyEvent' && c.params?.type === 'char');
    expect(enterCharCall?.params).toMatchObject({ key: 'Enter', text: '\r' });
  });

  it('parses modifier key combos correctly', async () => {
    const { transport, calls } = createMockTransport();
    await cdpPressKey(transport, 'Control+Shift+k');
    expect(calls[0]?.params).toMatchObject({ type: 'rawKeyDown', key: 'k', code: 'KeyK', modifiers: 10 });
    expect(calls[1]?.params).toMatchObject({ type: 'keyUp', key: 'k', modifiers: 10 });
  });

  it('pierces closed shadow DOM nodes via AX tree + box model', async () => {
    const { transport } = createMockTransport({
      send: async (method) => {
        if (method === 'DOM.getDocument') {
          return {
            root: {
              backendNodeId: 1,
              nodeName: '#document',
              children: [
                {
                  backendNodeId: 2,
                  localName: 'x-widget',
                  shadowRoots: [
                    {
                      backendNodeId: 3,
                      shadowRootType: 'closed',
                      children: [{ backendNodeId: 42, localName: 'button' }],
                    },
                  ],
                },
              ],
            },
          };
        }
        if (method === 'Accessibility.getFullAXTree') {
          return {
            nodes: [
              {
                nodeId: 'ax-1',
                backendDOMNodeId: 42,
                role: { value: 'button' },
                name: { value: 'Submit Comment' },
              },
            ],
          };
        }
        if (method === 'DOM.getBoxModel') {
          return { model: { border: [100, 200, 220, 200, 220, 240, 100, 240] } };
        }
        return {};
      },
    });

    const result = await cdpObservePiercedAxNodes(transport, {
      baseUrl: 'https://github.com/xopcai/xopc/issues/48',
      maxNodes: 20,
    });
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0]).toMatchObject({
      ref: 'xopc-ax1',
      role: 'button',
      name: 'Submit Comment',
      bounds: { x: 100, y: 200, width: 120, height: 40 },
    });
    expect(result.nodes[0]?.states).toContain('shadow');
    expect(result.targets.get('xopc-ax1')?.backendNodeId).toBe(42);
  });

  it('intercepts file chooser dialogs and sets files cleanly', async () => {
    const { transport, calls, emit } = createMockTransport();
    const res = await cdpUploadViaFileChooser(
      transport,
      async () => {
        emit('Page.fileChooserOpened', { backendNodeId: 77, frameId: 'f1' });
      },
      ['/tmp/demo.png'],
      1000,
    );
    expect(res).toEqual({ ok: true });
    expect(calls.some((c) => c.method === 'Page.setInterceptFileChooserDialog' && c.params?.enabled === true)).toBe(true);
    expect(calls.some((c) => c.method === 'DOM.setFileInputFiles' && c.params?.backendNodeId === 77)).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: 'Page.setInterceptFileChooserDialog', params: { enabled: false } });
  });

  it('hides agent overlay, shows SoM marks, captures screenshot, and restores overlay', async () => {
    const evaluated: string[] = [];
    const { transport } = createMockTransport({
      send: async (method) => {
        if (method === 'Page.captureScreenshot') return { data: 'BASE64_IMG' };
        return {};
      },
    });

    const data = await cdpCaptureCleanScreenshot(transport, {
      format: 'jpeg',
      quality: 75,
      somMarks: [{ label: 'e1', x: 10, y: 20, w: 80, h: 30 }],
      evaluate: async (expr) => { evaluated.push(expr); },
    });

    expect(data).toBe('BASE64_IMG');
    expect(evaluated).toHaveLength(4);
    expect(evaluated[0]).toContain("'none'");
    expect(evaluated[1]).toContain('xopc-som-overlay');
    expect(evaluated[2]).toContain('if (!false) return true');
    expect(evaluated[3]).toContain("'block'");
  });
});
