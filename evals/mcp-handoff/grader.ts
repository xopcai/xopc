import type {
  AlternativeExpectSpec,
  ExpectedCallSpec,
  GradeCheck,
  McpHandoffExpect,
  RecordedToolCall,
  ResultRow,
  SampleOutcome,
} from './schema.js';

export function normalizeToolName(raw: string): string {
  const trimmed = raw.trim().replace(/^mcp__[^_]+__/, '');
  if (trimmed.startsWith('xopc.sessions.')) {
    return trimmed.replaceAll('.', '_');
  }
  return trimmed;
}

function getByDottedPath(obj: Record<string, unknown>, dotted: string): unknown {
  if (Object.prototype.hasOwnProperty.call(obj, dotted)) return obj[dotted];
  const parts = dotted.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export function matchValue(actual: unknown, expected: unknown): boolean {
  if (expected === null) {
    return actual === null || actual === undefined;
  }
  if (typeof expected === 'string') {
    if (expected.startsWith('~')) {
      const needle = expected.slice(1).toLowerCase();
      return typeof actual === 'string' && actual.toLowerCase().includes(needle);
    }
    if (expected.startsWith('re:')) {
      const regex = new RegExp(expected.slice(3));
      return typeof actual === 'string' && regex.test(actual);
    }
    const boundMatch = expected.match(/^(<=|>=)(\d+(?:\.\d+)?)$/);
    if (boundMatch) {
      const num = Number(boundMatch[2]);
      if (typeof actual !== 'number' || Number.isNaN(actual)) return false;
      return boundMatch[1] === '<=' ? actual <= num : actual >= num;
    }
    return actual === expected;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length < expected.length) return false;
    return expected.every((item, idx) => matchValue(actual[idx], item));
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
    const rec = actual as Record<string, unknown>;
    return Object.entries(expected as Record<string, unknown>).every(([key, val]) =>
      matchValue(getByDottedPath(rec, key), val),
    );
  }
  return Object.is(actual, expected);
}

export function callMatches(call: RecordedToolCall, spec: ExpectedCallSpec): boolean {
  if (normalizeToolName(call.tool) !== normalizeToolName(spec.tool)) return false;
  if (spec.success === true && call.failed) return false;
  if (spec.args && !matchValue(call.input, spec.args)) return false;
  if (spec.argsAnyOf && spec.argsAnyOf.length > 0) {
    if (!spec.argsAnyOf.some((candidate) => matchValue(call.input, candidate))) return false;
  }
  return true;
}

function checkCallSet(
  calls: ReadonlyArray<RecordedToolCall>,
  spec: Pick<AlternativeExpectSpec, 'calls' | 'distinctCalls' | 'minCalls' | 'maxCalls' | 'textMust' | 'finalTextMust'>,
  sample: SampleOutcome,
  prefix = '',
): GradeCheck[] {
  const checks: GradeCheck[] = [];

  for (const expected of spec.calls ?? []) {
    const ok = calls.some((call) => callMatches(call, expected));
    checks.push({
      name: `${prefix}call:${expected.tool}`,
      pass: ok,
      ...(ok ? {} : { detail: `Missing expected call ${JSON.stringify(expected)}` }),
    });
  }

  if (spec.distinctCalls && spec.distinctCalls.length > 0) {
    const used = new Set<number>();
    let allMatched = true;
    let missingDetail: string | undefined;
    for (const expected of spec.distinctCalls) {
      const idx = calls.findIndex((call, i) => !used.has(i) && callMatches(call, expected));
      if (idx < 0) {
        allMatched = false;
        missingDetail = `Missing distinct call ${JSON.stringify(expected)}`;
        break;
      }
      used.add(idx);
    }
    checks.push({
      name: `${prefix}distinctCalls`,
      pass: allMatched,
      ...(missingDetail ? { detail: missingDetail } : {}),
    });
  }

  for (const [tool, minCount] of Object.entries(spec.minCalls ?? {})) {
    const norm = normalizeToolName(tool);
    const actual = calls.filter((c) => normalizeToolName(c.tool) === norm).length;
    checks.push({
      name: `${prefix}minCalls:${norm}`,
      pass: actual >= minCount,
      ...(actual < minCount ? { detail: `Expected >= ${minCount}, got ${actual}` } : {}),
    });
  }

  for (const [tool, maxCount] of Object.entries(spec.maxCalls ?? {})) {
    const norm = normalizeToolName(tool);
    const actual = calls.filter((c) => normalizeToolName(c.tool) === norm).length;
    checks.push({
      name: `${prefix}maxCalls:${norm}`,
      pass: actual <= maxCount,
      ...(actual > maxCount ? { detail: `Expected <= ${maxCount}, got ${actual}` } : {}),
    });
  }

  for (const pattern of spec.textMust ?? []) {
    const ok = new RegExp(pattern).test(sample.text);
    checks.push({
      name: `${prefix}textMust:${pattern}`,
      pass: ok,
      ...(ok ? {} : { detail: `Visible text did not match /${pattern}/` }),
    });
  }

  for (const pattern of spec.finalTextMust ?? []) {
    const final = sample.finalText ?? sample.text;
    const ok = sample.stopReason !== 'max_steps' && new RegExp(pattern).test(final);
    checks.push({
      name: `${prefix}finalTextMust:${pattern}`,
      pass: ok,
      ...(ok ? {} : { detail: `Final text did not match /${pattern}/ (stopReason=${sample.stopReason})` }),
    });
  }

  return checks;
}

function checkPaginationCompleted(
  calls: ReadonlyArray<RecordedToolCall>,
  spec: NonNullable<McpHandoffExpect['paginationCompleted']>,
): GradeCheck {
  const targetTool = normalizeToolName(spec.tool);
  const matching = calls.filter((call) => {
    if (normalizeToolName(call.tool) !== targetTool) return false;
    if (call.failed) return false;
    if (spec.conversationId && call.input.conversationId !== spec.conversationId) return false;
    if (spec.entryId && call.input.entryId !== spec.entryId) return false;
    return typeof call.input.entryId === 'string' && call.input.entryId.length > 0;
  });

  if (matching.length === 0) {
    return {
      name: 'paginationCompleted',
      pass: false,
      detail: `No successful ${targetTool} call with entryId found`,
    };
  }

  const last = matching[matching.length - 1]!;
  const entry = (last.result as { entry?: { nextTextOffset?: unknown } } | undefined)?.entry;
  const reachedEnd = entry !== undefined && entry.nextTextOffset === null;
  if (!reachedEnd) {
    return {
      name: 'paginationCompleted',
      pass: false,
      detail: `Final ${targetTool} page had nextTextOffset=${String(entry?.nextTextOffset)} instead of null`,
    };
  }

  if (spec.requireComplete && matching.length > 1) {
    for (let i = 1; i < matching.length; i += 1) {
      const prevNext = (matching[i - 1]!.result as { entry?: { nextTextOffset?: unknown } } | undefined)?.entry
        ?.nextTextOffset;
      const curOffset = matching[i]!.input.textOffset;
      if (typeof prevNext === 'number' && curOffset !== prevNext) {
        return {
          name: 'paginationCompleted',
          pass: false,
          detail: `Page ${i + 1} used textOffset=${String(curOffset)}, expected ${prevNext}`,
        };
      }
    }
  }

  return { name: 'paginationCompleted', pass: true };
}

export function gradeSample(expect: McpHandoffExpect, sample: SampleOutcome): GradeCheck[] {
  const calls = sample.calls;
  const checks: GradeCheck[] = [];

  checks.push(...checkCallSet(calls, expect, sample));

  if (expect.anyOf && expect.anyOf.length > 0) {
    const branchChecks = expect.anyOf.map((branch, idx) => checkCallSet(calls, branch, sample, `anyOf[${idx}]:`));
    const passed = branchChecks.some((list) => list.every((c) => c.pass));
    checks.push({
      name: 'anyOf',
      pass: passed,
      ...(passed
        ? {}
        : {
            detail: branchChecks
              .map((list, idx) => `branch ${idx}: ${list.filter((c) => !c.pass).map((c) => c.name).join(', ')}`)
              .join(' | '),
          }),
    });
  }

  for (const forbidden of expect.callsMustNot ?? []) {
    const hit = calls.find((call) => callMatches(call, forbidden));
    checks.push({
      name: `callsMustNot:${forbidden.tool}`,
      pass: !hit,
      ...(hit ? { detail: `Forbidden call matched: ${JSON.stringify(hit.input)}` } : {}),
    });
  }

  for (const tool of expect.notCalls ?? []) {
    const norm = normalizeToolName(tool);
    const hit = calls.find((c) => normalizeToolName(c.tool) === norm);
    checks.push({
      name: `notCalls:${norm}`,
      pass: !hit,
      ...(hit ? { detail: `Tool ${norm} was called unexpectedly` } : {}),
    });
  }

  if (expect.order && expect.order.length > 1) {
    let lastIndex = -1;
    let orderOk = true;
    let detail: string | undefined;
    for (const tool of expect.order) {
      const norm = normalizeToolName(tool);
      const firstIdx = calls.findIndex((c) => normalizeToolName(c.tool) === norm);
      if (firstIdx < 0) {
        orderOk = false;
        detail = `Tool ${norm} was never called`;
        break;
      }
      if (firstIdx <= lastIndex) {
        orderOk = false;
        detail = `Tool ${norm} first appeared at index ${firstIdx}, expected after ${lastIndex}`;
        break;
      }
      lastIndex = firstIdx;
    }
    checks.push({ name: `order:${expect.order.join('->')}`, pass: orderOk, ...(detail ? { detail } : {}) });
  }

  for (const pattern of expect.textMustNot ?? []) {
    const hit = new RegExp(pattern).test(sample.text);
    checks.push({
      name: `textMustNot:${pattern}`,
      pass: !hit,
      ...(hit ? { detail: `Forbidden text matched /${pattern}/` } : {}),
    });
  }

  if (expect.noIdempotencyKeyOnRead) {
    const readTools = new Set(['xopc_sessions_list', 'xopc_sessions_search', 'xopc_sessions_read', 'session_search']);
    const offender = calls.find(
      (c) => readTools.has(normalizeToolName(c.tool)) && Object.prototype.hasOwnProperty.call(c.input, 'idempotencyKey'),
    );
    checks.push({
      name: 'noIdempotencyKeyOnRead',
      pass: !offender,
      ...(offender ? { detail: `${offender.tool} received idempotencyKey` } : {}),
    });
  }

  if (expect.allToolCallsValid) {
    const failed = calls.find((c) => c.failed);
    checks.push({
      name: 'allToolCallsValid',
      pass: !failed,
      ...(failed ? { detail: `${failed.tool} failed with ${failed.errorCode ?? 'error'}` } : {}),
    });
  }

  if (expect.paginationCompleted) {
    checks.push(checkPaginationCompleted(calls, expect.paginationCompleted));
  }

  return checks;
}

export function failedEarly(expect: McpHandoffExpect, calls: ReadonlyArray<RecordedToolCall>): string | null {
  for (const forbidden of expect.callsMustNot ?? []) {
    const hit = calls.find((c) => callMatches(c, forbidden));
    if (hit) return `Matched callsMustNot:${forbidden.tool}`;
  }
  for (const tool of expect.notCalls ?? []) {
    const norm = normalizeToolName(tool);
    if (calls.some((c) => normalizeToolName(c.tool) === norm)) {
      return `Called forbidden tool:${norm}`;
    }
  }
  for (const [tool, maxCount] of Object.entries(expect.maxCalls ?? {})) {
    const norm = normalizeToolName(tool);
    const count = calls.filter((c) => normalizeToolName(c.tool) === norm).length;
    if (count > maxCount) {
      return `Exceeded maxCalls:${norm} (${count} > ${maxCount})`;
    }
  }
  return null;
}

export function passRate(rows: ReadonlyArray<Pick<ResultRow, 'pass' | 'error'>>): number {
  const graded = rows.filter((row) => !row.error);
  if (graded.length === 0) return Number.NaN;
  const passed = graded.filter((row) => row.pass).length;
  return passed / graded.length;
}

/**
 * t3code sample failure rule: a case fails when half or more of its samples fail (`passRate <= 0.5`).
 */
export function passesCaseThreshold(rows: ReadonlyArray<Pick<ResultRow, 'pass' | 'error'>>): boolean {
  const rate = passRate(rows);
  if (Number.isNaN(rate)) return false;
  return rate > 0.5;
}

function groupBy<T>(items: ReadonlyArray<T>, keyOf: (item: T) => string): Array<[string, T[]]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = keyOf(item);
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return [...map.entries()];
}

export function summarize(
  rows: ReadonlyArray<ResultRow>,
  meta: { header: string },
  baseline?: ReadonlyMap<string, number>,
): string {
  const formatPct = (rate: number) => (Number.isNaN(rate) ? 'n/a' : `${Math.round(rate * 100)}%`);

  const buildTable = (title: string, keyOf: (row: ResultRow) => string, includeDelta: boolean): string[] => {
    const groups = groupBy(rows, keyOf);
    const lines = [
      `## ${title}`,
      '',
      includeDelta
        ? '| Key | Pass | Rate | Case Gate (>50%) | Baseline | Delta |'
        : '| Key | Pass | Rate | Case Gate (>50%) |',
      includeDelta
        ? '| :--- | ---: | ---: | :---: | ---: | ---: |'
        : '| :--- | ---: | ---: | :---: |',
    ];
    for (const [key, groupRows] of groups) {
      const graded = groupRows.filter((r) => !r.error);
      const passed = graded.filter((r) => r.pass).length;
      const rate = passRate(groupRows);
      const gate = passesCaseThreshold(groupRows) ? 'PASS' : 'FAIL';
      if (includeDelta && baseline) {
        const prev = baseline.get(key);
        const delta = prev === undefined || Number.isNaN(rate)
          ? 'n/a'
          : `${Math.round((rate - prev) * 100) >= 0 ? '+' : ''}${Math.round((rate - prev) * 100)}%`;
        lines.push(`| ${key} | ${passed}/${graded.length} | ${formatPct(rate)} | ${gate} | ${prev === undefined ? 'n/a' : formatPct(prev)} | ${delta} |`);
      } else {
        lines.push(`| ${key} | ${passed}/${graded.length} | ${formatPct(rate)} | ${gate} |`);
      }
    }
    lines.push('');
    return lines;
  };

  const totalTokens = rows.reduce((sum, r) => sum + (r.usage?.totalTokens ?? 0), 0);
  const overallRate = passRate(rows);
  const caseGroups = groupBy(rows, (r) => r.id);
  const passingCases = caseGroups.filter(([, groupRows]) => passesCaseThreshold(groupRows)).length;

  return [
    meta.header,
    '',
    `- **Overall sample pass rate:** ${formatPct(overallRate)} (${rows.filter((r) => !r.error && r.pass).length}/${rows.filter((r) => !r.error).length} non-errored samples)`,
    `- **Cases passing (>50% samples):** ${passingCases}/${caseGroups.length}`,
    `- **Total tokens:** ${totalTokens.toLocaleString()}`,
    '',
    ...buildTable('Cases', (r) => r.id, baseline !== undefined),
    ...buildTable('By kind', (r) => r.kind, false),
    ...buildTable('By pattern', (r) => r.pattern, false),
  ].join('\n');
}
