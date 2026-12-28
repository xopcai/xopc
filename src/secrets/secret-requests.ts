import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, readFile, rename, stat, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';

import {
  secretRequestPageUrl,
  type SecretRequestField,
  type SecretRequestView,
  type SecretSubmissionPayload,
} from '@xopcai/gateway-contract';
import { resolveStateDir } from '../config/paths-state.js';
import { createLogger } from '../utils/logger.js';
import { hasRegisteredRuntimeSecret, registerRuntimeSecret, unregisterRuntimeSecret } from '../utils/logger/redact.js';
import { AsyncMutex, SecretRequestError } from './errors.js';
import {
  DELIVERY_FILE_NAME_PATTERN,
  SECRET_REF_TTL_MS,
  STORE_FILE_NAME_PATTERN,
  deriveSecretRef,
  isValidSecretRef,
  secretFileBasename,
  secretStoreName,
  type SecretRef,
} from './secret-ref.js';
import { SecretResolver } from './secret-resolver.js';

const log = createLogger('Secrets:Requests');
const ONE_HOUR_MS = 60 * 60 * 1000;
const STORE_ENCRYPTION_PREFIX = 'xopc-sec-v1:';
const STORE_HKDF_INFO = Buffer.from('xopc/secret-request-store/v1', 'utf8');

interface StoredSecretPayload {
  conversationId: string;
  value: string;
  savedAt: number;
  /** Whether this value is sensitive and should be globally scrubbed from tool outputs and logs (defaults to true). */
  sensitive?: boolean;
  /** Optional normalized http(s) origin from the secret request URL to bind browser injection. */
  origin?: string;
}

export interface ConsumedSecretMetadata {
  value: string;
  sensitive: boolean;
  origin?: string;
  savedAt: number;
}

export interface SecretRequestsOptions {
  rootDir?: string;
  resolver?: SecretResolver;
  now?: () => number;
  unlinkFile?: (path: string) => Promise<void>;
  writeStoreEntryHook?: (storeName: string) => Promise<void>;
}

export type SecretAnswerRecordResult =
  | { ok: true; request: SecretRequestView }
  | { ok: false; reason: 'agent_stopped' | 'already_answered' | 'not_found' | 'record_failed' };

export type SecretAnswerInput = {
  request: SecretRequestView;
  loadRequest?: () => Promise<SecretRequestView | undefined> | SecretRequestView | undefined;
  submission: SecretSubmissionPayload;
  canUseReference: boolean;
  /** When true and `request.delivery === 'file'`, write 0o600 files before `recordAnswer` and clean up `.bin` on commit. */
  materializeFiles?: boolean;
  recordAnswer: (outcome: {
    status: 'saved' | 'declined';
    ref?: SecretRef;
    refs?: Record<string, SecretRef>;
    filePaths?: { file?: string; files?: Record<string, string> };
  }) => Promise<SecretAnswerRecordResult> | SecretAnswerRecordResult;
};

export type SecretAnswerResult =
  | { status: 'saved'; request: SecretRequestView; ref?: SecretRef; refs?: Record<string, SecretRef>; file?: string; files?: Record<string, string> }
  | { status: 'declined'; request: SecretRequestView };

function isEnoent(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: unknown }).code === 'ENOENT');
}

function isEexist(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: unknown }).code === 'EEXIST');
}

async function ensureSecureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

async function writeExclusiveSecureFile(path: string, data: Buffer | string): Promise<void> {
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(path, 0o600);
}

export class SecretRequests {
  readonly rootDir: string;
  readonly storeDir: string;
  readonly filesDir: string;
  readonly saltPath: string;
  readonly resolver: SecretResolver;

  private readonly now: () => number;
  private readonly unlinkFile: (path: string) => Promise<void>;
  private readonly writeStoreEntryHook?: (storeName: string) => Promise<void>;

  private readonly saltLock = new AsyncMutex();
  private readonly answerLocks = new Map<string, { mutex: AsyncMutex; pending: number }>();
  private readonly consumeLock = new AsyncMutex();
  private readonly registeredPaths = new Map<string, string>();

  private cachedSalt: Buffer | undefined;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options?: SecretRequestsOptions) {
    this.rootDir = options?.rootDir ?? join(resolveStateDir(), 'secrets');
    this.storeDir = join(this.rootDir, 'store');
    this.filesDir = join(this.rootDir, 'files');
    this.saltPath = join(this.rootDir, 'salt.bin');
    this.resolver = options?.resolver ?? new SecretResolver();
    this.now = options?.now ?? (() => Date.now());
    this.unlinkFile = options?.unlinkFile ?? ((target) => unlink(target));
    this.writeStoreEntryHook = options?.writeStoreEntryHook;
  }

  hasConfiguredProviders(): boolean {
    return this.resolver.hasConfiguredProviders();
  }

  private storePath(name: string): string {
    if (/[/\\\0]/.test(name)) {
      throw new SecretRequestError('store_failed', 'Invalid store entry name');
    }
    return join(this.storeDir, `${name}.bin`);
  }

  private async getOrCreateSalt(): Promise<Buffer> {
    if (this.cachedSalt && this.cachedSalt.length === 32) {
      return this.cachedSalt;
    }
    return this.saltLock.run(async () => {
      if (this.cachedSalt && this.cachedSalt.length === 32) {
        return this.cachedSalt;
      }
      await ensureSecureDir(this.rootDir);
      try {
        const existing = await readFile(this.saltPath);
        if (existing.length === 32) {
          await chmod(this.saltPath, 0o600);
          this.cachedSalt = existing;
          return existing;
        }
        // Repair corrupt / zero-byte salt file.
        if (existing.length === 0) {
          await unlink(this.saltPath).catch(() => {});
        } else {
          throw new SecretRequestError('store_failed', 'Secret salt file is corrupt');
        }
      } catch (err) {
        if (!isEnoent(err)) {
          if (err instanceof SecretRequestError) throw err;
          throw new SecretRequestError('store_failed', 'Failed to read secret salt');
        }
      }

      const generated = randomBytes(32);
      const tmp = `${this.saltPath}.${randomUUID()}.tmp`;
      try {
        await writeExclusiveSecureFile(tmp, generated);
        try {
          await rename(tmp, this.saltPath);
        } catch (err) {
          await unlink(tmp).catch(() => {});
          if (isEexist(err)) {
            const loaded = await readFile(this.saltPath);
            if (loaded.length === 32) {
              this.cachedSalt = loaded;
              return loaded;
            }
          }
          throw err;
        }
      } catch (err) {
        await unlink(tmp).catch(() => {});
        if (err instanceof SecretRequestError) throw err;
        throw new SecretRequestError('store_failed', 'Failed to initialize secret salt');
      }
      this.cachedSalt = generated;
      return generated;
    });
  }

  async refFor(input: { conversationId: string; requestId: string; fieldId?: string }): Promise<SecretRef> {
    const salt = await this.getOrCreateSalt();
    return deriveSecretRef({
      salt,
      conversationId: input.conversationId,
      requestId: input.requestId,
      fieldId: input.fieldId,
    });
  }

  async filePathFor(input: { conversationId: string; requestId: string; fieldId?: string }): Promise<string> {
    const ref = await this.refFor(input);
    return join(this.filesDir, secretFileBasename(ref));
  }

  private async deriveStoreKey(): Promise<Buffer> {
    const salt = await this.getOrCreateSalt();
    return Buffer.from(hkdfSync('sha256', salt, Buffer.alloc(0), STORE_HKDF_INFO, 32));
  }

  private async writeStoreEntry(name: string, payload: StoredSecretPayload): Promise<void> {
    if (this.writeStoreEntryHook) {
      await this.writeStoreEntryHook(name);
    }
    await ensureSecureDir(this.storeDir);
    const target = this.storePath(name);
    const tmp = `${target}.${randomUUID()}.tmp`;
    const key = await this.deriveStoreKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(name, 'utf8'));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(payload), 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    const encoded = `${STORE_ENCRYPTION_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
    try {
      await writeExclusiveSecureFile(tmp, encoded);
      await rename(tmp, target);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      throw new SecretRequestError(
        'store_failed',
        `Failed to stage secret entry: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async readStoreEntry(name: string): Promise<StoredSecretPayload | undefined> {
    try {
      const raw = await readFile(this.storePath(name), 'utf8');
      if (!raw.startsWith(STORE_ENCRYPTION_PREFIX)) {
        return undefined;
      }
      const parts = raw.slice(STORE_ENCRYPTION_PREFIX.length).split(':');
      if (parts.length !== 3) return undefined;
      const [ivB64, tagB64, ctB64] = parts as [string, string, string];
      const iv = Buffer.from(ivB64, 'base64');
      const tag = Buffer.from(tagB64, 'base64');
      const ciphertext = Buffer.from(ctB64, 'base64');
      if (iv.length !== 12 || tag.length !== 16) return undefined;
      const key = await this.deriveStoreKey();
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(Buffer.from(name, 'utf8'));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(plaintext) as Partial<StoredSecretPayload>;
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        typeof parsed.conversationId !== 'string' ||
        typeof parsed.value !== 'string' ||
        typeof parsed.savedAt !== 'number' ||
        !Number.isFinite(parsed.savedAt)
      ) {
        return undefined;
      }
      return {
        conversationId: parsed.conversationId,
        value: parsed.value,
        savedAt: parsed.savedAt,
        ...(typeof parsed.sensitive === 'boolean' ? { sensitive: parsed.sensitive } : {}),
        ...(typeof parsed.origin === 'string' && parsed.origin ? { origin: parsed.origin } : {}),
      };
    } catch (err) {
      if (isEnoent(err)) return undefined;
      if (err instanceof SyntaxError) return undefined;
      // Treat auth-tag/decrypt failures on tampered or corrupt .bin entries as unreadable so sweep removes them.
      if (err instanceof Error && /Unsupported state|unable to authenticate|Invalid initialization vector/i.test(err.message)) {
        return undefined;
      }
      throw new SecretRequestError('read_failed', 'Failed to read staged secret');
    }
  }

  private async removeStoreEntry(name: string): Promise<boolean> {
    try {
      await this.unlinkFile(this.storePath(name));
      return true;
    } catch (err) {
      if (isEnoent(err)) return true;
      log.warn({ err, storeName: name }, 'Failed to remove staged secret store entry');
      return false;
    }
  }

  private registerPathSecret(path: string, value: string): void {
    const existing = this.registeredPaths.get(path);
    if (existing === value && hasRegisteredRuntimeSecret(value)) {
      return;
    }
    if (existing !== undefined) {
      this.registeredPaths.delete(path);
      unregisterRuntimeSecret(existing);
    }
    registerRuntimeSecret(value);
    this.registeredPaths.set(path, value);
  }

  private unregisterPathSecret(path: string): void {
    const existing = this.registeredPaths.get(path);
    if (existing === undefined) return;
    this.registeredPaths.delete(path);
    unregisterRuntimeSecret(existing);
  }

  private transferPathRegistration(fromPath: string, toPath: string, value: string): void {
    if (this.registeredPaths.has(fromPath)) {
      this.registeredPaths.delete(fromPath);
      const prevTarget = this.registeredPaths.get(toPath);
      if (prevTarget !== undefined) {
        unregisterRuntimeSecret(prevTarget);
      }
      this.registeredPaths.set(toPath, value);
      return;
    }
    if (!this.registeredPaths.has(toPath)) {
      this.registerPathSecret(toPath, value);
    }
  }

  private async removeStagedRefs(refs: readonly SecretRef[]): Promise<void> {
    for (const ref of refs) {
      const storeName = secretStoreName(ref);
      await this.removeStoreEntry(storeName);
      this.unregisterPathSecret(this.storePath(storeName));
    }
  }

  private resolveSubmissionFields(
    request: SecretRequestView,
    submission: SecretSubmissionPayload,
  ): Array<{ fieldId?: string; value: string }> {
    if (submission.action !== 'save') return [];
    const fields = request.fields;
    if (fields && fields.length > 0) {
      if (submission.reference !== undefined || submission.value !== undefined || !submission.values) {
        throw new SecretRequestError('fields_mismatch', 'Multi-field secret request requires field values map');
      }
      const declaredIds = new Set(fields.map((f) => f.id));
      for (const key of Object.keys(submission.values)) {
        if (!declaredIds.has(key)) {
          throw new SecretRequestError('fields_mismatch', `Unexpected field "${key}"`);
        }
      }
      const resolved: Array<{ fieldId: string; value: string }> = [];
      for (const field of fields) {
        const hasKey = Object.hasOwn(submission.values, field.id);
        const val = hasKey ? submission.values[field.id] : undefined;
        if (val === undefined || val.trim().length === 0) {
          if (field.required !== false) {
            throw new SecretRequestError('fields_mismatch', `Missing required field "${field.id}"`);
          }
          continue;
        }
        resolved.push({ fieldId: field.id, value: val });
      }
      if (resolved.length === 0) {
        throw new SecretRequestError('fields_mismatch', 'At least one field value is required');
      }
      return resolved;
    }

    if (submission.values !== undefined) {
      throw new SecretRequestError('fields_mismatch', 'Single-value secret request does not accept multi-field values');
    }
    if (submission.value === undefined || submission.value.trim().length === 0) {
      throw new SecretRequestError('bad_request', 'Secret value must not be empty');
    }
    return [{ value: submission.value }];
  }

  private async withAnswerLock<T>(requestId: string, fn: () => Promise<T>): Promise<T> {
    let entry = this.answerLocks.get(requestId);
    if (!entry) {
      entry = { mutex: new AsyncMutex(), pending: 0 };
      this.answerLocks.set(requestId, entry);
    }
    entry.pending += 1;
    try {
      return await entry.mutex.run(fn);
    } finally {
      entry.pending -= 1;
      if (entry.pending === 0 && this.answerLocks.get(requestId) === entry) {
        this.answerLocks.delete(requestId);
      }
    }
  }

  async answer(input: SecretAnswerInput): Promise<SecretAnswerResult> {
    return this.withAnswerLock(input.request.requestId, async () => {
      const { submission, canUseReference, recordAnswer } = input;
      const request = input.loadRequest ? await input.loadRequest() : input.request;
      if (!request) {
        throw new SecretRequestError('not_found', 'Secret request not found');
      }
      if (request.status !== 'pending') {
        throw new SecretRequestError(
          request.status === 'cancelled' ? 'agent_stopped' : 'already_answered',
          request.status === 'cancelled' ? 'Secret request was cancelled' : 'Secret request was already answered',
        );
      }

      if (submission.action === 'decline') {
        const recorded = await recordAnswer({ status: 'declined' });
        if (recorded.ok === false) {
          throw new SecretRequestError(recorded.reason, 'Failed to record declined secret request');
        }
        return { status: 'declined', request: recorded.request };
      }

      let entries: Array<{ fieldId?: string; value: string }>;
      if (submission.reference) {
        if (!canUseReference) {
          throw new SecretRequestError('forbidden', 'Password manager references require gateway.admin scope');
        }
        if (request.fields && request.fields.length > 0) {
          throw new SecretRequestError('fields_mismatch', 'Password manager references are supported only for single-field requests');
        }
        const resolved = await this.resolver.resolveSingle(submission.reference);
        entries = [{ value: resolved }];
      } else {
        entries = this.resolveSubmissionFields(request, submission);
      }

      const stagedRefs: SecretRef[] = [];
      const savedAt = this.now();
      const fieldSensitiveById = new Map<string, boolean>(
        (request.fields ?? []).map((field) => [field.id, field.secret !== false]),
      );
      const boundOrigin = request.url ? secretRequestPageUrl(request.url)?.origin : undefined;

      try {
        for (const entry of entries) {
          const ref = await this.refFor({
            conversationId: request.conversationId,
            requestId: request.requestId,
            fieldId: entry.fieldId,
          });
          const storeName = secretStoreName(ref);
          const sensitive = entry.fieldId !== undefined ? (fieldSensitiveById.get(entry.fieldId) ?? true) : true;
          if (sensitive) {
            this.registerPathSecret(this.storePath(storeName), entry.value);
          }
          stagedRefs.push(ref);
          await this.writeStoreEntry(storeName, {
            conversationId: request.conversationId,
            value: entry.value,
            savedAt,
            sensitive,
            ...(boundOrigin ? { origin: boundOrigin } : {}),
          });
        }
      } catch (err) {
        await this.removeStagedRefs(stagedRefs);
        if (err instanceof SecretRequestError) throw err;
        throw new SecretRequestError('store_failed', 'Failed to stage secret');
      }

      const singleRef = entries.length === 1 && entries[0]!.fieldId === undefined ? stagedRefs[0] : undefined;
      const refsMap =
        entries.some((e) => e.fieldId !== undefined)
          ? Object.fromEntries(entries.map((e, i) => [e.fieldId!, stagedRefs[i]!]))
          : undefined;
      const predictedFilePaths =
        request.delivery === 'file'
          ? singleRef
            ? { file: join(this.filesDir, secretFileBasename(singleRef)) }
            : refsMap
              ? {
                  files: Object.fromEntries(
                    Object.entries(refsMap).map(([fieldId, ref]) => [
                      fieldId,
                      join(this.filesDir, secretFileBasename(ref)),
                    ]),
                  ),
                }
              : undefined
          : undefined;

      const stagedFiles: string[] = [];
      const cleanupStagedFiles = async () => {
        for (const file of stagedFiles) {
          await this.unlinkFile(file).catch(() => {});
        }
      };

      if (input.materializeFiles && request.delivery === 'file') {
        try {
          for (let i = 0; i < entries.length; i++) {
            const targetFile = join(this.filesDir, secretFileBasename(stagedRefs[i]!));
            await this.writePrivateDeliveryFile(targetFile, entries[i]!.value);
            stagedFiles.push(targetFile);
          }
        } catch (err) {
          await cleanupStagedFiles();
          await this.removeStagedRefs(stagedRefs);
          if (err instanceof SecretRequestError) throw err;
          throw new SecretRequestError('store_failed', 'Failed to write private secret file');
        }
      }

      let recorded: SecretAnswerRecordResult;
      try {
        recorded = await recordAnswer({
          status: 'saved',
          ref: singleRef,
          refs: refsMap,
          filePaths: predictedFilePaths,
        });
      } catch (err) {
        await cleanupStagedFiles();
        await this.removeStagedRefs(stagedRefs);
        if (err instanceof SecretRequestError) throw err;
        throw new SecretRequestError('record_failed', 'Failed to persist secret request status');
      }

      if (recorded.ok === false || recorded.request.status !== 'saved') {
        await cleanupStagedFiles();
        await this.removeStagedRefs(stagedRefs);
        throw new SecretRequestError(
          recorded.ok === false ? recorded.reason : 'agent_stopped',
          'Secret request closed before save completed',
        );
      }

      if (stagedFiles.length > 0) {
        // Keep runtime secrets registered for the 24h private file lifetime; only remove the temporary .bin store entries.
        for (let i = 0; i < stagedRefs.length; i += 1) {
          const storeName = secretStoreName(stagedRefs[i]!);
          await this.removeStoreEntry(storeName);
          const fieldId = entries[i]!.fieldId;
          const sensitive = fieldId !== undefined ? (fieldSensitiveById.get(fieldId) ?? true) : true;
          if (sensitive) {
            this.transferPathRegistration(this.storePath(storeName), stagedFiles[i]!, entries[i]!.value);
          }
        }
      }

      return {
        status: 'saved',
        request: recorded.request,
        ...(singleRef ? { ref: singleRef } : {}),
        ...(refsMap ? { refs: refsMap } : {}),
        ...(predictedFilePaths ?? {}),
      };
    });
  }

  private async readVerifiedStoreRef(input: { ref: string; conversationId: string }): Promise<{
    storeName: string;
    payload: StoredSecretPayload;
  }> {
    if (!isValidSecretRef(input.ref)) {
      throw new SecretRequestError('invalid_ref', 'Invalid secret reference format');
    }
    const storeName = secretStoreName(input.ref);
    const payload = await this.readStoreEntry(storeName);
    if (!payload) {
      throw new SecretRequestError('ref_unavailable', 'Secret reference is unavailable or already used');
    }
    if (payload.conversationId !== input.conversationId) {
      // Do NOT delete the entry on cross-conversation mismatch!
      throw new SecretRequestError('ref_unavailable', 'Secret reference does not belong to this conversation');
    }
    if (this.now() - payload.savedAt > SECRET_REF_TTL_MS) {
      await this.removeStoreEntry(storeName);
      this.unregisterPathSecret(this.storePath(storeName));
      throw new SecretRequestError('ref_expired', 'Secret reference has expired');
    }
    return { storeName, payload };
  }

  /** Strictly one-use consume: deletes the `.bin` entry BEFORE returning the plaintext value. */
  async consume(input: { ref: string; conversationId: string }): Promise<string> {
    const consumed = await this.consumeWithMetadata(input);
    return consumed.value;
  }

  /** Strictly one-use consume returning plaintext plus sensitivity and optional origin binding metadata. */
  async consumeWithMetadata(input: { ref: string; conversationId: string }): Promise<ConsumedSecretMetadata> {
    return this.consumeLock.run(async () => {
      const { storeName, payload } = await this.readVerifiedStoreRef(input);
      const removed = await this.removeStoreEntry(storeName);
      if (!removed) {
        throw new SecretRequestError('consume_failed', 'Failed to consume staged secret');
      }
      this.registeredPaths.delete(this.storePath(storeName));
      return {
        value: payload.value,
        sensitive: payload.sensitive !== false,
        savedAt: payload.savedAt,
        ...(payload.origin ? { origin: payload.origin } : {}),
      };
    });
  }

  /**
   * Restore a consumed secret-ref entry when a tool rejects the call pre-flight before dispatching
   * any action with that value. Preserves the original `savedAt` timestamp so TTL is never extended.
   */
  async restoreConsumed(input: {
    ref: string;
    conversationId: string;
    metadata: { value: string; sensitive?: boolean; origin?: string; savedAt?: number };
  }): Promise<void> {
    if (!isValidSecretRef(input.ref)) return;
    const savedAt = typeof input.metadata.savedAt === 'number' && Number.isFinite(input.metadata.savedAt)
      ? input.metadata.savedAt
      : this.now();
    if (this.now() - savedAt > SECRET_REF_TTL_MS) return;
    const sensitive = input.metadata.sensitive !== false;
    await this.consumeLock.run(async () => {
      const storeName = secretStoreName(input.ref);
      await this.writeStoreEntry(storeName, {
        conversationId: input.conversationId,
        value: input.metadata.value,
        savedAt,
        sensitive,
        ...(input.metadata.origin ? { origin: input.metadata.origin } : {}),
      });
      if (sensitive) {
        this.registerPathSecret(this.storePath(storeName), input.metadata.value);
      }
    });
  }

  private async writePrivateDeliveryFile(targetFile: string, value: string): Promise<void> {
    await ensureSecureDir(this.filesDir);
    const partialFile = `${targetFile}.partial`;
    await unlink(partialFile).catch(() => {});
    try {
      await writeExclusiveSecureFile(partialFile, Buffer.from(value, 'utf8'));
      await rename(partialFile, targetFile);
      await chmod(targetFile, 0o600);
      const timestamp = new Date(this.now());
      await utimes(targetFile, timestamp, timestamp);
    } catch (err) {
      await unlink(partialFile).catch(() => {});
      throw new SecretRequestError(
        'store_failed',
        `Failed to write private secret file: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async fileExists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch (err) {
      if (isEnoent(err)) return false;
      throw new SecretRequestError('store_failed', 'Failed to inspect staged secret file');
    }
  }

  async saveToFile(input: {
    conversationId: string;
    request: Pick<SecretRequestView, 'requestId' | 'conversationId' | 'status' | 'delivery' | 'fields'>;
  }): Promise<{ file: string } | { files: Record<string, string> }> {
    return this.consumeLock.run(async () => {
      const { conversationId, request } = input;
      if (
        request.conversationId !== conversationId ||
        request.status !== 'saved' ||
        request.delivery !== 'file'
      ) {
        throw new SecretRequestError('not_a_file_request', 'Secret request is not a saved file delivery request');
      }

      const deliverOne = async (fieldId?: string): Promise<string> => {
        const ref = await this.refFor({
          conversationId,
          requestId: request.requestId,
          fieldId,
        });
        const storeName = secretStoreName(ref);
        const targetFile = join(this.filesDir, secretFileBasename(ref));

        if (await this.fileExists(targetFile)) {
          const storePath = this.storePath(storeName);
          const removed = await this.removeStoreEntry(storeName);
          if (!removed) {
            throw new SecretRequestError('consume_failed', 'Failed to remove staged store copy after file delivery');
          }
          const tracked = this.registeredPaths.get(storePath);
          if (tracked !== undefined) {
            this.transferPathRegistration(storePath, targetFile, tracked);
          }
          return targetFile;
        }

        const { payload } = await this.readVerifiedStoreRef({ ref, conversationId });
        await this.writePrivateDeliveryFile(targetFile, payload.value);
        const removed = await this.removeStoreEntry(storeName);
        if (!removed) {
          throw new SecretRequestError('consume_failed', 'Failed to remove staged store copy after file delivery');
        }
        if (payload.sensitive !== false) {
          this.transferPathRegistration(this.storePath(storeName), targetFile, payload.value);
        }
        return targetFile;
      };

      if (request.fields && request.fields.length > 0) {
        const files: Record<string, string> = {};
        for (const field of request.fields) {
          const ref = await this.refFor({
            conversationId,
            requestId: request.requestId,
            fieldId: field.id,
          });
          const storeExists = await this.fileExists(this.storePath(secretStoreName(ref)));
          const fileExists = await this.fileExists(join(this.filesDir, secretFileBasename(ref)));
          if (!storeExists && !fileExists && field.required === false) {
            continue;
          }
          files[field.id] = await deliverOne(field.id);
        }
        return { files };
      }

      return { file: await deliverOne(undefined) };
    });
  }

  /** Write a user-pasted value directly to an owner-only 24h file (preserving exact whitespace). */
  async savePasted(input: {
    conversationId: string;
    requestNamespace: string;
    requestKey: string;
    value: string;
  }): Promise<string> {
    if (typeof input.value !== 'string' || input.value.length === 0) {
      throw new SecretRequestError('bad_request', 'Pasted secret value must not be empty');
    }
    return this.consumeLock.run(async () => {
      const ref = await this.refFor({
        conversationId: input.conversationId,
        requestId: `pasted\u0000${input.requestNamespace}`,
        fieldId: input.requestKey,
      });
      const targetFile = join(this.filesDir, secretFileBasename(ref));
      let existingInfo: Stats | undefined;
      try {
        existingInfo = await lstat(targetFile);
      } catch (err) {
        if (!isEnoent(err)) {
          throw new SecretRequestError('store_failed', 'Failed to inspect staged secret file');
        }
      }
      if (existingInfo) {
        if (existingInfo.isSymbolicLink()) {
          await this.unlinkFile(targetFile).catch((err) => {
            if (!isEnoent(err)) {
              throw new SecretRequestError('store_failed', 'Failed to remove symlink at staged secret path');
            }
          });
        } else {
          const oldContent = await readFile(targetFile, 'utf8').catch(() => undefined);
          const expired = this.now() - existingInfo.mtimeMs > SECRET_REF_TTL_MS;
          if (!expired && oldContent === input.value) {
            this.registerPathSecret(targetFile, input.value);
            return targetFile;
          }
          this.unregisterPathSecret(targetFile);
          if (expired) {
            await this.unlinkFile(targetFile).catch((err) => {
              if (!isEnoent(err)) {
                throw new SecretRequestError('store_failed', 'Failed to remove expired staged secret file');
              }
            });
          }
        }
      }
      this.registerPathSecret(targetFile, input.value);
      try {
        await this.writePrivateDeliveryFile(targetFile, input.value);
      } catch (err) {
        this.unregisterPathSecret(targetFile);
        throw err;
      }
      return targetFile;
    });
  }

  /** Sweep expired `.bin` store entries and 24h private delivery files (`> 24h`). */
  async sweepExpired(): Promise<{ removedStoreEntries: number; removedFiles: number }> {
    let removedStoreEntries = 0;
    let removedFiles = 0;
    const now = this.now();

    try {
      const entries = await readdir(this.storeDir).catch((err) => {
        if (isEnoent(err)) return [] as string[];
        throw err;
      });
      for (const fileName of entries) {
        const match = STORE_FILE_NAME_PATTERN.exec(fileName);
        if (!match) continue;
        const storeName = match[1]!;
        const fullPath = this.storePath(storeName);
        try {
          const payload = await this.readStoreEntry(storeName);
          if (!payload || now - payload.savedAt > SECRET_REF_TTL_MS) {
            this.unregisterPathSecret(fullPath);
            await this.unlinkFile(fullPath).catch(() => {});
            removedStoreEntries += 1;
          }
        } catch {
          this.unregisterPathSecret(fullPath);
          await this.unlinkFile(fullPath).catch(() => {});
          removedStoreEntries += 1;
        }
      }
    } catch (err) {
      log.warn({ err }, 'Secret store expiration sweep failed');
    }

    try {
      const files = await readdir(this.filesDir).catch((err) => {
        if (isEnoent(err)) return [] as string[];
        throw err;
      });
      for (const fileName of files) {
        if (!DELIVERY_FILE_NAME_PATTERN.test(fileName)) continue;
        const fullPath = join(this.filesDir, fileName);
        try {
          const info = await lstat(fullPath);
          if (info.isSymbolicLink() || now - info.mtimeMs > SECRET_REF_TTL_MS) {
            if (!info.isSymbolicLink()) {
              this.unregisterPathSecret(fullPath);
            }
            await this.unlinkFile(fullPath).catch(() => {});
            removedFiles += 1;
          }
        } catch (err) {
          if (!isEnoent(err)) {
            log.warn({ err, fileName }, 'Failed to inspect staged secret file during sweep');
          }
        }
      }
    } catch (err) {
      log.warn({ err }, 'Secret file expiration sweep failed');
    }

    return { removedStoreEntries, removedFiles };
  }

  startSweepTimer(): void {
    void this.sweepExpired().catch((err) => {
      log.warn({ err }, 'Startup secret expiration sweep failed');
    });
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      void this.sweepExpired().catch((err) => {
        log.warn({ err }, 'Hourly secret expiration sweep failed');
      });
    }, ONE_HOUR_MS);
    this.sweepTimer.unref?.();
  }

  stopSweepTimer(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }
}
