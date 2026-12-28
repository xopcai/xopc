import { describe, expect, it } from 'vitest';

import { sessionInputCommandSchema, sessionCommandIdentity, sessionInputControlCommandSchema } from './session-input-command.js';

const start = {
  kind: 'start' as const, clientMessageId: 'message-1',
  creation: { agentId: 'main', projectId: null, execution: null, temporary: false, model: 'test/model', thinkingLevel: 'off' },
  input: { content: 'hello' }, origin: { type: 'endpoint' as const, endpointId: 'tab-1', token: 'token' },
};

describe('session input commands', () => {
  it('allows conditional cleanup only for resume commands', () => {
    const command = { operationId: 'cleanup', expectedTranscriptId: 'transcript', expectedVersion: 1,
      action: 'resume', onlyIfEmpty: true };
    expect(sessionInputControlCommandSchema.parse(command)).toEqual(command);
    expect(sessionInputControlCommandSchema.safeParse({ ...command, action: 'stop' }).success).toBe(false);
  });
  it('rejects old flat input and ambiguous first-input identity', () => {
    expect(sessionInputCommandSchema.safeParse({ content: 'hello', delivery: 'next', clientMessageId: '1' }).success).toBe(false);
    expect(sessionInputCommandSchema.safeParse({ ...start, expectedTranscriptId: 'invented' }).success).toBe(false);
    expect(sessionInputCommandSchema.safeParse(start).success).toBe(true);
  });
  it('requires transcript and configuration for append', () => {
    expect(sessionInputCommandSchema.safeParse({ kind: 'append', clientMessageId: '1', input: start.input, origin: start.origin, delivery: 'next' }).success).toBe(false);
  });
  it('accepts explicit deferral and includes it in command identity', () => {
    const append = { kind: 'append' as const, clientMessageId: '1', expectedTranscriptId: 'transcript',
      configVersion: 0, delivery: 'next' as const, input: start.input, origin: start.origin };
    expect(sessionInputCommandSchema.safeParse({ ...append, interrupt: false }).success).toBe(true);
    expect(sessionInputCommandSchema.safeParse({ ...append, interrupt: 'false' }).success).toBe(false);
    expect(sessionCommandIdentity({ ...append, interrupt: false })).not.toBe(sessionCommandIdentity(append));
  });
  it('preserves identity across reconnect but detects content and selection changes', () => {
    expect(sessionCommandIdentity({ ...start, origin: { ...start.origin, token: 'new' } })).toBe(sessionCommandIdentity(start));
    expect(sessionCommandIdentity({ ...start, origin: { ...start.origin, endpointId: 'another' } })).not.toBe(sessionCommandIdentity(start));
    expect(sessionCommandIdentity({ ...start, input: { content: 'different' } })).not.toBe(sessionCommandIdentity(start));
    expect(sessionCommandIdentity({ ...start, creation: { ...start.creation, model: 'test/other' } })).not.toBe(sessionCommandIdentity(start));
  });
  it('rejects environment selection without a project', () => {
    expect(sessionInputCommandSchema.safeParse({ ...start, creation: { ...start.creation, execution: { mode: 'managed_worktree' } } }).success).toBe(false);
  });
  it('carries a projectless folder selection in the first-input identity', () => {
    const command = { ...start, creation: { ...start.creation, workingDirectory: '/tmp/chosen' } };
    expect(sessionInputCommandSchema.parse(command)).toMatchObject({ creation: { workingDirectory: '/tmp/chosen' } });
    expect(sessionCommandIdentity(command)).not.toBe(sessionCommandIdentity(start));
    expect(sessionInputCommandSchema.safeParse({ ...command, creation: { ...command.creation, projectId: 'project' } }).success).toBe(false);
    expect(sessionInputCommandSchema.safeParse({ ...command, creation: { ...command.creation, workingDirectory: ' ' } }).success).toBe(false);
  });
});

describe('session input command references', () => {
  const base = {
    kind: 'start',
    clientMessageId: 'message-1',
    creation: { agentId: 'main', projectId: null, execution: null, temporary: false,
      model: 'test/model', thinkingLevel: 'off' },
    origin: { type: 'endpoint', endpointId: 'android-test', token: 'claim' },
  };

  it('accepts a versioned context reference without display-only fields', () => {
    expect(sessionInputCommandSchema.safeParse({ ...base,
      input: { content: 'Update this note', contextRefs: [
        { kind: 'note', sourceId: 'note-1', expectedVersion: '123' },
      ] },
    }).success).toBe(true);
  });

  it('rejects display-only fields and retired context reference kinds', () => {
    expect(sessionInputCommandSchema.safeParse({ ...base,
      input: { content: 'Update this note', contextRefs: [
        { kind: 'note', sourceId: 'note-1', expectedVersion: '123', title: 'Private text' },
      ] },
    }).success).toBe(false);
    expect(sessionInputCommandSchema.safeParse({ ...base,
      input: { content: 'Retired ref', contextRefs: [
        { kind: 'user_assertion', sourceId: 'assertion-1', expectedVersion: '123' },
      ] },
    }).success).toBe(false);
  });
});
