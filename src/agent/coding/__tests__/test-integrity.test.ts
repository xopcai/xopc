import { describe, expect, it } from 'vitest';

import { analyzeDiffTestIntegrity, isTestFilePath } from '../test-integrity.js';
import { classifyVerificationCommand } from '../verification-command.js';

describe('analyzeDiffTestIntegrity', () => {
  it('detects deleted test files, skipped tests, tautologies, and removed assertions', () => {
    const diff = [
      'diff --git a/src/foo.test.ts b/src/foo.test.ts',
      '--- a/src/foo.test.ts',
      '+++ b/src/foo.test.ts',
      '@@ -1,6 +1,5 @@',
      '-it("validates totals", () => {',
      '-  expect(sum(2, 3)).toBe(5);',
      '-  expect(sum(-1, 1)).toBe(0);',
      '+it.skip("validates totals", () => {',
      '+  expect(true).toBe(true);',
      ' });',
      'diff --git a/tests/test_billing.py b/tests/test_billing.py',
      'deleted file mode 100644',
      '--- a/tests/test_billing.py',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-def test_charge():',
      '-    assert charge(10) == 10',
    ].join('\n');

    const report = analyzeDiffTestIntegrity(diff);
    expect(report.suspicious).toBe(true);
    const kinds = report.findings.map(f => f.kind);
    expect(kinds).toContain('test_disabled');
    expect(kinds).toContain('tautological_assertion');
    expect(kinds).toContain('assertions_removed');
    expect(kinds).toContain('test_file_deleted');
    expect(report.summary).toContain('Test Integrity Warning');
  });

  it('does not flag healthy test additions or production code changes', () => {
    const diff = [
      'diff --git a/src/math.ts b/src/math.ts',
      '--- a/src/math.ts',
      '+++ b/src/math.ts',
      '@@ -1,2 +1,2 @@',
      '-export const sum = (a: number, b: number) => a - b;',
      '+export const sum = (a: number, b: number) => a + b;',
      'diff --git a/src/math.test.ts b/src/math.test.ts',
      '--- a/src/math.test.ts',
      '+++ b/src/math.test.ts',
      '@@ -1,2 +1,6 @@',
      ' it("adds numbers", () => {',
      '   expect(sum(1, 2)).toBe(3);',
      '+  expect(sum(10, 20)).toBe(30);',
      ' });',
      '+it("handles negatives", () => {',
      '+  expect(sum(-2, 5)).toBe(3);',
      '+});',
    ].join('\n');

    const report = analyzeDiffTestIntegrity(diff);
    expect(report.suspicious).toBe(false);
    expect(report.findings).toEqual([]);
  });

  it('recognizes multi-language test paths and verification commands', () => {
    expect(isTestFilePath('src/__tests__/foo.ts')).toBe(true);
    expect(isTestFilePath('pkg/service_test.go')).toBe(true);
    expect(isTestFilePath('tests/test_api.py')).toBe(true);
    expect(isTestFilePath('src/index.ts')).toBe(false);

    expect(classifyVerificationCommand('uv run pytest tests/')).toBe('check');
    expect(classifyVerificationCommand('ruff check src/')).toBe('check');
    expect(classifyVerificationCommand('mypy src/')).toBe('check');
    expect(classifyVerificationCommand('go vet ./...')).toBe('check');
    expect(classifyVerificationCommand('swift test')).toBe('check');
    expect(classifyVerificationCommand('biome check src')).toBe('check');
    expect(classifyVerificationCommand('make test')).toBe('check');
    expect(classifyVerificationCommand('pytest --collect-only')).toBeUndefined();
    expect(classifyVerificationCommand('pytest && rm -rf /')).toBeUndefined();
  });
});
