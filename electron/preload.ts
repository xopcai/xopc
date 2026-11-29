import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { ComputerPreviewFrame, ComputerPreviewState, ComputerPreviewPreset } from '@xopcai/computer-control-contract';

const computerPreviewPorts = new Map<string, { port?: MessagePort; subscriptionId?: string;
  receive(message: ComputerPreviewState | ComputerPreviewFrame): Promise<void> | void }>();
ipcRenderer.on('computer-preview:port', (event, data: { requestId: string }) => {
  const entry = computerPreviewPorts.get(data?.requestId);
  const port = event.ports[0];
  if (!entry || !port) { port?.close(); return; }
  entry.port = port;
  port.addEventListener('close', () => { computerPreviewPorts.delete(data.requestId); entry.port = undefined; });
  port.onmessage = async event => {
    const message = event.data as ComputerPreviewFrame | ComputerPreviewState;
    try { await entry.receive(message); } catch { /* A presentation error must not stall the capture acknowledgement. */ }
    finally { if ('sequence' in message) port.postMessage({ kind: 'ack', streamEpoch: message.streamEpoch, sequence: message.sequence }); }
  };
  port.start();
});

const computerPreview = {
  current: (conversationId: string) => ipcRenderer.invoke('computer-preview:current', conversationId),
  onState: (callback: (state: ComputerPreviewState) => void) => {
    const listener = (_event: unknown, state: ComputerPreviewState) => callback(state);
    ipcRenderer.on('computer-preview:state', listener);
    return () => ipcRenderer.removeListener('computer-preview:state', listener);
  },
  subscribe: async (input: { conversationId: string; runId?: string; preset: 'compact' | 'expanded' },
    receive: (message: ComputerPreviewState | ComputerPreviewFrame) => Promise<void> | void) => {
    const requestId = crypto.randomUUID();
    const entry = { receive } as { port?: MessagePort; subscriptionId?: string; receive: typeof receive };
    computerPreviewPorts.set(requestId, entry);
    try {
      const result = await ipcRenderer.invoke('computer-preview:subscribe', input, requestId);
      entry.subscriptionId = result.subscriptionId;
      return result as { subscriptionId: string };
    } catch (error) { entry.port?.close(); computerPreviewPorts.delete(requestId); throw error; }
  },
  setPreset: (id: string, preset: ComputerPreviewPreset) => ipcRenderer.invoke('computer-preview:preset', id, preset),
  unsubscribe: async (id: string) => {
    for (const [key, entry] of computerPreviewPorts) if (entry.subscriptionId === id) {
      computerPreviewPorts.delete(key); entry.port?.close();
    }
    await ipcRenderer.invoke('computer-preview:unsubscribe', id);
  },
  stopControl: (id: string) => ipcRenderer.invoke('computer-preview:stop-control', id),
};

import type { StartupProgressDetail } from './startup-progress.js';

const menuNavigationListeners = new Set<(path: string) => void>();
let pendingMenuNavigation: string | null = null;

ipcRenderer.on("menu:navigate", (_event, path: unknown) => {
  if (typeof path !== "string" || !path.startsWith("/")) return;
  if (menuNavigationListeners.size === 0) {
    pendingMenuNavigation = path;
    return;
  }
  for (const listener of menuNavigationListeners) listener(path);
});

function notifyPreload(
  channel: "preload:ready" | "preload:dom-content-loaded",
): void {
  try {
    ipcRenderer.send(channel, { href: window.location.href });
  } catch {
    /* main process may not have registered diagnostics yet */
  }
}

contextBridge.exposeInMainWorld("electronAPI", {
  intake: {
    list: () => ipcRenderer.invoke('intake:list'),
    read: (id: string, itemId: string) => ipcRenderer.invoke('intake:read', id, itemId),
    target: (id: string, scope: string, conversationId: string) => ipcRenderer.invoke('intake:target', id, scope, conversationId),
    remove: (id: string) => ipcRenderer.invoke('intake:remove', id),
    release: (id: string, scope: string) => ipcRenderer.invoke('intake:release', id, scope),
    onChanged: (callback: () => void) => {
      ipcRenderer.on('intake:changed', callback);
      return () => ipcRenderer.removeListener('intake:changed', callback);
    },
  },
  browser: {
    ensure: (input: unknown) => ipcRenderer.invoke('browser:ensure', input),
    navigate: (id: string, url: string) => ipcRenderer.invoke('browser:navigate', id, url),
    command: (id: string, command: string) => ipcRenderer.invoke('browser:command', id, command),
    present: (id: string, bounds: unknown) => ipcRenderer.invoke('browser:present', id, bounds),
    close: (id: string) => ipcRenderer.invoke('browser:close', id),
    release: () => ipcRenderer.invoke('browser:release'),
    onEvent: (callback: (event: unknown) => void) => {
      const listener = (_event: unknown, value: unknown) => callback(value);
      ipcRenderer.on('browser:event', listener);
      return () => ipcRenderer.removeListener('browser:event', listener);
    },
  },
  computer: {
    preview: computerPreview,
    focusTarget: (conversationId: string, previewId: string) => ipcRenderer.invoke('computer:focus-target', conversationId, previewId),
    status: () => ipcRenderer.invoke('computer:status'),
    access: () => ipcRenderer.invoke('computer:access'),
    setAllAppAccess: (allowed: boolean) => ipcRenderer.invoke('computer:set-all-app-access', allowed),
    setAppAccess: (appId: string, allowed: boolean) => ipcRenderer.invoke('computer:set-app-access', appId, allowed),
    stop: () => ipcRenderer.invoke('computer:stop'),
    reenroll: () => ipcRenderer.invoke('computer:reenroll'),
  },
  clipboard: {
    writeText: (text: string) =>
      ipcRenderer.invoke("clipboard:write-text", text) as Promise<boolean>,
    readText: () =>
      ipcRenderer.invoke("clipboard:read-text") as Promise<string>,
  },
  shell: {
    openExternalUrl: (url: string) =>
      ipcRenderer.invoke("shell:open-external-url", url) as Promise<
        { ok: true } | { ok: false; error: string }
      >,
    openPath: (filePath: string) =>
      ipcRenderer.invoke("shell:open-path", filePath) as Promise<
        { ok: true } | { ok: false; error: string; code?: string }
      >,
    openFileResource: (fileResourceId: string) =>
      ipcRenderer.invoke("shell:open-file-resource", fileResourceId) as Promise<
        { ok: true } | { ok: false; error: string; code?: string }
      >,
    openTemporaryFile: (input: { fileName: string; data: Uint8Array }) =>
      ipcRenderer.invoke("shell:open-temporary-file", input) as Promise<
        { ok: true } | { ok: false; error: string; code?: string }
      >,
    showItemInFolder: (filePath: string) =>
      ipcRenderer.invoke("shell:show-item-in-folder", filePath) as Promise<{
        success: boolean;
      }>,
    showFileResourceInFolder: (fileResourceId: string) =>
      ipcRenderer.invoke("shell:show-file-resource-in-folder", fileResourceId) as Promise<{
        success: boolean;
        error?: string;
      }>,
    copyFileResourcePath: (fileResourceId: string) =>
      ipcRenderer.invoke("shell:copy-file-resource-path", fileResourceId) as Promise<
        { ok: true } | { ok: false; error: string; code?: string }
      >,
    trashFileResource: (fileResourceId: string) =>
      ipcRenderer.invoke("shell:trash-file-resource", fileResourceId) as Promise<
        { ok: true } | { ok: false; error: string; code?: string }
      >,
    chooseAppAndOpenPath: (filePath: string) =>
      ipcRenderer.invoke("shell:choose-app-and-open-path", filePath) as Promise<
        { ok: true } | { ok: false; error: string; code?: string }
      >,
    chooseAppAndOpenFileResource: (fileResourceId: string) =>
      ipcRenderer.invoke("shell:choose-app-and-open-file-resource", fileResourceId) as Promise<
        { ok: true; app?: { name: string; path: string; iconDataUrl?: string } } | { ok: false; error: string; code?: string }
      >,
    openPathWithApp: (filePath: string, appPath: string) =>
      ipcRenderer.invoke(
        "shell:open-path-with-app",
        filePath,
        appPath,
      ) as Promise<{ ok: true } | { ok: false; error: string; code?: string }>,
    openFileResourceWithApp: (fileResourceId: string, appPath: string) =>
      ipcRenderer.invoke(
        "shell:open-file-resource-with-app",
        fileResourceId,
        appPath,
      ) as Promise<{ ok: true } | { ok: false; error: string; code?: string }>,
    getRecentOpenWithApps: () =>
      ipcRenderer.invoke("shell:get-recent-open-with-apps") as Promise<
        Array<{
          name: string;
          path: string;
          platform: string;
          lastUsedAt: number;
        }>
      >,
    getOpenWithAppsForPath: (filePath: string) =>
      ipcRenderer.invoke(
        "shell:get-open-with-apps-for-path",
        filePath,
      ) as Promise<{
        recommended: Array<{
          iconDataUrl?: string;
          name: string;
          path: string;
          platform: string;
          source: "known";
        }>;
        recent: Array<{
          iconDataUrl?: string;
          name: string;
          path: string;
          platform: string;
          lastUsedAt: number;
        }>;
      }>,
    getOpenWithAppsForFileResource: (fileResourceId: string) =>
      ipcRenderer.invoke(
        "shell:get-open-with-apps-for-file-resource",
        fileResourceId,
      ) as Promise<{
        recommended: Array<{
          iconDataUrl?: string;
          name: string;
          path: string;
          platform: string;
          source: "known";
        }>;
        recent: Array<{
          iconDataUrl?: string;
          name: string;
          path: string;
          platform: string;
          lastUsedAt: number;
        }>;
      }>,
    clearRecentOpenWithApps: () =>
      ipcRenderer.invoke("shell:clear-recent-open-with-apps") as Promise<{
        ok: true;
      }>,
  },
  deviceFolders: {
    status: () => ipcRenderer.invoke("device-folders:status"),
    change: (input: unknown) => ipcRenderer.invoke("device-folders:change", input),
  },
  deviceCapabilities: {
    status: () => ipcRenderer.invoke("device-capabilities:status"),
    change: (input: unknown) => ipcRenderer.invoke("device-capabilities:change", input),
  },
  file: {
    readFile: (filePath: string) =>
      ipcRenderer.invoke("file:read", filePath) as Promise<string>,
    writeFile: (filePath: string, content: string) =>
      ipcRenderer.invoke("file:write", filePath, content) as Promise<{
        success: boolean;
      }>,
    listDirectory: (dirPath: string) =>
      ipcRenderer.invoke("file:list-dir", dirPath) as Promise<
        Array<{ name: string; path: string; isDirectory: boolean }>
      >,
    openDirectory: (options?: { defaultPath?: string }) =>
      ipcRenderer.invoke("file:open-dir-dialog", options) as Promise<
        string | null
      >,
    openFile: (options?: { defaultPath?: string; extensions?: string[] }) =>
      ipcRenderer.invoke("file:open-file-dialog", options) as Promise<
        string | null
      >,
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
    pickEndpointFile: () =>
      ipcRenderer.invoke("file:pick-endpoint-file") as Promise<{
        name: string;
        mimeType: string;
        size: number;
        dataBase64: string;
      } | null>,
    saveEndpointText: (input: { suggestedName: string; content: string }) =>
      ipcRenderer.invoke("file:save-endpoint-text", input) as Promise<
        { saved: true; name: string } | { saved: false }
      >,
    watchFile: (filePath: string, callback: (content: string) => void) => {
      const handler = (
        _: unknown,
        payload: { path: string; content: string },
      ) => {
        if (payload.path === filePath) callback(payload.content);
      };
      ipcRenderer.on("file:changed", handler);
      void ipcRenderer.invoke("file:watch", filePath);
    },
  },
  search: {
    ripgrep: (query: string, dirPath: string) =>
      ipcRenderer.invoke("search:ripgrep", query, dirPath) as Promise<
        Array<{
          filePath: string;
          lineNumber: number;
          lineContent: string;
          matchStart: number;
          matchEnd: number;
        }>
      >,
  },
  agent: {
    sendMessage: (message: string, conversationId: string) =>
      ipcRenderer.invoke("agent:send", message, conversationId) as Promise<{
        done: boolean;
        error?: string;
      }>,
    onStream: (callback: (chunk: string) => void) => {
      ipcRenderer.on("agent:stream-chunk", (_, chunk: string) =>
        callback(chunk),
      );
    },
  },
  terminal: {
    create: (input: { conversationId: string; transcriptId: string; terminalKey: string; cols: number; rows: number }) =>
      ipcRenderer.invoke('terminal:create', input),
    write: (terminalId: string, data: string) => ipcRenderer.send('terminal:write', terminalId, data),
    resize: (terminalId: string, cols: number, rows: number) =>
      ipcRenderer.invoke('terminal:resize', terminalId, cols, rows) as Promise<{ ok: true }>,
    dispose: (transcriptId: string, terminalKey: string) =>
      ipcRenderer.invoke('terminal:dispose', transcriptId, terminalKey) as Promise<{ ok: true }>,
    onData: (callback: (event: { terminalId: string; data: string; sequence: number }) => void) => {
      const handler = (_: unknown, event: { terminalId: string; data: string; sequence: number }) => callback(event);
      ipcRenderer.on('terminal:data', handler);
      return () => ipcRenderer.removeListener('terminal:data', handler);
    },
    onExit: (callback: (event: { terminalId: string; exitCode: number; signal: number }) => void) => {
      const handler = (_: unknown, event: { terminalId: string; exitCode: number; signal: number }) => callback(event);
      ipcRenderer.on('terminal:exit', handler);
      return () => ipcRenderer.removeListener('terminal:exit', handler);
    },
    onError: (callback: (event: { terminalId?: string; message: string }) => void) => {
      const handler = (_: unknown, event: { terminalId?: string; message: string }) => callback(event);
      ipcRenderer.on('terminal:error', handler);
      return () => ipcRenderer.removeListener('terminal:error', handler);
    },
  },
  understandingSources: {
    catalog: () => ipcRenderer.invoke('understanding-sources:catalog'),
    preview: (options?: { customNoteDirectories?: string[] }) =>
      ipcRenderer.invoke('understanding-sources:preview', options),
    collect: (sourceIds: string[], options?: { excludeIds?: string[]; customNoteDirectories?: string[] }) =>
      ipcRenderer.invoke('understanding-sources:collect', sourceIds, options),
  },
  startup: {
    onProgress: (callback: (detail: StartupProgressDetail) => void) => {
      const handler = (_: unknown, detail: StartupProgressDetail) => callback(detail);
      ipcRenderer.on('startup:progress', handler);
      return () => ipcRenderer.removeListener('startup:progress', handler);
    },
    getDiagnostic: () =>
      ipcRenderer.invoke("startup:get-diagnostic") as Promise<Record<
        string,
        unknown
      > | null>,
    copyDiagnostic: () =>
      ipcRenderer.invoke("startup:copy-diagnostic") as Promise<{
        ok: boolean;
        message?: string;
      }>,
    openDataDir: () =>
      ipcRenderer.invoke("startup:open-data-dir") as Promise<{
        ok: boolean;
        message?: string;
      }>,
    getUpdateStatus: () =>
      ipcRenderer.invoke("startup:get-update-status") as Promise<{
        state: string;
        version?: string;
        releaseNotes?: string;
        percent?: number;
        bytesPerSecond?: number;
        transferred?: number;
        total?: number;
        message?: string;
      }>,
    checkUpdate: () =>
      ipcRenderer.invoke("startup:check-update") as Promise<{
        ok: boolean;
        message?: string;
      }>,
    quitAndInstall: () =>
      ipcRenderer.invoke("startup:quit-and-install") as Promise<{
        ok: boolean;
        message?: string;
      }>,
    retryGateway: () =>
      ipcRenderer.invoke("startup:retry-gateway") as Promise<{
        ok: boolean;
        message?: string;
      }>,
    onUpdateStatusChanged: (
      callback: (status: {
        state: string;
        version?: string;
        releaseNotes?: string;
        percent?: number;
        bytesPerSecond?: number;
        transferred?: number;
        total?: number;
        message?: string;
      }) => void,
    ) => {
      const handler = (_: unknown, status: Record<string, unknown>) =>
        callback(status as never);
      ipcRenderer.on("updater:status-changed", handler);
      return () =>
        ipcRenderer.removeListener("updater:status-changed", handler);
    },
  },
  gateway: {
    connection: () => ipcRenderer.invoke('gateway:connection'),
    switchConnection: (input: { mode: 'local' | 'remote'; origin?: string; credential?: string }) => ipcRenderer.invoke('gateway:switch', input),
    discoverCloud: (input?: { platformUrl?: string }) => ipcRenderer.invoke('gateway:discover-cloud', input),
    connectCloud: (input?: { platformUrl?: string; credential?: string }) => ipcRenderer.invoke('gateway:connect-cloud', input),
    getCredential: () => ipcRenderer.invoke('gateway:get-credential') as Promise<string | undefined>,
    onExited: (
      callback: (detail: {
        code: number | null;
        signal: string | null;
      }) => void,
    ) => {
      const handler = (
        _: unknown,
        detail: { code: number | null; signal: string | null },
      ) => callback(detail);
      ipcRenderer.on("gateway:exited", handler);
      return () => ipcRenderer.removeListener("gateway:exited", handler);
    },
    restart: () =>
      ipcRenderer.invoke("gateway:restart") as Promise<{
        ok: boolean;
        message?: string;
        token?: string;
        port?: number;
      }>,
  },
  updater: {
    getStatus: () =>
      ipcRenderer.invoke("updater:get-status") as Promise<{
        state: string;
        version?: string;
        releaseNotes?: string;
        percent?: number;
        bytesPerSecond?: number;
        transferred?: number;
        total?: number;
        message?: string;
      }>,
    check: () =>
      ipcRenderer.invoke("updater:check") as Promise<{ ok: boolean }>,
    quitAndInstall: () =>
      ipcRenderer.invoke("updater:quit-and-install") as Promise<{
        ok: boolean;
      }>,
    onStatusChanged: (
      callback: (status: {
        state: string;
        version?: string;
        releaseNotes?: string;
        percent?: number;
        bytesPerSecond?: number;
        transferred?: number;
        total?: number;
        message?: string;
      }) => void,
    ) => {
      const handler = (_: unknown, status: Record<string, unknown>) =>
        callback(status as never);
      ipcRenderer.on("updater:status-changed", handler);
      return () =>
        ipcRenderer.removeListener("updater:status-changed", handler);
    },
  },
  platform: process.platform as "darwin" | "win32" | "linux",
  screenshot: ['darwin', 'win32', 'linux'].includes(process.platform) ? {
    start: (options?: { hideWindow?: boolean }) =>
      ipcRenderer.invoke('screenshot:start', options) as Promise<{ ok: boolean; reason?: string }>,
    getPreferences: () =>
      ipcRenderer.invoke('screenshot:get-prefs') as Promise<{ hideMainWindow: boolean }>,
    setPreferences: (patch: { hideMainWindow?: boolean }) =>
      ipcRenderer.invoke('screenshot:set-prefs', patch) as Promise<{ hideMainWindow: boolean }>,
    getHistory: () =>
      ipcRenderer.invoke('screenshot:get-history') as Promise<Array<{
        id: string;
        createdAt: number;
        width: number;
        height: number;
        action: 'copy' | 'save' | 'pin' | 'chat' | 'note';
        previewDataUrl: string;
      }>>,
    takePendingDeliveries: () =>
      ipcRenderer.invoke('screenshot:take-pending-deliveries') as Promise<Array<{
        id: string;
        createdAt: number;
        pngBase64: string;
        fileName: string;
        width: number;
        height: number;
        prompt?: string;
        targetMode: 'chat' | 'note';
      }>>,
    ackDelivery: (id: string) =>
      ipcRenderer.invoke('screenshot:ack-delivery', id) as Promise<{ ok: true }>,
    onDeliverToChat: (
      callback: (payload: {
        id: string;
        createdAt: number;
        pngBase64: string;
        fileName: string;
        width: number;
        height: number;
        prompt?: string;
        targetMode: 'chat' | 'note';
      }) => void,
    ) => {
      const handler = (_event: unknown, payload: Parameters<typeof callback>[0]) => callback(payload);
      ipcRenderer.on('screenshot:deliver-to-chat', handler);
      return () => ipcRenderer.removeListener('screenshot:deliver-to-chat', handler);
    },
  } : undefined,
  screenshotShortcut: ['darwin', 'win32', 'linux'].includes(process.platform) ? {
    get: () => ipcRenderer.invoke('screenshot-shortcut:get'),
    setRecording: (active: boolean) => ipcRenderer.invoke('screenshot-shortcut:record', active),
    set: (shortcut: string) => ipcRenderer.invoke('screenshot-shortcut:set', shortcut),
  } : undefined,
  voiceInputHotkey: {
    onEvent: (callback: (action: "press" | "release") => void) => {
      const handler = (_: unknown, action: "press" | "release") => callback(action);
      ipcRenderer.on("voice-input:hotkey", handler);
      return () => ipcRenderer.removeListener("voice-input:hotkey", handler);
    },
  },
  menu: {
    getModel: () =>
      ipcRenderer.invoke("menu:get-model") as Promise<
        Array<{
          id: string;
          label: string;
          items: Array<
            | { type: "separator" }
            | {
                type: "item";
                id: string;
                label: string;
                accelerator?: string;
                role?: string;
              }
          >;
        }>
      >,
    invoke: (id: string) =>
      ipcRenderer.invoke("menu:invoke", id) as Promise<
        { ok: true } | { ok: false; error: "UNKNOWN_MENU_ACTION" }
      >,
    onNavigate: (callback: (path: string) => void) => {
      menuNavigationListeners.add(callback);
      if (pendingMenuNavigation) {
        const path = pendingMenuNavigation;
        pendingMenuNavigation = null;
        callback(path);
      }
      return () => menuNavigationListeners.delete(callback);
    },
    onTogglePalette: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on("menu:toggle-palette", handler);
      return () => ipcRenderer.removeListener("menu:toggle-palette", handler);
    },
    onQuickCapture: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on("menu:quick-capture", handler);
      return () => ipcRenderer.removeListener("menu:quick-capture", handler);
    },
    onToggleSidebar: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on("menu:toggle-sidebar", handler);
      return () => ipcRenderer.removeListener("menu:toggle-sidebar", handler);
    },
    onHistoryNavigate: (callback: (delta: -1 | 1) => void) => {
      const handler = (_: unknown, delta: unknown) => {
        if (delta === -1 || delta === 1) callback(delta);
      };
      ipcRenderer.on("menu:history-navigate", handler);
      return () => ipcRenderer.removeListener("menu:history-navigate", handler);
    },
  },
  locale: {
    getLanguage: () =>
      ipcRenderer.invoke("electron-locale:get") as Promise<"en" | "zh">,
    setLanguage: (language: "en" | "zh") =>
      ipcRenderer.invoke("electron-locale:set", language) as Promise<{
        ok: true;
        language: "en" | "zh";
      }>,
    onChanged: (callback: (language: "en" | "zh") => void) => {
      const handler = (_: unknown, language: "en" | "zh") => callback(language);
      ipcRenderer.on("electron-locale:changed", handler);
      return () =>
        ipcRenderer.removeListener("electron-locale:changed", handler);
    },
  },
  theme: {
    getPreference: () =>
      ipcRenderer.invoke("electron-theme:get") as Promise<"light" | "dark" | "system">,
    setPreference: (theme: "light" | "dark" | "system") =>
      ipcRenderer.invoke("electron-theme:set", theme) as Promise<{
        ok: true;
        theme: "light" | "dark" | "system";
      }>,
  },
  cron: {
    setDisplaySleepPrevented: (enabled: boolean) =>
      ipcRenderer.invoke(
        "cron:set-prevent-display-sleep",
        enabled,
      ) as Promise<void>,
  },
  fullscreen: {
    enter: () => ipcRenderer.invoke("window:fullscreen-enter"),
    exit: () => ipcRenderer.invoke("window:fullscreen-exit"),
    toggle: () => ipcRenderer.invoke("window:fullscreen-toggle"),
    isFullscreen: () =>
      ipcRenderer.invoke("window:fullscreen-is") as Promise<boolean>,
    onChange: (callback: (isFullscreen: boolean) => void) => {
      const handler = (_: unknown, isFullscreen: boolean) =>
        callback(isFullscreen);
      ipcRenderer.on("window:fullscreen-changed", handler);
      return () =>
        ipcRenderer.removeListener("window:fullscreen-changed", handler);
    },
  },
  pet: {
    onPointerChanged: (callback: (point: { x: number; y: number }) => void) => {
      const handler = (_: unknown, point: { x: number; y: number }) => callback(point);
      ipcRenderer.on("desktop-pet:pointer", handler);
      return () => ipcRenderer.removeListener("desktop-pet:pointer", handler);
    },
    getState: () => ipcRenderer.invoke("desktop-pet:get-state"),
    setPrefs: (patch: Record<string, unknown>) =>
      ipcRenderer.invoke("desktop-pet:set-prefs", patch),
    show: () => ipcRenderer.invoke("desktop-pet:show"),
    hide: () => ipcRenderer.invoke("desktop-pet:hide"),
    toggle: () => ipcRenderer.invoke("desktop-pet:toggle"),
    resetPosition: () => ipcRenderer.invoke("desktop-pet:reset-position"),
    openMainWindow: (path?: string) =>
      ipcRenderer.invoke("desktop-pet:open-main-window", path),
    setClickThrough: (enabled: boolean) =>
      ipcRenderer.invoke("desktop-pet:set-click-through", enabled),
    sendEvent: (event: Record<string, unknown>) =>
      ipcRenderer.invoke("desktop-pet:send-event", event),
    acknowledgeEvent: (conversationId: string, runId: string) =>
      ipcRenderer.invoke("desktop-pet:ack-event", conversationId, runId),
    openCustomPetsDir: () => ipcRenderer.invoke("desktop-pet:open-custom-dir"),
    createFromPrompt: (request: Record<string, unknown>) =>
      ipcRenderer.invoke("desktop-pet:create-from-prompt", request),
    startDrag: (point: { screenX: number; screenY: number }) =>
      ipcRenderer.invoke("desktop-pet:drag-start", point),
    drag: (point: { screenX: number; screenY: number }) =>
      ipcRenderer.invoke("desktop-pet:drag-move", point),
    endDrag: () => ipcRenderer.invoke("desktop-pet:drag-end"),
    setContentSize: (size: { width: number; height: number }) =>
      ipcRenderer.invoke("desktop-pet:set-content-size", size),
    onStateChanged: (callback: (state: Record<string, unknown>) => void) => {
      const handler = (_: unknown, state: Record<string, unknown>) =>
        callback(state);
      ipcRenderer.on("desktop-pet:state-changed", handler);
      return () =>
        ipcRenderer.removeListener("desktop-pet:state-changed", handler);
    },
    onEvent: (callback: (event: Record<string, unknown>) => void) => {
      const handler = (_: unknown, event: Record<string, unknown>) =>
        callback(event);
      ipcRenderer.on("desktop-pet:event", handler);
      return () => ipcRenderer.removeListener("desktop-pet:event", handler);
    },
  },
  system: {
    getBehavior: () => ipcRenderer.invoke("system-settings:get-behavior"),
    setBehavior: (patch: {
      runInBackground?: boolean;
      openAtLogin?: boolean;
      keepAwakePreferred?: boolean;
      notifyEnabled?: boolean;
      notifySoundEnabled?: boolean;
    }) => ipcRenderer.invoke("system-settings:set-behavior", patch),
    getPermissions: (options?: { probe?: boolean }) =>
      ipcRenderer.invoke("system-settings:get-permissions", options),
    openPrivacy: (
      kind:
        | "fullDisk"
        | "screen"
        | "microphone"
        | "accessibility"
        | "automation"
        | "notifications"
        | "location"
        | "camera",
    ) => ipcRenderer.invoke("system-settings:open-privacy", kind),
    requestMicrophone: () =>
      ipcRenderer.invoke("system-settings:request-microphone"),
    requestAccessibility: () =>
      ipcRenderer.invoke("system-settings:request-accessibility"),
    requestNotifications: () =>
      ipcRenderer.invoke("system-settings:request-notifications"),
    showEndpointNotification: (input: { title: string; body: string }) =>
      ipcRenderer.invoke("system-settings:show-endpoint-notification", input),
    showProductNotification: (input: {
      id: string;
      title: string;
      body: string;
      target: import('@xopcai/gateway-contract').NotificationTarget;
      allowWhenFocused?: boolean;
    }) => ipcRenderer.invoke("system-settings:show-product-notification", input),
    requestScreen: () => ipcRenderer.invoke("system-settings:request-screen"),
    getUninstallInfo: () =>
      ipcRenderer.invoke("system-settings:get-uninstall-info"),
    clearUserData: () => ipcRenderer.invoke("system-settings:clear-user-data"),
    uninstallApp: (options?: { removeUserData?: boolean }) =>
      ipcRenderer.invoke("system-settings:uninstall-app", options),
  },
});

notifyPreload("preload:ready");

window.addEventListener("DOMContentLoaded", () => {
  notifyPreload("preload:dom-content-loaded");
});
