import type {
  StartupProgressDetail,
  StartupProgressPhase,
} from './ipc/electron-api-contract.js';

export type { StartupProgressDetail, StartupProgressPhase };

export type StartupProgressReporter = (detail: StartupProgressDetail) => void;
