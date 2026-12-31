import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createLogger, withLogLevel } from '../index.js';
import { subscribeToLogs, type LogEntry } from '../log-stream.js';
import {
  clearRuntimeSecretsForTests,
  isLogRedactionEnabled,
  redactLogRecord,
  redactObject,
  redactPemBlock,
  redactSecret,
  redactSensitiveInfo,
  redactSensitiveOutput,
  registerRuntimeSecret,
  unregisterRuntimeSecret,
} from '../redact.js';

describe('redact', () => {
  beforeEach(() => {
    delete process.env.XOPC_LOG_REDACTION;
  });
  afterEach(() => {
    delete process.env.XOPC_LOG_REDACTION;
    clearRuntimeSecretsForTests();
  });

  it('redacts long secrets', () => {
    const s = 'sk-' + 'a'.repeat(40);
    expect(redactSecret(s)).toContain('…');
    expect(redactSecret('short')).toBe('***');
  });

  it('redacts OpenAI-style keys in text', () => {
    const text = 'key sk-12345678901234567890123456789012 here';
    const out = redactSensitiveInfo(text);
    expect(out).toContain('…');
    expect(out).not.toContain('12345678901234567890123456789012');
  });

  it('redacts Telegram bot tokens including /file/bot<token>/ URLs', () => {
    const token = '123456789:AAH1234567890abcdefghijklmnopqrstuvwxyz';
    const url = `https://api.telegram.org/file/bot${token}/photos/file_1.jpg`;
    const out = redactSensitiveInfo(url);
    expect(out).not.toContain(token);
    expect(out).toContain('…');
    expect(redactSensitiveOutput(url)).toBe('https://api.telegram.org/file/bot[REDACTED]/photos/file_1.jpg');
  });

  it('redacts request proofs in header text and structured logs', () => {
    const proof = '1700000000000.' + 'a'.repeat(32) + '.' + 'b'.repeat(64) + '.' + 'c'.repeat(86);
    expect(redactSensitiveInfo('X-Xopc-Proof: ' + proof)).not.toContain(proof);
    expect(redactSensitiveOutput(JSON.stringify({ signature: proof }))).not.toContain(proof);
    expect(JSON.stringify(redactObject({ 'X-Xopc-Proof': proof }))).not.toContain(proof);
  });

  it('redacts PEM blocks', () => {
    const pem = `-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----`;
    expect(redactPemBlock(pem)).toContain('[REDACTED]');
  });

  it('redacts sensitive object keys', () => {
    const o = redactObject({ apiKey: 'x'.repeat(30), host: 'localhost' }) as Record<string, unknown>;
    expect(o.host).toBe('localhost');
    expect(String(o.apiKey)).toContain('…');
  });

  it('fully redacts sensitive tool output even when log redaction is disabled', () => {
    process.env.XOPC_LOG_REDACTION = 'false';
    const secret = 'gateway-token-12345678901234567890';
    const output = redactSensitiveOutput(`{"token":"${secret}"}`);
    expect(output).toBe('{"token":"[REDACTED]"}');
    expect(output).not.toContain(secret);
  });

  it('respects XOPC_LOG_REDACTION=false', () => {
    process.env.XOPC_LOG_REDACTION = 'false';
    expect(isLogRedactionEnabled()).toBe(false);
    const raw = 'sk-12345678901234567890123456789012';
    expect(redactSensitiveInfo(raw)).toBe(raw);
  });

  it('scrubs registered runtime secrets completely to [REDACTED] across logs and outputs', () => {
    const customSecret = 'arbitrary-passphrase-without-prefix-!@#987';
    registerRuntimeSecret(customSecret);

    const logRecord = redactLogRecord({
      msg: `Failed using ${customSecret}`,
      nested: { value: customSecret, password: customSecret },
    });
    expect(JSON.stringify(logRecord)).not.toContain(customSecret);
    expect(JSON.stringify(logRecord)).not.toContain(customSecret.slice(0, 6));
    expect(logRecord.msg).toBe('Failed using [REDACTED]');
    expect((logRecord.nested as Record<string, unknown>).value).toBe('[REDACTED]');
    expect((logRecord.nested as Record<string, unknown>).password).toBe('[REDACTED]');

    expect(redactSensitiveOutput(`echo ${customSecret}`)).toBe('echo [REDACTED]');

    unregisterRuntimeSecret(customSecret);
    expect(redactSensitiveOutput(`echo ${customSecret}`)).toBe(`echo ${customSecret}`);
  });

  it('redacts Pino msg arguments, printf args, Error messages, and child/withContext bindings via createLogger + subscribeToLogs', () => {
    const customSecret = 'my-arbitrary-!@#$-secret-xyz-123';
    const shortSecret = 'x9!K';
    const opUri = 'op://Engineering/ProdDeploy/api_token';
    registerRuntimeSecret(customSecret);
    registerRuntimeSecret(shortSecret);

    const entries: LogEntry[] = [];
    const unsubscribe = subscribeToLogs((entry) => entries.push(entry));
    try {
      const log = createLogger('RedactIntegrationTest');
      withLogLevel('error', () => {
        log.error({ requestId: 'req-1', tokenVal: shortSecret }, `Msg leak ${customSecret} and ${opUri} and ${shortSecret}`);
        log.error(`Single string arg ${customSecret} and ${opUri}`);
        log.error('Printf %s and %s', customSecret, opUri);
        log.error(new Error(`Boom with ${customSecret} and ${opUri}`));
        log.withContext({ leakedBinding: customSecret }).error('WithContext log');
        log.child({ childBinding: customSecret }).error('Child log');
      });
    } finally {
      unsubscribe();
    }

    expect(entries).toHaveLength(6);
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain(customSecret);
    expect(serialized).not.toContain(shortSecret);
    expect(serialized).not.toContain('op://');
    expect(entries[0]!.message).toContain('[REDACTED]');
    expect(entries[1]!.message).toContain('[REDACTED]');
    expect(entries[2]!.message).toBe('Printf [REDACTED] and [REDACTED]');
    expect(entries[3]!.message).toBe('Boom with [REDACTED] and [REDACTED]');
    expect((entries[4]!.meta as Record<string, unknown>).leakedBinding).toBe('[REDACTED]');
    expect((entries[5]!.meta as Record<string, unknown>).childBinding).toBe('[REDACTED]');
  });

  it('reference-counts duplicate runtime secrets so one unregister does not strip active protection', () => {
    const shared = 'SHARED-REFCOUNT-CANARY-4455';
    registerRuntimeSecret(shared);
    registerRuntimeSecret(shared);

    expect(redactSensitiveOutput(`val=${shared}`)).toBe('val=[REDACTED]');

    // First unregister decrements count from 2 -> 1; secret MUST remain redacted.
    unregisterRuntimeSecret(shared);
    expect(redactSensitiveOutput(`val=${shared}`)).toBe('val=[REDACTED]');

    // Second unregister decrements count from 1 -> 0; secret is removed.
    unregisterRuntimeSecret(shared);
    expect(redactSensitiveOutput(`val=${shared}`)).toBe(`val=${shared}`);

    // Extra unregister is a safe no-op.
    unregisterRuntimeSecret(shared);
    expect(redactSensitiveOutput(`val=${shared}`)).toBe(`val=${shared}`);
  });
});
