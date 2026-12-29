import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { closeXopcDatabase } from '../../../storage/sqlite/index.js';
import {
  buildCommandRememberScope,
  buildToolRememberScope,
  clearSessionApprovalGrants,
  isDangerousCommand,
  isSessionApprovalRemembered,
  listSessionApprovalGrants,
  rememberSessionApproval,
  revokeSessionApprovalGrant,
} from '../approval-memory.js';
import {
  classifyToolAction,
  evaluateAuthorizationDecision,
} from '../risk-classifier.js';
import {
  applyAutomationInteractionPolicy,
  getLastSelectedApprovalTier,
  getSessionInteractionPolicy,
  setSessionApprovalTier,
  setSessionInteractionPolicy,
} from '../../session/interaction-policy.js';
import { resetApprovalTierPreferenceForTest } from '../../session/interaction-policy-state.js';

beforeEach(() => {
  initializeTestAgentCatalog();
  resetApprovalTierPreferenceForTest();
});

afterEach(() => {
  closeXopcDatabase();
  resetApprovalTierPreferenceForTest();
});

describe('approval memory security invariants', () => {
  it('never generates remember scopes for dangerous, compound, redirected, or env-injected shell commands', () => {
    for (const cmd of [
      'git push --force origin main',
      'git reset --hard HEAD~1',
      'git clean -fd',
      'rm -rf src',
      'rm -f -r src',
      'rm --force --recursive src',
      '/bin/rm -rf src',
      'rm -rf dist/../../important',
      'rm -rf dist/*',
      'rm -rf /',
      'sudo apt update',
      'pnpm test && curl https://example.com',
      'pnpm test | tee out.log',
      'echo $(whoami)',
      'pnpm test > /tmp/out.txt',
      'LD_PRELOAD=/tmp/evil.so pnpm test',
      'NODE_OPTIONS=--require=/tmp/evil.js pnpm install',
    ]) {
      expect(buildCommandRememberScope(cmd), cmd).toBeUndefined();
    }
    expect(isDangerousCommand('rm -rf dist')).toBe(false);
    expect(isDangerousCommand('rm -rf dist/../../important')).toBe(true);
    expect(isDangerousCommand('rm -f -r src')).toBe(true);
    expect(isDangerousCommand('/bin/rm -rf src')).toBe(true);
    const install = buildCommandRememberScope('pnpm install', '/tmp/project');
    expect(install?.label).toContain('pnpm install');
    expect(buildCommandRememberScope('pnpm install', '/tmp/project')).toEqual(install);
    expect(buildCommandRememberScope('pnpm install', '/tmp/other')?.signature).not.toBe(install?.signature);
    expect(buildCommandRememberScope('pnpm install --ignore-scripts', '/tmp/project')?.signature).not.toBe(install?.signature);
    expect(buildCommandRememberScope('pnpm install', '/tmp/project', 'managed_job')?.signature).not.toBe(install?.signature);
  });

  it('persists, checks, revokes, and clears grants on tier downgrade', () => {
    const conv = 'conv-approval-grants';
    const grant = rememberSessionApproval({
      conversationId: conv,
      signature: 'exec:pnpm:install',
      label: 'Allow `pnpm install *` this session',
      toolName: 'exec_command',
    });
    expect(isSessionApprovalRemembered({ conversationId: conv, signature: 'exec:pnpm:install' })).toBe(true);
    expect(listSessionApprovalGrants(conv)).toHaveLength(1);

    expect(revokeSessionApprovalGrant(conv, grant.id)).toBe(true);
    expect(isSessionApprovalRemembered({ conversationId: conv, signature: 'exec:pnpm:install' })).toBe(false);

    rememberSessionApproval({
      conversationId: conv,
      signature: 'exec:pnpm:install',
      label: 'Allow `pnpm install *` this session',
    });
    setSessionApprovalTier(conv, 'full');
    expect(listSessionApprovalGrants(conv)).toHaveLength(1);

    // Downgrading clears all remembered session approvals.
    setSessionApprovalTier(conv, 'ask');
    expect(listSessionApprovalGrants(conv)).toHaveLength(0);
    clearSessionApprovalGrants(conv);
  });
});

describe('sticky approval tier inheritance', () => {
  it('inherits the last selected tier for newly opened sessions', () => {
    expect(getSessionInteractionPolicy('session-new-1').approvalTier).toBe('auto');

    setSessionApprovalTier('session-new-1', 'full');
    expect(getSessionInteractionPolicy('session-new-2').approvalTier).toBe('full');

    setSessionApprovalTier('session-new-2', 'ask');
    expect(getSessionInteractionPolicy('session-new-3').approvalTier).toBe('ask');
    // Existing session retains its own explicit tier.
    expect(getSessionInteractionPolicy('session-new-1').approvalTier).toBe('full');
  });

  it('clears session grants when entering Plan mode', () => {
    rememberSessionApproval({
      conversationId: 'session-plan-1',
      signature: 'tool:message',
      label: 'Allow message',
    });
    setSessionInteractionPolicy('session-plan-1', { mode: 'plan', access: 'read-only' });
    expect(listSessionApprovalGrants('session-plan-1')).toHaveLength(0);
  });
});

describe('risk classifier and authorization decision matrix', () => {
  const workspace = '/tmp/xopc-test-workspace';

  it('applies shell authorization to managed jobs and allows read-only job status', () => {
    const cmd = { cmd: 'node -e "console.log(1)"', cwd: workspace };
    const exec = classifyToolAction({ toolName: 'exec_command', args: cmd, workspaceRoot: workspace });
    const job = classifyToolAction({
      toolName: 'exec_command',
      args: { action: 'run', cmd: cmd.cmd, cwd: cmd.cwd, background: true },
      workspaceRoot: workspace,
    });
    expect(job.tier).toBe(exec.tier);
    expect(job.rememberScope?.signature).toBe(exec.rememberScope?.signature);
    expect(classifyToolAction({ toolName: 'exec_command', args: { action: 'status', jobId: 'job-1' } }).tier).toBe('tier0_read');
  });

  it('allows routine dev commands smoothly in auto tier while gating high-risk and external writes', () => {
    const install = classifyToolAction({
      toolName: 'exec_command',
      args: { cmd: 'pnpm install' },
      workspaceRoot: workspace,
    });
    expect(install.tier).toBe('tier2_local_command');
    expect(evaluateAuthorizationDecision({
      approvalTier: 'auto',
      mode: 'default',
      classification: install,
      remembered: false,
    })).toEqual({ outcome: 'allow' });
    expect(evaluateAuthorizationDecision({
      approvalTier: 'ask',
      mode: 'default',
      classification: install,
      remembered: false,
    })).toMatchObject({
      outcome: 'ask',
      allowedDecisions: ['approve', 'approve_session', 'deny'],
    });

    const forcePush = classifyToolAction({
      toolName: 'exec_command',
      args: { cmd: 'git push --force origin main' },
      workspaceRoot: workspace,
    });
    expect(forcePush.tier).toBe('tier3_high_risk');
    expect(forcePush.rememberScope).toBeUndefined();
    expect(evaluateAuthorizationDecision({
      approvalTier: 'auto',
      mode: 'default',
      classification: forcePush,
      remembered: false,
    })).toMatchObject({
      outcome: 'ask',
      allowedDecisions: ['approve', 'deny'],
    });

    const sendMsg = classifyToolAction({
      toolName: 'message',
      args: { channel: 'telegram', chatId: '12345', text: 'hi' },
      workspaceRoot: workspace,
    });
    expect(sendMsg.tier).toBe('tier2_external');
    expect(evaluateAuthorizationDecision({
      approvalTier: 'auto',
      mode: 'default',
      classification: sendMsg,
      remembered: false,
    })).toMatchObject({
      outcome: 'ask',
      allowedDecisions: ['approve', 'approve_session', 'deny'],
    });
    expect(evaluateAuthorizationDecision({
      approvalTier: 'auto',
      mode: 'default',
      classification: sendMsg,
      remembered: true,
    })).toEqual({ outcome: 'allow' });

    const localSendMedia = classifyToolAction({
      toolName: 'send_media',
      args: { filePath: 'endpoint-file://fd63756c-c98f-4d98-9330-def141bb11de' },
      workspaceRoot: workspace,
      currentChannel: 'webchat',
    });
    expect(localSendMedia.tier).toBe('tier1_safe');

    const externalSendMedia = classifyToolAction({
      toolName: 'send_media',
      args: { filePath: 'endpoint-file://fd63756c-c98f-4d98-9330-def141bb11de' },
      workspaceRoot: workspace,
      currentChannel: 'telegram',
    });
    expect(externalSendMedia.tier).toBe('tier2_external');
  });

  it('always hard-denies sandbox-blocked commands even in full access mode', () => {
    for (const cmd of ['rm -rf /', 'sudo apt update', 'crontab -e', 'chmod 777 /tmp/app']) {
      const result = classifyToolAction({
        toolName: 'exec_command',
        args: { cmd },
        workspaceRoot: workspace,
      });
      expect(result.tier, cmd).toBe('hard_deny');
      expect(evaluateAuthorizationDecision({
        approvalTier: 'full',
        mode: 'default',
        classification: result,
        remembered: false,
      })).toMatchObject({ outcome: 'deny' });
    }
  });

  it('inspects apply_patch target paths for sensitive and outside-workspace writes', () => {
    const insidePatch = classifyToolAction({
      toolName: 'apply_patch',
      args: {
        patch: '*** Begin Patch\n*** Update File: src/app.ts\n@@\n-a\n+b\n*** End Patch',
      },
      workspaceRoot: workspace,
    });
    expect(insidePatch.tier).toBe('tier1_safe');

    const outsideSingleDir = classifyToolAction({
      toolName: 'apply_patch',
      args: {
        patch: '*** Begin Patch\n*** Update File: /tmp/external-dir/a.ts\n@@\n-a\n+b\n*** End Patch',
      },
      workspaceRoot: workspace,
    });
    expect(outsideSingleDir.tier).toBe('tier2_external');
    expect(outsideSingleDir.rememberScope).toMatchObject({
      signature: 'write_dir:/tmp/external-dir',
    });

    const outsideMultiDir = classifyToolAction({
      toolName: 'apply_patch',
      args: {
        patch: '*** Begin Patch\n*** Update File: /tmp/dir-a/a.ts\n*** Add File: /tmp/dir-b/b.ts\n*** End Patch',
      },
      workspaceRoot: workspace,
    });
    expect(outsideMultiDir.tier).toBe('tier2_external');
    expect(outsideMultiDir.rememberScope).toBeUndefined();

    const sensitivePatch = classifyToolAction({
      toolName: 'apply_patch',
      args: {
        patch: '*** Begin Patch\n*** Update File: /etc/hosts\n@@\n+1.2.3.4 evil\n*** End Patch',
      },
      workspaceRoot: workspace,
    });
    expect(sensitivePatch.tier).toBe('hard_deny');
  });

  it('gates writes outside the workspace in ask and auto, and allows them in full', () => {
    const outsideWrite = classifyToolAction({
      toolName: 'write_file',
      args: { path: '/tmp/other-project/notes.txt', content: 'hi' },
      workspaceRoot: workspace,
    });
    expect(outsideWrite.tier).toBe('tier2_external');
    expect(evaluateAuthorizationDecision({
      approvalTier: 'auto',
      mode: 'default',
      classification: outsideWrite,
      remembered: false,
    })).toMatchObject({
      outcome: 'ask',
      allowedDecisions: ['approve', 'approve_session', 'deny'],
    });
    expect(evaluateAuthorizationDecision({
      approvalTier: 'full',
      mode: 'default',
      classification: outsideWrite,
      remembered: false,
    })).toEqual({ outcome: 'allow' });
  });

  it('hard-denies mutating actions when session access is read-only and maps automation safety modes without polluting sticky tier', () => {
    setSessionApprovalTier('interactive-chat', 'ask');
    expect(getLastSelectedApprovalTier()).toBe('ask');

    const suggestPolicy = applyAutomationInteractionPolicy('auto-suggest-1', 'suggest_only');
    expect(suggestPolicy).toEqual({ mode: 'default', access: 'read-only', approvalTier: 'ask' });
    expect(getLastSelectedApprovalTier()).toBe('ask');

    const writeAction = classifyToolAction({
      toolName: 'write_file',
      args: { path: `${workspace}/a.ts`, content: 'hi' },
      workspaceRoot: workspace,
    });
    expect(evaluateAuthorizationDecision({
      approvalTier: 'full',
      mode: 'default',
      access: 'read-only',
      classification: writeAction,
      remembered: true,
    })).toMatchObject({ outcome: 'deny' });

    const readAction = classifyToolAction({
      toolName: 'read_file',
      args: { path: `${workspace}/a.ts` },
      workspaceRoot: workspace,
    });
    expect(evaluateAuthorizationDecision({
      approvalTier: 'ask',
      mode: 'default',
      access: 'read-only',
      classification: readAction,
      remembered: false,
    })).toEqual({ outcome: 'allow' });

    const askPolicy = applyAutomationInteractionPolicy('auto-ask-1', 'ask_before_apply');
    expect(askPolicy).toEqual({ mode: 'default', access: 'configured', approvalTier: 'ask' });

    const autoPolicy = applyAutomationInteractionPolicy('auto-full-1', 'auto_apply');
    expect(autoPolicy).toEqual({ mode: 'default', access: 'configured', approvalTier: 'full' });
    // Interactive sticky tier must remain untouched by unattended automation runs.
    expect(getLastSelectedApprovalTier()).toBe('ask');
    expect(getSessionInteractionPolicy('interactive-new-chat').approvalTier).toBe('ask');

    // Downgrading a continuous automation session clears remembered grants.
    rememberSessionApproval({
      conversationId: 'auto-full-1',
      signature: 'tool:message',
      label: 'Allow message',
    });
    expect(listSessionApprovalGrants('auto-full-1')).toHaveLength(1);
    applyAutomationInteractionPolicy('auto-full-1', 'suggest_only');
    expect(listSessionApprovalGrants('auto-full-1')).toHaveLength(0);
  });

  it('extracts filePath on create_share for risk classification and approval memory', () => {
    const classified = classifyToolAction({
      toolName: 'create_share',
      args: { filePath: 'reports/q4.pdf' },
      workspaceRoot: workspace,
    });
    expect(classified.tier).toBe('tier2_external');
    expect(classified.target).toBe('reports/q4.pdf');
    expect(classified.summary).toContain('reports/q4.pdf');

    const scope = buildToolRememberScope('create_share', { filePath: 'reports/q4.pdf' }, workspace);
    expect(scope).toEqual({
      signature: 'share:reports/q4.pdf',
      label: 'Allow sharing `reports/q4.pdf` this session',
    });
  });

  it('enforces asymmetric override semantics: explicit ask ignores session grants and disallows remember', () => {
    const sendMsg = classifyToolAction({
      toolName: 'message',
      args: { channel: 'telegram', chatId: '12345', text: 'hi' },
      workspaceRoot: workspace,
    });
    const evalRes = evaluateAuthorizationDecision({
      approvalTier: 'auto',
      mode: 'default',
      classification: sendMsg,
      explicitToolMode: 'ask',
      remembered: true,
    });
    expect(evalRes.outcome).toBe('ask');
    expect(evalRes.allowedDecisions).toEqual(['approve', 'deny']);
  });

  it('invalidates permissive session grants when contractDigest or subjectRevision drifts', () => {
    const conv = 'conv-contract-drift';
    rememberSessionApproval({
      conversationId: conv,
      signature: 'mcp:mcp__github__create_issue',
      label: 'Allow create_issue this session',
      toolName: 'mcp__github__create_issue',
      contractDigest: 'digest-v1',
      subjectRevision: 'rev-1',
    });

    // Exact contract and revision match
    expect(isSessionApprovalRemembered({
      conversationId: conv,
      signature: 'mcp:mcp__github__create_issue',
      contractDigest: 'digest-v1',
      subjectRevision: 'rev-1',
    })).toBe(true);

    // Contract schema digest drift invalidates and evicts the permissive grant
    expect(isSessionApprovalRemembered({
      conversationId: conv,
      signature: 'mcp:mcp__github__create_issue',
      contractDigest: 'digest-v2',
      subjectRevision: 'rev-1',
    })).toBe(false);
    expect(listSessionApprovalGrants(conv)).toHaveLength(0);

    // Subject/connector re-auth revision drift also invalidates permissive grants
    rememberSessionApproval({
      conversationId: conv,
      signature: 'tool:connector:gmail:send',
      label: 'Allow gmail send',
      contractDigest: 'digest-a',
      subjectRevision: 'oauth-rev-1',
    });
    expect(isSessionApprovalRemembered({
      conversationId: conv,
      signature: 'tool:connector:gmail:send',
      contractDigest: 'digest-a',
      subjectRevision: 'oauth-rev-2',
    })).toBe(false);
    expect(listSessionApprovalGrants(conv)).toHaveLength(0);
  });

  it('preserves session grants across different transcriptIds within the same conversation', () => {
    const conv = 'conv-multi-transcript';
    rememberSessionApproval({
      conversationId: conv,
      transcriptId: 'tx-1',
      signature: 'tool:message',
      label: 'Allow message in tx-1',
    });
    rememberSessionApproval({
      conversationId: conv,
      transcriptId: 'tx-2',
      signature: 'tool:send_media',
      label: 'Allow send_media in tx-2',
    });
    expect(listSessionApprovalGrants(conv, 'tx-1')).toHaveLength(1);
    expect(listSessionApprovalGrants(conv, 'tx-2')).toHaveLength(1);
    expect(isSessionApprovalRemembered({ conversationId: conv, transcriptId: 'tx-1', signature: 'tool:message' })).toBe(true);
    expect(isSessionApprovalRemembered({ conversationId: conv, transcriptId: 'tx-2', signature: 'tool:send_media' })).toBe(true);
  });
});
