import Ajv2020 from 'ajv/dist/2020.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_CONTROL_ENDPOINT_TOOL_NAME } from '@xopcai/browser-control-contract';
import {
  DESKTOP_MANAGED_BROWSER_DESCRIPTOR,
  DESKTOP_MANAGED_BROWSER_TOOL,
  EMBEDDED_BROWSER_PROTOCOL_VERSION,
} from '@xopcai/browser-control-contract/embedded';
import { canonicalJson } from '@xopcai/endpoint-tools-protocol';

import { BrowserConfigSchema } from '../../config/schema.js';
import { createBrowserDriver } from '../drivers/create-driver.js';
import { DesktopManagedBrowserDriver, findDesktopManagedBrowserEndpoint } from '../drivers/desktop-managed-driver.js';
import { ExtensionDriver } from '../drivers/extension-driver.js';
import { checkBrowserReadiness } from '../readiness.js';

describe('DesktopManagedBrowserDriver & Electron native WebContentsView routing', () => {
  afterEach(() => {
    delete process.env.XOPC_SERVICE_MARKER;
  });

  function makeEndpointTools(invokeImpl = vi.fn()) {
    const endpoint = {
      endpointId: 'ep-electron-local',
      kind: 'desktop' as const,
      localTransport: true,
      lastHeartbeatAt: Date.now(),
      tools: [{ descriptor: DESKTOP_MANAGED_BROWSER_DESCRIPTOR, revision: 'rev-1' }],
    };
    return {
      registry: {
        list: () => [endpoint],
        get: (id: string) => (id === endpoint.endpointId ? endpoint : undefined),
        getTool: (id: string, name: string) => (id === endpoint.endpointId && name === DESKTOP_MANAGED_BROWSER_TOOL ? endpoint.tools[0] : undefined),
      },
      invocations: {
        invoke: invokeImpl,
      },
    } as any;
  }

  it('delivers a capture only to focus subscriptions that were present when it started', async () => {
    const frame = { data: '', width: 1280, height: 720, url: 'https://example.test', title: 'Example' };
    const pending = Promise.withResolvers<typeof frame & { focus: { editable: boolean; inputType: string } }>();
    let captureCount = 0;
    const invoke = vi.fn(async ({ arguments: args }: { arguments: Record<string, unknown> }) => {
      const data = args.op !== 'captureFrame' ? {} : {
        frame: captureCount++ === 0 ? await pending.promise : { ...frame, focus: { editable: true, inputType: 'email' } },
      };
      return { content: [{ type: 'json', value: { ok: true, ...data } }] };
    });
    const driver = new DesktopManagedBrowserDriver({ endpointTools: makeEndpointTools(invoke),
      endpointId: 'ep-electron-local', getConfig: () => BrowserConfigSchema.parse(undefined) });
    await driver.createSession('session');
    const handle = driver.getLiveHandle('session')!;
    const oldOwner = vi.fn();
    const nextOwner = vi.fn();
    const stopOld = await handle.startFocusProbe!(oldOwner);
    const stopCast = await handle.startScreencast(() => {});
    await stopOld();
    const stopNext = await driver.getLiveHandle('session')!.startFocusProbe!(nextOwner);
    try {
      pending.resolve({ ...frame, focus: { editable: true, inputType: 'password' } });
      await vi.waitFor(() => expect(nextOwner).toHaveBeenCalledWith({ editable: true, inputType: 'email' }));
      expect(nextOwner).toHaveBeenCalledOnce();
      expect(oldOwner).not.toHaveBeenCalled();
    } finally {
      await stopNext();
      await stopCast();
      await driver.closeSession('session');
    }
  });

  it('selects native DesktopManagedBrowserDriver automatically inside Electron for default built-in browser', async () => {
    process.env.XOPC_SERVICE_MARKER = 'electron';
    const endpoints = makeEndpointTools();
    const cfg = BrowserConfigSchema.parse(undefined);
    expect(cfg.driver).toEqual({ kind: 'playwright', headless: true });
    expect(findDesktopManagedBrowserEndpoint(endpoints)).toBe('ep-electron-local');

    const driver = await createBrowserDriver(cfg, endpoints, {
      getConversationId: () => 'conv-electron-1',
    });
    expect(driver).toBeInstanceOf(DesktopManagedBrowserDriver);
    expect(driver.kind).toBe('desktop');

    expect(await checkBrowserReadiness({ browser: cfg } as any, { desktopManagedConnected: true })).toBeNull();
  });

  it('forwards session lifecycle, navigate/extract actions, and Mobile/Web live screencast handle over desktop endpoint', async () => {
    const invoke = vi.fn(async ({ arguments: req }: { arguments: Record<string, unknown> }) => {
      if (req.op === 'createSession' || req.op === 'closeSession' || req.op === 'dispatchInput') {
        return { content: [{ type: 'json', value: { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true } }] };
      }
      if (req.op === 'action') {
        return {
          content: [{
            type: 'json',
            value: {
              version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
              ok: true,
              result: {
                ok: true,
                receipt: {
                  action: 'navigate',
                  risk: 'read',
                  durationMs: 12,
                  verified: true,
                  observation: {
                    sessionId: String(req.sessionId),
                    tabId: 'tab-native-1',
                    revision: 1,
                    documentId: 'doc-1',
                    url: 'http://localhost:3100/zh',
                    title: 'xopc · AI 助理',
                    nodes: [],
                    changes: { added: [], changed: [], removed: [] },
                  },
                },
              },
            },
          }],
        };
      }
      if (req.op === 'captureFrame') {
        return {
          content: [{
            type: 'json',
            value: {
              version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
              ok: true,
              frame: {
                data: Buffer.from('jpeg-bytes').toString('base64'),
                mimeType: 'image/jpeg',
                width: 1440,
                height: 900,
                url: 'http://localhost:3100/zh',
                title: 'xopc · AI 助理',
              },
            },
          }],
        };
      }
      throw new Error(`Unexpected op ${String(req.op)}`);
    });

    const endpoints = makeEndpointTools(invoke);
    const driver = new DesktopManagedBrowserDriver({
      endpointTools: endpoints,
      endpointId: 'ep-electron-local',
      getConfig: () => BrowserConfigSchema.parse(undefined),
      getConversationId: () => 'conv-42',
    });

    await driver.createSession('sess-1');
    const nav = await driver.navigate('sess-1', { action: 'navigate', url: 'http://localhost:3100/zh' });
    expect(nav.ok).toBe(true);

    const liveHandle = driver.getLiveHandle('sess-1');
    expect(liveHandle).toBeDefined();
    expect(liveHandle?.getUrl()).toBe('http://localhost:3100/zh');
    await liveHandle?.dispatchInput({ kind: 'key', key: 'Enter' });

    await driver.closeSession('sess-1');
    expect(invoke.mock.calls.map(([c]) => c.arguments.op)).toEqual([
      'createSession',
      'action',
      'dispatchInput',
      'closeSession',
    ]);
    expect(invoke.mock.calls[0]?.[0].arguments.conversationId).toBe('conv-42');
  });

  it('falls back from disconnected extension driver to DesktopManagedBrowserDriver inside Electron when allowElectronFallback is enabled', async () => {
    process.env.XOPC_SERVICE_MARKER = 'electron';
    const endpoints = makeEndpointTools();
    const cfg = BrowserConfigSchema.parse({ driver: { kind: 'extension' } });

    const fallbackDriver = await createBrowserDriver(cfg, endpoints, {
      allowElectronFallback: true,
      getConversationId: () => 'conv-fallback-1',
    });
    expect(fallbackDriver).toBeInstanceOf(DesktopManagedBrowserDriver);
    expect(fallbackDriver.kind).toBe('desktop');

    // Without allowElectronFallback (e.g. explicit Chrome tab binding or connection test), stays on ExtensionDriver.
    const strictDriver = await createBrowserDriver(cfg, endpoints);
    expect(strictDriver).toBeInstanceOf(ExtensionDriver);
    expect(strictDriver.kind).toBe('extension');
  });

  it('prefers a connected Chrome extension over the built-in WebContentsView unless builtin is explicitly requested', async () => {
    process.env.XOPC_SERVICE_MARKER = 'electron';
    const desktopEndpoint = {
      endpointId: 'ep-electron-local',
      kind: 'desktop' as const,
      localTransport: true,
      lastHeartbeatAt: Date.now(),
      tools: [{ descriptor: DESKTOP_MANAGED_BROWSER_DESCRIPTOR, revision: 'rev-1' }],
    };
    const chromeEndpoint = {
      endpointId: 'ep-chrome-1',
      kind: 'browser' as const,
      lastHeartbeatAt: Date.now(),
      tools: [{ descriptor: { name: BROWSER_CONTROL_ENDPOINT_TOOL_NAME }, revision: 'rev-chrome' }],
    };
    const endpoints = {
      registry: {
        list: () => [desktopEndpoint, chromeEndpoint],
        get: (id: string) => [desktopEndpoint, chromeEndpoint].find((ep) => ep.endpointId === id),
        getTool: (id: string, name: string) => [desktopEndpoint, chromeEndpoint]
          .find((ep) => ep.endpointId === id)
          ?.tools.find((tool) => tool.descriptor.name === name),
      },
      invocations: { invoke: vi.fn() },
    } as any;

    const extCfg = BrowserConfigSchema.parse({ driver: { kind: 'extension' } });
    const extDriver = await createBrowserDriver(extCfg, endpoints, {
      allowElectronFallback: true,
      preferConnectedExtension: true,
    });
    expect(extDriver).toBeInstanceOf(ExtensionDriver);
    expect(extDriver.kind).toBe('extension');

    // Default playwright config also prefers a connected Chrome extension in auto mode.
    const defaultCfg = BrowserConfigSchema.parse(undefined);
    const autoDriver = await createBrowserDriver(defaultCfg, endpoints, {
      allowElectronFallback: true,
      preferConnectedExtension: true,
    });
    expect(autoDriver).toBeInstanceOf(ExtensionDriver);
    expect(autoDriver.kind).toBe('extension');

    // Explicit builtin requests (preferConnectedExtension: false) still use DesktopManagedBrowserDriver.
    const forcedBuiltin = await createBrowserDriver(defaultCfg, endpoints, {
      allowElectronFallback: true,
      preferConnectedExtension: false,
      extensionConnected: false,
    });
    expect(forcedBuiltin).toBeInstanceOf(DesktopManagedBrowserDriver);
    expect(forcedBuiltin.kind).toBe('desktop');

    // Explicit Chrome bindings use the attached-extension runtime, which never sets allowElectronFallback.
    const attached = await createBrowserDriver(extCfg, endpoints, {});
    expect(attached).toBeInstanceOf(ExtensionDriver);
  });

  it('matches the endpoint tool outputSchema content-array contract and omits undefined arguments for canonicalJson', async () => {
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    const validateInput = ajv.compile(DESKTOP_MANAGED_BROWSER_DESCRIPTOR.inputSchema);
    const validateOutput = ajv.compile(DESKTOP_MANAGED_BROWSER_DESCRIPTOR.outputSchema);

    const invoke = vi.fn(async ({ arguments: req }: { arguments: Record<string, unknown> }) => {
      expect(() => canonicalJson(req)).not.toThrow();
      expect(validateInput(req)).toBe(true);
      const content = [{
        type: 'json' as const,
        value: {
          version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
          ok: true,
          ...(req.op === 'action' ? {
            result: {
              ok: true,
              receipt: {
                action: 'scroll',
                risk: 'read',
                durationMs: 5,
                verified: true,
              },
            },
          } : {}),
        },
      }];
      expect(validateOutput(content)).toBe(true);
      return { content };
    });

    const endpoints = makeEndpointTools(invoke);
    const driver = new DesktopManagedBrowserDriver({
      endpointTools: endpoints,
      endpointId: 'ep-electron-local',
      getConfig: () => BrowserConfigSchema.parse(undefined),
      getConversationId: () => undefined,
    });

    await driver.createSession('sess-no-conv');
    const scrolled = await driver.perform('sess-no-conv', {
      action: 'scroll',
      revision: 1,
      deltaY: 500,
      ref: undefined,
    });
    expect(scrolled.ok).toBe(true);
  });

  it('skips empty captureFrame payloads and emits the first non-empty JPEG frame', async () => {
    let calls = 0;
    const invoke = vi.fn(async ({ arguments: req }: { arguments: Record<string, unknown> }) => {
      if (req.op === 'createSession' || req.op === 'closeSession') {
        return { content: [{ type: 'json', value: { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true } }] };
      }
      if (req.op === 'captureFrame') {
        calls += 1;
        return {
          content: [{
            type: 'json',
            value: {
              version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
              ok: true,
              frame: {
                data: calls === 1 ? '' : Buffer.from('valid-jpeg').toString('base64'),
                mimeType: 'image/jpeg',
                width: 1280,
                height: 720,
                url: 'https://example.test/',
                title: 'Example',
              },
            },
          }],
        };
      }
      throw new Error(`Unexpected op ${String(req.op)}`);
    });

    const driver = new DesktopManagedBrowserDriver({
      endpointTools: makeEndpointTools(invoke),
      endpointId: 'ep-electron-local',
      getConfig: () => BrowserConfigSchema.parse(undefined),
    });
    await driver.createSession('sess-empty');
    const frames: Uint8Array[] = [];
    const stop = await driver.getLiveHandle('sess-empty')!.startScreencast((frame) => {
      frames.push(frame.bytes);
    });
    try {
      await vi.waitFor(() => expect(frames).toHaveLength(1));
      expect(Buffer.from(frames[0]!).toString('utf8')).toBe('valid-jpeg');
    } finally {
      await stop();
      await driver.closeSession('sess-empty');
    }
  });

  it('supports setViewportPreset and validates new viewport/publisher ops against DESKTOP_MANAGED_BROWSER_DESCRIPTOR', async () => {
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    const validateInput = ajv.compile(DESKTOP_MANAGED_BROWSER_DESCRIPTOR.inputSchema);
    const validateOutput = ajv.compile(DESKTOP_MANAGED_BROWSER_DESCRIPTOR.outputSchema);

    const invoke = vi.fn(async ({ arguments: req }: { arguments: Record<string, unknown> }) => {
      expect(validateInput(req)).toBe(true);
      const value = req.op === 'setViewportPreset'
        ? {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            ok: true,
            viewport: req.preset === 'mobile'
              ? { width: 390, height: 844, dpr: 2, preset: 'mobile' }
              : { width: 1280, height: 720, dpr: 1, preset: 'desktop' },
          }
        : { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true };
      const content = [{ type: 'json' as const, value }];
      expect(validateOutput(content)).toBe(true);
      return { content };
    });

    const driver = new DesktopManagedBrowserDriver({
      endpointTools: makeEndpointTools(invoke),
      endpointId: 'ep-electron-local',
      getConfig: () => BrowserConfigSchema.parse(undefined),
    });

    await driver.createSession('sess-vp', { viewportPreset: 'mobile' });
    const handle = driver.getLiveHandle('sess-vp')!;
    expect(handle.getViewport()).toMatchObject({ width: 390, height: 844, dpr: 2, preset: 'mobile', version: 1 });
    expect(typeof handle.createWebRtcPublisher).toBe('function');

    const next = await handle.setViewportPreset!('desktop');
    expect(next).toMatchObject({ width: 1280, height: 720, dpr: 1, preset: 'desktop', version: 2 });

    expect(validateInput({
      version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
      op: 'openPublisherPage',
      sessionId: 'sess-vp',
      publisherId: 'pub-1',
      url: 'http://127.0.0.1:45678/?token=0123456789abcdef',
    })).toBe(true);
    expect(validateInput({
      version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
      op: 'closePublisherPage',
      sessionId: 'sess-vp',
      publisherId: 'pub-1',
    })).toBe(true);
    expect(validateInput({
      version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
      op: 'captureRegion',
      sessionId: 'sess-vp',
      region: { x: 10, y: 20, width: 320, height: 240 },
    })).toBe(true);
  });

  it('supports captureRegion for 2-stage zoom grounding on Electron managed browser', async () => {
    const invoke = vi.fn(async ({ arguments: req }: { arguments: Record<string, unknown> }) => {
      if (req.op === 'captureRegion') {
        const region = req.region as { width: number; height: number };
        return {
          content: [{
            type: 'json',
            value: {
              version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
              ok: true,
              frame: {
                data: Buffer.from('cropped-jpeg').toString('base64'),
                mimeType: 'image/jpeg',
                width: region.width,
                height: region.height,
                url: 'https://example.com',
                title: 'Example',
              },
            },
          }],
        };
      }
      return { content: [{ type: 'json', value: { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true } }] };
    });

    const driver = new DesktopManagedBrowserDriver({
      endpointTools: makeEndpointTools(invoke),
      endpointId: 'ep-electron-local',
      getConfig: () => BrowserConfigSchema.parse(undefined),
    });

    const regionShot = await driver.captureRegion('sess-crop', { x: 40, y: 60, width: 300, height: 200 });
    expect(regionShot).toEqual({
      mimeType: 'image/jpeg',
      data: Buffer.from('cropped-jpeg').toString('base64'),
      width: 300,
      height: 200,
    });
  });
});
