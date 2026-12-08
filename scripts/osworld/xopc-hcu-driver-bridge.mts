/**
 * Unified OSWorld / Linux sandbox bridge backed by the same NativeHcuDriver used in production.
 * Eliminates the split between Python evaluation drivers and production desktop execution.
 */
import { join } from 'node:path';
import { NativeHcuDriver } from '../../electron/computer/native-hcu-driver.js';
import type { ComputerAxBatchStep, ComputerAxQuery, ComputerBounds } from '@xopcai/computer-control-contract';

export function createSandboxHcuDriver(options?: { binaryPath?: string; hostBundleId?: string }) {
  const binaryPath = options?.binaryPath ?? join(
    process.cwd(),
    'native',
    'xopc-desktop-driver',
    'target',
    'release',
    process.platform === 'win32' ? 'xopc-desktop-driver.exe' : 'xopc-desktop-driver',
  );
  return new NativeHcuDriver(
    binaryPath,
    options?.hostBundleId ?? 'ai.xopc.sandbox',
    process.platform,
    false,
  );
}

export type SandboxHcuRequest =
  | { op: 'ax_query'; query: ComputerAxQuery }
  | { op: 'ax_batch'; steps: ComputerAxBatchStep[] }
  | { op: 'gui_zoom'; region: ComputerBounds }
  | { op: 'ocr_read'; region?: ComputerBounds };
