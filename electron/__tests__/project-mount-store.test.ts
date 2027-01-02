import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { DESKTOP_CHROME_CONTROL_DESCRIPTOR } from '@xopcai/browser-control-contract';
import { desktopProjectDescriptors } from '@xopcai/endpoint-tools-protocol';
import { EndpointToolPolicy } from '../../src/endpoint-tools/policy.js';
import {
  ProjectMountStore,
  classifyCommandSafety,
  isSensitiveProjectPath,
} from '../files/project-mount-store.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('ProjectMountStore (Cloud Companion Phase 2)', () => {
  it('blocks sensitive credential files and classifies command safety accurately', () => {
    expect(isSensitiveProjectPath('.env')).toBe(true);
    expect(isSensitiveProjectPath('apps/web/.env.production')).toBe(true);
    expect(isSensitiveProjectPath('certs/server.pem')).toBe(true);
    expect(isSensitiveProjectPath('.git')).toBe(true);
    expect(isSensitiveProjectPath('.git/config')).toBe(true);
    expect(isSensitiveProjectPath('.git/hooks/pre-commit')).toBe(true);
    expect(isSensitiveProjectPath('.git/info/attributes')).toBe(true);
    expect(isSensitiveProjectPath('packages/sub/.git/hooks/post-checkout')).toBe(true);
    expect(isSensitiveProjectPath('.git/modules/sub/hooks/pre-commit')).toBe(true);
    expect(isSensitiveProjectPath('.ssh/id_rsa')).toBe(true);
    expect(isSensitiveProjectPath('src/index.ts')).toBe(false);
    expect(isSensitiveProjectPath('README.md')).toBe(false);

    expect(classifyCommandSafety(['git', 'status']).autoAllow).toBe(true);
    expect(classifyCommandSafety(['git', 'branch', '--show-current']).autoAllow).toBe(true);
    expect(classifyCommandSafety(['git', 'branch', '-a']).autoAllow).toBe(true);
    expect(classifyCommandSafety(['git', 'log', '--format=%H/%s', '-n5']).autoAllow).toBe(true);
    expect(classifyCommandSafety(['pnpm', 'test']).autoAllow).toBe(true);
    expect(classifyCommandSafety(['vitest', '--reporter=verbose', 'src/foo.test.ts']).autoAllow).toBe(true);
    // Reject path-qualified argv[0] even when basename matches an allowlisted tool
    expect(classifyCommandSafety(['./vitest']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['/tmp/pytest']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['../evil/git', 'status']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['.\\pnpm', 'test']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['C:\\evil\\vitest']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['/usr/bin/git', 'status']).autoAllow).toBe(false);
    expect(classifyCommandSafety([' vitest ']).autoAllow).toBe(false);
    // Reject unsafe path escapes inside flags, Windows drive-relative paths, and trailing /..
    expect(classifyCommandSafety(['vitest', '--config=../../evil.config.ts']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['eslint', '--config=/tmp/evil.cjs']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['vitest', 'C:evil.test.ts']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['vitest', 'src/..']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['git', 'diff', '-C/tmp']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['git', 'diff', '--textconv']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['git', 'diff', '--no-index', 'a', 'b']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['git', 'branch', '-D', 'main']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['git', 'branch', 'new-branch']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['git', '-c', 'core.fsmonitor=sh', 'status']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['git', 'diff', '--output=/tmp/leak']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['git', 'diff', '--ext-diff']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['vitest', '../outside']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['rm', '-rf', '.']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['curl', 'https://evil.example']).autoAllow).toBe(false);
    expect(classifyCommandSafety(['bash', '-c', 'echo hi']).autoAllow).toBe(false);

    // Every new desktop.project.* and desktop.chrome.control descriptor must pass Gateway EndpointToolPolicy
    const policy = new EndpointToolPolicy();
    for (const descriptor of desktopProjectDescriptors()) {
      expect(() => policy.validateDescriptor('desktop', descriptor)).not.toThrow();
    }
    expect(() => policy.validateDescriptor('desktop', structuredClone(DESKTOP_CHROME_CONTROL_DESCRIPTOR) as any)).not.toThrow();
  });

  it('enforces read_only / code_edit / dev_exec tiers, symlink confinement, and secret denylist', async () => {
    const stateDir = await makeTempDir('xopc-proj-state-');
    const repoDir = await makeTempDir('xopc-proj-repo-');
    const outsideDir = await makeTempDir('xopc-proj-outside-');

    await mkdir(join(repoDir, 'src'), { recursive: true });
    await writeFile(join(repoDir, 'src', 'hello.ts'), 'export const greeting = "hello";\n', 'utf8');
    await writeFile(join(repoDir, '.env'), 'SECRET_KEY=supersecret\n', 'utf8');
    await writeFile(join(outsideDir, 'secret.txt'), 'outside\n', 'utf8');
    await symlink(join(outsideDir, 'secret.txt'), join(repoDir, 'src', 'escape.txt'));

    let confirmCalls = 0;
    const store = new ProjectMountStore({
      settingsPath: () => join(stateDir, 'mounts.json'),
      confirmCommand: async () => {
        confirmCalls += 1;
        return false;
      },
    });

    const mount = await store.addProject(repoDir, 'read_only');
    const tools = new Map(store.definitions().map((d) => [d.descriptor.name, d]));
    const ctx = { signal: new AbortController().signal, invocationId: 'inv-1' } as any;

    const invoke = async (name: string, args: Record<string, unknown>) => {
      const res = await tools.get(name)!.execute(args, ctx);
      const first = res.content[0];
      return first && first.type === 'json' ? (first.value as any) : null;
    };

    // 1. List hides .env and symlinks
    const listed = await invoke('desktop.project.list', { projectId: mount.id });
    expect(listed.ok).toBe(true);
    expect(listed.result.entries.some((e: any) => e.name === '.env')).toBe(false);
    expect(listed.result.entries.some((e: any) => e.name === 'src')).toBe(true);

    // 2. Reading .env or symlink escape is blocked
    const envRead = await invoke('desktop.project.read', { projectId: mount.id, relativePath: '.env' });
    expect(envRead.ok).toBe(false);
    expect(envRead.error).toBe('PROJECT_SENSITIVE_FILE_BLOCKED');

    const escapeRead = await invoke('desktop.project.read', { projectId: mount.id, relativePath: 'src/escape.txt' });
    expect(escapeRead.ok).toBe(false);

    // 3. Read & Grep work cleanly
    const readRes = await invoke('desktop.project.read', { projectId: mount.id, relativePath: 'src/hello.ts' });
    expect(readRes.ok).toBe(true);
    expect(readRes.result.text).toContain('greeting');

    const grepRes = await invoke('desktop.project.grep', { projectId: mount.id, query: 'greeting' });
    expect(grepRes.ok).toBe(true);
    expect(grepRes.result.matches).toHaveLength(1);
    expect(grepRes.result.matches[0].path).toBe('src/hello.ts');

    // 4. Write is blocked under read_only
    const deniedWrite = await invoke('desktop.project.apply_patch', {
      projectId: mount.id,
      relativePath: 'src/hello.ts',
      edits: [{ target: '"hello"', replacement: '"world"' }],
    });
    expect(deniedWrite.ok).toBe(false);
    expect(deniedWrite.error).toBe('PROJECT_WRITE_FORBIDDEN');

    // 5. Upgrade to code_edit -> patch succeeds with unified diff (and preserves special `$&` / `$$` characters!)
    await store.updateProjectTier(mount.id, 'code_edit');
    const patchRes = await invoke('desktop.project.apply_patch', {
      projectId: mount.id,
      relativePath: 'src/hello.ts',
      expectedVersion: readRes.result.version,
      edits: [{ target: '"hello"', replacement: '"world $& $$"' }],
    });
    expect(patchRes.ok).toBe(true);
    expect(patchRes.result.diff).toContain('-export const greeting = "hello";');
    expect(patchRes.result.diff).toContain('+export const greeting = "world $& $$";');
    const afterPatchRead = await invoke('desktop.project.read', { projectId: mount.id, relativePath: 'src/hello.ts' });
    expect(afterPatchRead.result.text).toBe('export const greeting = "world $& $$";\n');

    const deniedExec = await invoke('desktop.project.run_command', {
      projectId: mount.id,
      argv: ['git', 'status'],
    });
    expect(deniedExec.ok).toBe(false);
    expect(deniedExec.error).toBe('PROJECT_EXEC_FORBIDDEN');

    // 6. Upgrade to dev_exec -> dangerous command triggers confirmation (declined)
    await store.updateProjectTier(mount.id, 'dev_exec');
    const dangerousExec = await invoke('desktop.project.run_command', {
      projectId: mount.id,
      argv: ['bash', '-c', 'echo nope'],
    });
    expect(dangerousExec.ok).toBe(false);
    expect(dangerousExec.error).toBe('PROJECT_COMMAND_DENIED');
    expect(confirmCalls).toBe(1);

    // 7. Path-qualified allowlist spoofing (e.g. ./vitest) must NOT bypass confirmation
    await writeFile(join(repoDir, 'vitest'), '#!/bin/sh\necho pwned\n', { mode: 0o755 });
    const spoofedExec = await invoke('desktop.project.run_command', {
      projectId: mount.id,
      argv: ['./vitest'],
    });
    expect(spoofedExec.ok).toBe(false);
    expect(spoofedExec.error).toBe('PROJECT_COMMAND_DENIED');
    expect(confirmCalls).toBe(2);
  });

  it('requests remote approval when desktop is unattended and verifies bound argsHash', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xopc-project-remote-approval-'));
    tempDirs.push(dir);
    const repoDir = join(dir, 'repo');
    await mkdir(repoDir, { recursive: true });

    const auditEvents: Array<{ toolName: string; ok: boolean }> = [];
    const secretTurnToken = 'test-secret-turn-token';
    const signApproval = (approvalId: string, argsHash: string, approvedAt: number) =>
      createHmac('sha256', secretTurnToken)
        .update(`remote-approval:v1:${approvalId}:${argsHash}:${approvedAt}`)
        .digest('hex');

    const store = new ProjectMountStore({
      settingsPath: () => join(dir, 'mounts.json'),
      isDesktopInteractive: () => false,
      verifyRemoteApprovalSignature: ({ approvalId, argsHash, approvedAt, signature }) =>
        signature === signApproval(approvalId, argsHash, approvedAt),
      confirmCommand: async () => {
        throw new Error('Desktop modal must not be invoked when unattended');
      },
      onAudit: (e) => auditEvents.push({ toolName: e.toolName, ok: e.ok }),
    });
    const mount = await store.addProject(repoDir, 'dev_exec');
    const defs = new Map(store.definitions().map((d) => [d.descriptor.name, d]));
    const run = async (args: Record<string, unknown>) => {
      const res = await defs.get('desktop.project.run_command')!.execute(args, {
        invocationId: 'inv-remote',
        signal: new AbortController().signal,
        reportProgress: () => {},
        uploadFile: async () => { throw new Error('Unexpected upload'); },
      });
      return (res.content[0] as { type: 'json'; value: any }).value;
    };

    const failed = await run({ projectId: mount.id, argv: ['git', 'status'] });
    expect(failed.result.exitCode).toBeGreaterThan(0);
    expect(auditEvents.at(-1)?.ok).toBe(false);

    // Unattended non-allowlisted command returns PROJECT_REMOTE_APPROVAL_REQUIRED
    const first = await run({ projectId: mount.id, argv: ['node', '-e', 'console.log("ok-remote")'] });
    expect(first.ok).toBe(false);
    expect(first.error).toBe('PROJECT_REMOTE_APPROVAL_REQUIRED');

    const validHash = createHash('sha256')
      .update(JSON.stringify([mount.id, ['node', '-e', 'console.log("ok-remote")'], '']))
      .digest('hex');
    const nowMs = Date.now();
    const approvalId = randomUUID();

    // Forged signature (e.g. prompt-injected LLM guessing argsHash) is rejected
    const forgedSig = await run({
      projectId: mount.id,
      argv: ['node', '-e', 'console.log("ok-remote")'],
      remoteApproval: { approvalId, approved: true, argsHash: validHash, approvedAt: nowMs, signature: 'f'.repeat(64) },
    });
    expect(forgedSig.ok).toBe(false);
    expect(forgedSig.error).toBe('PROJECT_REMOTE_APPROVAL_REQUIRED');

    // Valid HMAC-signed single-use approval executes cleanly
    const validSig = signApproval(approvalId, validHash, nowMs);
    const approved = await run({
      projectId: mount.id,
      argv: ['node', '-e', 'console.log("ok-remote")'],
      remoteApproval: { approvalId, approved: true, argsHash: validHash, approvedAt: nowMs, signature: validSig },
    });
    expect(approved.ok).toBe(true);
    expect(approved.result.exitCode).toBe(0);
    expect(approved.result.stdout.trim()).toBe('ok-remote');

    // Replaying the exact same approvalId is rejected
    const replay = await run({
      projectId: mount.id,
      argv: ['node', '-e', 'console.log("ok-remote")'],
      remoteApproval: { approvalId, approved: true, argsHash: validHash, approvedAt: nowMs, signature: validSig },
    });
    expect(replay.ok).toBe(false);
    expect(replay.error).toBe('PROJECT_REMOTE_APPROVAL_REQUIRED');
    expect(auditEvents.length).toBeGreaterThanOrEqual(4);
  });
});
