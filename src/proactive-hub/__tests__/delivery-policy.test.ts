import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isXopcDatabaseOpen: vi.fn(() => true),
  hasCoveringOneShotFollowUp: vi.fn(() => false),
  getAssistantByConversation: vi.fn(() => null as { ownerId: string } | null),
  resolveAssistantOwnerId: vi.fn(() => 'local-owner'),
}));

vi.mock('../../storage/sqlite/connection.js', () => ({
  isXopcDatabaseOpen: mocks.isXopcDatabaseOpen,
}));

vi.mock('../proactivity/one-shot-coverage.js', () => ({
  hasCoveringOneShotFollowUp: mocks.hasCoveringOneShotFollowUp,
}));

vi.mock('../../assistant/repository.js', () => ({
  getAssistantByConversation: mocks.getAssistantByConversation,
  resolveAssistantOwnerId: mocks.resolveAssistantOwnerId,
}));

import {
  isTaskWaitCoveredByFollowUp,
  shouldSuppressProactiveTaskItem,
  shouldSuppressTaskMainUpdate,
  shouldSuppressTaskNeedsInputNotification,
} from '../delivery-policy.js';

describe('ProactiveDeliveryPolicy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isXopcDatabaseOpen.mockReturnValue(true);
    mocks.hasCoveringOneShotFollowUp.mockReturnValue(false);
    mocks.getAssistantByConversation.mockReturnValue(null);
    mocks.resolveAssistantOwnerId.mockReturnValue('local-owner');
  });

  it('returns false without querying when SQLite database is closed', () => {
    mocks.isXopcDatabaseOpen.mockReturnValue(false);
    expect(isTaskWaitCoveredByFollowUp({ taskId: 'task-1', waitId: 'wait-1' })).toBe(false);
    expect(mocks.hasCoveringOneShotFollowUp).not.toHaveBeenCalled();
  });

  it('resolves owner from conversationId before falling back to default owner', () => {
    mocks.getAssistantByConversation.mockReturnValue({ ownerId: 'owner-42' });
    mocks.hasCoveringOneShotFollowUp.mockReturnValue(true);

    expect(shouldSuppressTaskMainUpdate('conv-1', 'task-9')).toBe(true);
    expect(mocks.hasCoveringOneShotFollowUp).toHaveBeenCalledWith('owner-42', 'task-9', undefined);
  });

  it('routes task.needs_input and proactive item checks through unified coverage lookup', () => {
    mocks.hasCoveringOneShotFollowUp.mockReturnValue(true);

    expect(shouldSuppressTaskNeedsInputNotification('task-2', 'wait-3')).toBe(true);
    expect(mocks.hasCoveringOneShotFollowUp).toHaveBeenCalledWith('local-owner', 'task-2', 'wait-3');

    expect(shouldSuppressProactiveTaskItem('explicit-owner', 'task-7', 'wait-8')).toBe(true);
    expect(mocks.hasCoveringOneShotFollowUp).toHaveBeenCalledWith('explicit-owner', 'task-7', 'wait-8');
  });
});
