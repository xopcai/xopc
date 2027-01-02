import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { ENDPOINT_PROTOCOL_VERSION } from '@xopcai/endpoint-tools-protocol';
import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';

import { createCompanionCodingTools } from '../../src/agent/tools/companion-coding-tools.js';
import { ExecutionJobService } from '../../src/endpoint-tools/execution-jobs.js';
import { ExecutionMonitor } from '../../src/endpoint-tools/execution-monitor.js';
import { EndpointInvocationService } from '../../src/endpoint-tools/invocation-service.js';
import { EndpointRegistry } from '../../src/endpoint-tools/registry.js';
import type { EndpointToolRuntime } from '../../src/endpoint-tools/runtime.js';
import type { AuthenticatedRouteDeps } from '../../src/gateway/hono/routes/deps.js';
import { registerExecutionJobRoutes } from '../../src/gateway/hono/routes/execution-jobs.js';
import { setGatewayPrincipal } from '../../src/gateway/security/gateway-principal.js';
import { LocalCodingRunner } from '../coding/local-coding-runner.js';
import { ProjectMountStore } from '../files/project-mount-store.js';

it('verifies Gateway and desktop contracts from coding dispatch to signed worktree delivery', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xopc-companion-flow-'));
  const registry = new EndpointRegistry();
  const invocations = new EndpointInvocationService(registry);
  const jobs = new ExecutionJobService();
  const runtime = { jobs, registry, invocations } as EndpointToolRuntime;
  const monitor = new ExecutionMonitor(runtime);
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  });
  const input: string[] = [];
  child.stdin.on('data', chunk => input.push(String(chunk)));
  const store = new ProjectMountStore({ settingsPath: () => join(dir, 'mounts.json') });
  let token = '';
  const runner = new LocalCodingRunner({
    projectMountStore: store, jobsDir: () => join(dir, 'jobs'),
    resolveBinary: async () => ({ available: true, command: 'claude' }),
    spawnImpl: (() => child) as unknown as typeof import('node:child_process').spawn,
    verifyRemoteApprovalSignature: ({ approvalId, argsHash, approvedAt, signature }) =>
      signature === createHmac('sha256', token).update(['remote-approval', 'v1', approvalId, argsHash, approvedAt].join(':')).digest('hex'),
  });
  try {
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['-C', repo, '-c', 'user.name=test', '-c', 'user.email=test@local',
      '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'initial']);
    const mount = await store.addProject(repo, 'dev_exec');
    await store.updateCodingPolicy(mount.id, { allowCodingAgent: true, isolateWorktree: true });
    const defs = [...store.definitions(), ...runner.definitions()];
    const endpointId = 'mac:1';
    token = registry.register({
      principalId: 'mac', endpointId, connectionInstanceId: randomUUID(), displayName: 'Mac', kind: 'desktop',
      platform: 'darwin', appVersion: '1.0.0', availability: 'foreground', nonce: 'nonce', signedAt: Date.now(),
      signature: 'long-enough-signature', tools: defs.map(d => d.descriptor),
    }, 'conn', {
      readyState: 1,
      close() {},
      send(data) {
        const { type, payload } = JSON.parse(data);
        if (type !== 'tool.invoke') return;
        const { invocationId } = payload;
        const frame = { protocolVersion: ENDPOINT_PROTOCOL_VERSION, sentAt: Date.now() };
        queueMicrotask(async () => {
          invocations.handleMessage(endpointId, { ...frame, messageId: randomUUID(), type: 'tool.received', payload: { invocationId } });
          const def = defs.find(d => d.descriptor.name === payload.toolName)!;
          const { content } = await def.execute(payload.arguments, {
            invocationId, signal: new AbortController().signal, reportProgress() {}, uploadFile: async () => { throw new Error('Unexpected upload'); },
          });
          invocations.handleMessage(endpointId, { ...frame, messageId: randomUUID(), type: 'tool.result', payload: { invocationId, content } });
        });
      },
    }).turnToken;
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'owner', scopes: ['gateway.admin'] });
      await next();
    });
    registerExecutionJobRoutes(app, { service: { endpointTools: runtime } } as AuthenticatedRouteDeps);
    const tools = createCompanionCodingTools({ runtime, getConversationId: () => 'test' });
    const started = await tools.find(t => t.name === 'companion_coding_run')!.execute(randomUUID(), {
      project: mount.id, driver: 'claude', prompt: 'inspect',
    });
    const { jobId } = started.details as { jobId: string };
    expect(jobs.get(jobId)?.status).toBe('running');
    child.stdout.write(JSON.stringify({ type: 'control_request', request_id: 'request-1',
      request: { tool_name: 'Bash', input: { command: 'git status' } } }) + '\n');
    await monitor.refresh(jobId);
    const approval = jobs.get(jobId)?.pendingApproval;
    expect(approval?.toolName).toBe('Bash');
    const post = (path: string, body: Record<string, string>) => app.request('/api/execution/jobs/' + jobId + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const path = '/approvals/' + approval!.approvalId;
    expect((await post(path, { decision: 'approve' })).status).toBe(200);
    expect((await post(path, { decision: 'approve' })).status).toBe(409);
    expect(input.filter(line => line.includes('control_response'))).toHaveLength(1);
    child.emit('close', 0);
    await vi.waitFor(async () => {
      await monitor.refresh(jobId);
      expect(jobs.get(jobId)?.status).toBe('succeeded');
    });
    expect((await post('/finalize', { action: 'keep_branch' })).status).toBe(200);
    expect(jobs.get(jobId)?.delivery.state).toBe('branch_kept');
  } finally {
    monitor.close();
    invocations.close();
    runner.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
