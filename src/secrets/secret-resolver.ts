import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { secretRequestReferenceFailureMessage, type SecretReference } from '@xopcai/gateway-contract';
import { runProcess } from '../process/run-process.js';
import { AsyncMutex, SecretRequestError } from './errors.js';

const defaultExecFile: ExecFileLike = async (file, args, options) => {
  const result = await runProcess({
    program: file,
    args,
    timeoutMs: options.timeout,
    maxOutputBytes: options.maxBuffer,
    signal: options.signal,
    env: options.env,
    shell: false,
  });
  if (result.timedOut) {
    const err = new Error('Process timed out') as Error & { code?: string; killed?: boolean };
    err.code = 'ETIMEDOUT';
    err.killed = true;
    throw err;
  }
  if (result.aborted) {
    const err = new Error('Process aborted');
    err.name = 'AbortError';
    throw err;
  }
  if (result.exitCode !== 0) {
    throw new Error(result.stderr || `Process exited with code ${result.exitCode}`);
  }
  return { stdout: result.stdout, stderr: result.stderr };
};

export const ONE_PASSWORD_READ_TIMEOUT_MS = 45_000;
const ONEPASSWORD_ACCOUNT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ONEPASSWORD_REFERENCE_PATTERN =
  /^op:\/\/[^/\r\n]+(?:\/[^/\r\n]+){2,3}(?:\?[a-z-]+=[A-Za-z0-9_-]+)?$/;

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: { timeout?: number; env?: NodeJS.ProcessEnv; maxBuffer?: number; signal?: AbortSignal },
) => Promise<{ stdout: string; stderr: string }>;

export interface SecretProviderDriver {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly referencePlaceholder: string;
  isReference(reference: string): boolean;
  read(
    references: readonly string[],
    options?: { config?: Record<string, unknown>; signal?: AbortSignal },
  ): Promise<ReadonlyArray<string | undefined>>;
}

function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; killed?: unknown; signal?: unknown; name?: unknown };
  return (
    rec.code === 'ETIMEDOUT' ||
    rec.killed === true ||
    rec.signal === 'SIGTERM' ||
    rec.name === 'AbortError'
  );
}

function nonBlankPreserved(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.trim().length > 0 ? value : undefined;
}

export class OnePasswordDriver implements SecretProviderDriver {
  readonly id = 'one_password';
  readonly kind = 'one_password';
  readonly label = '1Password';
  readonly referencePlaceholder = 'op://vault/item/field';

  private readonly execFileFn: ExecFileLike;
  private readonly timeoutMs: number;
  private readonly defaultAccount?: string;

  constructor(options?: {
    execFileFn?: ExecFileLike;
    timeoutMs?: number;
    account?: string;
  }) {
    this.execFileFn = options?.execFileFn ?? (defaultExecFile as unknown as ExecFileLike);
    this.timeoutMs = options?.timeoutMs ?? ONE_PASSWORD_READ_TIMEOUT_MS;
    this.defaultAccount = options?.account;
  }

  isReference(reference: string): boolean {
    if (typeof reference !== 'string') return false;
    if (reference.length === 0 || reference.length > 1024) return false;
    return ONEPASSWORD_REFERENCE_PATTERN.test(reference);
  }

  private resolveAccount(config?: Record<string, unknown>): string | undefined {
    const raw = typeof config?.account === 'string' ? config.account.trim() : this.defaultAccount?.trim();
    if (!raw) return undefined;
    if (raw.length > 253 || !ONEPASSWORD_ACCOUNT_PATTERN.test(raw)) return undefined;
    return raw;
  }

  private async runOp(args: readonly string[], signal?: AbortSignal): Promise<string> {
    const { stdout } = await this.execFileFn('op', args, {
      timeout: this.timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      signal,
      env: { ...process.env, NO_COLOR: '1' },
    });
    return stdout;
  }

  private async readSingle(
    reference: string,
    account: string | undefined,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (!this.isReference(reference)) return undefined;
    const args = ['--cache=false', 'read', ...(account ? ['--account', account] : []), '--no-newline', reference];
    try {
      const stdout = await this.runOp(args, signal);
      return nonBlankPreserved(stdout);
    } catch {
      return undefined;
    }
  }

  async read(
    references: readonly string[],
    options?: { config?: Record<string, unknown>; signal?: AbortSignal },
  ): Promise<ReadonlyArray<string | undefined>> {
    if (references.length === 0) return [];
    const account = this.resolveAccount(options?.config);
    if (references.length === 1) {
      return [await this.readSingle(references[0]!, account, options?.signal)];
    }

    const validIndices: number[] = [];
    for (let i = 0; i < references.length; i++) {
      if (this.isReference(references[i]!)) validIndices.push(i);
    }
    const results: Array<string | undefined> = new Array(references.length).fill(undefined);
    if (validIndices.length === 0) return results;

    const separator = `__xopc-secret-${randomUUID()}__`;
    const template = validIndices.map((idx) => `{{ ${references[idx]} }}`).join(`\n${separator}\n`);
    const dir = await mkdtemp(join(tmpdir(), 'xopc-op-inject-'));
    const templatePath = join(dir, 'template.txt');
    let timedOut = false;
    try {
      await writeFile(templatePath, template, { mode: 0o600 });
      const args = ['--cache=false', 'inject', ...(account ? ['--account', account] : []), '-i', templatePath];
      const stdout = await this.runOp(args, options?.signal);
      const parts = stdout.split(`\n${separator}\n`);
      if (parts.length === validIndices.length) {
        validIndices.forEach((origIdx, pos) => {
          results[origIdx] = nonBlankPreserved(parts[pos]);
        });
        return results;
      }
    } catch (err) {
      if (isTimeoutError(err)) {
        timedOut = true;
      }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }

    if (timedOut) {
      return results;
    }

    for (const origIdx of validIndices) {
      results[origIdx] = await this.readSingle(references[origIdx]!, account, options?.signal);
    }
    return results;
  }
}

export interface SecretResolverOptions {
  drivers?: readonly SecretProviderDriver[];
  configs?: Record<string, Record<string, unknown>>;
}

export class SecretResolver {
  private readonly driversById: Record<string, SecretProviderDriver> = Object.create(null);
  private readonly configsById: Record<string, Record<string, unknown>> = Object.create(null);
  private readonly readLock = new AsyncMutex();
  private readonly cache = new Map<string, string | undefined>();

  constructor(options?: SecretResolverOptions) {
    const drivers = options?.drivers ?? [new OnePasswordDriver()];
    for (const driver of drivers) {
      this.driversById[driver.id] = driver;
    }
    if (options?.configs) {
      for (const [key, value] of Object.entries(options.configs)) {
        if (Object.hasOwn(this.driversById, key)) {
          this.configsById[key] = value;
        }
      }
    }
  }

  hasConfiguredProviders(): boolean {
    return Object.keys(this.driversById).length > 0;
  }

  listProviders(): Array<{ id: string; label: string; referencePlaceholder: string }> {
    return Object.values(this.driversById).map((driver) => ({
      id: driver.id,
      label: driver.label,
      referencePlaceholder: driver.referencePlaceholder,
    }));
  }

  label(providerId: string): string {
    return Object.hasOwn(this.driversById, providerId) ? this.driversById[providerId]!.label : providerId;
  }

  private getDriver(providerId: string): SecretProviderDriver | undefined {
    return Object.hasOwn(this.driversById, providerId) ? this.driversById[providerId] : undefined;
  }

  private cacheKey(provider: string, reference: string): string {
    const cfg = Object.hasOwn(this.configsById, provider) ? JSON.stringify(this.configsById[provider]) : '';
    return `${provider}\u0000${reference}\u0000${cfg}`;
  }

  async invalidate(references?: readonly SecretReference[]): Promise<void> {
    await this.readLock.run(async () => {
      if (!references) {
        this.cache.clear();
        return;
      }
      for (const ref of references) {
        this.cache.delete(this.cacheKey(ref.provider, ref.reference));
      }
    });
  }

  async read(references: readonly SecretReference[], signal?: AbortSignal): Promise<ReadonlyArray<string | undefined>> {
    if (references.length === 0) return [];
    const results: Array<string | undefined> = new Array(references.length).fill(undefined);
    const missingByProvider = new Map<string, Array<{ index: number; reference: string }>>();

    for (let i = 0; i < references.length; i++) {
      const item = references[i]!;
      const key = this.cacheKey(item.provider, item.reference);
      if (this.cache.has(key)) {
        results[i] = this.cache.get(key);
        continue;
      }
      const bucket = missingByProvider.get(item.provider) ?? [];
      bucket.push({ index: i, reference: item.reference });
      missingByProvider.set(item.provider, bucket);
    }

    if (missingByProvider.size === 0) return results;

    await this.readLock.run(async () => {
      for (const [provider, entries] of missingByProvider) {
        const driver = this.getDriver(provider);
        if (!driver) {
          for (const entry of entries) {
            results[entry.index] = undefined;
          }
          continue;
        }
        const stillMissing = entries.filter((entry) => !this.cache.has(this.cacheKey(provider, entry.reference)));
        for (const entry of entries) {
          const key = this.cacheKey(provider, entry.reference);
          if (this.cache.has(key)) results[entry.index] = this.cache.get(key);
        }
        if (stillMissing.length === 0) continue;

        const config = Object.hasOwn(this.configsById, provider) ? this.configsById[provider] : undefined;
        let fetched: ReadonlyArray<string | undefined>;
        try {
          fetched = await driver.read(
            stillMissing.map((e) => e.reference),
            { config, signal },
          );
        } catch {
          fetched = new Array(stillMissing.length).fill(undefined);
        }

        stillMissing.forEach((entry, idx) => {
          const value = nonBlankPreserved(fetched[idx]);
          this.cache.set(this.cacheKey(provider, entry.reference), value);
          results[entry.index] = value;
        });
      }
    });

    return results;
  }

  /** Invalidate cache and perform a single fresh read at submission time. */
  async resolveSingle(ref: SecretReference, signal?: AbortSignal): Promise<string> {
    const label = this.label(ref.provider);
    const driver = this.getDriver(ref.provider);
    if (!driver || !driver.isReference(ref.reference)) {
      throw new SecretRequestError(
        'reference_unreadable',
        secretRequestReferenceFailureMessage(label),
        label,
      );
    }

    const value = await this.readLock.run(async () => {
      const key = this.cacheKey(ref.provider, ref.reference);
      this.cache.delete(key);
      const config = Object.hasOwn(this.configsById, ref.provider) ? this.configsById[ref.provider] : undefined;
      let fetched: ReadonlyArray<string | undefined>;
      try {
        fetched = await driver.read([ref.reference], { config, signal });
      } catch {
        fetched = [undefined];
      }
      const resolved = nonBlankPreserved(fetched[0]);
      this.cache.delete(key);
      return resolved;
    });
    if (value === undefined) {
      throw new SecretRequestError(
        'reference_unreadable',
        secretRequestReferenceFailureMessage(label),
        label,
      );
    }
    return value;
  }
}
