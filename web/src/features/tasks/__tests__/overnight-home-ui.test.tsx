// @vitest-environment jsdom
import type { HomeEveningCandidate, HomeOvernightDeliverySummary, TaskOutboxItem } from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  batchDecideOutbox: vi.fn(),
  approveOutboxItem: vi.fn(),
  discardOutboxItem: vi.fn(),
  fetchTaskDeliveryPack: vi.fn(),
  draftOvernightTask: vi.fn(),
  startOvernightTask: vi.fn(),
}));

const voiceMocks = vi.hoisted(() => ({
  phase: 'idle',
  voiceActive: false,
  startVoiceInput: vi.fn(),
  confirmVoiceInput: vi.fn(),
  cancelVoiceInput: vi.fn(),
  retryVoiceInput: vi.fn(),
  onTranscript: undefined as ((text: string) => void) | undefined,
}));

vi.mock('../overnight-api', () => ({
  batchDecideOutbox: apiMocks.batchDecideOutbox,
  approveOutboxItem: apiMocks.approveOutboxItem,
  discardOutboxItem: apiMocks.discardOutboxItem,
  fetchTaskDeliveryPack: apiMocks.fetchTaskDeliveryPack,
  draftOvernightTask: apiMocks.draftOvernightTask,
  startOvernightTask: apiMocks.startOvernightTask,
}));

vi.mock('@/features/voice/realtime/use-realtime-voice', () => ({
  useRealtimeVoice: (options: { onTranscript?: (text: string) => void }) => {
    voiceMocks.onTranscript = options?.onTranscript;
    return voiceMocks;
  },
}));

import { EveningDelegationCard } from '../evening-delegation-card';
import { OutboxBatchBar } from '../outbox-batch-bar';
import { OvernightDeliveriesStrip, OvernightDeliveryPackDialog } from '../overnight-delivery-pack-dialog';

describe('Week 3 overnight UI components', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    voiceMocks.phase = 'idle';
    voiceMocks.voiceActive = false;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('batch-approves pending outbox items from OutboxBatchBar', async () => {
    const items: TaskOutboxItem[] = [
      {
        id: 'ob-1',
        taskId: 'task-1',
        taskRunId: 'run-1',
        category: 'email',
        toolName: 'send_email',
        args: { to: 'team@example.com' },
        targetSummary: 'team@example.com',
        draftPreview: '发送调研摘要给团队',
        rationale: '过夜外发待确认',
        idempotencyKey: 'idem-1',
        status: 'pending',
        createdAt: Date.now(),
      },
    ];
    apiMocks.batchDecideOutbox.mockResolvedValue({ results: [{ id: 'ob-1', ok: true, status: 'executed' }] });
    const onChanged = vi.fn();

    await act(async () => {
      root.render(
        <OutboxBatchBar items={items} language="zh" onChanged={onChanged} onOpenTask={vi.fn()} />,
      );
    });

    expect(container.textContent).toContain('待放行外部动作（1 条草稿已暂存）');
    const approveBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('全部放行'))!;
    await act(async () => {
      approveBtn.click();
    });

    expect(apiMocks.batchDecideOutbox).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('team@example.com');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('发送调研摘要给团队');
    const confirm = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(b => b.textContent === '确认放行')!.click();
    await act(async () => {
      root.render(<OutboxBatchBar items={[...items, { ...items[0], id: 'ob-2' }]} language="zh" onChanged={onChanged} />);
    });
    await act(async () => confirm());

    expect(apiMocks.batchDecideOutbox).toHaveBeenCalledWith({
      ids: ['ob-1'],
      decision: 'approve',
    });
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('opens delivery pack modal with summary, checks, and outbox items', async () => {
    const summary: HomeOvernightDeliverySummary = {
      taskId: 'task-overnight-1',
      title: 'Q1 渠道调研简报',
      summary: '已整理 3 条核心结论',
      phase: 'closed',
      verdict: 'achieved',
      criteriaPassed: 2,
      criteriaTotal: 2,
      costUsd: '0.42',
      costCompleteness: 'complete',
      totalTokens: 12000,
      pendingOutboxCount: 0,
      completedAt: Date.now(),
    };
    apiMocks.fetchTaskDeliveryPack.mockResolvedValue({
      ok: true,
      deliveryPack: {
        task: {
          id: 'task-overnight-1',
          title: 'Q1 渠道调研简报',
          phase: 'closed',
          resolution: 'done',
          priority: 'medium',
          version: 1,
          latestContractVersion: 1,
          boardRank: 0,
          createdAt: Date.now() - 3600_000,
          updatedAt: Date.now(),
        },
        latestReceipt: {
          runId: 'run-1',
          status: 'succeeded',
          summary: '完整交付包结论',
          completionVerdict: 'achieved',
          changes: [],
          evidence: [],
          remainingWork: [],
          needsUser: false,
          verification: {
            status: 'passed',
            checks: [{ id: 'c1', criterion: '包含结论与数据依据', kind: 'semantic', status: 'passed' }],
          },
          finalizedAt: Date.now(),
        },
        usage: {
          calls: 4,
          totalTokens: 12000,
          estimatedCostMicrousd: 420_000,
          knownCostUsd: '0.42',
          unknownCostCalls: 0,
          durationMs: 120_000,
          costCompleteness: 'complete',
        },
        outboxItems: [],
        pendingOutboxCount: 0,
      },
    });

    const onOpenPack = vi.fn();
    await act(async () => {
      root.render(
        <>
          <OvernightDeliveriesStrip items={[summary]} language="zh" onOpenPack={onOpenPack} />
          <OvernightDeliveryPackDialog
            taskId="task-overnight-1"
            language="zh"
            onClose={vi.fn()}
            onOpenTask={vi.fn()}
            onChanged={vi.fn()}
          />
        </>,
      );
    });

    expect(container.textContent).toContain('今日交付包');
    expect(apiMocks.fetchTaskDeliveryPack).toHaveBeenCalledWith('task-overnight-1');
    const dialogEl = document.querySelector('[role="dialog"]');
    expect(dialogEl?.textContent).toContain('完整交付包结论');
    expect(dialogEl?.textContent).toContain('包含结论与数据依据');
  });

  it('preserves failed outbox approval error after reloading delivery pack', async () => {
    const outboxItem: TaskOutboxItem = {
      id: 'ob-fail-1',
      taskId: 'task-overnight-2',
      taskRunId: 'run-2',
      category: 'email',
      toolName: 'send_email',
      args: { to: 'team@example.com' },
      targetSummary: 'team@example.com',
      draftPreview: '草稿内容',
      rationale: '待放行',
      idempotencyKey: 'idem-fail-1',
      status: 'pending',
      createdAt: Date.now(),
    };
    apiMocks.fetchTaskDeliveryPack.mockResolvedValue({
      ok: true,
      deliveryPack: {
        task: {
          id: 'task-overnight-2',
          title: '带失败草稿的交付包',
          phase: 'closed',
          resolution: 'done',
          priority: 'medium',
          version: 1,
          latestContractVersion: 1,
          boardRank: 0,
          createdAt: Date.now() - 3600_000,
          updatedAt: Date.now(),
        },
        usage: {
          calls: 1,
          totalTokens: 1000,
          estimatedCostMicrousd: 10_000,
          knownCostUsd: '0.01',
          unknownCostCalls: 0,
          durationMs: 5_000,
          costCompleteness: 'complete',
        },
        outboxItems: [outboxItem],
        pendingOutboxCount: 1,
      },
    });
    apiMocks.approveOutboxItem.mockResolvedValue({
      id: 'ob-fail-1',
      ok: false,
      error: 'SMTP connection refused',
    });

    await act(async () => {
      root.render(
        <OvernightDeliveryPackDialog
          taskId="task-overnight-2"
          language="zh"
          onClose={vi.fn()}
          onOpenTask={vi.fn()}
          onChanged={vi.fn()}
        />,
      );
    });

    const approveBtn = [...document.querySelectorAll('[role="dialog"] button')]
      .find((b) => b.textContent?.includes('放行并执行')) as HTMLButtonElement;
    await act(async () => {
      approveBtn.click();
    });

    expect(apiMocks.fetchTaskDeliveryPack).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('SMTP connection refused');
  });

  it('supports voice transcript injection and candidate drafting in EveningDelegationCard', async () => {
    const candidates: HomeEveningCandidate[] = [
      {
        id: 'cand-1',
        title: '整理 Q1 渠道数据',
        objective: '整理 Q1 渠道数据并形成简报',
        templateId: 'research_brief',
      },
    ];
    apiMocks.draftOvernightTask.mockResolvedValue({
      dueAt: Date.now() + 8 * 3600_000,
      contract: {
        objective: '整理 Q1 渠道数据并形成简报',
        acceptanceCriteria: ['包含结论与数据依据'],
        delegationPolicy: {
          executionMode: 'overnight',
          templateId: 'research_brief',
          budget: { maxCostMicrousd: 2_000_000, softWarnRatio: 0.8 },
          scope: { outboxPolicy: 'stage_all_external' },
        },
      },
    });
    apiMocks.startOvernightTask.mockResolvedValue({ model: { task: { id: 'task-new-1' } } });
    const onStarted = vi.fn();

    await act(async () => {
      root.render(<EveningDelegationCard candidates={candidates} language="zh" onStarted={onStarted} />);
    });

    // Voice button starts recording and transcript populates objective input
    const voiceBtn = container.querySelector<HTMLButtonElement>('button[aria-label="语音口述委托"]')!;
    await act(async () => {
      voiceBtn.click();
    });
    expect(voiceMocks.startVoiceInput).toHaveBeenCalledOnce();

    await act(async () => {
      voiceMocks.onTranscript?.('明早给我一份竞品动态简报');
    });
    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(input.value).toBe('明早给我一份竞品动态简报');

    // Clicking candidate drafts and opens confirm dialog
    const candidateBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('整理 Q1 渠道数据'))!;
    await act(async () => {
      candidateBtn.click();
    });
    expect(apiMocks.draftOvernightTask).toHaveBeenCalledWith({
      objective: '整理 Q1 渠道数据并形成简报',
      templateId: 'research_brief',
      locale: 'zh',
    });

    const confirmBtn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.includes('确认并今晚开跑')) as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });
    expect(apiMocks.startOvernightTask).toHaveBeenCalledOnce();
    expect(onStarted).toHaveBeenCalledWith('task-new-1');
  });
});
