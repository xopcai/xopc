// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messages } from '@/i18n/messages';

const mocks = vi.hoisted(() => ({
  fetchJson: vi.fn(),
  listConnectorApprovals: vi.fn(),
  respondConnectorApproval: vi.fn(),
}));

vi.mock('@/lib/fetch', () => ({ fetchJson: mocks.fetchJson }));
vi.mock('@/features/connectors/connectors-api', () => ({
  listConnectorApprovals: mocks.listConnectorApprovals,
  respondConnectorApproval: mocks.respondConnectorApproval,
}));

import type { UseRealtimeVoiceReturn, VoiceApprovalCard, VoiceArtifactItem } from '../use-realtime-voice';
import { VoiceCallDrawer } from '../voice-call-drawer';
import { VoiceCallWork } from '../voice-call-work';

function createMockVoice(overrides?: Partial<UseRealtimeVoiceReturn>): UseRealtimeVoiceReturn {
  return {
    phase: 'recording',
    voiceActive: true,
    reconnecting: false,
    elapsedLabel: '0:12',
    audioLevel: 0.2,
    partialTranscript: '',
    finalTranscript: '',
    responseText: '',
    transcriptHistory: [],
    sentAttachments: [],
    activeTaskIds: [],
    cancelTask: vi.fn(),
    activities: [],
    artifacts: [],
    pendingApproval: null,
    approveAction: vi.fn(),
    setOutputDevice: vi.fn(async () => true),
    sendAttachment: vi.fn(),
    clarification: null,
    dismissClarification: vi.fn(),
    responsePhase: 'idle',
    callConnectionStage: null,
    muted: false,
    error: null,
    failureKind: null,
    settingsRequired: false,
    endedReason: null,
    startVoiceConversation: vi.fn(async () => undefined),
    startHiggsTest: vi.fn(async () => undefined),
    interruptResponse: vi.fn(),
    setMuted: vi.fn(),
    toggleMute: vi.fn(),
    cancelVoiceInput: vi.fn(),
    retryVoiceInput: vi.fn(),
    ...overrides,
  };
}

describe('VoiceCallDrawer & VoiceCallWork (v4 zero-polling)', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const m = messages('en').chat;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('renders agent.artifact cards, sent attachments, and live transcript history in VoiceCallDrawer', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const artifacts: VoiceArtifactItem[] = [
      {
        taskId: 'task-1',
        artifactId: 'art-code',
        kind: 'code',
        title: 'handler.ts',
        preview: 'export function run() { return 42; }',
      },
      {
        taskId: 'task-1',
        artifactId: 'art-table',
        kind: 'table',
        title: 'Latency Metrics',
        preview: 'metric | p50\nTTFA | 380ms',
      },
      {
        taskId: 'task-1',
        artifactId: 'art-link',
        kind: 'link',
        title: 'Release Notes',
        preview: 'Summary of v4 launch',
        openUri: 'https://example.com/v4',
      },
    ];

    act(() => {
      root.render(
        <VoiceCallDrawer
          open
          onClose={vi.fn()}
          pendingApproval={null}
          onApproveAction={vi.fn()}
          artifacts={artifacts}
          sentAttachments={[
            {
              attachmentId: 'img-1',
              mimeType: 'image/jpeg',
              kind: 'image',
              previewUrl: 'data:image/jpeg;base64,AAAA',
              caption: 'dashboard.jpg',
              sentAt: Date.now(),
            },
          ]}
          transcriptHistory={[
            { id: 'user:u1', role: 'user', text: 'Summarize the latency report', timestamp: Date.now() },
            { id: 'assistant:r1', role: 'assistant', text: 'TTFA median is 380 milliseconds.', timestamp: Date.now() },
          ]}
          assistantName="Ada"
          m={m}
        />,
      );
    });

    const drawer = container.querySelector('[data-voice-call-drawer]');
    expect(drawer).not.toBeNull();

    const artifactCards = container.querySelectorAll('[data-voice-artifact-card]');
    expect(artifactCards).toHaveLength(3);
    expect(drawer?.textContent).toContain('handler.ts');
    expect(drawer?.textContent).toContain('export function run() { return 42; }');
    expect(drawer?.textContent).toContain('Latency Metrics');
    expect(drawer?.textContent).toContain('Release Notes');

    const linkAnchor = container.querySelector<HTMLAnchorElement>('a[href="https://example.com/v4"]');
    expect(linkAnchor).not.toBeNull();

    const copyBtn = container.querySelector<HTMLButtonElement>(`button[aria-label="${m.callDrawerCopy}"]`)!;
    await act(async () => copyBtn.click());
    expect(writeText).toHaveBeenCalledExactlyOnceWith('export function run() { return 42; }');

    const transcriptItems = container.querySelectorAll('[data-voice-transcript-list] li');
    expect(transcriptItems).toHaveLength(2);
    expect(transcriptItems[0].textContent).toContain('Summarize the latency report');
    expect(transcriptItems[1].textContent).toContain('Ada');
    expect(transcriptItems[1].textContent).toContain('TTFA median is 380 milliseconds.');

    const attachmentFigures = container.querySelectorAll('[data-voice-sent-attachment]');
    expect(attachmentFigures).toHaveLength(1);
    expect(attachmentFigures[0].textContent).toContain('dashboard.jpg');
  });

  it('renders high-risk approval.requested card with button-only safety guard and dispatches approveAction', async () => {
    const onApproveAction = vi.fn();
    const highRiskApproval: VoiceApprovalCard = {
      requestId: 'req-high-1',
      kind: 'approval',
      title: 'Drop staging database',
      summary: 'Executes DROP DATABASE staging on postgres-1.',
      operation: 'db.drop',
      target: 'postgres-1/staging',
      impact: 'Permanent data loss across staging tables.',
      riskLevel: 'high',
      allowVoiceConfirm: false,
      version: 1,
      createdAt: Date.now(),
    };

    act(() => {
      root.render(
        <VoiceCallDrawer
          open
          onClose={vi.fn()}
          pendingApproval={highRiskApproval}
          onApproveAction={onApproveAction}
          artifacts={[]}
          sentAttachments={[]}
          transcriptHistory={[]}
          assistantName="Ada"
          m={m}
        />,
      );
    });

    const safety = container.querySelector('[data-voice-approval-safety]');
    expect(safety?.getAttribute('data-voice-approval-safety')).toBe('button-only');
    expect(safety?.textContent).toContain(m.callApprovalHighRiskGuard);
    expect(container.textContent).toContain('postgres-1/staging');
    expect(container.textContent).toContain('Permanent data loss across staging tables.');

    const buttons = [...container.querySelectorAll('button')];
    const approveBtn = buttons.find((b) => b.textContent === m.callApprove)!;
    const denyBtn = buttons.find((b) => b.textContent === m.callDeny)!;

    await act(async () => approveBtn.click());
    expect(onApproveAction).toHaveBeenCalledWith('req-high-1', 'approve', 'tap');

    await act(async () => denyBtn.click());
    expect(onApproveAction).toHaveBeenCalledWith('req-high-1', 'reject', 'tap');
  });

  it('shows voice-confirmable hint for low-risk approvals with allowVoiceConfirm=true', () => {
    const lowRiskApproval: VoiceApprovalCard = {
      requestId: 'req-low-1',
      kind: 'approval',
      title: 'Create calendar event',
      summary: 'Schedule team sync at 3pm tomorrow.',
      operation: 'calendar.create',
      riskLevel: 'low',
      allowVoiceConfirm: true,
      version: 1,
      createdAt: Date.now(),
    };

    act(() => {
      root.render(
        <VoiceCallDrawer
          open
          onClose={vi.fn()}
          pendingApproval={lowRiskApproval}
          onApproveAction={vi.fn()}
          artifacts={[]}
          sentAttachments={[]}
          transcriptHistory={[]}
          assistantName="Ada"
          m={m}
        />,
      );
    });

    const safety = container.querySelector('[data-voice-approval-safety]');
    expect(safety?.getAttribute('data-voice-approval-safety')).toBe('voice-allowed');
    expect(safety?.textContent).toContain(m.callApprovalVoiceConfirmHint);
  });

  it('performs zero /api/connectors/approvals HTTP polling in VoiceCallWork and renders WS-pushed approvals', async () => {
    vi.useFakeTimers();
    const approveAction = vi.fn();
    const voice = createMockVoice({
      activities: [{ toolCallId: 'tc-1', toolName: 'web_search', status: 'running' }],
      pendingApproval: {
        requestId: 'req-ws-1',
        kind: 'approval',
        title: 'Send external email',
        summary: 'Email partner@example.com with Q4 summary.',
        operation: 'mail.send',
        riskLevel: 'high',
        allowVoiceConfirm: false,
        version: 1,
        createdAt: Date.now(),
      },
      approveAction,
    });

    act(() => {
      root.render(<VoiceCallWork voice={voice} conversationId="conv-1" m={m} />);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });

    expect(mocks.listConnectorApprovals).not.toHaveBeenCalled();
    expect(mocks.fetchJson).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Send external email');

    const approveBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === m.callApprove)!;
    await act(async () => approveBtn.click());
    expect(approveAction).toHaveBeenCalledExactlyOnceWith('req-ws-1', 'approve', 'tap');
  });

  it('deduplicates ClarifyPrompt when pendingApproval shares the same requestId', () => {
    const voice = createMockVoice({
      clarification: {
        responseId: 'resp-1',
        requestId: 'req-dup-1',
        kind: 'approval',
        question: 'Approve deploying staging build?',
        version: 1,
        createdAt: Date.now(),
        approval: { operation: 'deploy.staging' },
      },
      pendingApproval: {
        requestId: 'req-dup-1',
        kind: 'approval',
        title: 'deploy.staging',
        summary: 'Approve deploying staging build?',
        operation: 'deploy.staging',
        riskLevel: 'high',
        allowVoiceConfirm: false,
        version: 1,
        createdAt: Date.now(),
      },
    });

    act(() => {
      root.render(<VoiceCallWork voice={voice} conversationId="conv-1" m={m} />);
    });

    // Only one approval card should render (VoiceApprovalCardView), not both ClarifyPrompt and VoiceApprovalCardView
    const approveButtons = [...container.querySelectorAll('button')].filter((b) => b.textContent === m.callApprove);
    expect(approveButtons).toHaveLength(1);
    expect(container.querySelector('[data-voice-approval-safety]')).not.toBeNull();
  });
});
