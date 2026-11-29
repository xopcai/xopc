import { join } from 'node:path';

import {
  BrowserWindow,
  app,
  clipboard,
  shell,
  type IpcMain,
  type IpcMainInvokeEvent,
} from 'electron';

import {
  checkForUpdates,
  getUpdateStatus,
  quitAndInstall,
} from '../auto-updater.js';
import { appendElectronStartupLog } from '../devtools.js';
import { getElectronUserPaths } from '../ensure-gateway-config.js';
import { getElectronShellLanguage } from './system-settings-ipc.js';
import { getStartupRecoveryPageDataUrl } from '../loading-page.js';
import { isEmbeddedGatewayLoopbackUrl } from '../loopback-url.js';
import {
  classifyGatewayStartupFailure,
  enrichGatewayStartupFailure,
  isGatewayStartupError,
  type GatewayStartupFailure,
} from '../startup-failure.js';

export function buildStartupFailureMessage(detail: string): string {
  return (
    `Failed to start xopc.\n\n${detail}\n\n` +
    'The desktop app could not start its local service. If the configured port is occupied by another process, stop it or choose another local port, then restart.\n\n' +
    '(Developers: pnpm run build && pnpm run electron:vite:build && pnpm run electron:server:build && pnpm run electron:extensions:build)'
  );
}

export function startupFailureFromError(error: unknown): GatewayStartupFailure {
  if (isGatewayStartupError(error)) {
    return error.failure;
  }
  const message = error instanceof Error ? error.message : String(error);
  return classifyGatewayStartupFailure({ message });
}

function enrichStartupFailureForElectron(failure: GatewayStartupFailure): GatewayStartupFailure {
  const paths = getElectronUserPaths();
  return enrichGatewayStartupFailure(failure, {
    configPath: paths.configPath,
    stateDir: paths.stateDir,
    dbPath: join(paths.stateDir, 'xopc.db'),
    appRelease: app.getVersion(),
    isPackaged: app.isPackaged,
  });
}

export interface StartupRecoveryControllerDeps {
  getMainWindow: () => BrowserWindow | null;
  shouldEmbedGateway: () => boolean;
  resolveWindowLoad: () => Promise<{ kind: 'url'; href: string; openDevTools: boolean }>;
  loadMainWindowUrl: (win: BrowserWindow, href: string) => Promise<void>;
  markMainWindowNavigationReady: (win: BrowserWindow) => void;
  setLastGatewayConsoleHref: (href: string) => void;
  redactUrlForLog: (href: string) => string;
}

export function createStartupRecoveryController(deps: StartupRecoveryControllerDeps) {
  let currentStartupFailure: GatewayStartupFailure | null = null;

  async function loadStartupRecoveryPage(
    win: BrowserWindow,
    failure: GatewayStartupFailure,
  ): Promise<void> {
    currentStartupFailure = enrichStartupFailureForElectron(failure);
    appendElectronStartupLog(
      `startup recovery kind=${currentStartupFailure.kind} message=${currentStartupFailure.message}`,
    );
    await deps.loadMainWindowUrl(
      win,
      getStartupRecoveryPageDataUrl(getElectronShellLanguage(), currentStartupFailure),
    );
  }

  function assertStartupRecoveryRenderer(event: IpcMainInvokeEvent): void {
    const mainWindow = deps.getMainWindow();
    if (!currentStartupFailure || !mainWindow || mainWindow.isDestroyed()) {
      throw new Error('No startup recovery session is active');
    }
    if (event.sender !== mainWindow.webContents) {
      throw new Error('IPC denied from non-recovery renderer');
    }
  }

  async function collectStartupSupportReport(): Promise<string> {
    if (!currentStartupFailure) throw new Error('No startup recovery session is active');
    const { collectSupportReport } = await import('../../src/support/collect-support-report.js');
    const paths = getElectronUserPaths();
    const report = await collectSupportReport(
      {
        problem: `Gateway startup failed: ${currentStartupFailure.message}`,
        occurredAt: new Date().toISOString(),
        clientContext: {
          rendererError: JSON.stringify(currentStartupFailure, null, 2),
          surface: 'electron',
        },
      },
      {
        paths: {
          configPath: paths.configPath,
          stateDir: paths.stateDir,
          workspaceDir: paths.workspacePath,
        },
      },
    );
    return report.markdown;
  }

  function registerStartupRecoveryIpc(ipcMain: IpcMain): void {
    ipcMain.handle('startup:get-diagnostic', (event) => {
      assertStartupRecoveryRenderer(event);
      return currentStartupFailure;
    });

    ipcMain.handle('startup:copy-diagnostic', async (event) => {
      assertStartupRecoveryRenderer(event);
      try {
        await clipboard.writeText(await collectStartupSupportReport());
        return { ok: true };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    });

    ipcMain.handle('startup:open-data-dir', async (event) => {
      assertStartupRecoveryRenderer(event);
      const target = currentStartupFailure?.stateDir ?? getElectronUserPaths().stateDir;
      const message = await shell.openPath(target);
      return message ? { ok: false, message } : { ok: true };
    });

    ipcMain.handle('startup:get-update-status', (event) => {
      assertStartupRecoveryRenderer(event);
      return getUpdateStatus();
    });

    ipcMain.handle('startup:check-update', (event) => {
      assertStartupRecoveryRenderer(event);
      if (!app.isPackaged) {
        return {
          ok: false,
          message:
            'Auto-update is only available in packaged desktop builds. Rebuild this development checkout, then retry.',
        };
      }
      checkForUpdates(true);
      return { ok: true };
    });

    ipcMain.handle('startup:quit-and-install', (event) => {
      assertStartupRecoveryRenderer(event);
      quitAndInstall();
      return { ok: true };
    });

    ipcMain.handle('startup:retry-gateway', async (event) => {
      assertStartupRecoveryRenderer(event);
      if (!deps.shouldEmbedGateway()) {
        return { ok: false, message: 'Embedded gateway is not active in this session.' };
      }
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || win.isDestroyed()) {
        return { ok: false, message: 'Recovery window is no longer available.' };
      }
      try {
        const load = await deps.resolveWindowLoad();
        if (load.kind !== 'url') {
          return { ok: false, message: 'Embedded gateway did not return a gateway URL.' };
        }
        currentStartupFailure = null;
        appendElectronStartupLog(
          `startup recovery retry succeeded url=${deps.redactUrlForLog(load.href)}`,
        );
        if (isEmbeddedGatewayLoopbackUrl(load.href)) {
          deps.setLastGatewayConsoleHref(load.href);
        }
        await deps.loadMainWindowUrl(win, load.href);
        deps.markMainWindowNavigationReady(win);
        return { ok: true };
      } catch (err) {
        const failure = startupFailureFromError(err);
        await loadStartupRecoveryPage(win, failure);
        return { ok: false, message: failure.message };
      }
    });
  }

  return {
    loadStartupRecoveryPage,
    registerStartupRecoveryIpc,
  };
}
