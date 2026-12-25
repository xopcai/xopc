import { describe, expect, it } from 'vitest';

import {
  isAsyncHandleClientMessageId,
  normalizeAsyncHandleTrigger,
  parseAsyncHandleCompletionMessage,
} from './async-handle-trigger.js';

describe('async-handle-trigger', () => {
  it('parses a failed command completion envelope with duration and multiline output', () => {
    const raw = [
      '<async_handle_completed id="8f81e672-9058-4c42-b98b-63c050f82414" kind="command" status="failed" duration_s="576.1">',
      'Label: set "ACEMUSIC_UV=%CD%\\uv.exe" && acemusic.exe service start',
      'Command exited with code 1: failed',
      '- requests==2.34.2',
      '</async_handle_completed>',
    ].join('\n');

    expect(parseAsyncHandleCompletionMessage(raw)).toEqual({
      handleId: '8f81e672-9058-4c42-b98b-63c050f82414',
      kind: 'command',
      status: 'failed',
      label: 'set "ACEMUSIC_UV=%CD%\\uv.exe" && acemusic.exe service start',
      durationSec: 576.1,
      output: 'Command exited with code 1: failed\n- requests==2.34.2',
    });
  });

  it('tolerates a leading envelope timestamp and CRLF line endings', () => {
    const raw = '[2026-12-13 00:20 GMT+8] <async_handle_completed id="h-1" kind="subagent" status="completed" duration_s="12.5">\r\nLabel: research: api\r\n</async_handle_completed>';
    expect(parseAsyncHandleCompletionMessage(raw)).toEqual({
      handleId: 'h-1',
      kind: 'subagent',
      status: 'completed',
      label: 'research: api',
      durationSec: 12.5,
    });
  });

  it('returns null for normal user text or malformed envelopes', () => {
    expect(parseAsyncHandleCompletionMessage('hello world')).toBeNull();
    expect(parseAsyncHandleCompletionMessage('<async_handle_completed id="h-1" kind="other" status="completed">\nLabel: x\n</async_handle_completed>')).toBeNull();
    expect(normalizeAsyncHandleTrigger({ handleId: '', kind: 'command', status: 'failed', label: 'x' })).toBeNull();
  });

  it('identifies async-handle clientMessageIds', () => {
    expect(isAsyncHandleClientMessageId('async-handle:8f81e672')).toBe(true);
    expect(isAsyncHandleClientMessageId('async-handle:')).toBe(false);
    expect(isAsyncHandleClientMessageId('client-1')).toBe(false);
    expect(isAsyncHandleClientMessageId(undefined)).toBe(false);
  });
});
