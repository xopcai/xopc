import { describe, expect, it, vi } from 'vitest';

import { OnePasswordDriver, SecretResolver, type ExecFileLike, type SecretProviderDriver } from '../index.js';

describe('SecretResolver & OnePasswordDriver', () => {
  it('invokes op CLI without shell interpolation for single and batch reads and falls back on partial inject failure', async () => {
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    const execFileFn: ExecFileLike = vi.fn(async (file, args) => {
      calls.push({ file, args });
      if (args.includes('read')) {
        const ref = args[args.length - 1];
        return { stdout: ref === 'op://Vault/Item/a' ? 'secret-a' : 'secret-b', stderr: '' };
      }
      throw new Error('inject failed');
    });

    const driver = new OnePasswordDriver({ execFileFn, account: 'my.team' });
    expect(driver.isReference('op://Vault/Item/field')).toBe(true);
    expect(driver.isReference('op://Vault/Item/field\nrm -rf /')).toBe(false);
    expect(driver.isReference('https://example.com')).toBe(false);

    expect(await driver.read(['op://Vault/Item/a'])).toEqual(['secret-a']);
    expect(calls[0]).toEqual({
      file: 'op',
      args: ['--cache=false', 'read', '--account', 'my.team', '--no-newline', 'op://Vault/Item/a'],
    });

    const batch = await driver.read(['op://Vault/Item/a', 'op://Vault/Item/b']);
    expect(batch).toEqual(['secret-a', 'secret-b']);
  });

  it('aborts batch read without falling back to per-ref op read on 45s timeout', async () => {
    const execFileFn: ExecFileLike = vi.fn(async (_file, args) => {
      if (args.includes('inject')) {
        const err = new Error('timed out') as Error & { code?: string; killed?: boolean };
        err.code = 'ETIMEDOUT';
        err.killed = true;
        throw err;
      }
      return { stdout: 'should-not-run', stderr: '' };
    });

    const driver = new OnePasswordDriver({ execFileFn });
    const res = await driver.read(['op://Vault/Item/a', 'op://Vault/Item/b']);
    expect(res).toEqual([undefined, undefined]);
    expect(execFileFn).toHaveBeenCalledTimes(1);
  });

  it('rejects Object.prototype keys and whitespace-only values with reference_unreadable', async () => {
    let reads = 0;
    const driver: SecretProviderDriver = {
      id: 'vault',
      kind: 'vault',
      label: 'Vault',
      referencePlaceholder: 'vault://a/b',
      isReference: (ref) => ref.startsWith('vault://'),
      read: async (refs) => {
        reads += 1;
        return refs.map((r) => (r.endsWith('/blank') ? '   \t  ' : '  padded-secret  '));
      },
    };
    const resolver = new SecretResolver({ drivers: [driver] });

    await expect(
      resolver.resolveSingle({ provider: 'constructor', reference: 'vault://a/b' }),
    ).rejects.toMatchObject({ code: 'reference_unreadable', message: expect.stringContaining('constructor') });

    await expect(
      resolver.resolveSingle({ provider: 'toString', reference: 'vault://a/b' }),
    ).rejects.toMatchObject({ code: 'reference_unreadable' });

    await expect(
      resolver.resolveSingle({ provider: 'vault', reference: 'vault://a/blank' }),
    ).rejects.toMatchObject({ code: 'reference_unreadable' });

    // Preserves non-empty raw string and invalidates cache on each resolveSingle call.
    expect(await resolver.resolveSingle({ provider: 'vault', reference: 'vault://a/ok' })).toBe('  padded-secret  ');
    expect(await resolver.resolveSingle({ provider: 'vault', reference: 'vault://a/ok' })).toBe('  padded-secret  ');
    expect(reads).toBe(3);
  });

  it('serializes concurrent resolveSingle calls without poisoning cache with undefined', async () => {
    let callCount = 0;
    const driver: SecretProviderDriver = {
      id: 'vault',
      kind: 'vault',
      label: 'Vault',
      referencePlaceholder: 'vault://a/b',
      isReference: (ref) => ref.startsWith('vault://'),
      read: async () => {
        callCount += 1;
        if (callCount === 1) {
          await new Promise((r) => setTimeout(r, 15));
          return [undefined];
        }
        return ['fresh-unlocked-secret'];
      },
    };
    const resolver = new SecretResolver({ drivers: [driver] });

    const [first, second] = await Promise.allSettled([
      resolver.resolveSingle({ provider: 'vault', reference: 'vault://prod/token' }),
      resolver.resolveSingle({ provider: 'vault', reference: 'vault://prod/token' }),
    ]);

    expect(callCount).toBe(2);
    expect(first.status).toBe('rejected');
    expect((first as PromiseRejectedResult).reason).toMatchObject({ code: 'reference_unreadable' });
    expect(second).toEqual({ status: 'fulfilled', value: 'fresh-unlocked-secret' });
  });

  it('does not retain resolved plaintext in cache after resolveSingle completes', async () => {
    let unlocked = true;
    const driver: SecretProviderDriver = {
      id: 'vault',
      kind: 'vault',
      label: 'Vault',
      referencePlaceholder: 'vault://a/b',
      isReference: (ref) => ref.startsWith('vault://'),
      read: async (refs) => refs.map(() => (unlocked ? 'ephemeral-vault-secret' : undefined)),
    };
    const resolver = new SecretResolver({ drivers: [driver] });

    expect(await resolver.resolveSingle({ provider: 'vault', reference: 'vault://prod/key' })).toBe(
      'ephemeral-vault-secret',
    );

    unlocked = false;
    expect(await resolver.read([{ provider: 'vault', reference: 'vault://prod/key' }])).toEqual([undefined]);
  });
});
