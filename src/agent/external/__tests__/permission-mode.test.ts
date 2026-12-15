import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  getSessionInteractionPolicy,
  setLastSelectedApprovalTier,
  setSessionInteractionPolicy,
} from '../../session/interaction-policy.js';
import { initializeSessionApprovalTier, resetApprovalTierPreferenceForTest } from '../../session/interaction-policy-state.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../storage/sqlite/connection.js';
import { resolveExternalDisplayApprovalTier, resolveExternalPermissionMode } from '../permission-mode.js';

let root: string | undefined;

afterEach(() => {
  resetApprovalTierPreferenceForTest();
  closeXopcDatabase();
  if (root) {
    rmSync(root, { force: true, recursive: true });
    root = undefined;
  }
});

describe('resolveExternalPermissionMode', () => {
  it('defaults external agents to full_access instead of clamping to the built-in auto approval tier', () => {
    root = mkdtempSync(join(tmpdir(), 'xopc-ext-perm-'));
    openXopcDatabase({ path: join(root, 'xopc.db') });

    const convId = 'conv-default-auto';
    const policy = getSessionInteractionPolicy(convId);
    expect(policy.approvalTier).toBe('auto');

    expect(
      resolveExternalPermissionMode({
        conversationId: convId,
        sessionPolicy: policy,
        execution: { permissionMode: 'full_access' },
      }),
    ).toBe('full_access');

    expect(
      resolveExternalPermissionMode({
        conversationId: convId,
        sessionPolicy: policy,
        execution: {},
      }),
    ).toBe('full_access');

    expect(
      resolveExternalDisplayApprovalTier({
        conversationId: convId,
        sessionPolicy: policy,
        execution: {},
      }),
    ).toBe('full');
  });

  it('preserves per-agent permissionMode until the session explicitly overrides approvalTier', () => {
    root = mkdtempSync(join(tmpdir(), 'xopc-ext-perm-ceiling-'));
    openXopcDatabase({ path: join(root, 'xopc.db') });

    const convId = 'conv-agent-ask';
    const defaultPolicy = getSessionInteractionPolicy(convId);

    // Agent explicitly configured as `ask` stays `ask` under implicit `auto`.
    expect(
      resolveExternalPermissionMode({
        conversationId: convId,
        sessionPolicy: defaultPolicy,
        execution: { permissionMode: 'ask' },
      }),
    ).toBe('ask');

    expect(
      resolveExternalDisplayApprovalTier({
        conversationId: convId,
        sessionPolicy: defaultPolicy,
        execution: { permissionMode: 'ask' },
      }),
    ).toBe('ask');

    // Explicit per-session `full` override takes precedence.
    const explicitFull = setSessionInteractionPolicy(
      convId,
      { mode: 'default', access: 'configured', approvalTier: 'full' },
      { updateDefaultTier: false },
    );
    expect(
      resolveExternalPermissionMode({
        conversationId: convId,
        sessionPolicy: explicitFull,
        execution: { permissionMode: 'ask' },
      }),
    ).toBe('full_access');

    // Explicit per-session `auto` override tightens an otherwise full_access agent.
    const explicitAuto = setSessionInteractionPolicy(
      convId,
      { mode: 'default', access: 'configured', approvalTier: 'auto' },
      { updateDefaultTier: false },
    );
    expect(
      resolveExternalPermissionMode({
        conversationId: convId,
        sessionPolicy: explicitAuto,
        execution: { permissionMode: 'full_access' },
      }),
    ).toBe('auto_edit');
  });

  it('keeps inherited full access below the agent ceiling until an explicit session selection', () => {
    root = mkdtempSync(join(tmpdir(), 'xopc-ext-perm-inherited-'));
    openXopcDatabase({ path: join(root, 'xopc.db') });
    setLastSelectedApprovalTier('full');
    const conversationId = 'inherited';
    initializeSessionApprovalTier(conversationId);
    const effective = () => resolveExternalPermissionMode({
      conversationId, sessionPolicy: getSessionInteractionPolicy(conversationId), execution: { permissionMode: 'ask' },
    });
    expect(getSessionInteractionPolicy(conversationId).approvalTier).toBe('full');
    expect(effective()).toBe('ask');
    setSessionInteractionPolicy(conversationId, { mode: 'default', access: 'configured', network: true });
    expect(effective()).toBe('ask');
    setSessionInteractionPolicy(conversationId, { mode: 'default', access: 'configured', approvalTier: 'full' });
    expect(effective()).toBe('full_access');
    expect(getSessionInteractionPolicy(conversationId)).not.toHaveProperty('approvalTierExplicit');
  });

  it('always tightens to ask in plan or read-only mode regardless of approvalTier or agent config', () => {
    root = mkdtempSync(join(tmpdir(), 'xopc-ext-perm-plan-'));
    openXopcDatabase({ path: join(root, 'xopc.db') });

    const convId = 'conv-plan';
    const planPolicy = setSessionInteractionPolicy(
      convId,
      { mode: 'plan', access: 'read-only', approvalTier: 'full' },
      { updateDefaultTier: false },
    );

    expect(
      resolveExternalPermissionMode({
        conversationId: convId,
        sessionPolicy: planPolicy,
        execution: { permissionMode: 'full_access' },
      }),
    ).toBe('ask');
  });

  it('follows per-agent permissionMode regardless of global last-selected approval tier', () => {
    root = mkdtempSync(join(tmpdir(), 'xopc-ext-perm-global-'));
    openXopcDatabase({ path: join(root, 'xopc.db') });

    setLastSelectedApprovalTier('ask');
    const policy = getSessionInteractionPolicy('conv-new-global-ask');

    expect(
      resolveExternalPermissionMode({
        conversationId: 'conv-new-global-ask',
        sessionPolicy: policy,
        execution: {},
      }),
    ).toBe('full_access');

    expect(
      resolveExternalPermissionMode({
        conversationId: 'conv-new-global-ask',
        sessionPolicy: policy,
        execution: { permissionMode: 'auto_edit' },
      }),
    ).toBe('auto_edit');
  });
});
