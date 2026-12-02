import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { turnOriginSchema } from '@xopcai/endpoint-tools-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MobileAppBuildCoordinator, type MobileBuildSubmitInput } from '../mobile-build-coordinator.js';
import type { LocalAppService } from '../service.js';

function createTempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-mobile-build-test-'));
  mkdirSync(join(dir, '.xopc'), { recursive: true });
  writeFileSync(
    join(dir, 'xopc.extension.json'),
    JSON.stringify({
      id: 'local-coffee-1234abcd',
      name: '咖啡因追踪器',
      ui: {
        collections: [
          {
            name: 'coffee_logs',
            title: '咖啡记录',
            fields: [
              { key: 'drink', type: 'string', required: true },
              { key: 'mg', type: 'number', required: true },
            ],
          },
        ],
      },
    }),
    'utf8',
  );
  return dir;
}

describe('MobileAppBuildCoordinator', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeMockHarness(workspaceRoot: string) {
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const submitted: Array<unknown> = [];
    let runCounter = 0;
    let validationHealthy = true;
    let validationPermissions: string[] = ['theme', 'storage'];
    let addedPermissions: string[] = [];
    let installedReleaseCounter = 0;

    const appState = {
      id: 'app-1',
      extensionId: 'local-coffee-1234abcd',
      projectId: 'proj-1',
      name: '咖啡因追踪器',
      description: '每天记录咖啡',
      idea: '每天喝咖啡记杯数',
      status: 'preview_ready' as 'preview_ready' | 'installed',
      workspaceRoot,
      draftVersion: 1,
      activeVersion: undefined as number | undefined,
      activeReleaseId: undefined as string | undefined,
      installationState: 'not_installed' as 'not_installed' | 'installed',
      enabled: false,
      createdAt: 1,
      updatedAt: 1,
      permissions: ['theme', 'storage'],
      releases: [],
      acceptanceRuns: [],
      draftPreviewUrl: '/api/local-apps/preview/tok/draft/ui/index.html',
      icon: '☕️',
      seedRecordCount: 0,
      suggestedRefinements: ['加7天趋势图', '加每日上限', '换暖色调'],
    };

    const localApps = {
      list: vi.fn(() => [appState]),
      get: vi.fn((id: string) => (id === appState.id ? { ...appState } : null)),
      create: vi.fn((input: { name?: string; idea: string; description?: string }) => {
        if (input.name) appState.name = input.name;
        appState.idea = input.idea;
        return { ...appState };
      }),
      updateQuickSettings: vi.fn((_id: string, patch: { name?: string; icon?: string }) => {
        if (patch.name) appState.name = patch.name;
        if (patch.icon) appState.icon = patch.icon;
        return { ...appState };
      }),
      resolveDevelopmentConversation: vi.fn(() => 'conv-dev-1'),
      markCustomizedIfStore: vi.fn(),
      validate: vi.fn(() => ({
        status: validationHealthy ? 'healthy' : 'failed',
        checkedAt: Date.now(),
        hasDraftChanges: true,
        changedFiles: [],
        changedFileCount: 0,
        permissions: validationPermissions,
        permissionDelta: { added: addedPermissions, removed: [] },
        acceptanceScenarioCount: 1,
        acceptanceScenarios: [],
        issues: validationHealthy ? [] : [{ code: 'MOBILE_OVERFLOW', severity: 'error', message: 'Horizontal overflow at 390px' }],
      })),
      getFixGuidance: vi.fn(() => ({
        phase: 'build',
        summary: 'Fix overflow',
        prompt: 'Fix horizontal overflow at 390px',
      })),
      install: vi.fn(async () => {
        installedReleaseCounter += 1;
        appState.status = 'installed';
        appState.installationState = 'installed';
        appState.enabled = true;
        appState.activeVersion = installedReleaseCounter;
        appState.activeReleaseId = `rel-${installedReleaseCounter}`;
        appState.permissions = [...validationPermissions];
        return { ...appState };
      }),
      getUiGrant: vi.fn(() => ({
        extensionId: appState.extensionId,
        granted: false,
        manifestDigest: 'a'.repeat(64),
        permissions: ['theme', 'storage'],
      })),
      grantUiPermissions: vi.fn(),
      seedFromWorkspaceIfPresent: vi.fn(() => {
        appState.seedRecordCount = 3;
        return 3;
      }),
      deleteDraft: vi.fn(() => ({ deleted: true, appId: appState.id, extensionId: appState.extensionId })),
      listStoreApps: vi.fn(async () => ({
        items: [
          {
            name: 'subscription-tracker',
            displayName: '订阅与账单管家',
            description: '自动汇总月支出和续费倒计时',
            category: 'finance',
            latestVersion: '1.0.0',
            downloads: 100,
            verified: true,
            riskTier: 'local-only',
            permissions: ['theme', 'storage'],
            collections: ['subscriptions'],
            recommendedMobilePin: false,
            installedAppId: null,
            installedVersion: null,
            updateAvailable: false,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 50,
        source: 'local-catalog',
      })),
      installFromStore: vi.fn(async () => {
        installedReleaseCounter += 1;
        appState.status = 'installed';
        appState.installationState = 'installed';
        appState.enabled = true;
        appState.activeReleaseId = `rel-${installedReleaseCounter}`;
        return { app: { ...appState }, alreadyInstalled: false };
      }),
    } as unknown as LocalAppService;

    const coordinator = new MobileAppBuildCoordinator({
      localApps,
      submitSessionInput: async (input) => {
        submitted.push(input);
        runCounter += 1;
        return { runId: `run-${runCounter}` };
      },
      emit: (event, payload) => {
        emitted.push({ event, payload });
      },
    });

    return {
      coordinator,
      localApps,
      emitted,
      submitted,
      appState,
      setValidation: (healthy: boolean, perms = ['theme', 'storage'], added: string[] = []) => {
        validationHealthy = healthy;
        validationPermissions = perms;
        addedPermissions = added;
      },
    };
  }

  it('returns store_match when idea strongly matches a verified official store app', async () => {
    const ws = createTempWorkspace();
    tempDirs.push(ws);
    const { coordinator } = makeMockHarness(ws);

    const res = await coordinator.startMobileCreate({
      idea: '帮我记一下每月订阅账单和 Netflix 续费',
      autoPublish: true,
    });
    expect(res.status).toBe('store_match');
    expect(res.storeMatch?.name).toBe('subscription-tracker');
  });

  it('auto-repairs once on validation failure and auto-publishes with starter seed records when healthy', async () => {
    const ws = createTempWorkspace();
    tempDirs.push(ws);
    const { coordinator, emitted, localApps, setValidation } = makeMockHarness(ws);

    const started = await coordinator.startMobileCreate({
      idea: '每天喝咖啡记杯数和咖啡因总量',
      skipStoreMatch: true,
      autoPublish: true,
    });
    expect(started.status).toBe('started');
    expect(started.job?.stage).toBe('structure');

    // First run ends with a mobile overflow validation error -> triggers automatic repair.
    setValidation(false);
    await coordinator.handleAgentRunEnded({
      conversationId: 'conv-dev-1',
      runId: 'run-1',
      status: 'success',
    });
    const repairStage = emitted.find(
      (e) => e.event === 'local_app.build.stage' && (e.payload as { stage: string }).stage === 'auto_repair',
    );
    expect(repairStage).toBeDefined();

    // Repair run succeeds and validation passes -> auto-publishes and seeds starter records.
    setValidation(true);
    await coordinator.handleAgentRunEnded({
      conversationId: 'conv-dev-1',
      runId: 'run-2',
      status: 'success',
    });
    expect(localApps.install).toHaveBeenCalledWith('app-1');
    expect(localApps.seedFromWorkspaceIfPresent).toHaveBeenCalledWith('app-1');
    const finalStage = emitted.at(-1)?.payload as { stage: string; seedRecordCount?: number; releaseId?: string };
    expect(finalStage.stage).toBe('ready');
    expect(finalStage.seedRecordCount).toBe(3);
    expect(finalStage.releaseId).toBe('rel-1');
  });

  it('pauses at blueprint_required for external reminder requests and starts after confirmation', async () => {
    const ws = createTempWorkspace();
    tempDirs.push(ws);
    const { coordinator } = makeMockHarness(ws);

    const res = await coordinator.startMobileCreate({
      idea: '每天下午4点咖啡因超标自动提醒我',
      skipStoreMatch: true,
      autoPublish: true,
    });
    expect(res.status).toBe('blueprint_required');
    expect(res.job?.blueprint?.features.length).toBeGreaterThanOrEqual(3);

    const confirmed = await coordinator.confirmBlueprint('app-1', {
      name: '咖啡提醒助手',
      icon: '☕️',
      enabledFeatureIds: ['quick_entry', 'weekly_summary'],
    });
    expect(confirmed.stage).toBe('structure');
    expect(confirmed.previewMeta.name).toBe('咖啡提醒助手');
  });

  it('halts auto-publish at permission_required when elevated permissions are added', async () => {
    const ws = createTempWorkspace();
    tempDirs.push(ws);
    const { coordinator, emitted, localApps, setValidation } = makeMockHarness(ws);

    await coordinator.startMobileCreate({
      idea: '每天喝咖啡记杯数',
      skipStoreMatch: true,
      autoPublish: true,
    });

    setValidation(true, ['theme', 'storage', 'network:api.example.com'], ['network:api.example.com']);
    await coordinator.handleAgentRunEnded({
      conversationId: 'conv-dev-1',
      runId: 'run-1',
      status: 'success',
    });

    expect(localApps.install).not.toHaveBeenCalled();
    const last = emitted.at(-1)?.payload as { stage: string; pendingPermissions: string[] };
    expect(last.stage).toBe('permission_required');
    expect(last.pendingPermissions).toContain('network:api.example.com');

    const published = await coordinator.confirmPermissionAndPublish('app-1');
    expect(published.stage).toBe('ready');
    expect(localApps.install).toHaveBeenCalledTimes(1);
  });

  it('deletes unpublished draft when cancelling a creation job', async () => {
    const ws = createTempWorkspace();
    tempDirs.push(ws);
    const { coordinator, localApps } = makeMockHarness(ws);

    await coordinator.startMobileCreate({
      idea: '每天喝咖啡记杯数',
      skipStoreMatch: true,
      autoPublish: true,
    });

    const cancelled = coordinator.cancelJob('app-1');
    expect(cancelled).toEqual({ cancelled: true, deletedDraft: true });
    expect(localApps.deleteDraft).toHaveBeenCalledWith('app-1');
  });

  it('submits schema-valid TurnOrigin for create, refine, and auto-repair flows and rejects failed submissions', async () => {
    const ws = createTempWorkspace();
    tempDirs.push(ws);
    const { coordinator, submitted, setValidation, localApps } = makeMockHarness(ws);

    await coordinator.startMobileCreate({
      idea: '每天喝咖啡记杯数',
      skipStoreMatch: true,
      autoPublish: true,
    });
    setValidation(false);
    await coordinator.handleAgentRunEnded({
      conversationId: 'conv-dev-1',
      runId: 'run-1',
      status: 'success',
    });
    await coordinator.startMobileRefine('app-1', {
      instruction: '精简卡片布局',
      viewport: 'mobile',
    });

    expect(submitted).toHaveLength(3);
    for (const item of submitted as MobileBuildSubmitInput[]) {
      expect(turnOriginSchema.parse(item.origin)).toEqual({ type: 'system', source: 'internal' });
    }

    const rejectingCoordinator = new MobileAppBuildCoordinator({
      localApps,
      submitSessionInput: async () => ({ ok: false, code: 'QUEUE_FULL' }),
      emit: vi.fn(),
    });
    await expect(
      rejectingCoordinator.startMobileRefine('app-1', { instruction: '精简卡片布局', viewport: 'mobile' }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  });
});
