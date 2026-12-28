import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SecretRequestView } from '@xopcai/gateway-contract';
import { afterEach, describe, expect, it } from 'vitest';

import {
  clearRuntimeSecretsForTests,
  redactLogRecord,
  redactSensitiveOutput,
} from '../../utils/logger/redact.js';
import {
  SECRET_REF_PATTERN,
  SECRET_REF_TTL_MS,
  SecretRequestError,
  SecretRequests,
  SecretResolver,
  type SecretProviderDriver,
} from '../index.js';

const tempDirs: string[] = [];

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'xopc-secrets-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeView(overrides: Partial<SecretRequestView> = {}): SecretRequestView {
  return {
    requestId: 'req-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    toolCallId: 'tc-1',
    label: 'API Key',
    reason: 'Needed for request',
    delivery: 'tool',
    status: 'pending',
    supportsReference: true,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

afterEach(async () => {
  clearRuntimeSecretsForTests();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('SecretRequests staging, one-use consume, file delivery & sweep', () => {
  it('stages a single secret as HMAC secret-ref:<32hex>, consumes once, and deletes before returning', async () => {
    const rootDir = await makeTempRoot();
    const secrets = new SecretRequests({ rootDir });
    let view = makeView();

    const answered = await secrets.answer({
      request: view,
      submission: { action: 'save', value: 'super-secret-value-42' },
      canUseReference: true,
      recordAnswer: ({ status, ref }) => {
        expect(status).toBe('saved');
        expect(ref).toMatch(SECRET_REF_PATTERN);
        view = { ...view, status: 'saved', updatedAt: 2_000 };
        return { ok: true, request: view };
      },
    });

    expect(answered.status).toBe('saved');
    if (answered.status !== 'saved') throw new Error('expected saved');
    expect(answered.ref).toMatch(SECRET_REF_PATTERN);

    const rootMode = (await stat(rootDir)).mode & 0o777;
    const saltMode = (await stat(join(rootDir, 'salt.bin'))).mode & 0o777;
    expect(rootMode).toBe(0o700);
    expect(saltMode).toBe(0o600);

    // Registered in runtime redaction while staged.
    expect(redactSensitiveOutput('leaked super-secret-value-42 here')).toBe('leaked [REDACTED] here');
    expect(redactLogRecord({ msg: 'token super-secret-value-42' }).msg).toBe('token [REDACTED]');

    // First consume returns plaintext and deletes .bin.
    const consumed = await secrets.consume({ ref: answered.ref!, conversationId: 'conv-1' });
    expect(consumed).toBe('super-secret-value-42');
    expect(await readdir(secrets.storeDir)).toEqual([]);

    // Second consume fails ref_unavailable.
    await expect(secrets.consume({ ref: answered.ref!, conversationId: 'conv-1' })).rejects.toMatchObject({
      code: 'ref_unavailable',
    });
  });

  it('rejects cross-conversation consume without deleting the owning conversation entry', async () => {
    const rootDir = await makeTempRoot();
    const secrets = new SecretRequests({ rootDir });
    const view = makeView({ conversationId: 'conv-owner' });

    const answered = await secrets.answer({
      request: view,
      submission: { action: 'save', value: 'owner-secret-99' },
      canUseReference: false,
      recordAnswer: () => ({ ok: true, request: { ...view, status: 'saved' } }),
    });
    if (answered.status !== 'saved') throw new Error('expected saved');

    await expect(secrets.consume({ ref: answered.ref!, conversationId: 'conv-other' })).rejects.toMatchObject({
      code: 'ref_unavailable',
    });
    // Still consumable by the owner!
    expect(await secrets.consume({ ref: answered.ref!, conversationId: 'conv-owner' })).toBe('owner-secret-99');
  });

  it('serializes concurrent consume() calls so only one caller receives the secret', async () => {
    const rootDir = await makeTempRoot();
    const secrets = new SecretRequests({ rootDir });
    const view = makeView();

    const answered = await secrets.answer({
      request: view,
      submission: { action: 'save', value: 'race-secret-xyz' },
      canUseReference: false,
      recordAnswer: () => ({ ok: true, request: { ...view, status: 'saved' } }),
    });
    if (answered.status !== 'saved') throw new Error('expected saved');

    const results = await Promise.allSettled([
      secrets.consume({ ref: answered.ref!, conversationId: 'conv-1' }),
      secrets.consume({ ref: answered.ref!, conversationId: 'conv-1' }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((fulfilled[0] as PromiseFulfilledResult<string>).value).toBe('race-secret-xyz');
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: 'ref_unavailable' });
  });

  it('serializes concurrent answer() calls and prevents mixing multi-field values', async () => {
    const rootDir = await makeTempRoot();
    const secrets = new SecretRequests({ rootDir });

    let current = makeView({
      requestId: 'req-2',
      delivery: 'file',
      fields: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
    });
    const loadRequest = () => current;

    const c1 = secrets.answer({
      request: current,
      loadRequest,
      submission: { action: 'save', values: { a: '1111', b: '2222' } },
      canUseReference: false,
      recordAnswer: async () => {
        await new Promise((r) => setTimeout(r, 20));
        if (current.status !== 'pending') return { ok: false, reason: 'already_answered' };
        current = { ...current, status: 'saved' };
        return { ok: true, request: current };
      },
    });
    const c2 = secrets.answer({
      request: current,
      loadRequest,
      submission: { action: 'save', values: { a: '3333', b: '4444' } },
      canUseReference: false,
      recordAnswer: async () => {
        if (current.status !== 'pending') return { ok: false, reason: 'already_answered' };
        current = { ...current, status: 'saved' };
        return { ok: true, request: current };
      },
    });
    const [res1, res2] = await Promise.allSettled([c1, c2]);
    expect(res1.status).toBe('fulfilled');
    expect(res2.status).toBe('rejected');
    expect((res2 as PromiseRejectedResult).reason).toMatchObject({ code: 'already_answered' });
    const delivered = await secrets.saveToFile({ conversationId: 'conv-1', request: current });
    expect('files' in delivered).toBe(true);
    if ('files' in delivered) {
      expect(await readFile(delivered.files.a, 'utf8')).toBe('1111');
      expect(await readFile(delivered.files.b, 'utf8')).toBe('2222');
    }
  });

  it('fails closed with consume_failed if unlink fails on consume()', async () => {
    const rootDir = await makeTempRoot();
    let failUnlink = true;
    const secrets = new SecretRequests({
      rootDir,
      unlinkFile: async (target) => {
        if (failUnlink) throw new Error('EPERM');
        const { unlink } = await import('node:fs/promises');
        await unlink(target);
      },
    });
    const view = makeView();
    const answered = await secrets.answer({
      request: view,
      submission: { action: 'save', value: 'must-not-leak-twice' },
      canUseReference: false,
      recordAnswer: () => ({ ok: true, request: { ...view, status: 'saved' } }),
    });
    if (answered.status !== 'saved') throw new Error('expected saved');

    await expect(secrets.consume({ ref: answered.ref!, conversationId: 'conv-1' })).rejects.toMatchObject({
      code: 'consume_failed',
    });

    failUnlink = false;
    expect(await secrets.consume({ ref: answered.ref!, conversationId: 'conv-1' })).toBe('must-not-leak-twice');
  });

  it('rolls back .bin files on mid-write failure, record_failed, or concurrent agent_stopped', async () => {
    const rootDir = await makeTempRoot();
    let writeCount = 0;
    const flakySecrets = new SecretRequests({
      rootDir,
      writeStoreEntryHook: async () => {
        writeCount += 1;
        if (writeCount === 2) throw new Error('disk full');
      },
    });
    const multiView = makeView({
      delivery: 'file',
      fields: [
        { id: 'first', label: 'First' },
        { id: 'second', label: 'Second' },
      ],
    });
    await expect(
      flakySecrets.answer({
        request: multiView,
        submission: { action: 'save', values: { first: 'val1', second: 'val2' } },
        canUseReference: false,
        recordAnswer: () => ({ ok: true, request: { ...multiView, status: 'saved' } }),
      }),
    ).rejects.toBeInstanceOf(Error);
    expect(await readdir(flakySecrets.storeDir)).toEqual([]);

    const secrets = new SecretRequests({ rootDir });
    await expect(
      secrets.answer({
        request: multiView,
        submission: { action: 'save', values: { first: 'val1', second: 'val2' } },
        canUseReference: false,
        recordAnswer: () => {
          throw new Error('SQLite busy');
        },
      }),
    ).rejects.toMatchObject({ code: 'record_failed' });
    expect(await readdir(secrets.storeDir)).toEqual([]);

    await expect(
      secrets.answer({
        request: multiView,
        submission: { action: 'save', values: { first: 'val1', second: 'val2' } },
        canUseReference: false,
        recordAnswer: () => ({ ok: true, request: { ...multiView, status: 'cancelled' } }),
      }),
    ).rejects.toMatchObject({ code: 'agent_stopped' });
    expect(await readdir(secrets.storeDir)).toEqual([]);
  });

  it('delivers 0o600 private files atomically, supports idempotent retry, and enforces not_a_file_request', async () => {
    const rootDir = await makeTempRoot();
    const secrets = new SecretRequests({ rootDir });

    const toolView = makeView({ requestId: 'req-tool', delivery: 'tool' });
    const toolAnswered = await secrets.answer({
      request: toolView,
      submission: { action: 'save', value: 'tool-secret-1' },
      canUseReference: false,
      recordAnswer: () => ({ ok: true, request: { ...toolView, status: 'saved' } }),
    });
    if (toolAnswered.status !== 'saved') throw new Error('expected saved');
    await expect(
      secrets.saveToFile({ conversationId: 'conv-1', request: { ...toolView, status: 'saved' } }),
    ).rejects.toMatchObject({ code: 'not_a_file_request' });
    expect(await secrets.consume({ ref: toolAnswered.ref!, conversationId: 'conv-1' })).toBe('tool-secret-1');

    const fileView = makeView({ requestId: 'req-file', delivery: 'file' });
    await secrets.answer({
      request: fileView,
      submission: { action: 'save', value: 'file-secret-123' },
      canUseReference: false,
      recordAnswer: () => ({ ok: true, request: { ...fileView, status: 'saved' } }),
    });

    const first = await secrets.saveToFile({ conversationId: 'conv-1', request: { ...fileView, status: 'saved' } });
    expect('file' in first).toBe(true);
    if (!('file' in first)) throw new Error('expected file');

    const filesDirMode = (await stat(secrets.filesDir)).mode & 0o777;
    const fileMode = (await stat(first.file)).mode & 0o777;
    expect(filesDirMode).toBe(0o700);
    expect(fileMode).toBe(0o600);
    expect(await readFile(first.file, 'utf8')).toBe('file-secret-123');
    expect(await readdir(secrets.storeDir)).toEqual([]);

    // Retry returns same path idempotently.
    const second = await secrets.saveToFile({ conversationId: 'conv-1', request: { ...fileView, status: 'saved' } });
    expect(second).toEqual(first);
  });

  it('enforces 24h TTL on consume() and sweeps expired .bin entries and files (> 24h)', async () => {
    const rootDir = await makeTempRoot();
    let now = 10_000_000;
    const secrets = new SecretRequests({ rootDir, now: () => now });

    const viewA = makeView({ requestId: 'req-a', delivery: 'tool' });
    const ansA = await secrets.answer({
      request: viewA,
      submission: { action: 'save', value: 'secret-a-expiring' },
      canUseReference: false,
      recordAnswer: () => ({ ok: true, request: { ...viewA, status: 'saved' } }),
    });
    if (ansA.status !== 'saved') throw new Error('expected saved');

    const viewB = makeView({ requestId: 'req-b', delivery: 'file' });
    await secrets.answer({
      request: viewB,
      submission: { action: 'save', value: 'secret-b-file-expiring' },
      canUseReference: false,
      recordAnswer: () => ({ ok: true, request: { ...viewB, status: 'saved' } }),
    });
    const delivered = await secrets.saveToFile({ conversationId: 'conv-1', request: { ...viewB, status: 'saved' } });
    if (!('file' in delivered)) throw new Error('expected file');

    // Also plant a stale .partial file and a corrupt .bin file.
    const stalePartial = join(secrets.filesDir, `${'a'.repeat(32)}.partial`);
    await writeFile(stalePartial, 'partial-leak', { mode: 0o600 });
    const corruptBin = join(secrets.storeDir, `secret-request-${'b'.repeat(32)}.bin`);
    await writeFile(corruptBin, '{bad json', { mode: 0o600 });

    // Exactly at 24h: NOT expired.
    now = 10_000_000 + SECRET_REF_TTL_MS;
    await utimes(delivered.file, new Date(10_000_000), new Date(10_000_000));
    await utimes(stalePartial, new Date(10_000_000), new Date(10_000_000));
    const atBoundary = await secrets.sweepExpired();
    expect(atBoundary.removedStoreEntries).toBe(1); // corruptBin removed
    expect(atBoundary.removedFiles).toBe(0);

    // At 24h + 1ms: expired!
    now = 10_000_000 + SECRET_REF_TTL_MS + 1;
    await expect(secrets.consume({ ref: ansA.ref!, conversationId: 'conv-1' })).rejects.toMatchObject({
      code: 'ref_expired',
    });
    const swept = await secrets.sweepExpired();
    expect(swept.removedFiles).toBe(2);
    expect(await readdir(secrets.filesDir)).toEqual([]);
  });

  it('encrypts staged .bin store entries at rest so plaintext secret never appears on disk', async () => {
    const rootDir = await makeTempRoot();
    const secrets = new SecretRequests({ rootDir });
    const view = makeView({ requestId: 'req-enc', delivery: 'tool' });
    const secretVal = 'ultra-secret-token-never-plaintext-9911';
    const ans = await secrets.answer({
      request: view,
      submission: { action: 'save', value: secretVal },
      canUseReference: false,
      recordAnswer: () => ({ ok: true, request: { ...view, status: 'saved' } }),
    });
    expect(ans.status).toBe('saved');
    const files = await readdir(secrets.storeDir);
    expect(files.length).toBe(1);
    const rawOnDisk = await readFile(join(secrets.storeDir, files[0]!), 'utf8');
    expect(rawOnDisk.startsWith('xopc-sec-v1:')).toBe(true);
    expect(rawOnDisk).not.toContain(secretVal);
    expect(rawOnDisk).not.toContain('conv-1');

    const consumed = await secrets.consume({ ref: ans.ref!, conversationId: 'conv-1' });
    expect(consumed).toBe(secretVal);
  });

  it('preserves exact whitespace in savePasted and handles long delegated conversationIds', async () => {
    const rootDir = await makeTempRoot();
    const secrets = new SecretRequests({ rootDir });
    const longConv = `delegated-${'x'.repeat(150)}`;

    const path1 = await secrets.savePasted({
      conversationId: longConv,
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: '  pa ss\tword\t ',
    });
    expect(await readFile(path1, 'utf8')).toBe('  pa ss\tword\t ');
    // Idempotent retry with identical value returns first file unchanged.
    const path2 = await secrets.savePasted({
      conversationId: longConv,
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: '  pa ss\tword\t ',
    });
    expect(path2).toBe(path1);
    expect(await readFile(path2, 'utf8')).toBe('  pa ss\tword\t ');

    // Updating with new value within 24h atomically overwrites and unregisters old secret.
    const path3 = await secrets.savePasted({
      conversationId: longConv,
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: 'updated-within-24h',
    });
    expect(path3).toBe(path1);
    expect(await readFile(path3, 'utf8')).toBe('updated-within-24h');
    expect(redactSensitiveOutput('  pa ss\tword\t ')).toBe('  pa ss\tword\t ');
    expect(redactSensitiveOutput('updated-within-24h')).toBe('[REDACTED]');
    // Empty rejected.
    await expect(
      secrets.savePasted({ conversationId: longConv, requestNamespace: 'ns', requestKey: 'k2', value: '' }),
    ).rejects.toBeInstanceOf(SecretRequestError);
  });

  it('refreshes an expired (> 24h) savePasted file instead of returning stale content', async () => {
    const rootDir = await makeTempRoot();
    let now = 10_000_000;
    const secrets = new SecretRequests({ rootDir, now: () => now });

    const file1 = await secrets.savePasted({
      conversationId: 'conv-pasted',
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: 'old-pasted-secret-111',
    });
    expect(await readFile(file1, 'utf8')).toBe('old-pasted-secret-111');

    now = 10_000_000 + SECRET_REF_TTL_MS + 60_000;
    const file2 = await secrets.savePasted({
      conversationId: 'conv-pasted',
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: 'new-pasted-secret-222',
    });
    expect(file2).toBe(file1);
    expect(await readFile(file2, 'utf8')).toBe('new-pasted-secret-222');

    // Old value was unregistered, new value is active and survives sweepExpired().
    expect(redactSensitiveOutput('old-pasted-secret-111')).toBe('old-pasted-secret-111');
    expect(redactSensitiveOutput('new-pasted-secret-222')).toBe('[REDACTED]');
    const swept = await secrets.sweepExpired();
    expect(swept.removedFiles).toBe(0);
    expect(await readFile(file2, 'utf8')).toBe('new-pasted-secret-222');
  });

  it('rolls back staged delivery files and .bin entries when materializeFiles fails on recordAnswer', async () => {
    const rootDir = await makeTempRoot();
    const secrets = new SecretRequests({ rootDir });
    const fileView = makeView({ requestId: 'req-atomic-file', delivery: 'file' });

    await expect(
      secrets.answer({
        request: fileView,
        submission: { action: 'save', value: 'atomic-rollback-secret' },
        canUseReference: false,
        materializeFiles: true,
        recordAnswer: () => {
          throw new Error('DB commit failed');
        },
      }),
    ).rejects.toMatchObject({ code: 'record_failed' });

    expect(await readdir(secrets.storeDir)).toEqual([]);
    expect(await readdir(secrets.filesDir)).toEqual([]);
    expect(redactSensitiveOutput('atomic-rollback-secret')).toBe('atomic-rollback-secret');
  });

  it('resolves password manager references once at submission and gates permissions & fields', async () => {
    const rootDir = await makeTempRoot();
    let unlocked = false;
    const fakeDriver: SecretProviderDriver = {
      id: 'fake',
      kind: 'fake',
      label: 'FakeVault',
      referencePlaceholder: 'fake://item/key',
      isReference: (ref) => ref.startsWith('fake://'),
      read: async (refs) => refs.map(() => (unlocked ? 'resolved-vault-secret' : undefined)),
    };
    const resolver = new SecretResolver({ drivers: [fakeDriver] });
    const secrets = new SecretRequests({ rootDir, resolver });

    let view = makeView({ requestId: 'req-ref' });

    // Non-admin caller rejected with forbidden.
    await expect(
      secrets.answer({
        request: view,
        submission: { action: 'save', reference: { provider: 'fake', reference: 'fake://prod/api' } },
        canUseReference: false,
        recordAnswer: () => ({ ok: true, request: view }),
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });

    // Multi-field request rejects reference with fields_mismatch.
    await expect(
      secrets.answer({
        request: makeView({ delivery: 'file', fields: [{ id: 'a', label: 'A' }] }),
        submission: { action: 'save', reference: { provider: 'fake', reference: 'fake://prod/api' } },
        canUseReference: true,
        recordAnswer: () => ({ ok: true, request: view }),
      }),
    ).rejects.toMatchObject({ code: 'fields_mismatch' });

    // Locked vault -> reference_unreadable naming provider, card remains pending, no .bin created.
    await expect(
      secrets.answer({
        request: view,
        submission: { action: 'save', reference: { provider: 'fake', reference: 'fake://prod/api' } },
        canUseReference: true,
        recordAnswer: () => ({ ok: true, request: view }),
      }),
    ).rejects.toMatchObject({
      code: 'reference_unreadable',
      message: expect.stringContaining('FakeVault'),
    });
    expect(await readdir(secrets.storeDir).catch(() => [])).toEqual([]);

    // Unlock and retry -> succeeds!
    unlocked = true;
    const answered = await secrets.answer({
      request: view,
      submission: { action: 'save', reference: { provider: 'fake', reference: 'fake://prod/api' } },
      canUseReference: true,
      recordAnswer: () => {
        view = { ...view, status: 'saved' };
        return { ok: true, request: view };
      },
    });
    if (answered.status !== 'saved') throw new Error('expected saved');
    expect(await secrets.consume({ ref: answered.ref!, conversationId: 'conv-1' })).toBe('resolved-vault-secret');
  });

  it('handles startSweepTimer and stopSweepTimer cleanly without throwing', async () => {
    const rootDir = await makeTempRoot();
    const secrets = new SecretRequests({ rootDir });
    secrets.startSweepTimer();
    await chmod(rootDir, 0o700).catch(() => {});
    secrets.stopSweepTimer();
  });

  it('uses per-request answer locks so unrelated conversations do not stall and removes dangling symlinks on sweepExpired', async () => {
    const { lstat, symlink } = await import('node:fs/promises');
    const rootDir = await makeTempRoot();
    let releaseRead!: (value: ReadonlyArray<string | undefined>) => void;
    const blockingDriver: SecretProviderDriver = {
      id: 'slow_vault',
      kind: 'slow_vault',
      label: 'SlowVault',
      referencePlaceholder: 'slow://a/b',
      isReference: (ref) => ref.startsWith('slow://'),
      read: () =>
        new Promise((resolve) => {
          releaseRead = resolve;
        }),
    };
    const secrets = new SecretRequests({
      rootDir,
      resolver: new SecretResolver({ drivers: [blockingDriver] }),
    });

    const reqA = makeView({ requestId: 'req-slow-a', conversationId: 'conv-a' });
    const reqB = makeView({ requestId: 'req-fast-b', conversationId: 'conv-b' });

    const pendingA = secrets.answer({
      request: reqA,
      submission: { action: 'save', reference: { provider: 'slow_vault', reference: 'slow://prod/key' } },
      canUseReference: true,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...reqA, status } }),
    });

    const ansB = await secrets.answer({
      request: reqB,
      submission: { action: 'decline' },
      canUseReference: false,
      recordAnswer: ({ status }) => ({ ok: true, request: { ...reqB, status } }),
    });
    expect(ansB.status).toBe('declined');

    releaseRead(['resolved-slow-secret']);
    const ansA = await pendingA;
    expect(ansA.status).toBe('saved');

    // Dangling symlink matching DELIVERY_FILE_NAME_PATTERN is swept immediately via lstat.
    await mkdir(secrets.filesDir, { recursive: true, mode: 0o700 });
    const symlinkPath = join(secrets.filesDir, 'a'.repeat(32));
    await symlink(join(rootDir, 'does-not-exist'), symlinkPath);
    expect((await lstat(symlinkPath)).isSymbolicLink()).toBe(true);

    const swept = await secrets.sweepExpired();
    expect(swept.removedFiles).toBe(1);
    await expect(lstat(symlinkPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('preserves runtime secret redaction for other conversations when one conversation overwrites or expires a shared secret', async () => {
    const rootDir = await makeTempRoot();
    let now = 10_000_000;
    const secrets = new SecretRequests({ rootDir, now: () => now });
    const sharedSecret = 'SHARED-CANARY-SECRET-9911';

    await secrets.savePasted({
      conversationId: 'conv-1',
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: sharedSecret,
    });
    // Idempotent retry on conv-1 must not inflate ref count beyond 1 for conv-1.
    await secrets.savePasted({
      conversationId: 'conv-1',
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: sharedSecret,
    });
    await secrets.savePasted({
      conversationId: 'conv-2',
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: sharedSecret,
    });

    // conv-1 overwrites with a distinct secret -> conv-2's sharedSecret MUST stay redacted.
    await secrets.savePasted({
      conversationId: 'conv-1',
      requestNamespace: 'ns',
      requestKey: 'k1',
      value: 'OTHER-SECRET-9922',
    });
    expect(redactSensitiveOutput(sharedSecret)).toBe('[REDACTED]');
    expect(redactSensitiveOutput('OTHER-SECRET-9922')).toBe('[REDACTED]');

    // Once conv-2 also overwrites (or expires), sharedSecret is completely unregistered.
    now += SECRET_REF_TTL_MS + 1;
    const swept = await secrets.sweepExpired();
    expect(swept.removedFiles).toBe(2);
    expect(redactSensitiveOutput(sharedSecret)).toBe(sharedSecret);
    expect(redactSensitiveOutput('OTHER-SECRET-9922')).toBe('OTHER-SECRET-9922');
  });

  it('stages multi-field tool delivery with per-field sensitivity and origin metadata', async () => {
    const rootDir = await makeTempRoot();
    const secrets = new SecretRequests({ rootDir });
    const view = makeView({
      requestId: 'req-multi-tool',
      delivery: 'tool',
      url: 'https://portal.example.com/register?step=1',
      fields: [
        { id: 'country', label: 'Country', secret: false },
        { id: 'password', label: 'Password', secret: true },
      ],
    });

    const answered = await secrets.answer({
      request: view,
      submission: {
        action: 'save',
        values: {
          country: 'China',
          password: 'UltraSecret!Pass99',
        },
      },
      canUseReference: false,
      recordAnswer: ({ status, refs }) => ({
        ok: true,
        request: { ...view, status: status === 'saved' && refs ? 'saved' : 'declined' },
      }),
    });

    expect(answered.status).toBe('saved');
    if (answered.status !== 'saved') throw new Error('expected saved');
    expect(answered.refs?.country).toMatch(/^secret-ref:[0-9a-f]{32}$/);
    expect(answered.refs?.password).toMatch(/^secret-ref:[0-9a-f]{32}$/);

    // Non-sensitive companion field must not pollute the global redaction scrubber, while secret field is redacted.
    expect(redactSensitiveOutput('Country option: China')).toBe('Country option: China');
    expect(redactSensitiveOutput('Leaked UltraSecret!Pass99')).toBe('Leaked [REDACTED]');

    const countryConsumed = await secrets.consumeWithMetadata({
      ref: answered.refs!.country!,
      conversationId: 'conv-1',
    });
    expect(countryConsumed).toEqual({
      value: 'China',
      sensitive: false,
      origin: 'https://portal.example.com',
      savedAt: expect.any(Number),
    });

    const passwordConsumed = await secrets.consumeWithMetadata({
      ref: answered.refs!.password!,
      conversationId: 'conv-1',
    });
    expect(passwordConsumed).toEqual({
      value: 'UltraSecret!Pass99',
      sensitive: true,
      origin: 'https://portal.example.com',
      savedAt: expect.any(Number),
    });

    // Restoring an un-dispatched handle makes it consumable again without extending TTL.
    await secrets.restoreConsumed({
      ref: answered.refs!.password!,
      conversationId: 'conv-1',
      metadata: passwordConsumed,
    });
    const reConsumed = await secrets.consumeWithMetadata({
      ref: answered.refs!.password!,
      conversationId: 'conv-1',
    });
    expect(reConsumed).toEqual(passwordConsumed);
  });
});
