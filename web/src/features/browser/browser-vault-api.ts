import type { BrowserVaultPersonalDetailKind } from '@xopcai/gateway-contract';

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

export interface BrowserVaultKeyProtection {
  backend: 'os_keychain' | 'file';
  detail: string;
}

export type BrowserVaultAuditAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'import_csv'
  | 'fill_password'
  | 'fill_totp'
  | 'auto_fill_password'
  | 'auto_fill_totp'
  | 'bind_credential'
  | 'fill_personal_info'
  | 'create_personal_info'
  | 'update_personal_info'
  | 'delete_personal_info'
  | 'takeover_save'
  | 'denied';

export interface BrowserVaultGenericCredential {
  id: string;
  revision: number;
  title: string;
  owner: string;
  accountHint?: string;
  website?: string;
  boundOrigin?: string;
  hasPassword: boolean;
  hasTotp: boolean;
  notes?: string;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
}

export interface BrowserVaultPersonalInfo {
  id: string;
  revision: number;
  detailKind: BrowserVaultPersonalDetailKind;
  fieldLabel?: string;
  owner?: string;
  valueHint: string;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
}

export interface BrowserVaultItemsPayload {
  logins: BrowserVaultEntry[];
  credentials: BrowserVaultGenericCredential[];
  personalInfo: BrowserVaultPersonalInfo[];
  canManage: boolean;
  keyProtection?: BrowserVaultKeyProtection;
}

export interface CreateGenericCredentialPayload {
  title: string;
  owner?: string;
  account?: string;
  password?: string;
  totpSecret?: string;
  website?: string;
  notes?: string;
}

export interface UpdateGenericCredentialPayload {
  revision?: number;
  title?: string;
  owner?: string;
  account?: string | null;
  password?: string | null;
  totpSecret?: string | null;
  website?: string | null;
  notes?: string | null;
}

export interface CreatePersonalInfoPayload {
  detailKind: BrowserVaultPersonalDetailKind;
  value: string;
  owner?: string;
  fieldLabel?: string;
}

export interface UpdatePersonalInfoPayload {
  revision?: number;
  value?: string;
  owner?: string | null;
  fieldLabel?: string | null;
}

export interface BrowserVaultAuditEntry {
  id: string;
  timestamp: number;
  action: BrowserVaultAuditAction;
  origin?: string;
  credentialId?: string;
  actorKind: string;
  actorLabel?: string;
  conversationId?: string;
  outcome: 'ok' | 'denied' | 'error';
  detail?: string;
}

export interface SaveManagedVaultPayload {
  clientId: string;
  epoch: number;
  label?: string;
  username: string;
  password: string;
  totpSecret?: string;
  policy?: BrowserVaultPolicy;
  notes?: string;
}

export interface AssistanceBrowserVaultContext {
  origin: string;
  assistanceId: string;
  mode: 'managed' | 'extension';
  category: 'login' | 'form' | 'captcha' | 'mfa' | 'payment' | 'confirmation' | 'other';
  sensitiveOrigin: boolean;
  canFill: boolean;
  canSave: boolean;
  formHints?: {
    hasPasswordInput: boolean;
    hasOtpInput: boolean;
    hasQrLoginCue: boolean;
  };
  entries: BrowserVaultEntry[];
}

export type AssistanceVaultLoginPayload =
  | {
      mode: 'saved';
      assistanceId: string;
      credentialId: string;
      autoResume?: boolean;
    }
  | {
      mode: 'direct';
      assistanceId: string;
      username: string;
      password: string;
      label?: string;
      totpSecret?: string;
      saveToVault?: boolean;
      deferSaveUntilVerified?: boolean;
      policy?: BrowserVaultPolicy;
      autoResume?: boolean;
    };

export interface AssistanceVaultLoginResult {
  origin: string;
  credentialId?: string;
  filledUsername: boolean;
  filledPassword: boolean;
  resumed: boolean;
  savedEntry?: BrowserVaultEntry;
  stagedSave?: boolean;
  saveWarning?: string;
}

export type AssistanceVaultOtpPayload =
  | {
      mode: 'totp';
      assistanceId: string;
      credentialId: string;
      autoResume?: boolean;
    }
  | {
      mode: 'code';
      assistanceId: string;
      code: string;
      autoResume?: boolean;
    };

export interface AssistanceVaultOtpResult {
  origin: string;
  credentialId?: string;
  filled: boolean;
  resumed: boolean;
  remainingSeconds?: number;
  period?: number;
}

export { browserVaultOrigin as extractVaultOrigin } from '@xopcai/gateway-contract';

export function vaultErrorText(error: unknown, zh: boolean): string {
  const { body, status } = error as { body?: { error?: { code?: string } }; status?: number } ?? {};
  if (status === 403) return zh ? '当前设备没有此权限，请使用管理员账号。' : 'Use an administrator account for this action.';
  if (status === 413) return zh ? '文件过大，请分批导入。' : 'File too large. Import smaller batches.';
  if (status === 429) return zh ? '操作过于频繁，请稍后再试。' : 'Too many requests. Try again shortly.';
  switch (body?.error?.code) {
    case 'INVALID_TOTP': return zh ? '请检查动态码密钥，支持 Base32 或 otpauth:// 地址。' : 'Check your Base32 key or otpauth:// URL.';
    case 'INVALID_CSV': return zh ? '请检查 CSV 列名、引号和内容，每次最多导入 2,000 行。' : 'Check CSV headers, quotes and values. Import up to 2,000 rows at a time.';
    case 'VAULT_KEY_UNAVAILABLE':
      return zh
        ? '浏览器凭据库密钥保存在系统钥匙串中，请先启动 xopc Desktop 以解锁。'
        : 'Browser vault key is stored in OS Keychain. Start xopc Desktop to unlock it.';
    case 'VAULT_POLICY_RESTRICTED':
      return zh
        ? '金融或敏感网站仅支持手动登录，无法设为自动填入。'
        : 'Financial or sensitive sites require manual sign-in and cannot use auto-fill.';
    case 'VAULT_EXTERNAL_RESOLVE_FAILED':
      return zh
        ? '无法通过 1Password CLI 读取 op:// 引用，请确认已完成 `op` 登录授权。'
        : 'Could not resolve the 1Password op:// reference. Ensure 1Password CLI is signed in and unlocked.';
    case 'VAULT_CORRUPT':
    case 'VAULT_KEY_CORRUPT':
    case 'VAULT_DECRYPT_FAILED':
      return zh ? '无法读取保险箱，请检查网关上的保险箱文件和密钥。' : 'Check the vault file and key on the gateway.';
    case 'VAULT_LIMIT_REACHED': return zh ? '已达到 500 条上限，请先移除不用的账号。' : 'Limit of 500 logins reached. Remove unused logins first.';
    case 'BROWSER_CONTROL_LOST': return zh ? '接管已结束，请重新接管浏览器。' : 'Take control again to fill this page.';
    case 'BROWSER_CONTROL_BUSY': return zh ? '页面正在响应操作，请稍后重试。' : 'Wait for the page to settle and retry.';
    case 'BROWSER_TARGET_CHANGED': return zh ? '当前登录请求已变更，请刷新后重试。' : 'This login request changed. Refresh and retry.';
    case 'DRIVER_UNAVAILABLE': return zh ? '浏览器扩展暂未连接，请检查 Chrome 后重试。' : 'Browser extension is offline. Check Chrome and retry.';
    case 'VAULT_ORIGIN_MISMATCH': return zh ? '当前网站已变化，请核对网址后重新打开保险箱。' : 'Site changed. Check the address and reopen the vault.';
    case 'VAULT_ENTRY_NOT_FOUND': return zh ? '此账号已移除，请刷新列表。' : 'This login was removed. Refresh the list.';
    case 'VAULT_FILL_UNSUPPORTED': return zh ? '此浏览器不支持填入，请在页面上登录。' : 'Sign in directly on this page. Autofill is unavailable.';
    default: return zh ? '保险箱操作失败，请检查连接后重试。' : 'Vault unavailable. Check the connection and retry.';
  }
}

interface BrowserVaultList {
  entries: BrowserVaultEntry[];
  canManage: boolean;
  keyProtection?: BrowserVaultKeyProtection;
}

export async function listBrowserVaultEntries(origin?: string, lease?: { conversationId: string; clientId: string; epoch: number }): Promise<BrowserVaultList> {
  const query = origin ? '?' + new URLSearchParams({ origin, ...(lease ? { ...lease, epoch: String(lease.epoch) } : {}) }) : '';
  const data = await fetchJson<{ ok: boolean; payload: BrowserVaultList }>(
    apiUrl(`/api/browser/vault${query}`),
  );
  return data.payload;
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

export async function saveManagedBrowserVaultCredential(
  conversationId: string,
  params: SaveManagedVaultPayload,
): Promise<BrowserVaultEntry> {
  const data = await fetchJson<{ ok: boolean; payload: { entry: BrowserVaultEntry } }>(
    apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/vault-save`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
  return data.payload.entry;
}

export async function fetchBrowserVaultAudit(limit = 50): Promise<{
  entries: BrowserVaultAuditEntry[];
  keyProtection?: BrowserVaultKeyProtection;
}> {
  const data = await fetchJson<{
    ok: boolean;
    payload: { entries: BrowserVaultAuditEntry[]; keyProtection?: BrowserVaultKeyProtection };
  }>(apiUrl(`/api/browser/vault/audit?limit=${encodeURIComponent(String(limit))}`));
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

export async function fetchAssistanceBrowserVault(
  conversationId: string,
  assistanceId: string,
): Promise<AssistanceBrowserVaultContext> {
  const query = new URLSearchParams({ assistanceId });
  const data = await fetchJson<{ ok: boolean; payload: AssistanceBrowserVaultContext }>(
    apiUrl(`/api/browser/assistance/${encodeURIComponent(conversationId)}/vault?${query}`),
  );
  return data.payload;
}

export async function submitAssistanceVaultLogin(
  conversationId: string,
  payload: AssistanceVaultLoginPayload,
): Promise<AssistanceVaultLoginResult> {
  const data = await fetchJson<{ ok: boolean; payload: AssistanceVaultLoginResult }>(
    apiUrl(`/api/browser/assistance/${encodeURIComponent(conversationId)}/vault-login`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return data.payload;
}

export async function submitAssistanceVaultOtp(
  conversationId: string,
  payload: AssistanceVaultOtpPayload,
): Promise<AssistanceVaultOtpResult> {
  const data = await fetchJson<{ ok: boolean; payload: AssistanceVaultOtpResult }>(
    apiUrl(`/api/browser/assistance/${encodeURIComponent(conversationId)}/vault-otp`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return data.payload;
}

export async function listBrowserVaultItems(): Promise<BrowserVaultItemsPayload> {
  const data = await fetchJson<{ ok: boolean; payload: BrowserVaultItemsPayload }>(
    apiUrl('/api/browser/vault/items'),
  );
  return data.payload;
}

export async function createBrowserVaultGenericCredential(
  input: CreateGenericCredentialPayload,
): Promise<BrowserVaultGenericCredential> {
  const data = await fetchJson<{ ok: boolean; payload: { kind: 'credential'; item: BrowserVaultGenericCredential } }>(
    apiUrl('/api/browser/vault/items'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'credential', ...input }),
    },
  );
  return data.payload.item;
}

export async function updateBrowserVaultGenericCredential(
  id: string,
  input: UpdateGenericCredentialPayload,
): Promise<BrowserVaultGenericCredential> {
  const data = await fetchJson<{ ok: boolean; payload: { kind: 'credential'; item: BrowserVaultGenericCredential } }>(
    apiUrl(`/api/browser/vault/items/credential/${encodeURIComponent(id)}`),
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  return data.payload.item;
}

export async function createBrowserVaultPersonalInfo(
  input: CreatePersonalInfoPayload,
): Promise<BrowserVaultPersonalInfo> {
  const data = await fetchJson<{ ok: boolean; payload: { kind: 'personal_info'; item: BrowserVaultPersonalInfo } }>(
    apiUrl('/api/browser/vault/items'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'personal_info', ...input }),
    },
  );
  return data.payload.item;
}

export async function updateBrowserVaultPersonalInfo(
  id: string,
  input: UpdatePersonalInfoPayload,
): Promise<BrowserVaultPersonalInfo> {
  const data = await fetchJson<{ ok: boolean; payload: { kind: 'personal_info'; item: BrowserVaultPersonalInfo } }>(
    apiUrl(`/api/browser/vault/items/personal_info/${encodeURIComponent(id)}`),
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  return data.payload.item;
}

export async function deleteBrowserVaultItem(
  kind: 'login' | 'credential' | 'personal_info',
  id: string,
  revision?: number,
): Promise<void> {
  const query = revision !== undefined ? `?revision=${encodeURIComponent(String(revision))}` : '';
  await fetchJson<{ ok: boolean }>(
    apiUrl(`/api/browser/vault/items/${kind}/${encodeURIComponent(id)}${query}`),
    { method: 'DELETE' },
  );
}
