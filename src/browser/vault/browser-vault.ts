import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { browserVaultOrigin } from '@xopcai/gateway-contract';

import { resolveStateDir } from '../../config/paths.js';
import { writeTextAtomicSync } from '../../infra/write-file-atomic.js';
import { SecretResolver } from '../../secrets/secret-resolver.js';
import { parsePasswordManagerCsv } from './csv-import.js';
import { generateTotpCode, parseTotpSecret } from './totp.js';
import { isSensitiveFinancialOrigin } from './vault-security.js';

export type BrowserVaultPolicy = 'manual_only' | 'ask' | 'auto';

export interface BrowserVaultEntryMeta {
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

export interface BrowserVaultSecret {
  username: string;
  password: string;
  totpSecret?: string;
}

export interface CreateBrowserVaultEntryInput {
  origin: string;
  label?: string;
  username: string;
  password: string;
  totpSecret?: string;
  policy?: BrowserVaultPolicy;
  notes?: string;
}

export interface UpdateBrowserVaultEntryInput {
  label?: string;
  username?: string;
  password?: string;
  /** Pass non-empty Base32/otpauth string to set, or empty string "" to remove TOTP. */
  totpSecret?: string;
  policy?: BrowserVaultPolicy;
  notes?: string;
}

export interface BrowserVaultCsvImportResult {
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

export type BrowserVaultAuditAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'import_csv'
  | 'fill_password'
  | 'fill_totp'
  | 'takeover_save'
  | 'denied';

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

export interface RecordBrowserVaultAuditInput {
  action: BrowserVaultAuditAction;
  origin?: string;
  credentialId?: string;
  actorKind: string;
  actorLabel?: string;
  conversationId?: string;
  outcome: 'ok' | 'denied' | 'error';
  detail?: string;
}

export interface BrowserVaultKeyProtection {
  backend: 'os_keychain' | 'file';
  detail: string;
}

export interface BrowserVaultKeyBackend {
  readonly backend: 'os_keychain' | 'file';
  readonly detail: string;
  readKey(): Buffer | undefined;
  writeKey(key: Buffer): void;
}

interface StoredVaultEntry {
  id: string;
  origin: string;
  label: string;
  username: string;
  policy: BrowserVaultPolicy;
  hasTotp?: boolean;
  notes?: string;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
  /** Base64 AES-256-GCM IV (12 bytes). */
  iv: string;
  /** Base64 AES-256-GCM auth tag (16 bytes). */
  tag: string;
  /** Base64 encrypted JSON `{ username, password, totpSecret? }` bound to AAD `${origin}:${id}`. */
  ciphertext: string;
}

interface StoredVaultFile {
  schemaVersion: 1;
  entries: StoredVaultEntry[];
}

interface StoredVaultAuditFile {
  schemaVersion: 1;
  entries: BrowserVaultAuditEntry[];
}

const MAX_AUDIT_ENTRIES = 500;

export class BrowserVaultError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
    this.name = 'BrowserVaultError';
  }
}

const VALID_POLICIES = new Set<BrowserVaultPolicy>(['manual_only', 'ask', 'auto']);

/**
 * Normalize an origin or URL strictly to `scheme://host[:port]`.
 * Allows `https://` everywhere and `http://` only for loopback hosts (`localhost`, `127.0.0.1`, `[::1]`).
 */
export function normalizeVaultOrigin(raw: string): string {
  const origin = browserVaultOrigin(raw, true);
  if (!origin) throw new BrowserVaultError('INVALID_ORIGIN', 'Enter an HTTPS site or localhost without embedded credentials.', 400);
  return origin;
}

export function maskVaultUsername(username: string): string {
  const value = username.trim();
  if (!value) return '***';
  const atIndex = value.indexOf('@');
  if (atIndex > 0) {
    const local = value.slice(0, atIndex);
    const domain = value.slice(atIndex + 1);
    const prefix = local.length <= 2 ? local[0] ?? '*' : local.slice(0, 2);
    return `${prefix}***@${domain}`;
  }
  if (/^\+?\d{7,15}$/.test(value)) {
    return `${value.slice(0, 3)}****${value.slice(-4)}`;
  }
  if (value.length <= 3) return `${value[0] ?? '*'}**`;
  if (value.length <= 6) return `${value.slice(0, 2)}***`;
  return `${value.slice(0, 2)}***${value.slice(-2)}`;
}

export interface BrowserVaultServiceOptions {
  /** Override base credentials directory (defaults to `<stateDir>/credentials`). */
  credentialsDir?: string;
  /** Optional key storage backend (e.g., OS Keychain wrapper in desktop host). */
  keyBackend?: BrowserVaultKeyBackend;
  /** Optional external secret resolver (defaults to local 1Password CLI `op://` resolver). */
  secretResolver?: SecretResolver;
}

/**
 * Local AES-256-GCM encrypted browser credential vault (inspired by Meta Muse Secure Credentials Store
 * and Chrome Password Manager). Passwords are encrypted at rest with origin-bound AAD and are never
 * returned by listing/metadata APIs or exposed to the LLM.
 */
export class BrowserVaultService {
  private readonly credentialsDir: string;
  private readonly keyPath: string;
  private readonly wrappedKeyPath: string;
  private readonly dataPath: string;
  private readonly auditPath: string;
  private readonly keyBackend?: BrowserVaultKeyBackend;
  private secretResolver?: SecretResolver;
  private cachedKey?: Buffer;

  constructor(options?: BrowserVaultServiceOptions) {
    this.credentialsDir = options?.credentialsDir ?? join(resolveStateDir(), 'credentials');
    this.keyPath = join(this.credentialsDir, 'browser-vault.key');
    this.wrappedKeyPath = join(this.credentialsDir, 'browser-vault.key.enc');
    this.dataPath = join(this.credentialsDir, 'browser-vault.enc.json');
    this.auditPath = join(this.credentialsDir, 'browser-vault-audit.json');
    this.keyBackend = options?.keyBackend ?? (!options?.credentialsDir ? consumeElectronKeychainEnvBackend() : undefined);
    this.secretResolver = options?.secretResolver;
  }

  getKeyProtection(): BrowserVaultKeyProtection {
    if (this.keyBackend) {
      return { backend: this.keyBackend.backend, detail: this.keyBackend.detail };
    }
    return {
      backend: 'file',
      detail: 'AES-256-GCM with local 0600 key file',
    };
  }

  recordAudit(input: RecordBrowserVaultAuditInput): BrowserVaultAuditEntry {
    const entry: BrowserVaultAuditEntry = {
      id: `vaud_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
      timestamp: Date.now(),
      action: input.action,
      ...(input.origin ? { origin: sanitizeVaultText(input.origin).slice(0, 256) } : {}),
      ...(input.credentialId ? { credentialId: sanitizeVaultText(input.credentialId).slice(0, 80) } : {}),
      actorKind: sanitizeVaultText(input.actorKind).slice(0, 40) || 'unknown',
      ...(input.actorLabel ? { actorLabel: sanitizeVaultText(input.actorLabel).slice(0, 80) } : {}),
      ...(input.conversationId ? { conversationId: sanitizeVaultText(input.conversationId).slice(0, 120) } : {}),
      outcome: input.outcome,
      ...(input.detail ? { detail: sanitizeVaultText(input.detail).slice(0, 160) } : {}),
    };
    const file = this.readAuditFile();
    file.entries.unshift(entry);
    if (file.entries.length > MAX_AUDIT_ENTRIES) {
      file.entries.length = MAX_AUDIT_ENTRIES;
    }
    this.writeAuditFile(file);
    return entry;
  }

  listAudit(limit = 50): BrowserVaultAuditEntry[] {
    const bounded = Math.max(1, Math.min(200, Math.floor(limit)));
    return this.readAuditFile().entries.slice(0, bounded);
  }

  list(originFilter?: string): BrowserVaultEntryMeta[] {
    const normalized = originFilter?.trim() ? normalizeVaultOrigin(originFilter) : undefined;
    const entries = this.readFile().entries;
    return entries
      .filter((entry) => !normalized || entry.origin === normalized)
      .sort((a, b) => (b.lastUsedAt ?? b.updatedAt) - (a.lastUsedAt ?? a.updatedAt))
      .map((entry) => toMeta(entry));
  }

  matchOrigin(urlOrOrigin: string): BrowserVaultEntryMeta[] {
    const origin = browserVaultOrigin(urlOrOrigin);
    if (!origin) return [];
    try {
      return this.list(origin);
    } catch (error) {
      // Optional login suggestions must not block ordinary browsing.
      if (error instanceof BrowserVaultError) return [];
      throw error;
    }
  }

  getMeta(id: string): BrowserVaultEntryMeta | undefined {
    const entry = this.readFile().entries.find((item) => item.id === id);
    return entry ? toMeta(entry) : undefined;
  }

  create(input: CreateBrowserVaultEntryInput): BrowserVaultEntryMeta {
    const origin = normalizeVaultOrigin(input.origin);
    const sensitiveOrigin = isSensitiveFinancialOrigin(origin);
    const username = sanitizeVaultText(input.username);
    const password = input.password;
    if (!username || username.length > 512) {
      throw new BrowserVaultError('INVALID_INPUT', 'Username must be between 1 and 512 characters.', 400);
    }
    assertValidPasswordInput(password);
    const totpSecret = normalizeOptionalTotp(input.totpSecret);
    const policy = normalizePolicyForOrigin(input.policy ?? (sensitiveOrigin ? 'manual_only' : 'ask'), origin);
    const host = new URL(origin).hostname;
    const cleanedLabel = input.label !== undefined ? sanitizeVaultText(input.label) : '';
    const label = (cleanedLabel || `${host} (${maskVaultUsername(username)})`).slice(0, 120);
    const cleanedNotes = input.notes !== undefined ? sanitizeVaultText(input.notes) : '';
    const notes = cleanedNotes ? cleanedNotes.slice(0, 500) : undefined;
    const now = Date.now();
    const id = `vault_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

    const file = this.readFile();
    if (file.entries.length >= 500) {
      throw new BrowserVaultError('VAULT_LIMIT_REACHED', 'Browser vault has reached the maximum of 500 entries.', 409);
    }

    const encrypted = this.encryptSecret(id, origin, {
      username,
      password,
      ...(totpSecret ? { totpSecret } : {}),
    });
    const stored: StoredVaultEntry = {
      id,
      origin,
      label,
      username,
      policy,
      ...(totpSecret ? { hasTotp: true } : {}),
      ...(notes ? { notes } : {}),
      createdAt: now,
      updatedAt: now,
      ...encrypted,
    };
    file.entries.push(stored);
    this.writeFile(file);
    return toMeta(stored);
  }

  update(id: string, input: UpdateBrowserVaultEntryInput): BrowserVaultEntryMeta {
    const file = this.readFile();
    const index = file.entries.findIndex((item) => item.id === id);
    if (index === -1) {
      throw new BrowserVaultError('VAULT_ENTRY_NOT_FOUND', 'Vault credential was not found.', 404);
    }
    const existing = file.entries[index]!;
    const nextUsername = input.username !== undefined ? sanitizeVaultText(input.username) : existing.username;
    if (!nextUsername || nextUsername.length > 512) {
      throw new BrowserVaultError('INVALID_INPUT', 'Username must be between 1 and 512 characters.', 400);
    }
    if (input.password !== undefined) {
      assertValidPasswordInput(input.password);
    }
    const nextPolicy = input.policy !== undefined
      ? normalizePolicyForOrigin(input.policy, existing.origin)
      : existing.policy;
    const cleanedLabel = input.label !== undefined ? sanitizeVaultText(input.label) : undefined;
    const nextLabel = cleanedLabel !== undefined
      ? (cleanedLabel || `${new URL(existing.origin).hostname} (${maskVaultUsername(nextUsername)})`).slice(0, 120)
      : existing.label;
    const cleanedNotes = input.notes !== undefined ? sanitizeVaultText(input.notes) : undefined;
    const nextNotes = cleanedNotes !== undefined
      ? (cleanedNotes ? cleanedNotes.slice(0, 500) : undefined)
      : existing.notes;
    const totpChanged = input.totpSecret !== undefined;
    const parsedNextTotp = totpChanged ? normalizeOptionalTotp(input.totpSecret) : undefined;

    let iv = existing.iv;
    let tag = existing.tag;
    let ciphertext = existing.ciphertext;
    let hasTotp = Boolean(existing.hasTotp);
    if (input.password !== undefined || nextUsername !== existing.username || totpChanged) {
      const currentSecret = this.decryptSecret(existing);
      const nextTotpSecret = totpChanged ? parsedNextTotp : currentSecret.totpSecret;
      hasTotp = Boolean(nextTotpSecret);
      const nextSecret: BrowserVaultSecret = {
        username: nextUsername,
        password: input.password !== undefined ? input.password : currentSecret.password,
        ...(nextTotpSecret ? { totpSecret: nextTotpSecret } : {}),
      };
      const reencrypted = this.encryptSecret(existing.id, existing.origin, nextSecret);
      iv = reencrypted.iv;
      tag = reencrypted.tag;
      ciphertext = reencrypted.ciphertext;
    }

    const updated: StoredVaultEntry = {
      ...existing,
      label: nextLabel,
      username: nextUsername,
      policy: nextPolicy,
      ...(hasTotp ? { hasTotp: true } : { hasTotp: undefined }),
      ...(nextNotes ? { notes: nextNotes } : { notes: undefined }),
      updatedAt: Math.max(Date.now(), existing.updatedAt + 1),
      iv,
      tag,
      ciphertext,
    };
    if (!hasTotp) delete updated.hasTotp;
    if (!nextNotes) delete updated.notes;
    file.entries[index] = updated;
    this.writeFile(file);
    return toMeta(updated);
  }

  delete(id: string): boolean {
    const file = this.readFile();
    const nextEntries = file.entries.filter((item) => item.id !== id);
    if (nextEntries.length === file.entries.length) return false;
    this.writeFile({ schemaVersion: 1, entries: nextEntries });
    return true;
  }

  /**
   * Bulk-import credentials from Chrome / Edge / Bitwarden / 1Password CSV.
   * High-risk financial origins are automatically assigned `manual_only`.
   */
  importFromCsv(
    rawCsv: string,
    options?: { defaultPolicy?: 'ask' | 'manual_only'; onDuplicate?: 'skip' | 'update' },
  ): BrowserVaultCsvImportResult {
    let parsed;
    try {
      parsed = parsePasswordManagerCsv(rawCsv);
    } catch (error) {
      throw new BrowserVaultError('INVALID_CSV', error instanceof Error ? error.message : 'Invalid CSV format.', 400);
    }
    const defaultPolicy = options?.defaultPolicy === 'manual_only' ? 'manual_only' : 'ask';
    const onDuplicate = options?.onDuplicate === 'update' ? 'update' : 'skip';
    const file = this.readFile();
    const byOriginUser = new Map<string, number>();
    file.entries.forEach((entry, idx) => byOriginUser.set(`${entry.origin}\0${entry.username}`, idx));

    let imported = 0;
    let updated = 0;
    let duplicateExisting = 0;
    let limitReached = 0;
    const now = Date.now();

    for (const row of parsed.rows) {
      const key = `${row.origin}\0${row.username}`;
      const existingIdx = byOriginUser.get(key);
      if (existingIdx !== undefined) {
        if (onDuplicate === 'skip') {
          duplicateExisting += 1;
          continue;
        }
        const existing = file.entries[existingIdx]!;
        const currentSecret = this.decryptSecret(existing);
        const nextTotp = row.totpSecret ?? currentSecret.totpSecret;
        const encrypted = this.encryptSecret(existing.id, existing.origin, {
          username: row.username,
          password: row.password,
          ...(nextTotp ? { totpSecret: nextTotp } : {}),
        });
        file.entries[existingIdx] = {
          ...existing,
          label: row.label ?? existing.label,
          ...(nextTotp ? { hasTotp: true } : {}),
          ...(row.notes ? { notes: row.notes } : {}),
          updatedAt: Math.max(now, existing.updatedAt + 1),
          ...encrypted,
        };
        updated += 1;
        continue;
      }

      if (file.entries.length >= 500) {
        limitReached += 1;
        continue;
      }
      const id = `vault_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const policy: BrowserVaultPolicy = isSensitiveFinancialOrigin(row.origin) ? 'manual_only' : defaultPolicy;
      const host = new URL(row.origin).hostname;
      const label = (row.label || `${host} (${maskVaultUsername(row.username)})`).slice(0, 120);
      const encrypted = this.encryptSecret(id, row.origin, {
        username: row.username,
        password: row.password,
        ...(row.totpSecret ? { totpSecret: row.totpSecret } : {}),
      });
      file.entries.push({
        id,
        origin: row.origin,
        label,
        username: row.username,
        policy,
        ...(row.totpSecret ? { hasTotp: true } : {}),
        ...(row.notes ? { notes: row.notes } : {}),
        createdAt: now,
        updatedAt: now,
        ...encrypted,
      });
      byOriginUser.set(key, file.entries.length - 1);
      imported += 1;
    }

    if (imported > 0 || updated > 0) {
      this.writeFile(file);
    }
    return {
      imported,
      updated,
      skipped: {
        ...parsed.skipped,
        duplicateExisting,
        limitReached,
      },
    };
  }

  /**
   * Generate a current RFC 6238 TOTP code strictly for a matching live page origin.
   */
  generateTotpForOrigin(
    id: string,
    currentUrlOrOrigin: string,
    nowMs = Date.now(),
  ): { meta: BrowserVaultEntryMeta; code: string; remainingSeconds: number; period: number } {
    const { meta, secret } = this.resolveSecretForOrigin(id, currentUrlOrOrigin);
    if (!secret.totpSecret) {
      throw new BrowserVaultError('VAULT_TOTP_NOT_CONFIGURED', 'This credential does not have a TOTP 2FA secret configured.', 400);
    }
    try {
      const generated = generateTotpCode(secret.totpSecret, nowMs);
      return { meta, ...generated };
    } catch {
      throw new BrowserVaultError('VAULT_TOTP_INVALID', 'Saved TOTP secret is invalid.', 500);
    }
  }

  /**
   * Async TOTP generator supporting locally encrypted secrets and live `op://` references.
   */
  async generateTotpForOriginAsync(
    id: string,
    currentUrlOrOrigin: string,
    nowMs = Date.now(),
  ): Promise<{ meta: BrowserVaultEntryMeta; code: string; remainingSeconds: number; period: number }> {
    const { meta, secret } = await this.resolveSecretForOriginAsync(id, currentUrlOrOrigin);
    if (!secret.totpSecret) {
      throw new BrowserVaultError('VAULT_TOTP_NOT_CONFIGURED', 'This credential does not have a TOTP 2FA secret configured.', 400);
    }
    try {
      const generated = generateTotpCode(secret.totpSecret, nowMs);
      return { meta, ...generated };
    } catch {
      throw new BrowserVaultError('VAULT_TOTP_INVALID', 'Saved TOTP secret is invalid.', 500);
    }
  }

  /**
   * Async credential resolution supporting live `op://vault/item/field` 1Password references
   * on demand without persisting plaintext passwords in the local Vault file.
   */
  async resolveSecretForOriginAsync(
    id: string,
    currentUrlOrOrigin: string,
  ): Promise<{ meta: BrowserVaultEntryMeta; secret: BrowserVaultSecret }> {
    const resolved = this.resolveSecretForOrigin(id, currentUrlOrOrigin);
    const passwordRef = resolved.secret.password.trim();
    const totpRef = resolved.secret.totpSecret?.trim();
    const needsOpPassword = passwordRef.startsWith('op://');
    const needsOpTotp = Boolean(totpRef && totpRef.startsWith('op://'));
    if (!needsOpPassword && !needsOpTotp) {
      return resolved;
    }
    const resolver = this.secretResolver ?? (this.secretResolver = new SecretResolver());
    try {
      const [livePassword, liveTotp] = await Promise.all([
        needsOpPassword
          ? resolver.resolveSingle({ provider: 'onepassword', reference: passwordRef })
          : Promise.resolve(resolved.secret.password),
        needsOpTotp
          ? resolver.resolveSingle({ provider: 'onepassword', reference: totpRef! })
          : Promise.resolve(resolved.secret.totpSecret),
      ]);
      return {
        meta: resolved.meta,
        secret: {
          username: resolved.secret.username,
          password: livePassword,
          ...(liveTotp ? { totpSecret: liveTotp } : {}),
        },
      };
    } catch (err) {
      throw new BrowserVaultError(
        'VAULT_EXTERNAL_RESOLVE_FAILED',
        err instanceof Error ? err.message : 'Failed to resolve 1Password reference via `op` CLI.',
        502,
      );
    }
  }

  /**
   * Decrypt a credential strictly for a matching live page origin.
   * Refuses cross-origin requests to prevent credential phishing/exfiltration.
   */
  resolveSecretForOrigin(id: string, currentUrlOrOrigin: string): { meta: BrowserVaultEntryMeta; secret: BrowserVaultSecret } {
    const currentOrigin = normalizeVaultOrigin(currentUrlOrOrigin);
    const file = this.readFile();
    const index = file.entries.findIndex((item) => item.id === id);
    if (index === -1) {
      throw new BrowserVaultError('VAULT_ENTRY_NOT_FOUND', 'Vault credential was not found.', 404);
    }
    const entry = file.entries[index]!;
    if (entry.origin !== currentOrigin) {
      throw new BrowserVaultError(
        'VAULT_ORIGIN_MISMATCH',
        `This credential belongs to ${entry.origin} and cannot be filled on ${currentOrigin}.`,
        409,
      );
    }
    const secret = this.decryptSecret(entry);
    entry.lastUsedAt = Date.now();
    this.writeFile(file);
    return { meta: toMeta(entry), secret };
  }

  private ensureKey(): Buffer {
    if (this.cachedKey) return this.cachedKey;
    if (this.keyBackend) {
      const stored = this.keyBackend.readKey();
      if (stored) {
        if (stored.length !== 32) {
          throw new BrowserVaultError('VAULT_KEY_CORRUPT', 'Browser vault key is invalid.', 500);
        }
        this.cachedKey = stored;
        return stored;
      }
      const key = randomBytes(32);
      this.keyBackend.writeKey(key);
      this.cachedKey = key;
      return key;
    }
    const readExisting = (): Buffer => {
      const raw = readFileSync(this.keyPath, 'utf8').trim();
      const key = Buffer.from(raw, 'base64');
      if (key.length !== 32) {
        throw new BrowserVaultError('VAULT_KEY_CORRUPT', 'Browser vault key is invalid.', 500);
      }
      this.cachedKey = key;
      return key;
    };
    if (existsSync(this.keyPath)) return readExisting();
    if (existsSync(this.wrappedKeyPath) && existsSync(this.dataPath)) {
      throw new BrowserVaultError(
        'VAULT_KEY_UNAVAILABLE',
        'Browser vault master key is stored in OS Keychain. Start xopc Desktop to unlock it.',
        500,
      );
    }
    mkdirSync(this.credentialsDir, { recursive: true, mode: 0o700 });
    const key = randomBytes(32);
    try {
      writeFileSync(this.keyPath, key.toString('base64'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      try { chmodSync(this.keyPath, 0o600); } catch { /* ignore on platforms without POSIX chmod */ }
      this.cachedKey = key;
      return key;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
        return readExisting();
      }
      throw error;
    }
  }

  private encryptSecret(id: string, origin: string, secret: BrowserVaultSecret): { iv: string; tag: string; ciphertext: string } {
    const key = this.ensureKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`${origin}:${id}`, 'utf8'));
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(secret), 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return {
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: encrypted.toString('base64'),
    };
  }

  private decryptSecret(entry: StoredVaultEntry): BrowserVaultSecret {
    const key = this.ensureKey();
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(entry.iv, 'base64'));
      decipher.setAAD(Buffer.from(`${entry.origin}:${entry.id}`, 'utf8'));
      decipher.setAuthTag(Buffer.from(entry.tag, 'base64'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(entry.ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      const parsed = JSON.parse(plain) as Partial<BrowserVaultSecret>;
      if (typeof parsed.username !== 'string' || typeof parsed.password !== 'string') {
        throw new Error('Malformed vault payload');
      }
      return {
        username: parsed.username,
        password: parsed.password,
        ...(typeof parsed.totpSecret === 'string' && parsed.totpSecret ? { totpSecret: parsed.totpSecret } : {}),
      };
    } catch {
      throw new BrowserVaultError('VAULT_DECRYPT_FAILED', 'Unable to decrypt browser vault credential.', 500);
    }
  }

  private readFile(): StoredVaultFile {
    if (!existsSync(this.dataPath)) return { schemaVersion: 1, entries: [] };
    try {
      const parsed = JSON.parse(readFileSync(this.dataPath, 'utf8')) as Partial<StoredVaultFile>;
      if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.entries)) {
        throw new Error('Unsupported vault format');
      }
      return { schemaVersion: 1, entries: parsed.entries };
    } catch {
      throw new BrowserVaultError('VAULT_CORRUPT', 'Browser vault storage file could not be read.', 500);
    }
  }

  private writeFile(file: StoredVaultFile): void {
    mkdirSync(dirname(this.dataPath), { recursive: true, mode: 0o700 });
    writeTextAtomicSync(this.dataPath, JSON.stringify(file, null, 2), { mode: 0o600, ensureDirMode: 0o700 });
  }

  private readAuditFile(): StoredVaultAuditFile {
    if (!existsSync(this.auditPath)) return { schemaVersion: 1, entries: [] };
    try {
      const parsed = JSON.parse(readFileSync(this.auditPath, 'utf8')) as Partial<StoredVaultAuditFile>;
      if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.entries)) {
        return { schemaVersion: 1, entries: [] };
      }
      return { schemaVersion: 1, entries: parsed.entries };
    } catch {
      return { schemaVersion: 1, entries: [] };
    }
  }

  private writeAuditFile(file: StoredVaultAuditFile): void {
    mkdirSync(dirname(this.auditPath), { recursive: true, mode: 0o700 });
    writeTextAtomicSync(this.auditPath, JSON.stringify(file, null, 2), { mode: 0o600, ensureDirMode: 0o700 });
  }
}

let cachedElectronEnvKeyBackend: BrowserVaultKeyBackend | undefined;

function consumeElectronKeychainEnvBackend(): BrowserVaultKeyBackend | undefined {
  if (cachedElectronEnvKeyBackend) return cachedElectronEnvKeyBackend;
  const raw = process.env.XOPC_BROWSER_VAULT_MASTER_KEY?.trim();
  if (!raw) return undefined;
  delete process.env.XOPC_BROWSER_VAULT_MASTER_KEY;
  const decoded = Buffer.from(raw, 'base64');
  if (decoded.length !== 32) return undefined;
  cachedElectronEnvKeyBackend = {
    backend: 'os_keychain',
    detail: 'AES-256-GCM wrapped by OS Keychain (Electron safeStorage)',
    readKey: () => decoded,
    writeKey: () => {
      // Master key is already persisted by Electron safeStorage in browser-vault.key.enc.
    },
  };
  return cachedElectronEnvKeyBackend;
}

function sanitizeVaultText(value: string): string {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();
}

const ONEPASSWORD_REF_RE = /^op:\/\/[^/\r\n]+(?:\/[^/\r\n]+){2,3}(?:\?[a-z-]+=[A-Za-z0-9_-]+)?$/;

function assertValidPasswordInput(password: string): void {
  if (!password || password.length > 4096) {
    throw new BrowserVaultError('INVALID_INPUT', 'Password must be between 1 and 4096 characters.', 400);
  }
  const trimmed = password.trim();
  if (trimmed.startsWith('op://') && !ONEPASSWORD_REF_RE.test(trimmed)) {
    throw new BrowserVaultError('INVALID_INPUT', 'Invalid 1Password reference. Use op://vault/item/field.', 400);
  }
}

function normalizeOptionalTotp(raw?: string): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 512) {
    throw new BrowserVaultError('INVALID_INPUT', 'TOTP secret must be at most 512 characters.', 400);
  }
  if (trimmed.startsWith('op://')) {
    if (!ONEPASSWORD_REF_RE.test(trimmed)) {
      throw new BrowserVaultError('INVALID_TOTP', 'Invalid 1Password TOTP reference. Use op://vault/item/field.', 400);
    }
    return trimmed;
  }
  try {
    parseTotpSecret(trimmed);
  } catch (error) {
    throw new BrowserVaultError('INVALID_TOTP', error instanceof Error ? error.message : 'Invalid TOTP secret.', 400);
  }
  return trimmed;
}

function normalizePolicyForOrigin(policy: BrowserVaultPolicy, origin: string): BrowserVaultPolicy {
  if (!VALID_POLICIES.has(policy)) {
    throw new BrowserVaultError('INVALID_INPUT', 'Policy must be manual_only, ask, or auto.', 400);
  }
  if (policy === 'auto' && isSensitiveFinancialOrigin(origin)) {
    throw new BrowserVaultError(
      'VAULT_POLICY_RESTRICTED',
      `Financial and payment sites (${origin}) cannot use silent auto-fill. Choose "manual_only" or "ask".`,
      400,
    );
  }
  return policy;
}

function toMeta(entry: StoredVaultEntry): BrowserVaultEntryMeta {
  const sensitiveOrigin = isSensitiveFinancialOrigin(entry.origin);
  return {
    id: entry.id,
    origin: entry.origin,
    label: entry.label,
    username: entry.username,
    usernameHint: maskVaultUsername(entry.username),
    policy: sensitiveOrigin && entry.policy === 'auto' ? 'manual_only' : entry.policy,
    sensitiveOrigin,
    hasTotp: Boolean(entry.hasTotp),
    ...(entry.notes ? { notes: entry.notes } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    ...(entry.lastUsedAt !== undefined ? { lastUsedAt: entry.lastUsedAt } : {}),
  };
}
