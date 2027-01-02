import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearCloudCellCompanionHintsForTests,
  ingestCloudCellCompanionHint,
} from '../../../gateway/cloud-cell/cloud-cell-companion-hint.js';
import { buildHybridCompanionPromptContext } from '../../../endpoint-tools/hybrid-companion-context.js';
import { EndpointToolExecutionError } from '../../../endpoint-tools/invocation-service.js';
import {
  COMPANION_DEVICES_SETTINGS_LINK,
  createCompanionProjectTools,
  SYSTEM_FULL_DISK_SETTINGS_LINK,
  SYSTEM_STORAGE_SETTINGS_LINK,
} from '../companion-project-tools.js';
import type { EndpointToolRuntime } from '../../../endpoint-tools/runtime.js';
import { runWithEmbeddedExecutionSession } from '../../embedded/execution-context.js';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';

function encodeHint(devices: unknown[]): string {
  return Buffer.from(JSON.stringify({ v: 1, devices }), 'utf8').toString('base64url');
}

function createFakeRuntime(options: {
  attachedDesktop?: boolean;
  invokeImpl?: (req: { toolName: string; arguments: Record<string, unknown> }) => Promise<unknown>;
}) {
  const attached = options.attachedDesktop !== false
    ? [
        {
          endpointId: 'mac-1:ep',
          principalId: 'mac-1',
          displayName: 'Mic MacBook Pro',
          kind: 'desktop',
          platform: 'darwin',
          tools: [
            { descriptor: { name: 'desktop.project.list_mounts' }, revision: 'r1' },
            { descriptor: { name: 'desktop.project.read' }, revision: 'r1' },
            { descriptor: { name: 'desktop.project.run_command' }, revision: 'r1' },
          ],
        },
      ]
    : [];

  return {
    registry: {
      list: () => attached,
      getTool: (endpointId: string, toolName: string) =>
        attached.find((e) => e.endpointId === endpointId)?.tools.find((t) => t.descriptor.name === toolName),
      signRemoteApproval: (_endpointId: string, payload: { approvalId: string; argsHash: string; approvedAt: number }) =>
        'a'.repeat(64) + payload.approvalId.slice(0, 0),
    },
    invocations: {
      invoke: vi.fn(async (req: { toolName: string; arguments: Record<string, unknown> }) => {
        if (options.invokeImpl) return options.invokeImpl(req);
        if (req.toolName === 'desktop.project.list_mounts') {
          return {
            content: [{ type: 'json', value: { ok: true, result: { projects: [{ id: PROJECT_ID, label: 'xopc', tier: 'dev_exec', gitBranch: 'main' }] } } }],
          };
        }
        return { content: [{ type: 'json', value: { ok: true, result: {} } }] };
      }),
    },
  } as unknown as EndpointToolRuntime;
}

describe('Hybrid Companion prompt context & project tools', () => {
  beforeEach(() => {
    clearCloudCellCompanionHintsForTests();
  });

  it('does not guess between identical labels and passes the pinned ID to the desktop', async () => {
    const pinned = '22222222-2222-4222-8222-222222222222';
    const projects = [PROJECT_ID, pinned].map(id => ({ id, label: 'sample', tier: 'dev_exec' }));
    const runtime = createFakeRuntime({ invokeImpl: async req => ({
      content: [{ type: 'json', value: { ok: true,
        result: req.toolName === 'desktop.project.list_mounts' ? { projects } : req.arguments } }],
    }) });
    const read = createCompanionProjectTools({ runtime, getConversationId: () => 'conv-1' })
      .find(t => t.name === 'companion_project_read')!;
    const call = async (project: string) => JSON.parse(((await read.execute('read', {
      project, relativePath: 'file.txt',
    })).content[0] as { text: string }).text);
    expect((await call('sample')).error).toBe('AMBIGUOUS_TARGET');
    Object.assign(runtime, { targets: { get: () => ({ endpointId: 'mac-1:ep', principalId: 'mac-1',
      workspaceId: pinned, expiresAt: Date.now() + 10_000 }) } });
    expect((await call('sample')).result.projectId).toBe(pinned);
    expect((await call(PROJECT_ID)).error).toBe('WORKSPACE_MISMATCH');
  });

  it('builds Hybrid Execution Targets prompt context with mounted projects and fallback rules', () => {
    ingestCloudCellCompanionHint(
      encodeHint([
        {
          deviceId: 'dsk_1',
          principalId: 'mac-1',
          kind: 'desktop',
          displayName: 'Mic MacBook Pro',
          platform: 'darwin',
          paused: false,
          screenLocked: true,
          unattendedMode: 'locked_projects_only',
          chromeConnected: true,
          chromeTabsCount: 3,
          codingAgents: ['claude'],
          capabilities: ['desktop.workspace', 'desktop.coding'],
          projects: [{ id: PROJECT_ID, label: 'xopc', tier: 'dev_exec', gitBranch: 'main', allowCodingAgent: true }],
        },
      ]),
      { force: true },
    );

    const runtime = createFakeRuntime({ attachedDesktop: true });
    const prompt = buildHybridCompanionPromptContext(runtime, { forceCloudMode: true });
    expect(prompt).toContain('Mic MacBook Pro');
    expect(prompt).toContain('unattended projects-only while locked');
    expect(prompt).toContain('Project `xopc`');
    expect(prompt).toContain('coding_agents: [claude]');
    expect(prompt).toContain('Hybrid Routing & Fallback Rules');
    expect(prompt).toContain(COMPANION_DEVICES_SETTINGS_LINK);
    expect(prompt).toContain(SYSTEM_FULL_DISK_SETTINGS_LINK);
    expect(prompt).toContain(SYSTEM_STORAGE_SETTINGS_LINK);
  });

  it('omits Hybrid Companion prompt context outside Cloud Cell mode even when a desktop endpoint is attached', () => {
    const runtime = createFakeRuntime({ attachedDesktop: true });
    expect(buildHybridCompanionPromptContext(runtime, { forceCloudMode: false })).toBeUndefined();
  });

  it('returns settings guidance links when no local folders are authorized yet', async () => {
    const runtime = createFakeRuntime({
      attachedDesktop: true,
      invokeImpl: async () => ({
        content: [{ type: 'json', value: { ok: true, result: { projects: [] } } }],
      }),
    });
    const tools = createCompanionProjectTools({ runtime, getConversationId: () => 'conv-empty' });
    const listTool = tools.find((t) => t.name === 'companion_project_list')!;

    const res = await listTool.execute('call-empty', {});
    const parsed = JSON.parse((res.content[0] as { text: string }).text);
    expect(parsed.ok).toBe(true);
    expect(parsed.projects).toEqual([]);
    expect(parsed.settingsLink).toBe(COMPANION_DEVICES_SETTINGS_LINK);
    expect(parsed.systemPermissionsLink).toBe(SYSTEM_FULL_DISK_SETTINGS_LINK);
    expect(parsed.systemStorageLink).toBe(SYSTEM_STORAGE_SETTINGS_LINK);
    expect(res.details).toMatchObject({
      executionTarget: 'local_companion',
      authorizedProjectCount: 0,
      needsFolderAuth: true,
      settingsLink: COMPANION_DEVICES_SETTINGS_LINK,
    });
  });

  it('returns permission guidance without marking companion offline on PERMISSION_DENIED', async () => {
    const runtime = createFakeRuntime({
      attachedDesktop: true,
      invokeImpl: async (req) => {
        if (req.toolName === 'desktop.project.list_mounts') {
          return {
            content: [{ type: 'json', value: { ok: true, result: { projects: [{ id: PROJECT_ID, label: 'xopc', tier: 'read_only' }] } } }],
          };
        }
        throw new EndpointToolExecutionError('PERMISSION_DENIED', 'Folder access denied');
      },
    });
    const tools = createCompanionProjectTools({ runtime, getConversationId: () => 'conv-denied' });
    const readTool = tools.find((t) => t.name === 'companion_project_read')!;

    const res = await readTool.execute('call-denied', { project: 'xopc', relativePath: 'README.md' });
    const parsed = JSON.parse((res.content[0] as { text: string }).text);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toBe('COMPANION_PERMISSION_DENIED');
    expect(parsed.settingsLink).toBe(COMPANION_DEVICES_SETTINGS_LINK);
    expect(parsed.systemPermissionsLink).toBe(SYSTEM_FULL_DISK_SETTINGS_LINK);
    expect(res.details).toMatchObject({
      executionTarget: 'local_companion',
      needsFolderAuth: true,
      permissionDenied: true,
      settingsLink: COMPANION_DEVICES_SETTINGS_LINK,
    });
    expect((res.details as { offlineReason?: string }).offlineReason).toBeUndefined();
  });

  it('enriches desktop tier-forbidden errors with Companion settings deep link', async () => {
    const runtime = createFakeRuntime({
      attachedDesktop: true,
      invokeImpl: async (req) => {
        if (req.toolName === 'desktop.project.list_mounts') {
          return {
            content: [{ type: 'json', value: { ok: true, result: { projects: [{ id: PROJECT_ID, label: 'xopc', tier: 'read_only' }] } } }],
          };
        }
        return {
          content: [{ type: 'json', value: { ok: false, error: 'PROJECT_EXEC_FORBIDDEN', message: 'Upgrade to dev_exec' } }],
        };
      },
    });
    const tools = createCompanionProjectTools({ runtime, getConversationId: () => 'conv-tier' });
    const execTool = tools.find((t) => t.name === 'companion_project_exec')!;

    const res = await execTool.execute('call-tier', { project: 'xopc', argv: ['pnpm', 'test'] });
    const parsed = JSON.parse((res.content[0] as { text: string }).text);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toBe('PROJECT_EXEC_FORBIDDEN');
    expect(parsed.settingsLink).toBe(COMPANION_DEVICES_SETTINGS_LINK);
    expect(res.details).toMatchObject({
      executionTarget: 'local_companion',
      needsFolderAuth: true,
      settingsLink: COMPANION_DEVICES_SETTINGS_LINK,
    });
  });

  it('returns structured offline fallback guidance when Mac is offline', async () => {
    const runtime = createFakeRuntime({ attachedDesktop: false });
    const tools = createCompanionProjectTools({ runtime, getConversationId: () => 'conv-1' });
    const readTool = tools.find((t) => t.name === 'companion_project_read')!;

    const res = await readTool.execute('call-1', { project: 'xopc', relativePath: 'README.md' });
    const parsed = JSON.parse((res.content[0] as { text: string }).text);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toBe('COMPANION_OFFLINE');
    expect(parsed.fallbackHint).toContain('Cloud Sandbox');
  });

  it('bridges PROJECT_REMOTE_APPROVAL_REQUIRED to mobile/web clarification and re-invokes with bound argsHash', async () => {
    let execAttempt = 0;
    const runtime = createFakeRuntime({
      attachedDesktop: true,
      invokeImpl: async (req) => {
        if (req.toolName === 'desktop.project.list_mounts') {
          return {
            content: [{ type: 'json', value: { ok: true, result: { projects: [{ id: PROJECT_ID, label: 'xopc', tier: 'dev_exec' }] } } }],
          };
        }
        if (req.toolName === 'desktop.project.run_command') {
          execAttempt += 1;
          if (execAttempt === 1) {
            return {
              content: [{ type: 'json', value: { ok: false, error: 'PROJECT_REMOTE_APPROVAL_REQUIRED', message: 'git push requires confirmation' } }],
            };
          }
          expect(req.arguments.remoteApproval).toBeDefined();
          const approval = req.arguments.remoteApproval as { approvalId: string; approved: boolean; argsHash: string; signature: string };
          expect(approval.approved).toBe(true);
          expect(approval.approvalId).toMatch(/^[a-f0-9-]{36}$/i);
          expect(approval.argsHash).toMatch(/^[a-f0-9]{64}$/);
          expect(approval.signature).toMatch(/^[a-f0-9]{64}$/);
          return {
            content: [{ type: 'json', value: { ok: true, result: { exitCode: 0, stdout: 'pushed', stderr: '', truncated: false, durationMs: 42 } } }],
          };
        }
        return { content: [{ type: 'json', value: { ok: true, result: {} } }] };
      },
    });

    const requestClarification = vi.fn(async (_ctx, req) => {
      expect(req.kind).toBe('approval');
      expect(req.approvalKey).toMatch(/^[a-f0-9]{64}$/);
      expect(req.approval?.allowedDecisions).toEqual(['approve', 'deny']);
      return { status: 'answered' as const, answer: 'approve' };
    });
    const tools = createCompanionProjectTools({
      runtime,
      getConversationId: () => 'conv-1',
      requestClarification,
    });
    const execTool = tools.find((t) => t.name === 'companion_project_exec')!;

    const res = await runWithEmbeddedExecutionSession('conv-1', () =>
      execTool.execute('call-2', { project: 'xopc', argv: ['git', 'push'] }),
    'run-1');
    expect(requestClarification).toHaveBeenCalledTimes(1);
    expect(execAttempt).toBe(2);
    const parsed = JSON.parse((res.content[0] as { text: string }).text);
    expect(parsed.ok).toBe(true);
    expect(parsed.result.stdout).toBe('pushed');
  });

  it('computes stable approvalKey bound to principalId across desktop endpoint reconnects', async () => {
    const seenKeys: string[] = [];
    const makeRuntimeWithEndpoint = (endpointId: string) => {
      const attached = [
        {
          endpointId,
          principalId: 'mac-stable-principal',
          displayName: 'Mic MacBook Pro',
          kind: 'desktop',
          platform: 'darwin',
          tools: [
            { descriptor: { name: 'desktop.project.list_mounts' }, revision: 'r1' },
            { descriptor: { name: 'desktop.project.run_command' }, revision: 'r1' },
          ],
        },
      ];
      return {
        registry: {
          list: () => attached,
          getTool: (epId: string, toolName: string) =>
            attached.find((e) => e.endpointId === epId)?.tools.find((t) => t.descriptor.name === toolName),
          signRemoteApproval: () => 'b'.repeat(64),
        },
        invocations: {
          invoke: vi.fn(async (req: { toolName: string }) => {
            if (req.toolName === 'desktop.project.list_mounts') {
              return { content: [{ type: 'json', value: { ok: true, result: { projects: [{ id: PROJECT_ID, label: 'xopc', tier: 'dev_exec' }] } } }] };
            }
            return { content: [{ type: 'json', value: { ok: false, error: 'PROJECT_REMOTE_APPROVAL_REQUIRED', message: 'confirm' } }] };
          }),
        },
      } as unknown as EndpointToolRuntime;
    };

    for (const epId of ['mac-stable-principal:ep-1', 'mac-stable-principal:ep-2']) {
      const tools = createCompanionProjectTools({
        runtime: makeRuntimeWithEndpoint(epId),
        getConversationId: () => 'conv-reconnect',
        requestClarification: async (_ctx, req) => {
          if (req.approvalKey) seenKeys.push(req.approvalKey);
          return { status: 'waiting' as const, waitId: 'wait-for-command' };
        },
      });
      const execTool = tools.find((t) => t.name === 'companion_project_exec')!;
      await runWithEmbeddedExecutionSession('conv-reconnect', () =>
        execTool.execute('call-r', { project: 'xopc', argv: ['git', 'push'] }),
      'run-r');
    }

    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[0]).toBe(seenKeys[1]);
  });
});
