import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { desktopCodingDescriptors } from '@xopcai/endpoint-tools-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EndpointToolPolicy } from '../../src/endpoint-tools/policy.js';
import { ProjectMountStore } from '../files/project-mount-store.js';
import { LocalCodingRunner } from '../coding/local-coding-runner.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('LocalCodingRunner (Hybrid Companion Milestone 2)', () => {
  it('validates all desktop.coding.* descriptors against Gateway EndpointToolPolicy', () => {
    const policy = new EndpointToolPolicy();
    for (const descriptor of desktopCodingDescriptors()) {
      expect(() => policy.validateDescriptor('desktop', descriptor)).not.toThrow();
    }
  });

  it('enforces dev_exec + allowCodingAgent and bridges Claude stream-json permissions & journal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xopc-local-coding-'));
    tempDirs.push(dir);
    const repoDir = join(dir, 'repo');
    await mkdir(repoDir, { recursive: true });

    const store = new ProjectMountStore({ settingsPath: () => join(dir, 'mounts.json') });
    const mount = await store.addProject(repoDir, 'dev_exec');

    const stdinWrites: string[] = [];
    let fakeChild!: EventEmitter & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      kill: () => boolean;
    };

    const runner = new LocalCodingRunner({
      verifyRemoteApprovalSignature: input => input.signature === 'test-signature' && input.argsHash.endsWith('.approve_permission'),
      projectMountStore: store,
      jobsDir: () => join(dir, 'coding-jobs'),
      resolveBinary: async (driver) => ({ available: driver === 'claude', command: 'claude', version: '2.1.0' }),
      spawnImpl: (() => {
        fakeChild = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: () => true,
        });
        fakeChild.stdin.on('data', (chunk: Buffer) => {
          stdinWrites.push(chunk.toString('utf8'));
        });
        return fakeChild as unknown as ChildProcess;
      }) as unknown as typeof import('node:child_process').spawn,
    });

    const defs = new Map(runner.definitions().map((d) => [d.descriptor.name, d]));
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await defs.get(name)!.execute(args, {
        invocationId: `inv-${name}`,
        signal: new AbortController().signal,
        reportProgress: () => {},
        uploadFile: async () => { throw new Error('Unexpected upload'); },
      });
      return (res.content[0] as { type: 'json'; value: any }).value;
    };

    // 1. Probe reports claude available
    const probed = await call('desktop.coding.probe', {});
    expect(probed.ok).toBe(true);
    expect(probed.result.agents).toContainEqual({ id: 'claude', available: true, version: '2.1.0' });

    // 2. Blocked until allowCodingAgent is explicitly enabled
    const blocked = await call('desktop.coding.start', {
      projectId: mount.id,
      driver: 'claude',
      prompt: 'Fix unit test',
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toBe('CODING_AGENT_FORBIDDEN');

    // 3. Enable allowCodingAgent and start job
    await store.updateCodingPolicy(mount.id, { allowCodingAgent: true, isolateWorktree: false });
    const started = await call('desktop.coding.start', {
      projectId: mount.id,
      driver: 'claude',
      prompt: 'Fix unit test',
    });
    expect(started.ok).toBe(true);
    const jobId = started.result.jobId as string;

    // 4. Simulate Claude streaming an assistant message + control_request permission prompt
    fakeChild.stdout.write(
      `${JSON.stringify({
        type: 'assistant',
        session_id: 'claude-sess-42',
        message: { content: [{ type: 'text', text: 'Inspecting failing test...' }] },
      })}\n`,
    );
    fakeChild.stdout.write(
      `${JSON.stringify({
        type: 'control_request',
        request_id: 'req-99',
        request: { tool_name: 'Bash', input: { command: 'pnpm test' } },
      })}\n`,
    );

    const waiting = await call('desktop.coding.status', { jobId, sinceSeq: 0 });
    expect(waiting.ok).toBe(true);
    expect(waiting.result.status).toBe('waiting_permission');
    expect(waiting.result.externalSessionId).toBe('claude-sess-42');
    expect(waiting.result.pendingPermission).toMatchObject({
      requestId: expect.any(String),
      toolName: 'Bash',
    });

    // 5. Approve remotely -> writes control_response to Claude stdin
    const requestId = waiting.result.pendingPermission.requestId;
    expect(requestId).not.toBe('req-99');
    const unsigned = await call('desktop.coding.control', { jobId, action: 'approve_permission', requestId });
    expect(unsigned.error).toBe('CODING_APPROVAL_INVALID');
    const ctrl = await call('desktop.coding.control', {
      signature: 'test-signature', approvedAt: Date.now(),
      jobId,
      action: 'approve_permission',
      requestId,
    });
    expect(ctrl.ok).toBe(true);
    expect(ctrl.result.applied).toBe(true);
    expect(stdinWrites.some((s) => s.includes('"control_response"') && s.includes('"req-99"') && s.includes('"allow"'))).toBe(true);

    // 6. Complete Claude run and verify stdin closes cleanly + final summary + JSONL journal
    let stdinEnded = false;
    fakeChild.stdin.once('finish', () => {
      stdinEnded = true;
    });
    fakeChild.stdout.write(`${JSON.stringify({ type: 'result', result: 'All tests passing now.', is_error: false })}\n`);
    await new Promise((r) => setTimeout(r, 15));
    expect(stdinEnded).toBe(true);
    fakeChild.emit('close', 0);
    await vi.waitFor(async () => expect((await call('desktop.coding.status', { jobId })).result.status).toBe('completed'));

    const done = await call('desktop.coding.status', { jobId, sinceSeq: 0 });
    expect(done.ok).toBe(true);
    expect(done.result.status).toBe('completed');
    expect(done.result.summary).toContain('All tests passing now.');

    const journalText = await readFile(join(dir, 'coding-jobs', `${jobId}.jsonl`), 'utf8');
    expect(journalText).toContain('Inspecting failing test');
    runner.dispose();
  });

  it('resumes Codex only in the verified original worktree and requires signed delivery', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xopc-git-resume-'));
    tempDirs.push(dir);
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['-C', repo, '-c', 'user.name=test', '-c', 'user.email=test@local',
      '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'initial']);
    const store = new ProjectMountStore({ settingsPath: () => join(dir, 'mounts.json') });
    const mount = await store.addProject(repo, 'dev_exec');
    await store.updateCodingPolicy(mount.id, { allowCodingAgent: true, isolateWorktree: true });
    const calls: { argv: string[]; cwd: string }[] = [];
    const session = '12345678-1234-1234-1234-123456789012';
    const runner = new LocalCodingRunner({
      projectMountStore: store, jobsDir: () => join(dir, 'jobs'),
      resolveBinary: async () => ({ available: true, command: 'codex' }),
      spawnImpl: ((_cmd: string, argv: string[], opts: { cwd: string }) => {
        calls.push({ argv, cwd: opts.cwd });
        const child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        });
        setImmediate(() => {
          child.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: session }) + '\n');
          child.emit('close', 0);
        });
        return child;
      }) as unknown as typeof import('node:child_process').spawn,
    });
    const call = async (op: string, args: Record<string, unknown>) => {
      const res = await runner.definitions().find(d => d.descriptor.name === 'desktop.coding.' + op)!.execute(args, {
        invocationId: 'test', signal: new AbortController().signal, reportProgress: () => {},
        uploadFile: async () => { throw new Error('Unexpected upload'); },
      });
      return (res.content[0] as { value: any }).value;
    };
    const start = { projectId: mount.id, driver: 'codex', prompt: 'inspect', isolateWorktree: false };
    const wait = (jobId: string) => vi.waitFor(async () =>
      expect((await call('status', { jobId })).result.status).toBe('completed'));
    try {
      const first = await call('start', start);
      expect(first.ok).toBe(true);
      await wait(first.result.jobId);
      expect((await call('start', { ...start, resumeSessionId: 'missing' })).error).toBe('WORKTREE_ISOLATION_FAILED');
      const next = await call('start', { ...start, resumeSessionId: session });
      expect(next.ok).toBe(true);
      await wait(next.result.jobId);
      expect(calls).toHaveLength(2);
      expect(calls[0]?.cwd).toContain('/worktrees/');
      expect(calls[1]?.cwd).toBe(calls[0]?.cwd);
      expect(calls[1]?.argv).toEqual(['exec', '--json', '--sandbox', 'workspace-write', 'resume', session, '--', 'inspect']);
      const cwd = calls[1]!.cwd;
      await writeFile(join(cwd, 'tracked.txt'), 'committed\n');
      execFileSync('git', ['-C', cwd, 'add', 'tracked.txt']);
      execFileSync('git', ['-C', cwd, '-c', 'user.name=test', '-c', 'user.email=test@local',
        '-c', 'commit.gpgsign=false', 'commit', '-m', 'first change']);
      await writeFile(join(cwd, 'tracked.txt'), 'committed\nunstaged\n');
      const diff = await call('diff', { jobId: next.result.jobId });
      expect(diff.result.diff).toContain('+committed');
      expect(diff.result.diff).toContain('+unstaged');
      expect((await call('finalize', { jobId: next.result.jobId, action: 'discard' })).error).toBe('CODING_APPROVAL_INVALID');
      expect((await call('finalize', { jobId: first.result.jobId, action: 'discard' })).error).toBe('WORKTREE_ISOLATION_FAILED');
      await store.updateCodingPolicy(mount.id, { allowCodingAgent: false });
      expect((await call('diff', { jobId: next.result.jobId })).error).toBe('CODING_AGENT_FORBIDDEN');
    } finally {
      runner.dispose();
    }
  });

  it('fails closed with WORKTREE_ISOLATION_FAILED instead of mutating main workspace when worktree creation fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xopc-local-coding-wt-'));
    tempDirs.push(dir);
    const nonGitDir = join(dir, 'plain-folder');
    await mkdir(nonGitDir, { recursive: true });

    const store = new ProjectMountStore({ settingsPath: () => join(dir, 'mounts.json') });
    const mount = await store.addProject(nonGitDir, 'dev_exec');
    await store.updateCodingPolicy(mount.id, { allowCodingAgent: true, isolateWorktree: true });

    let spawned = false;
    const runner = new LocalCodingRunner({
      projectMountStore: store,
      jobsDir: () => join(dir, 'coding-jobs'),
      resolveBinary: async () => ({ available: true, command: 'claude', version: '2.1.0' }),
      spawnImpl: (() => {
        spawned = true;
        throw new Error('should not spawn');
      }) as unknown as typeof import('node:child_process').spawn,
    });

    const startDef = runner.definitions().find((d) => d.descriptor.name === 'desktop.coding.start')!;
    const res = await startDef.execute(
      { projectId: mount.id, driver: 'claude', prompt: 'Modify files', isolateWorktree: true },
      { invocationId: 'inv-wt', signal: new AbortController().signal, reportProgress: () => {}, uploadFile: async () => { throw new Error('Unexpected upload'); } },
    );
    const value = (res.content[0] as { type: 'json'; value: { ok: boolean; error?: string } }).value;
    expect(value.ok).toBe(false);
    expect(value.error).toBe('WORKTREE_ISOLATION_FAILED');
    expect(spawned).toBe(false);
    runner.dispose();
  });

  it('returns confirmed cancelReceipt on process exit, reports cancelling if hung, and recovers persisted jobs after restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xopc-local-coding-cancel-'));
    tempDirs.push(dir);
    const repoDir = join(dir, 'repo');
    await mkdir(repoDir, { recursive: true });

    const store = new ProjectMountStore({ settingsPath: () => join(dir, 'mounts.json') });
    const mount = await store.addProject(repoDir, 'dev_exec');
    await store.updateCodingPolicy(mount.id, { allowCodingAgent: true, isolateWorktree: false });

    const children: Array<EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: (sig?: string) => boolean; killedSignals: string[] }> = [];
    const makeRunner = (autoCloseOnKill: boolean) => new LocalCodingRunner({
      projectMountStore: store,
      jobsDir: () => join(dir, 'coding-jobs'),
      cancelReceiptWaitMs: 60,
      resolveBinary: async () => ({ available: true, command: 'claude', version: '2.1.0' }),
      spawnImpl: (() => {
        const killedSignals: string[] = [];
        const child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          killedSignals,
          kill: (sig = 'SIGTERM') => {
            killedSignals.push(sig);
            if (autoCloseOnKill) {
              setTimeout(() => child.emit('close', 143), 5);
            }
            return true;
          },
        });
        children.push(child);
        return child as unknown as ChildProcess;
      }) as unknown as typeof import('node:child_process').spawn,
    });

    // Case A: child exits promptly -> confirmed cancelReceipt
    const runnerA = makeRunner(true);
    const defsA = new Map(runnerA.definitions().map((d) => [d.descriptor.name, d]));
    const callA = async (name: string, args: Record<string, unknown>) => {
      const res = await defsA.get(name)!.execute(args, {
        invocationId: `inv-${name}`,
        signal: new AbortController().signal,
        reportProgress: () => {},
        uploadFile: async () => { throw new Error('Unexpected upload'); },
      });
      return (res.content[0] as { type: 'json'; value: any }).value;
    };
    const startedA = await callA('desktop.coding.start', { projectId: mount.id, driver: 'claude', prompt: 'Long task A' });
    const cancelA = await callA('desktop.coding.control', { jobId: startedA.result.jobId, action: 'cancel' });
    expect(cancelA.ok).toBe(true);
    expect(cancelA.result.status).toBe('cancelled');
    expect(cancelA.result.cancelReceipt?.confirmed).toBe(true);
    const running = await callA('desktop.coding.start', { projectId: mount.id, driver: 'claude', prompt: 'Active' });
    const queued = callA('desktop.coding.start', { projectId: mount.id, driver: 'claude', prompt: 'Queued' });
    await runnerA.cancelAll();
    expect((await queued).error).toBe('CODING_START_INTERRUPTED');
    expect((await callA('desktop.coding.status', { jobId: running.result.jobId })).result.cancelReceipt.confirmed).toBe(true);
    expect(children).toHaveLength(2);
    expect((await callA('desktop.coding.finalize', { jobId: running.result.jobId, action: 'merge_to_current' })).error)
      .toBe('CODING_JOB_NOT_SUCCESSFUL');
    runnerA.dispose();

    // Case B: hung process -> honestly reports cancelling (unconfirmed), then restart hydrates as unknown
    const runnerB = makeRunner(false);
    const defsB = new Map(runnerB.definitions().map((d) => [d.descriptor.name, d]));
    const callB = async (name: string, args: Record<string, unknown>) => {
      const res = await defsB.get(name)!.execute(args, {
        invocationId: `inv-${name}`,
        signal: new AbortController().signal,
        reportProgress: () => {},
        uploadFile: async () => { throw new Error('Unexpected upload'); },
      });
      return (res.content[0] as { type: 'json'; value: any }).value;
    };
    const startedB = await callB('desktop.coding.start', { projectId: mount.id, driver: 'claude', prompt: 'Hung task B' });
    const cancelB = await callB('desktop.coding.control', { jobId: startedB.result.jobId, action: 'cancel' });
    expect(cancelB.ok).toBe(true);
    expect(cancelB.result.status).toBe('cancelling');
    expect(cancelB.result.cancelReceipt?.confirmed).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    runnerB.dispose();

    // Simulate desktop restart -> fresh runner hydrates persisted jobs via desktop.coding.list
    const runnerRestarted = makeRunner(false);
    const listDef = runnerRestarted.definitions().find((d) => d.descriptor.name === 'desktop.coding.list')!;
    const listed = await listDef.execute({}, {
      invocationId: 'inv-list',
      signal: new AbortController().signal,
      reportProgress: () => {},
      uploadFile: async () => { throw new Error('Unexpected upload'); },
    });
    const listVal = (listed.content[0] as { type: 'json'; value: { ok: boolean; result: { jobs: Array<{ jobId: string; status: string }> } } }).value;
    expect(listVal.ok).toBe(true);
    expect(listVal.result.jobs.find((j) => j.jobId === startedA.result.jobId)?.status).toBe('cancelled');
    expect(listVal.result.jobs.find((j) => j.jobId === startedB.result.jobId)?.status).toBe('unknown');
    const control = runnerRestarted.definitions().find(d => d.descriptor.name === 'desktop.coding.control')!;
    const receipt = await control.execute({ jobId: startedB.result.jobId, action: 'cancel' }, {
      invocationId: 'restart-stop', signal: new AbortController().signal, reportProgress: () => {},
      uploadFile: async () => { throw new Error('Unexpected upload'); },
    });
    expect(receipt.content[0]).toMatchObject({ value: { result: {
      status: 'unknown', applied: false, cancelReceipt: { confirmed: false },
    } } });
    runnerRestarted.dispose();
  });
});
