import { runProcess } from '../../process/run-process.js';

export type ExternalVaultProviderId = 'onepassword' | 'bitwarden';

export interface ExternalVaultProviderStatus {
  id: ExternalVaultProviderId;
  name: string;
  cli: string;
  installed: boolean;
  version?: string;
  mode: 'read_only';
  hint: string;
}

async function probeCli(binary: string, args: string[]): Promise<{ installed: boolean; version?: string }> {
  try {
    const result = await runProcess({ program: binary, args, timeoutMs: 1500, maxOutputBytes: 8192 });
    if (result.exitCode !== 0 || result.timedOut || result.outputTruncated) return { installed: false };
    const firstLine = result.stdout.trim().split(/\r?\n/)[0]?.trim();
    return { installed: true, ...(firstLine ? { version: firstLine.slice(0, 64) } : {}) };
  } catch {
    return { installed: false };
  }
}

/**
 * Non-interactive, read-only availability probe for external password manager CLIs
 * (1Password `op` and Bitwarden `bw`). Never reads secrets or prompts for master passwords.
 */
export async function detectExternalVaultProviders(): Promise<ExternalVaultProviderStatus[]> {
  const [op, bw] = await Promise.all([
    probeCli('op', ['--version']),
    probeCli('bw', ['--version']),
  ]);
  return [
    {
      id: 'onepassword',
      name: '1Password CLI',
      cli: 'op',
      installed: op.installed,
      ...(op.version ? { version: op.version } : {}),
      mode: 'read_only',
      hint: op.installed
        ? 'Detected local 1Password CLI. Enter `op://vault/item/field` in the Password field for live zero-storage autofill, or import CSV.'
        : 'Install 1Password CLI (`op`) for live `op://` references, or import a Chrome/1Password CSV file into local Vault.',
    },
    {
      id: 'bitwarden',
      name: 'Bitwarden CLI',
      cli: 'bw',
      installed: bw.installed,
      ...(bw.version ? { version: bw.version } : {}),
      mode: 'read_only',
      hint: bw.installed
        ? 'Detected local Bitwarden CLI. Export CSV or use local Vault for zero-knowledge autofill.'
        : 'Install Bitwarden CLI (`bw`) or import a Bitwarden/Chrome CSV file into local Vault.',
    },
  ];
}
