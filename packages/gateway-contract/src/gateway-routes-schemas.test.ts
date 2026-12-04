import { describe, expect, it } from 'vitest';

import {
  autoShareCreateBodySchema,
  channelPairingApproveBodySchema,
  externalRuntimesListQuerySchema,
  fileShareCreateBodySchema,
  installHubSkillBodySchema,
  installMarketplaceSkillBodySchema,
  noteCatalysisFeedbackBodySchema,
  noteQuickCaptureBodySchema,
  noteSyncBodySchema,
  patchSkillEnabledBodySchema,
  patchWorkspaceTrustBodySchema,
  sessionShareCreateBodySchema,
  shareBulkRevokeBodySchema,
  sideChatConfigPatchBodySchema,
  sideChatCreateBodySchema,
  siteShareCreateBodySchema,
} from './gateway-routes-schemas.js';

function firstIssueMessage(result: { success: boolean; error?: { issues: Array<{ message: string }> } }): string | undefined {
  return result.success ? undefined : result.error?.issues[0]?.message;
}

describe('gateway-routes-schemas', () => {
  it('validates note quick-capture, sync, and catalysis feedback payloads with exact legacy messages', () => {
    expect(firstIssueMessage(noteQuickCaptureBodySchema.safeParse({}))).toBe(
      'Missing required field: text',
    );
    expect(
      noteQuickCaptureBodySchema.parse({ text: '  hello  ', channel: 'unknown-channel', platform: 'ios' }),
    ).toEqual({
      text: 'hello',
      channel: 'web',
      platform: 'ios',
    });

    expect(firstIssueMessage(noteSyncBodySchema.safeParse({ title: 'No ID' }))).toBe(
      'Missing required field: noteId',
    );
    expect(
      noteSyncBodySchema.parse({
        noteId: 'n1',
        tags: ['a', 123, 'b'],
        kind: 'thought',
        baseRemoteVersion: 4,
      }),
    ).toMatchObject({
      noteId: 'n1',
      tags: ['a', 'b'],
      kind: 'thought',
      baseRemoteVersion: 4,
    });

    expect(firstIssueMessage(noteCatalysisFeedbackBodySchema.safeParse({ feedback: 'bad' }))).toBe(
      'Invalid feedback',
    );
  });

  it('validates skills and workspace trust contracts', () => {
    expect(firstIssueMessage(patchWorkspaceTrustBodySchema.safeParse({ trusted: true }))).toBe(
      'Expected { conversationId: string, trusted: boolean }',
    );
    expect(firstIssueMessage(patchSkillEnabledBodySchema.safeParse({ skillName: '' }))).toBe(
      'Expected { skillName: string, enabled: boolean }',
    );
    expect(
      installMarketplaceSkillBodySchema.parse({
        name: ' my-skill ',
        overwrite: '1',
        target: 'workspace',
      }),
    ).toEqual({
      name: 'my-skill',
      version: undefined,
      overwrite: true,
      provider: undefined,
      target: 'workspace',
    });
    expect(
      firstIssueMessage(installMarketplaceSkillBodySchema.safeParse({ name: 'x', target: 'invalid' })),
    ).toBe('Expected target to be "workspace" or "global"');
    expect(installHubSkillBodySchema.parse({ source: 'github:org/repo', force: 'true' })).toMatchObject({
      source: 'github:org/repo',
      force: true,
      strictScan: false,
    });
  });

  it('validates share, site-share, channel pairing, agent query, and side-chat schemas', () => {
    expect(firstIssueMessage(siteShareCreateBodySchema.safeParse({ kind: 'invalid' }))).toBe(
      "kind must be 'static' or 'proxy'",
    );
    expect(firstIssueMessage(shareBulkRevokeBodySchema.safeParse({}))).toBe(
      'Provide ids array or expired: true',
    );
    expect(shareBulkRevokeBodySchema.parse({ expired: true })).toMatchObject({ expired: true });

    expect(
      firstIssueMessage(fileShareCreateBodySchema.safeParse({ path: 'a.txt', fileId: 'f1' })),
    ).toBe('Provide exactly one of path, fileId, uri or spaceVersion');
    expect(firstIssueMessage(autoShareCreateBodySchema.safeParse({}))).toBe(
      'Provide a path, fileId or library version',
    );
    expect(
      firstIssueMessage(sessionShareCreateBodySchema.safeParse({ expectedTranscriptId: 't1' })),
    ).toBe('Share preview fingerprint is required');

    expect(channelPairingApproveBodySchema.parse({})).toEqual({ accountId: 'default', code: '' });
    expect(
      externalRuntimesListQuerySchema.parse({ mode: 'FAST', refresh: '1', timeoutMs: '5000' }),
    ).toEqual({ mode: 'fast', refresh: true, timeoutMs: 5000 });

    expect(firstIssueMessage(sideChatCreateBodySchema.safeParse({ modelRef: 123 }))).toBe(
      'modelRef must be a string',
    );
    expect(firstIssueMessage(sideChatCreateBodySchema.safeParse({ agentId: 123 }))).toBe(
      'agentId must be a string',
    );
    expect(sideChatConfigPatchBodySchema.parse({ agentId: 'coder', serviceTier: 'priority' })).toEqual({
      agentId: 'coder',
      serviceTier: 'priority',
    });
  });
});
