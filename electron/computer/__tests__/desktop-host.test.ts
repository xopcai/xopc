import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RealtimeEndpointBinding } from '@xopcai/realtime-client';

const state = vi.hoisted(() => ({
  saved: undefined as string | undefined,
  visible: true,
  language: 'zh' as 'en' | 'zh',
  dialog: vi.fn(),
  write: vi.fn(),
  atomicWrite: vi.fn(),
  compatibility: vi.fn(),
  clients: [] as Array<{ binding: RealtimeEndpointBinding; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }>,
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '/fixture', getPath: () => '/fixture', getVersion: () => 'test' },
  clipboard: {}, shell: {}, dialog: { showMessageBox: state.dialog },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
  systemPreferences: { isTrustedAccessibilityClient: () => true, getMediaAccessStatus: () => 'granted' },
}));
vi.mock('node:fs/promises', () => ({
  readFile: async () => { if (state.saved) return state.saved; throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
  writeFile: state.write, stat: vi.fn(), mkdir: vi.fn(),
}));
vi.mock('../../../src/infra/write-file-atomic.js', () => ({ writeTextAtomic: state.atomicWrite }));
vi.mock('../../ipc/system-settings-ipc.js', () => ({ showEndpointNotification: vi.fn(), getElectronShellLanguage: () => state.language }));
vi.mock('../../ipc/file-ipc.js', () => ({ MIME_TYPE_BY_EXTENSION: {} }));
vi.mock('../native-hcu-driver.js', () => ({ NativeHcuDriver: class {
  async discover(query: string) {
    return [
      { appId: 'com.example.Notes', name: 'Notes', running: true },
      { appId: 'com.example.Editor', name: 'Editor', running: true },
    ].filter(app => !query || app.name.includes(query));
  }
  async resolveTarget(appId = 'com.example.Notes') {
    const id = appId === 'com.example.Notes' ? 1 : 2;
    return { appId, pid: id, processIdentity: `${id}:1`, windowId: String(id), width: 800, height: 600, geometryRevision: '1' };
  }
  async observe() { return { target: await this.resolveTarget(), summary: 'Notes', stateDigest: 'stable', layoutDigest: 'stable', focusedEditableRef: 'e1', image: new Uint8Array([1]), mimeType: 'image/png', imageWidth: 800, imageHeight: 600 }; }
  async perform() {}
  async stop() {}
} }));
vi.mock('../../gateway-compatibility.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../gateway-compatibility.js')>(),
  assertGatewayCompatibility: state.compatibility,
}));
vi.mock('@xopcai/realtime-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@xopcai/realtime-client')>(), RealtimeClient: class {
  binding!: RealtimeEndpointBinding;
  connect = vi.fn();
  disconnect = vi.fn(() => this.binding.onDisconnected?.());
  constructor() { state.clients.push(this); }
  setEndpoint(binding: RealtimeEndpointBinding) { this.binding = binding; }
} }));

import { DesktopEndpointHost, resolveComputerDriverPath } from '../desktop-host.js';
import { RealtimeConnectionError } from '@xopcai/realtime-client';

describe('computer driver paths', () => {
  it('resolves Windows executable names and self-owned Rust driver release builds', () => {
    expect(resolveComputerDriverPath({ platform: 'win32', arch: 'x64', packaged: false, resourcesPath: '/resources', mainDir: '/workspace/out/main' }))
      .toBe(join('/workspace', 'native/xopc-desktop-driver/target/release/xopc-desktop-driver.exe'));
    expect(resolveComputerDriverPath({ platform: 'win32', packaged: true, resourcesPath: '/resources', mainDir: '/unused' }))
      .toBe(join('/resources', 'bin/xopc-desktop-driver.exe'));
  });
  it('resolves development Rust release binary relative to the bundled main entry', () => {
    expect(resolveComputerDriverPath({ platform: 'darwin', packaged: false, resourcesPath: '/electron/Resources', mainDir: '/workspace/out/main' }))
      .toBe(join('/workspace', 'native/xopc-desktop-driver/target/release/xopc-desktop-driver'));
  });

  it('resolves packaged resources outside app.asar, independent of the development build', () => {
    expect(resolveComputerDriverPath({ platform: 'darwin', packaged: true, resourcesPath: '/Applications/xopc.app/Contents/Resources',
      mainDir: '/Applications/xopc.app/Contents/Resources/app.asar/out/main' }))
      .toBe(join('/Applications/xopc.app/Contents/Resources', 'bin/xopc-desktop-driver'));
    expect(resolveComputerDriverPath({ packaged: true, resourcesPath: '/release', mainDir: '/unused', platform: 'linux' }))
      .toBe(join('/release', 'bin/xopc-desktop-driver'));
  });
});

const hosts: DesktopEndpointHost[] = [];
function host() {
  const value = new DesktopEndpointHost({ connection: () => ({ port: 1, token: 'fixture' }), window: () => ({
    isDestroyed: () => false, isVisible: () => state.visible, isMinimized: () => false, isFocused: () => true,
    isVisibleOnAllWorkspaces: () => false, setVisibleOnAllWorkspaces: vi.fn(), isFullScreen: () => false, setFullScreen: vi.fn(),
  }) as any });
  hosts.push(value); return value;
}
const revoked = () => Response.json({ error: { code: 'PRINCIPAL_REVOKED' } }, { status: 403 });
it('contains background cleanup failures when visibility revokes a driver', async () => {
  const desktop = host(); state.visible = false;
  const stop = vi.spyOn(desktop.broker, 'stop').mockRejectedValueOnce(new Error('COMPUTER_DRIVER_CLEANUP_UNCONFIRMED'));
  desktop.visibilityChanged(); await Promise.resolve(); await Promise.resolve();
  expect(desktop.snapshot().error).toBe('COMPUTER_DRIVER_CLEANUP_UNCONFIRMED');
  stop.mockRestore();
});
beforeEach(() => {
  state.compatibility.mockResolvedValue(undefined);
  state.language = 'zh';
  state.saved = undefined; state.visible = true; state.clients = [];
  state.write.mockImplementation(async (_path, data) => { state.saved = data; });
  state.atomicWrite.mockImplementation(async (_path, data) => { state.saved = data; });
  state.dialog.mockResolvedValue({ response: 0 });
});
afterEach(async () => {
  await Promise.all(hosts.splice(0).map(h => h.close()));
  vi.unstubAllGlobals(); vi.resetAllMocks();
});

describe('local computer control', () => {
  it('stops the lease when access to a non-active bound app is revoked', async () => {
    const desktop = host();
    await desktop.setComputerAppAccess('com.example.Notes', true);
    await desktop.setComputerAppAccess('com.example.Editor', true);
    const discovered = await desktop.broker.command({ op: 'discover', sessionId: 'd', owner: 'owner', query: '' });
    const notes = discovered.apps!.find(app => app.name === 'Notes')!;
    const editor = discovered.apps!.find(app => app.name === 'Editor')!;
    await desktop.broker.command({ op: 'open', sessionId: 's', owner: 'owner', appRef: notes.appRef,
      mode: 'observe', prepare: false, model: { modelRef: 'ali/gui', profile: 'gui-plus-2026-02-26', origin: 'https://example.com', runtimeLocation: 'local' } });
    await desktop.broker.command({ op: 'add_window', sessionId: 's', owner: 'owner', appRef: editor.appRef, prepare: false });
    expect(desktop.broker.snapshot().appId).toBe('com.example.Editor');
    await desktop.setComputerAppAccess('com.example.Notes', false);
    expect(desktop.broker.snapshot().status).toBe('stopped');
  });
  it('admits a discovered app in all-app mode and stops an unlisted active app when disabled', async () => {
    const desktop = host();
    expect((await desktop.setComputerAllAppAccess(true)).allowAllApps).toBe(true);
    const discovered = await desktop.broker.command({ op: 'discover', sessionId: 'd', owner: 'owner', query: 'Notes' });
    await desktop.broker.command({ op: 'open', sessionId: 's', owner: 'owner', appRef: discovered.apps![0].appRef,
      mode: 'control', prepare: false, model: { modelRef: 'ali/gui', profile: 'gui-plus-2026-02-26', origin: 'https://example.com', runtimeLocation: 'local' } });
    await vi.waitFor(() => expect(desktop.broker.snapshot().status).toBe('ready'));
    expect((await desktop.computerAccess()).appsBusy).toBe(true);
    expect((await desktop.setComputerAllAppAccess(false)).allowAllApps).toBe(false);
    expect(desktop.broker.snapshot().status).toBe('stopped');
  });
  it('keeps local access settings available when app discovery fails', async () => {
    const desktop = host();
    vi.spyOn(desktop.broker, 'listAppsForSettings').mockRejectedValue(new Error('COMPUTER_DRIVER_OFFLINE'));
    expect(await desktop.computerAccess()).toMatchObject({ allowAllApps: false, appsUnavailable: true, apps: [] });
    expect(await desktop.setComputerAllAppAccess(true)).toMatchObject({ allowAllApps: true, appsUnavailable: true });
  });
  it('uses a settings grant for the app and revokes an active lease without action dialogs', async () => {
    const desktop = host();
    const initial = await desktop.computerAccess();
    expect(initial).toMatchObject({ authorizedAppIds: [] });
    expect(initial.apps).toEqual(expect.arrayContaining([expect.objectContaining({ appId: 'com.example.Notes' })]));
    const discovered = await desktop.broker.command({ op: 'discover', sessionId: 'd', owner: 'owner', query: 'Notes' });
    const open = () => desktop.broker.command({ op: 'open', sessionId: 's', owner: 'owner', appRef: discovered.apps![0].appRef,
      mode: 'control', prepare: false, model: { modelRef: 'ali/gui', profile: 'gui-plus-2026-02-26', origin: 'https://example.com', runtimeLocation: 'local' } });
    await open();
    await vi.waitFor(() => expect(desktop.broker.snapshot().status).toBe('stopped'));
    expect(desktop.broker.snapshot().errorCode).toBe('COMPUTER_APP_NOT_AUTHORIZED');
    await desktop.setComputerAppAccess('com.example.Notes', true);
    await open();
    await vi.waitFor(() => expect(desktop.broker.snapshot().status).toBe('ready'));
    const observed = await desktop.broker.command({ op: 'observe', sessionId: 's', owner: 'owner' });
    const command = { op: 'act' as const, sessionId: 's', owner: 'owner', envelope: { actionId: 'a1', sessionId: 's',
      observationId: observed.observation!.id, brokerEpoch: observed.brokerEpoch, generation: observed.generation,
      grantId: observed.grantId!, deadlineAt: Date.now() + 60_000,
      action: { kind: 'click' as const, point: { x: 10, y: 10 }, button: 'left' as const, count: 1 as const } } };
    expect((await desktop.broker.command(command)).receipt?.dispatch).toBe('completed');
    expect(state.dialog).not.toHaveBeenCalled();
    await desktop.setComputerAppAccess('com.example.Notes', false);
    expect(desktop.broker.snapshot().status).toBe('stopped');
  });
  it('reports incompatible gateways without registering or endlessly retrying', async () => {
    vi.useFakeTimers();
    state.compatibility.mockRejectedValue(new RealtimeConnectionError('GATEWAY_PROTOCOL_INCOMPATIBLE', false));
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    try {
      const desktop = host();
      await desktop.start();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(desktop.snapshot().error).toContain('版本不兼容');
      expect(state.compatibility).toHaveBeenCalledTimes(1);
      expect(request).not.toHaveBeenCalled();
      expect(state.clients).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });
  it('stops the current session and permits a new task without manual resume', async () => {
    const desktop = host();
    await desktop.setComputerAllAppAccess(true);
    const discovered = await desktop.broker.command({ op: 'discover', sessionId: 'd', owner: 'owner', query: 'Notes' });
    const open = (sessionId: string) => desktop.broker.command({ op: 'open', sessionId, owner: 'owner',
      appRef: discovered.apps![0].appRef, mode: 'control', prepare: false, model: {
        modelRef: 'ali/gui', profile: 'gui-plus-2026-02-26', origin: 'https://example.com', runtimeLocation: 'local',
      } });
    await open('first');
    await vi.waitFor(() => expect(desktop.broker.snapshot().status).toBe('ready'));
    await desktop.stopControl();
    expect(desktop.broker.snapshot().status).toBe('stopped');
    await expect(desktop.broker.command({ op: 'observe', sessionId: 'first', owner: 'owner' })).rejects.toThrow('COMPUTER_GRANT_REVOKED');
    state.visible = false;
    await expect(open('second')).rejects.toThrow('LOCAL_UI_REQUIRED');
    state.visible = true;
    await open('second');
    await vi.waitFor(() => expect(desktop.broker.snapshot().status).toBe('ready'));
    expect(state.dialog).not.toHaveBeenCalled();
  });
});

describe('desktop principal reenrollment', () => {
  it('stays revoked until explicit native consent, then replaces the identity and publishes a new claim', async () => {
    const fetch = vi.fn().mockImplementation(revoked); vi.stubGlobal('fetch', fetch);
    const desktop = host(); await desktop.start();
    const previous = JSON.parse(state.saved!);
    expect(desktop.snapshot()).toMatchObject({ connected: false, reenrollmentRequired: true });
    await desktop.start();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(state.dialog).not.toHaveBeenCalled();
    let decide!: (answer: { response: number }) => void;
    state.dialog.mockImplementation(() => new Promise(resolve => { decide = resolve; }));
    const pending = desktop.reenroll();
    await desktop.reenroll();
    expect(state.dialog).toHaveBeenCalledTimes(1);
    expect(state.dialog.mock.calls[0][1]).toMatchObject({ defaultId: 0, cancelId: 0 });
    expect(state.atomicWrite).not.toHaveBeenCalled();
    fetch.mockImplementation(async () => Response.json({ ok: true }));
    decide({ response: 1 }); await pending;
    const next = JSON.parse(state.saved!);
    expect(next.principalId).not.toBe(previous.principalId);
    expect(next.publicKey).not.toBe(previous.publicKey);
    expect(state.atomicWrite).toHaveBeenCalledWith(join('/fixture', 'desktop-endpoint-identity.json'), expect.any(String), { mode: 0o600 });
    const client = state.clients[0];
    const hello = await client.binding.createHello();
    expect(hello.principalId).toBe(next.principalId);
    client.binding.onReady!({ endpointId: hello.endpointId, turnToken: 'new-turn-token' } as any);
    expect(desktop.snapshot()).toMatchObject({ connected: true, reenrollmentRequired: false, claim: { token: 'new-turn-token' }, session: { status: 'idle' } });
  });

  it('keeps the revoked key after cancellation and allows an explicit retry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(revoked));
    const desktop = host(); await desktop.start(); const previous = state.saved;
    await desktop.reenroll(); await desktop.reenroll();
    expect(state.dialog).toHaveBeenCalledTimes(2);
    expect(state.atomicWrite).not.toHaveBeenCalled();
    expect(state.saved).toBe(previous);
    expect(desktop.snapshot().reenrollmentRequired).toBe(true);
    expect(state.clients).toHaveLength(0);
  });

  it('detects revocation on reconnect and stops the old connection before reenrollment', async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json({ ok: true })); vi.stubGlobal('fetch', fetch);
    const desktop = host(); await desktop.start(); const client = state.clients[0];
    client.binding.onReady!({ endpointId: 'old', turnToken: 'old-turn-token' } as any);
    expect(desktop.snapshot().connected).toBe(true);
    fetch.mockImplementation(revoked);
    await expect(client.binding.createHello()).rejects.toThrow('403');
    expect(client.disconnect).toHaveBeenCalledOnce();
    expect(desktop.snapshot()).toMatchObject({ connected: false, reenrollmentRequired: true });
    client.binding.onReady!({ endpointId: 'old', turnToken: 'late-turn-token' } as any);
    expect(desktop.snapshot().claim).toBeUndefined();
  });

  it.each(['cancelled-on-close', 'hidden'] as const)('never rotates after %s during confirmation', async reason => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(revoked));
    const desktop = host(); await desktop.start();
    let decide!: (answer: { response: number }) => void;
    state.dialog.mockImplementation(() => new Promise(resolve => { decide = resolve; }));
    const pending = desktop.reenroll();
    if (reason === 'hidden') state.visible = false; else await desktop.close();
    decide({ response: 1 }); await pending;
    expect(state.atomicWrite).not.toHaveBeenCalled();
    expect(state.clients).toHaveLength(0);
  });

  it('does not offer identity rotation for an unrelated authorization failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 403 })));
    const desktop = host(); await desktop.start(); await desktop.reenroll();
    expect(desktop.snapshot().reenrollmentRequired).toBe(false);
    expect(state.dialog).not.toHaveBeenCalled();
    expect(state.atomicWrite).not.toHaveBeenCalled();
  });
});
