import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  browserAssistance,
  getBrowserResumeInput,
  pendingBrowserAssistanceDismissals,
  queueBrowserAssistance,
  refreshBrowserAssistancePin,
  requireBrowserAssistance,
  resolveBrowserAssistanceHardExpiresAt,
  sweepExpiredBrowserAssistance,
  toBrowserTakeoverView,
} from '../assistance.js';
import { SessionInputCoordinator } from '../../gateway/service/session-input-coordinator.js';
import { transcriptRowsToClientHistory } from '../../session/client-history.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { getSessionInputById, getSessionInputState } from '../../storage/sqlite/session-input-repository.js';

const dirs: string[] = [];

function setupDb() {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-browser-assistance-'));
  dirs.push(dir);
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase(join(dir, 'test.db'));
  return createConversation({ agentId: 'main', channel: 'webchat', chatId: 'browser-test' });
}

afterEach(() => {
  closeXopcDatabase();
  resetXopcDatabaseSingletonForTest();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('browser assistance handback resume', () => {
  it('stores continuation as hidden browser_resume input outside client-visible pending follow-ups', () => {
    const conversation = setupDb();
    const wait = requireBrowserAssistance(conversation.key, 'origin-run-1', 'tc-1', {
      browserSessionId: 'pw-1',
      reason: 'Complete sign-in',
      url: 'https://example.test/login',
      title: 'Login',
    });

    const queued = queueBrowserAssistance(conversation.key, wait.id);
    expect(queued.status).toBe('queued');
    expect(queued.queuedInputId).toBeTruthy();

    const row = getSessionInputById(conversation.key, queued.queuedInputId!);
    expect(row?.kind).toBe('browser_resume');
    expect(row?.origin).toEqual({ type: 'system', source: 'internal' });

    // Must never leak into client-visible follow-up queue state.
    const state = getSessionInputState(conversation.key);
    expect(state.inputs).toEqual([]);
  });

  it('aborts an active suspended origin run on handback and immediately triggers the resumed agent turn', async () => {
    const conversation = setupDb();
    let releaseOriginRun!: (result: { status: string; summary: string }) => void;
    let originRunId: string | undefined;
    const executed: Array<{ runId: string; content: string; isBrowserResume: boolean }> = [];
    const emittedStates: Array<{ activeRunId?: string; inputsCount: number }> = [];

    const interrupt = vi.fn(async (_conversationId: string, runId: string, reason?: string) => {
      if (runId === originRunId && reason === 'browser_suspend') {
        releaseOriginRun({ status: 'suspended', summary: 'Waiting for user input' });
      }
    });

    const coordinator = new SessionInputCoordinator({
      interrupt,
      sessionExists: async () => true,
      prepareAttachments: async () => undefined,
      prepareContexts: async () => undefined,
      steer: async () => false,
      emit: (type, payload) => {
        if (type === 'session.input-state') {
          const state = payload as { activeRunId?: string; inputs: unknown[] };
          emittedStates.push({ activeRunId: state.activeRunId, inputsCount: state.inputs.length });
        }
      },
      execute: async (input) => {
        const resumeRow = getBrowserResumeInput(input.conversationId, input.runId);
        executed.push({ runId: input.runId, content: input.content, isBrowserResume: Boolean(resumeRow) });
        if (!resumeRow) {
          originRunId = input.runId;
          return await new Promise<{ status: string; summary: string }>((resolve) => {
            releaseOriginRun = resolve;
          });
        }
        return { status: 'ok', summary: 'Resumed and completed' };
      },
    });

    await coordinator.submit({
      conversationId: conversation.key,
      clientMessageId: 'user-msg-1',
      delivery: 'next',
      content: 'Open the portal and export my report',
      origin: { type: 'channel', channel: 'webchat' },
    });

    await vi.waitFor(() => expect(originRunId).toBeTruthy());

    // Simulate manual takeover while origin run is still active.
    const wait = requireBrowserAssistance(conversation.key, originRunId!, `managed-takeover:${originRunId}`, {
      browserSessionId: 'pw-1',
      reason: 'The user took control of the browser.',
      url: 'https://example.test/login',
      title: 'Login',
    }, false);

    // User hands back control -> must abort the still-active origin run and start a new browser_resume run.
    coordinator.resumeBrowser(conversation.key, wait.id);

    await vi.waitFor(() => expect(executed).toHaveLength(2));
    expect(interrupt).toHaveBeenCalledWith(conversation.key, originRunId, 'browser_suspend');
    expect(executed[1]?.isBrowserResume).toBe(true);
    expect(executed[1]?.runId).not.toBe(originRunId);
    expect(executed[1]?.content).toContain('Open the portal and export my report');

    await vi.waitFor(() => expect(browserAssistance(conversation.key)?.status).toBe('completed'));
    expect(getSessionInputState(conversation.key).inputs).toEqual([]);
    // No emitted state should ever have exposed the internal browser_resume row as a queued follow-up.
    expect(emittedStates.every((entry) => entry.inputsCount <= 1)).toBe(true);
  });

  it('hides browser_resume custom transcript rows from client history', () => {
    const history = transcriptRowsToClientHistory([
      {
        type: 'custom_message',
        role: 'custom',
        customType: 'browser_resume',
        content: '用户已完成浏览器上的人工操作并交还控制权，请继续原任务。',
        display: false,
        timestamp: 1000,
      } as never,
      {
        type: 'custom',
        customType: 'browser_resume',
        data: { waitId: 'w1' },
        timestamp: 1001,
      } as never,
    ]);
    expect(history).toEqual([]);
  });

  it('prioritizes browser_resume ahead of queued user follow-up messages without exposing it in state.inputs', async () => {
    const conversation = setupDb();
    let releaseOriginRun!: (result: { status: string; summary: string }) => void;
    let originRunId: string | undefined;
    const executed: Array<{ isBrowserResume: boolean; content: string }> = [];

    const coordinator = new SessionInputCoordinator({
      interrupt: async (_conversationId, runId, reason) => {
        if (runId === originRunId && reason === 'browser_suspend') {
          releaseOriginRun({ status: 'suspended', summary: 'Waiting for user input' });
        }
      },
      sessionExists: async () => true,
      prepareAttachments: async () => undefined,
      prepareContexts: async () => undefined,
      steer: async () => false,
      emit: () => {},
      execute: async (input) => {
        const isBrowserResume = Boolean(getBrowserResumeInput(input.conversationId, input.runId));
        executed.push({ isBrowserResume, content: input.content });
        if (!originRunId) {
          originRunId = input.runId;
          return await new Promise<{ status: string; summary: string }>((resolve) => {
            releaseOriginRun = resolve;
          });
        }
        return { status: 'ok', summary: 'done' };
      },
    });

    await coordinator.submit({
      conversationId: conversation.key,
      clientMessageId: 'user-msg-1',
      delivery: 'next',
      content: 'Original browser task',
      origin: { type: 'channel', channel: 'webchat' },
    });
    await vi.waitFor(() => expect(originRunId).toBeTruthy());

    // User queues a follow-up question while the browser task is active.
    await coordinator.submit({
      conversationId: conversation.key,
      clientMessageId: 'user-msg-2',
      delivery: 'next',
      content: 'Follow-up question after browser task',
      origin: { type: 'channel', channel: 'webchat' },
    });

    const wait = requireBrowserAssistance(conversation.key, originRunId!, `managed-takeover:${originRunId}`, {
      browserSessionId: 'pw-1',
      reason: 'The user took control of the browser.',
      url: 'https://example.test/login',
      title: 'Login',
    }, false);

    coordinator.resumeBrowser(conversation.key, wait.id);

    // Only the user follow-up is visible in pending inputs, never browser_resume.
    const visibleContents = getSessionInputState(conversation.key).inputs.map((item) => item.content);
    expect(visibleContents.every((text) => !text.includes('交还控制权'))).toBe(true);

    await vi.waitFor(() => expect(executed).toHaveLength(3));
    expect(executed[1]?.isBrowserResume).toBe(true);
    expect(executed[2]?.isBrowserResume).toBe(false);
    expect(executed[2]?.content).toBe('Follow-up question after browser task');
  });

  it('keeps takeover actionable past soft pinDeadlineAt and expires it on hard-expiry sweep', () => {
    const conversation = setupDb();
    const wait = requireBrowserAssistance(conversation.key, 'origin-run-expire', 'tc-expire', {
      browserSessionId: 'pw-expire',
      reason: 'Confirm action in browser',
      url: 'https://console.example.test/rules',
      title: 'Console',
    });

    const hardExpiresAt = resolveBrowserAssistanceHardExpiresAt(wait);
    expect(wait.pinDeadlineAt).toBeDefined();
    expect(hardExpiresAt).toBeGreaterThan(wait.pinDeadlineAt!);

    // Past soft pinDeadlineAt but before hardExpiresAt: still actionable in takeover view.
    const afterPinView = toBrowserTakeoverView(wait, wait.pinDeadlineAt! + 1_000);
    expect(afterPinView.phase).toBe('pending');
    expect(afterPinView.expiresAt).toBe(hardExpiresAt);

    // Refreshing pin extends pinDeadlineAt but never beyond hardExpiresAt.
    const refreshed = refreshBrowserAssistancePin(conversation.key, wait.id, hardExpiresAt - 1_000);
    expect(refreshed?.pinDeadlineAt).toBe(hardExpiresAt);

    // Sweep before hardExpiresAt does nothing.
    expect(sweepExpiredBrowserAssistance(hardExpiresAt - 1)).toEqual([]);
    expect(browserAssistance(conversation.key)?.status).toBe('open');

    // Sweep at hardExpiresAt cancels the wait and records a dismissal intent.
    const expired = sweepExpiredBrowserAssistance(hardExpiresAt);
    expect(expired).toHaveLength(1);
    expect(expired[0]?.id).toBe(wait.id);
    expect(expired[0]?.status).toBe('cancelled');
    expect(toBrowserTakeoverView(expired[0]!, hardExpiresAt).phase).toBe('expired');
    expect(pendingBrowserAssistanceDismissals().some(([id]) => id === wait.id)).toBe(true);
  });
});
