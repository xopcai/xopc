import { describe, expect, it } from 'vitest';
import {
  normalizeClarificationQuestion, normalizeClarificationSubmission, readApprovalRemovalTargets, readClarificationPresentation,
} from '../src/clarifications.js';

const question = normalizeClarificationQuestion({
  interactionMode: 'compose' as const,
  choiceDetails: [{ id: 'stage', label: 'Staging', description: 'For testing' }, { id: 'prod', label: 'Production' }],
  recommendedChoiceId: 'stage',
});
describe('clarification compatibility and normalization', () => {
  it('accepts only structured questions and answers', () => {
    expect(question.choiceDetails.map(choice => choice.id)).toEqual(['stage', 'prod']);
    expect(() => normalizeClarificationQuestion({ choices: ['A', 'B'] })).toThrow();
    expect(() => normalizeClarificationSubmission(question, { answer: 'Something else' })).toThrow();
  });
  it('preserves structured answers and line breaks, using host-owned labels', () => {
    expect(normalizeClarificationSubmission(question, { response: { choiceId: 'prod', text: ' After 22:00\nVerify first ' } })).toEqual({
      answer: 'Choice: Production\nAdditional information: After 22:00\nVerify first',
      response: { choiceId: 'prod', text: 'After 22:00\nVerify first' },
    });
    expect(normalizeClarificationSubmission(question, { response: { choiceId: 'prod' } }).answer).toBe('Production');
    expect(normalizeClarificationSubmission(question, { response: { text: 'Custom' } }).answer).toBe('Custom');
  });
  it.each([
    { response: { choiceId: 'missing' } }, { response: {} }, { response: { text: ' ' } },
    { response: { choiceId: 'prod', label: 'Injected' } }, { decision: 'approve' },
    { answer: 'Different', response: { choiceId: 'prod' } }, { answer: 'a'.repeat(8001) },
  ])('rejects malformed answers %j', input => {
    expect(() => normalizeClarificationSubmission(question, input)).toThrow();
  });
  it('rejects inconsistent request IDs, labels and recommendations', () => {
    expect(() => normalizeClarificationQuestion({ ...question, choices: ['Wrong', 'Labels'] })).toThrow();
    expect(() => normalizeClarificationQuestion({ ...question, recommendedChoiceId: 'missing' })).toThrow();
    expect(() => normalizeClarificationQuestion({ choiceDetails: [{ id: 'x', label: 'A' }, { id: 'x', label: 'B' }] })).toThrow();
  });
  it('presents literal removal targets without claiming what expansions will delete', () => {
    const text = 'rm -v "审批示例 2026.md" && ls -1';
    expect(readApprovalRemovalTargets(text)).toEqual(['审批示例 2026.md']);
    expect(readApprovalRemovalTargets("rm -- '-draft.md'")).toEqual(['-draft.md']);
    expect(readApprovalRemovalTargets('rm "$selected"')).toEqual([]);
    expect(readApprovalRemovalTargets('rm *.txt')).toEqual([]);
    expect(readApprovalRemovalTargets('rm draft.md\nls')).toEqual(['draft.md']);
    expect(readApprovalRemovalTargets('ls')).toBeUndefined();
    expect(readApprovalRemovalTargets(`powershell -NoProfile -Command "Remove-Item -LiteralPath 'C:\\Users\\Admin\\Downloads\\a.log','C:\\Users\\Admin\\Desktop\\tmp' -Recurse -Force"`))
      .toEqual(['C:\\Users\\Admin\\Downloads\\a.log', 'C:\\Users\\Admin\\Desktop\\tmp']);
    const approval = {
      operation: 'Run command',
      command: {
        text,
        workingDirectory: '/tmp/fixture',
        removalTargets: ['审批示例 2026.md'],
        actionKind: 'delete' as const,
        shell: 'Shell',
        summary: 'Delete draft file',
        accessedPaths: ['/tmp/fixture/审批示例 2026.md'],
      },
    };
    expect(readClarificationPresentation({ approval }).approval).toEqual(approval);
  });

  it('requires explicit approval decisions without text mappings', () => {
    const approval = { kind: 'approval' as const, approval: { operation: 'Run tool' } };
    expect(normalizeClarificationSubmission(approval, { decision: 'approve' })).toEqual({ answer: 'approve', decision: 'approve' });
    expect(normalizeClarificationSubmission(approval, { decision: 'deny' })).toEqual({ answer: 'deny', decision: 'deny' });
    expect(normalizeClarificationSubmission(approval, { decision: 'deny', response: { text: 'Use staging instead' } })).toEqual({
      answer: 'deny\nUser guidance: Use staging instead',
      decision: 'deny',
      response: { text: 'Use staging instead' },
    });
    for (const input of [
      { answer: 'Allow once' },
      { response: { text: 'approve' } },
      { decision: 'approve', response: { text: 'extra' } },
      { decision: 'approve_session' },
      {},
    ]) {
      expect(() => normalizeClarificationSubmission(approval, input)).toThrow();
    }
    const rememberable = {
      kind: 'approval' as const,
      approval: {
        operation: 'Run pnpm install',
        allowedDecisions: ['approve', 'approve_session', 'deny'] as ('approve' | 'approve_session' | 'deny')[],
        rememberScope: { signature: 'exec:pnpm:install', label: 'Allow pnpm install this session' },
      },
    };
    expect(normalizeClarificationSubmission(rememberable, { decision: 'approve_session' })).toEqual({
      answer: 'approve_session',
      decision: 'approve_session',
    });
  });
});
