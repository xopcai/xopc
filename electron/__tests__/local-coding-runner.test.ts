import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { desktopCodingDescriptors } from '@xopcai/endpoint-tools-protocol';
import { afterEach, describe, expect, it } from 'vitest';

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
        uploadFile: async () => ({ type: 'text', text: '' }),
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
      requestId: 'req-99',
      toolName: 'Bash',
    });

    // 5. Approve remotely -> writes control_response to Claude stdin
    const ctrl = await call('desktop.coding.control', {
      jobId,
      action: 'approve_permission',
      requestId: 'req-99',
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
    await new Promise((r) => setTimeout(r, 30));

    const done = await call('desktop.coding.status', { jobId, sinceSeq: 0 });
    expect(done.ok).toBe(true);
    expect(done.result.status).toBe('completed');
    expect(done.result.summary).toContain('All tests passing now.');

    const journalText = await readFile(join(dir, 'coding-jobs', `${jobId}.jsonl`), 'utf8');
    expect(journalText).toContain('Inspecting failing test');
    runner.dispose();
  });
});
