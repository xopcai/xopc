import {
  powerMonitor,
  type BrowserWindow,
  type IpcMain,
  type IpcMainInvokeEvent,
} from 'electron';

import type { DesktopEndpointHost } from '../endpoint/desktop-host.js';
import type { ExternalIntakeQueue } from '../external-intake.js';
import { assertTrustedRenderer } from './trusted-renderer.js';

export function registerEndpointHostSystemHooks(
  getEndpointHost: () => DesktopEndpointHost | undefined,
): void {
  powerMonitor.on('lock-screen', () => {
    getEndpointHost()?.setScreenLocked(true);
  });
  powerMonitor.on('unlock-screen', () => {
    getEndpointHost()?.setScreenLocked(false);
  });
}

export interface EndpointAndIntakeIpcDeps {
  getMainWindow: () => BrowserWindow | null;
  assertMainRenderer: (event: IpcMainInvokeEvent) => void;
  getEndpointHost: () => DesktopEndpointHost | undefined;
  externalIntake: ExternalIntakeQueue;
}

export function registerEndpointAndIntakeIpc(
  ipcMain: IpcMain,
  deps: EndpointAndIntakeIpcDeps,
): void {
  ipcMain.handle('device-folders:status', (event) => {
    deps.assertMainRenderer(event);
    return deps.getEndpointHost()?.deviceFolders();
  });
  ipcMain.handle('device-folders:change', (event, input: unknown) => {
    deps.assertMainRenderer(event);
    return deps.getEndpointHost()?.changeDeviceFolder(input);
  });
  ipcMain.handle('device-capabilities:status', (event) => {
    deps.assertMainRenderer(event);
    return deps.getEndpointHost()?.deviceCapabilities();
  });
  ipcMain.handle('device-capabilities:change', (event, input: unknown) => {
    deps.assertMainRenderer(event);
    return deps.getEndpointHost()?.changeDeviceCapability(input);
  });
  ipcMain.handle('desktop-endpoint:status', (event) => {
    deps.assertMainRenderer(event);
    return deps.getEndpointHost()?.snapshot();
  });
  ipcMain.handle('desktop-endpoint:reenroll', async (event) => {
    deps.assertMainRenderer(event);
    await deps.getEndpointHost()?.reenroll();
    return deps.getEndpointHost()?.snapshot();
  });

  const intakeGuard = (event: IpcMainInvokeEvent) => {
    assertTrustedRenderer(event);
    const mainWindow = deps.getMainWindow();
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Intake requires the main window');
    }
  };
  ipcMain.handle('intake:list', (event) => {
    intakeGuard(event);
    return deps.externalIntake.list();
  });
  ipcMain.handle('intake:read', (event, id: string, itemId: string) => {
    intakeGuard(event);
    return deps.externalIntake.read(id, itemId);
  });
  ipcMain.handle('intake:target', (event, id: string, scope: string, conversationId: string) => {
    intakeGuard(event);
    return deps.externalIntake.target(id, scope, conversationId);
  });
  ipcMain.handle('intake:release', (event, id: string, scope: string) => {
    intakeGuard(event);
    return deps.externalIntake.release(id, scope);
  });
  ipcMain.handle('intake:remove', (event, id: string) => {
    intakeGuard(event);
    return deps.externalIntake.remove(id);
  });
}
