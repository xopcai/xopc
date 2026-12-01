import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';

import {
  injectLocalAppRuntimeBridge,
  LOCAL_APP_RUNTIME_BRIDGE_HASH,
  LOCAL_APP_RUNTIME_BRIDGE_SCRIPT,
} from '../preview-runtime-bridge.js';

describe('local app preview runtime bridge', () => {
  it('injects the diagnostics bridge at the start of head', () => {
    const html = injectLocalAppRuntimeBridge('<!doctype html><html><head><title>App</title></head></html>');
    expect(html).toContain('<head>\n<script data-xopc-runtime-bridge>');
    expect(html).toContain("source: 'xopc-local-app-preview'");
    expect(html).toContain("source !== 'xopc-local-app-host'");
    expect(html).toContain("event.stopImmediatePropagation()");
    expect(html).toContain('hostPort?.close()');
    expect(html).toContain('hostPort.postMessage(message)');
    expect(html).not.toContain("parent.postMessage({ source: 'xopc-local-app-preview'");
    expect(html).toContain("send('acceptance'");
    expect(html).toContain("send('criteria'");
    expect(html).toContain("params.get('xopcScenario')");
    expect(html).toContain("id: 'interaction'");
  });

  it('embeds declarative criteria as inert metadata', () => {
    const html = injectLocalAppRuntimeBridge('<html><head></head></html>', {
      schemaVersion: 1,
      scenarios: [{ id: 'open', name: 'Open app', steps: [{ action: 'click', target: 'open' }] }],
    });
    expect(html).toContain('name="xopc-local-app-acceptance"');
    expect(html).not.toContain('Open app');
  });

  it('exposes a CSP-compatible SHA-256 hash', () => {
    expect(LOCAL_APP_RUNTIME_BRIDGE_HASH).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  });

  it('emits syntactically valid browser JavaScript', () => {
    expect(() => new Function(LOCAL_APP_RUNTIME_BRIDGE_SCRIPT)).not.toThrow();
  });

  it('reports runtime readiness only through the transferred private port', async () => {
    const html = injectLocalAppRuntimeBridge('<!doctype html><html><head></head><body><button>Open</button></body></html>');
    const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true });
    const messages: unknown[] = [];
    const port = {
      close() {},
      start() {},
      postMessage(value: unknown) { messages.push(value); },
    } as MessagePort;
    await new Promise((resolve) => setTimeout(resolve, 20));
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { source: 'xopc-local-app-host', version: 1, type: 'connect' },
      source: dom.window,
      ports: [port],
    }));

    await vi.waitFor(() => {
      expect(messages).toContainEqual(expect.objectContaining({
        source: 'xopc-local-app-preview',
        version: 1,
        type: 'ready',
      }));
      expect(messages).toContainEqual(expect.objectContaining({ type: 'acceptance' }));
    });
    dom.window.close();
  });

  it('accepts a replacement port when the host reconnects after iframe load', async () => {
    const html = injectLocalAppRuntimeBridge('<!doctype html><html><head></head><body><p>Ready</p></body></html>');
    const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true });
    const firstMessages: unknown[] = [];
    const secondMessages: unknown[] = [];
    let firstClosed = false;
    const connect = (port: MessagePort) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { source: 'xopc-local-app-host', version: 1, type: 'connect' },
      source: dom.window,
      ports: [port],
    }));

    connect({
      close() { firstClosed = true; },
      start() {},
      postMessage(value: unknown) { firstMessages.push(value); },
    } as MessagePort);
    await new Promise((resolve) => setTimeout(resolve, 20));
    connect({
      close() {},
      start() {},
      postMessage(value: unknown) { secondMessages.push(value); },
    } as MessagePort);
    dom.window.dispatchEvent(new dom.window.ErrorEvent('error', { message: 'reconnect-check' }));

    await vi.waitFor(() => {
      expect(firstClosed).toBe(true);
      expect(secondMessages).toContainEqual(expect.objectContaining({ type: 'ready' }));
      expect(secondMessages).toContainEqual(expect.objectContaining({ type: 'acceptance' }));
    });
    expect(firstMessages).not.toContainEqual(expect.objectContaining({
      type: 'error',
      detail: expect.objectContaining({ message: 'reconnect-check' }),
    }));
    expect(secondMessages).toContainEqual(expect.objectContaining({
      type: 'error',
      detail: expect.objectContaining({ message: 'reconnect-check' }),
    }));
    dom.window.close();
  });

  it('runs interactive product scenarios when background timers and animation frames are suspended', async () => {
    const html = injectLocalAppRuntimeBridge(
      `<!doctype html><html><head></head><body>
        <input data-xopc-test-id="title">
        <button data-xopc-test-id="add">Add</button>
        <output></output>
        <script>
          document.querySelector('button').addEventListener('click', () => {
            document.querySelector('output').dataset.xopcTestId = 'result';
            document.querySelector('output').textContent = document.querySelector('input').value;
          });
        </script>
      </body></html>`,
      {
        schemaVersion: 1,
        scenarios: [{
          id: 'add',
          name: 'Add item',
          steps: [
            { action: 'fill', target: 'title', value: 'Three Body Problem' },
            { action: 'click', target: 'add' },
            { assert: 'element_exists', target: 'result' },
          ],
        }],
      },
    );
    const dom = new JSDOM(html, {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      url: 'http://localhost/preview?xopcAcceptance=1&xopcHostRun=1',
      beforeParse(window) {
        window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100, toJSON() {} });
        window.requestAnimationFrame = () => 1;
        window.setTimeout = () => 1;
      },
    });
    const messages: unknown[] = [];
    const port = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      close() {},
      start() {},
      postMessage(value: unknown) { messages.push(value); },
    } as MessagePort;
    await new Promise((resolve) => setTimeout(resolve, 20));
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { source: 'xopc-local-app-host', version: 1, type: 'connect' },
      source: dom.window,
      ports: [port],
    }));

    port.onmessage?.({ data: { type: 'run', runId: 'test-background' } });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(messages).toContainEqual(expect.objectContaining({
      type: 'criteria',
      detail: expect.objectContaining({
        status: 'passed',
        scenarios: [expect.objectContaining({ id: 'add', status: 'passed' })],
      }),
    }));
    expect(messages).toContainEqual(expect.objectContaining({ type: 'acceptance' }));
    dom.window.close();
  });
  it('waits past load initialization and asynchronous DOM updates without clicking twice', async () => {
    const html = injectLocalAppRuntimeBridge(`<!doctype html><html><head></head><body>
      <button data-xopc-test-id="start">Start</button><output></output>
      <script>
        window.clicks = 0;
        addEventListener('load', () => {
          document.querySelector('button').addEventListener('click', () => {
            window.clicks++;
            setTimeout(() => { document.querySelector('output').textContent = 'Saved after async work'; }, 40);
          });
        });
      </script>
    </body></html>`, { schemaVersion: 1, scenarios: [{ id: 'start', name: 'Start', steps: [
      { action: 'click', target: 'start' }, { assert: 'text_visible', text: 'Saved after async work' },
    ] }] });
    const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true,
      url: 'http://localhost/preview?xopcAcceptance=1', beforeParse(window) {
        window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100, toJSON() {} });
      } });
    const messages: unknown[] = [];
    await new Promise(resolve => setTimeout(resolve, 10));
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: dom.window,
      data: { source: 'xopc-local-app-host', version: 1, type: 'connect' },
      ports: [{ close() {}, start() {}, postMessage(message: unknown) { messages.push(message); } } as MessagePort] }));
    await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ type: 'criteria', detail: expect.objectContaining({ status: 'passed' }) })));
    expect((dom.window as unknown as { clicks: number }).clicks).toBe(1);
    expect(messages).not.toContainEqual(expect.objectContaining({ type: 'criteria', detail: expect.objectContaining({ status: 'failed' }) }));
    dom.window.close();
  });

  async function runBridgeAcceptance(
    bodyHtml: string,
    beforeParse?: (window: import('jsdom').DOMWindow) => void,
    url = 'http://localhost/preview',
  ) {
    const html = injectLocalAppRuntimeBridge(`<!doctype html><html><head></head><body>${bodyHtml}</body></html>`);
    const dom = new JSDOM(html, {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      url,
      beforeParse(window) {
        window.HTMLElement.prototype.getBoundingClientRect = () => ({
          x: 0, y: 0, width: 100, height: 44, top: 0, left: 0, bottom: 44, right: 100, toJSON() {},
        });
        beforeParse?.(window);
      },
    });
    const messages: Array<{ type?: string; detail?: Record<string, unknown> }> = [];
    await new Promise((resolve) => setTimeout(resolve, 15));
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      source: dom.window,
      data: { source: 'xopc-local-app-host', version: 1, type: 'connect' },
      ports: [{
        close() {},
        start() {},
        postMessage(message: unknown) { messages.push(message as { type?: string; detail?: Record<string, unknown> }); },
      } as MessagePort],
    }));
    await vi.waitFor(() => {
      expect(messages.some((m) => m.type === 'acceptance')).toBe(true);
    });
    const acceptance = messages.find((m) => m.type === 'acceptance')?.detail as {
      status: string;
      interactiveCount: number;
      checks: Array<{ id: string; status: string; message: string }>;
    };
    dom.window.close();
    return acceptance;
  }

  it('flags non-native role=button controls missing tabindex with exact element details', async () => {
    const acceptance = await runBridgeAcceptance(
      '<div class="card" role="button" data-xopc-test-id="habit-card">Check in</div>',
    );
    const interaction = acceptance.checks.find((c) => c.id === 'interaction');
    expect(acceptance.status).toBe('failed');
    expect(interaction?.status).toBe('failed');
    expect(interaction?.message).toContain('not keyboard-focusable');
    expect(interaction?.message).toContain('habit-card');
    expect(interaction?.message).toContain('tabindex="0"');
  });

  it('passes when role=button has tabindex=0 and ignores tabindex=-1 containers and inert regions', async () => {
    const acceptance = await runBridgeAcceptance(
      '<main tabindex="-1"><section inert><div role="button">Hidden inert</div></section><div class="card" role="button" tabindex="0">Check in</div></main>',
    );
    const interaction = acceptance.checks.find((c) => c.id === 'interaction');
    expect(acceptance.status).toBe('passed');
    expect(acceptance.interactiveCount).toBe(1);
    expect(interaction?.status).toBe('passed');
  });

  it('avoids false positives when the browser frame blocks programmatic focus', async () => {
    const acceptance = await runBridgeAcceptance(
      '<button id="start-btn" type="button">Start</button>',
      (window) => {
        window.HTMLElement.prototype.focus = () => {};
      },
    );
    const interaction = acceptance.checks.find((c) => c.id === 'interaction');
    expect(acceptance.status).toBe('passed');
    expect(interaction?.status).toBe('passed');
    expect(interaction?.message).toContain('deferred by frame policy');
  });

  it('fails with exact control details when an app control actively rejects focus while the frame allows focus', async () => {
    const acceptance = await runBridgeAcceptance(
      `<button id="broken-btn" type="button">Start</button>
       <script>document.getElementById('broken-btn').addEventListener('focus', (e) => e.target.blur());</script>`,
    );
    const interaction = acceptance.checks.find((c) => c.id === 'interaction');
    expect(acceptance.status).toBe('failed');
    expect(interaction?.status).toBe('failed');
    expect(interaction?.message).toContain('button#broken-btn');
    expect(interaction?.message).toContain('could not receive focus');
  });

  it('reports the offending selector when an interactive control lacks an accessible name', async () => {
    const acceptance = await runBridgeAcceptance(
      '<button id="icon-only" type="button"><svg width="16" height="16"></svg></button>',
    );
    const interaction = acceptance.checks.find((c) => c.id === 'interaction');
    expect(acceptance.status).toBe('failed');
    expect(interaction?.status).toBe('failed');
    expect(interaction?.message).toContain('need an accessible name');
    expect(interaction?.message).toContain('button#icon-only');
  });

});
