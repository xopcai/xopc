import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type BrowserVaultPolicy = 'manual_only' | 'ask' | 'auto';

export interface BrowserVaultEntry {
  id: string;
  origin: string;
  label: string;
  username: string;
  usernameHint: string;
  policy: BrowserVaultPolicy;
  sensitiveOrigin: boolean;
  hasTotp: boolean;
  notes?: string;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
}

export interface CreateBrowserVaultPayload {
  origin: string;
  label?: string;
  username: string;
  password: string;
  totpSecret?: string;
  policy?: BrowserVaultPolicy;
  notes?: string;
}

export interface UpdateBrowserVaultPayload {
  label?: string;
  username?: string;
  password?: string;
  totpSecret?: string;
  policy?: BrowserVaultPolicy;
  notes?: string;
}

export interface VaultFillResult {
  credentialId: string;
  origin: string;
  filledUsername: boolean;
  filledPassword: boolean;
}

export interface VaultTotpFillResult {
  credentialId: string;
  origin: string;
  filled: boolean;
  remainingSeconds: number;
  period: number;
}

export interface VaultCsvImportResult {
  imported: number;
  updated: number;
  skipped: {
    invalidUrl: number;
    missingCredentials: number;
    duplicateInFile: number;
    duplicateExisting: number;
    limitReached: number;
  };
}

export interface ExternalVaultProviderStatus {
  id: 'onepassword' | 'bitwarden';
  name: string;
  cli: string;
  installed: boolean;
  version?: string;
  mode: 'read_only';
  hint: string;
}

export function extractVaultOrigin(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback)) {
      return parsed.origin;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function listBrowserVaultEntries(origin?: string): Promise<BrowserVaultEntry[]> {
  const query = origin ? `?origin=${encodeURIComponent(origin)}` : '';
  const data = await fetchJson<{ ok: boolean; payload: { entries: BrowserVaultEntry[] } }>(
    apiUrl(`/api/browser/vault${query}`),
  );
  return data.payload.entries;
}

export async function createBrowserVaultEntry(input: CreateBrowserVaultPayload): Promise<BrowserVaultEntry> {
  const data = await fetchJson<{ ok: boolean; payload: { entry: BrowserVaultEntry } }>(
    apiUrl('/api/browser/vault'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  return data.payload.entry;
}

export async function updateBrowserVaultEntry(id: string, input: UpdateBrowserVaultPayload): Promise<BrowserVaultEntry> {
  const data = await fetchJson<{ ok: boolean; payload: { entry: BrowserVaultEntry } }>(
    apiUrl(`/api/browser/vault/${encodeURIComponent(id)}`),
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  return data.payload.entry;
}

export async function deleteBrowserVaultEntry(id: string): Promise<void> {
  await fetchJson<{ ok: boolean }>(apiUrl(`/api/browser/vault/${encodeURIComponent(id)}`), {
    method: 'DELETE',
  });
}

export async function fillManagedBrowserVaultCredential(
  conversationId: string,
  params: { clientId: string; epoch: number; credentialId: string },
): Promise<VaultFillResult> {
  const data = await fetchJson<{ ok: boolean; payload: VaultFillResult }>(
    apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/vault-fill`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
  return data.payload;
}

export async function fillManagedBrowserVaultTotp(
  conversationId: string,
  params: { clientId: string; epoch: number; credentialId: string },
): Promise<VaultTotpFillResult> {
  const data = await fetchJson<{ ok: boolean; payload: VaultTotpFillResult }>(
    apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/vault-totp`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
  return data.payload;
}

export async function importBrowserVaultCsv(
  csv: string,
  options?: { defaultPolicy?: 'ask' | 'manual_only'; onDuplicate?: 'skip' | 'update' },
): Promise<VaultCsvImportResult> {
  const data = await fetchJson<{ ok: boolean; payload: VaultCsvImportResult }>(
    apiUrl('/api/browser/vault/import-csv'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csv, ...options }),
    },
  );
  return data.payload;
}

export async function fetchExternalVaultProviders(): Promise<ExternalVaultProviderStatus[]> {
  const data = await fetchJson<{ ok: boolean; payload: { providers: ExternalVaultProviderStatus[] } }>(
    apiUrl('/api/browser/vault/providers'),
  );
  return data.payload.providers;
}
