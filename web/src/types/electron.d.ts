import type { ElectronAPI } from '../../../electron/ipc/electron-api-contract';

export type * from '../../../electron/ipc/electron-api-contract';

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export {};
