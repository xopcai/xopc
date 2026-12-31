import { formatNodeVersion, getMinimumNodeVersion, isSupportedNodeVersion, parseNodeVersion } from '../../../node-version-guard.js';
import type { CheckResult, DoctorContext } from '../types.js';

export async function checkNodeVersion(_ctx: DoctorContext): Promise<CheckResult> {
  const isElectron = Boolean(process.versions.electron);
  const label = isElectron ? 'Bundled Node.js' : 'Host Node.js';
  if (!parseNodeVersion(process.version)) {
    return {
      id: 'node-version',
      label,
      status: 'warn',
      message: 'Could not parse Node.js version.',
      hints: [`process.version=${process.version}`],
    };
  }
  const minimum = getMinimumNodeVersion();
  const minimumLabel = formatNodeVersion(minimum);
  if (!isSupportedNodeVersion(process.version, minimum)) {
    return {
      id: 'node-version',
      label,
      status: 'fail',
      message: `Node.js ${process.version} is below the required minimum (${minimumLabel}).`,
      hints: [isElectron ? 'Update xopc Desktop.' : `Install Node.js ${minimumLabel}+ from https://nodejs.org/`],
    };
  }
  return {
    id: 'node-version',
    label,
    status: 'pass',
    message: `Node.js ${process.version} meets the runtime requirement (>= ${minimumLabel}).`,
    hints: [],
  };
}
