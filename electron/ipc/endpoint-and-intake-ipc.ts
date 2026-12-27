import {
  dialog,
  powerMonitor,
  type BrowserWindow,
  type IpcMain,
  type IpcMainInvokeEvent,
} from 'electron';

import type { DesktopProjectPermissionTier } from '@xopcai/endpoint-tools-protocol';
import type { DesktopEndpointHost } from '../endpoint/desktop-host.js';
import type { ExternalIntakeQueue } from '../external-intake.js';
import type { ProjectAuditEntry, ProjectMountStore } from '../files/project-mount-store.js';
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
  powerMonitor.on('suspend', () => {
    getEndpointHost()?.onSystemSuspend();
  });
  powerMonitor.on('resume', () => {
    getEndpointHost()?.onSystemResume();
  });
}

export interface EndpointAndIntakeIpcDeps {
  getMainWindow: () => BrowserWindow | null;
  assertMainRenderer: (event: IpcMainInvokeEvent) => void;
  getEndpointHost: () => DesktopEndpointHost | undefined;
  getProjectMountStore?: () => ProjectMountStore;
  getCompanionAuditLog?: (limit?: number) => ProjectAuditEntry[];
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
  ipcMain.handle('desktop-endpoint:set-paused', (event, paused: unknown) => {
    deps.assertMainRenderer(event);
    deps.getEndpointHost()?.setPaused(Boolean(paused));
    return deps.getEndpointHost()?.snapshot();
  });
  ipcMain.handle('desktop-endpoint:set-unattended-mode', async (event, mode: unknown) => {
    deps.assertMainRenderer(event);
    await deps.getEndpointHost()?.setUnattendedMode(
      mode === 'locked_projects_only' ? 'locked_projects_only' : 'locked_block',
    );
    return deps.getEndpointHost()?.snapshot();
  });
  ipcMain.handle('desktop-endpoint:audit-log', (event, limit: unknown) => {
    deps.assertMainRenderer(event);
    const n = typeof limit === 'number' && Number.isFinite(limit) ? Math.trunc(limit) : 20;
    return deps.getCompanionAuditLog?.(n) ?? [];
  });

  ipcMain.handle('project-mounts:list', async (event) => {
    deps.assertMainRenderer(event);
    const store = deps.getProjectMountStore?.();
    if (!store) return [];
    return store.listRecords();
  });
  ipcMain.handle('project-mounts:add', async (event, input?: { tier?: DesktopProjectPermissionTier }) => {
    deps.assertMainRenderer(event);
    const store = deps.getProjectMountStore?.();
    const win = deps.getMainWindow();
    if (!store || !win) return null;
    const selection = await dialog.showOpenDialog(win, {
      title: 'Choose a local project folder for Cloud Companion access',
      buttonLabel: 'Authorize Project',
      properties: ['openDirectory'],
    });
    if (selection.canceled || !selection.filePaths[0]) return null;
    return store.addProject(selection.filePaths[0], input?.tier ?? 'read_only');
  });
  ipcMain.handle('project-mounts:update-tier', async (event, input: { projectId: string; tier: DesktopProjectPermissionTier }) => {
    deps.assertMainRenderer(event);
    const store = deps.getProjectMountStore?.();
    if (!store) throw new Error('PROJECT_MOUNT_STORE_UNAVAILABLE');
    return store.updateProjectTier(input.projectId, input.tier);
  });
  ipcMain.handle(
    'project-mounts:update-coding-policy',
    async (event, input: { projectId: string; allowCodingAgent?: boolean; isolateWorktree?: boolean }) => {
      deps.assertMainRenderer(event);
      const store = deps.getProjectMountStore?.();
      if (!store) throw new Error('PROJECT_MOUNT_STORE_UNAVAILABLE');
      return store.updateCodingPolicy(input.projectId, {
        ...(typeof input.allowCodingAgent === 'boolean' ? { allowCodingAgent: input.allowCodingAgent } : {}),
        ...(typeof input.isolateWorktree === 'boolean' ? { isolateWorktree: input.isolateWorktree } : {}),
      });
    },
  );
  ipcMain.handle('project-mounts:remove', async (event, projectId: string) => {
    deps.assertMainRenderer(event);
    const store = deps.getProjectMountStore?.();
    if (!store) return false;
    return store.removeProject(projectId);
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
