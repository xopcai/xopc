import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  claimNextSessionInput, closeXopcDatabase, ensureSessionRecord, finishSessionInputRun, insertSessionInput,
  openXopcDatabase, resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { resetSessionRecord } from '../../storage/sqlite/session-repository.js';
import {
  beginComputerAssistance, cancelComputerAssistance, consumeComputerAssistanceResume, getComputerAssistance,
  isComputerAssistanceSuspended, pauseComputerAssistance, queueComputerAssistanceResume, reconcileComputerAssistance,
} from '../assistance.js';

const conversationId = '272a2df5-94ed-4efc-8143-9f59f94a4865';
const binding = {
  conversationId, originRunId: 'old-run', desktopConnectionId: 'desktop', deviceId: 'harmony',
  targetReference: 'desktop-only-window-ref', computerSessionId: 'desktop-session',
};
let dir: string;

function addInput(id: string) {
  return insertSessionInput({ id, conversationId, clientMessageId: id, requestedDelivery: 'next',
    effectiveDelivery: 'next', status: 'queued', content: 'Verify the document', origin: { type: 'endpoint', endpointId: 'phone' } });
}

function begin() {
  addInput('original');
  expect(claimNextSessionInput(conversationId, binding.originRunId)?.id).toBe('original');
  const wait = beginComputerAssistance(binding);
  return { ...binding, assistanceId: wait.id };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'xopc-computer-assistance-'));
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  ensureSessionRecord(conversationId, dir, { agentId: 'main' });
});

afterEach(() => {
  closeXopcDatabase();
  resetXopcDatabaseSingletonForTest();
  rmSync(dir, { recursive: true, force: true });
});

describe('Computer Use continuation', () => {
  it('queues one continuation after suspension and claims it ahead of later chat input', () => {
    const request = begin();
    addInput('later');
    expect(isComputerAssistanceSuspended(conversationId, binding.originRunId)).toBe(true);
    expect(() => queueComputerAssistanceResume(request)).toThrow('NOT_SUSPENDED');
    expect(finishSessionInputRun(conversationId, binding.originRunId, 'suspended')).toBe(true);
    expect(() => queueComputerAssistanceResume({ ...request, desktopConnectionId: 'different' })).toThrow('CHANGED');
    const resumeId = queueComputerAssistanceResume(request);
    expect(queueComputerAssistanceResume(request)).toBe(resumeId);
    expect(reconcileComputerAssistance()).toEqual([conversationId]);
    const resume = claimNextSessionInput(conversationId, 'new-run', resumeId, true)!;
    expect(resume.id).toBe(resumeId);
    expect(resume.content).toContain('Verify the document');
    expect(consumeComputerAssistanceResume(resume)).toBe(true);
    expect(consumeComputerAssistanceResume(resume)).toBe(false);
    expect(queueComputerAssistanceResume(request)).toBe(resumeId);
    expect(reconcileComputerAssistance()).toEqual([]);
    expect(getComputerAssistance(conversationId)?.status).toBe('failed');
  });

  it('rejects return after cancellation or transcript reset', () => {
    const request = begin();
    cancelComputerAssistance(conversationId);
    expect(() => queueComputerAssistanceResume(request)).toThrow('CHANGED');
    resetSessionRecord(conversationId, dir);
    expect(getComputerAssistance(conversationId)).toBeUndefined();
    expect(() => queueComputerAssistanceResume(request)).toThrow('CHANGED');
  });

  it('cancels waiting takeover records on startup reconciliation and supports a second takeover during a resumed run', () => {
    const first = begin();
    expect(reconcileComputerAssistance()).toEqual([conversationId]);
    expect(getComputerAssistance(conversationId)?.status).toBe('cancelled');

    const second = beginComputerAssistance({ ...binding, targetReference: 'second-ref' });
    expect(finishSessionInputRun(conversationId, binding.originRunId, 'suspended')).toBe(true);
    const resumeId = queueComputerAssistanceResume({ ...binding, targetReference: 'second-ref', assistanceId: second.id });
    const resume = claimNextSessionInput(conversationId, 'resumed-run', resumeId, true)!;
    expect(consumeComputerAssistanceResume(resume)).toBe(true);
    const nested = beginComputerAssistance({ ...binding, originRunId: 'resumed-run', targetReference: 'nested-ref' });
    expect(nested.status).toBe('waiting');
    expect(nested.id).not.toBe(first.assistanceId);
    expect(pauseComputerAssistance(conversationId, nested.id)).toBe(true);
    expect(getComputerAssistance(conversationId)?.status).toBe('paused');
    expect(cancelComputerAssistance(conversationId, nested.id)).toBe(true);
    expect(getComputerAssistance(conversationId)?.status).toBe('cancelled');
  });
});
