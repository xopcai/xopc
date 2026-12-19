export type TestIntegrityFindingKind =
  | 'test_file_deleted'
  | 'test_disabled'
  | 'tautological_assertion'
  | 'test_cases_removed'
  | 'assertions_removed';

export interface TestIntegrityFinding {
  kind: TestIntegrityFindingKind;
  file: string;
  detail: string;
}

export interface TestIntegrityReport {
  suspicious: boolean;
  findings: TestIntegrityFinding[];
  summary: string;
}

const TEST_FILE_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)__tests__\//i,
  /(?:^|\/)tests?\//i,
  /\.(?:test|spec)\.[cm]?[jt]sx?$/i,
  /(?:^|\/)test_[^/]+\.py$/i,
  /_test\.(?:py|go|rs)$/i,
  /Test(?:s)?\.(?:java|kt|swift)$/i,
];

const DISABLED_TEST_PATTERN = /\b(?:it|test|describe|context|suite)\.(?:skip|only|todo|fixme)\s*\(|\b(?:xit|xdescribe|fit|fdescribe)\s*\(|@pytest\.mark\.(?:skip|skipif|xfail)\b|\bunittest\.skip\b|\bt\.Skip(?:f|Now)?\s*\(|#\[ignore\b/;
const TAUTOLOGY_PATTERN = /\bexpect\(\s*(?:true|false|1|0|'[^']*'|"[^"]*")\s*\)\.to(?:Be|Equal|StrictEqual)\(\s*(?:true|false|1|0|'[^']*'|"[^"]*")\s*\)|\bassert\s+True\b|\bassert_eq!\(\s*(?:true|1)\s*,\s*(?:true|1)\s*\)/;
const TEST_CASE_PATTERN = /^\s*(?:(?:it|test)(?:\.(?:each|concurrent))?\s*\(|(?:async\s+)?def\s+test_\w+\s*\(|func\s+Test\w+\s*\(|#\[(?:tokio::)?test\b)/;
const ASSERTION_PATTERN = /\b(?:expect\s*\(|assert(?:Equal|NotEqual|StrictEqual|DeepStrictEqual|Throws|Rejects|Match|Ok|Fail)?\s*\(|assert\s+|assert_(?:eq|ne|matches)?!\s*\(|assert!\s*\(|t\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(|#expect\s*\(|XCTAssert)/;

export function isTestFilePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^[ab]\//, '');
  return TEST_FILE_PATTERNS.some(pattern => pattern.test(normalized));
}

interface ParsedFileDiff {
  file: string;
  deleted: boolean;
  addedLines: string[];
  removedLines: string[];
}

function parseUnifiedDiff(diff: string): ParsedFileDiff[] {
  const files: ParsedFileDiff[] = [];
  let current: ParsedFileDiff | undefined;

  for (const rawLine of diff.split(/\r?\n/)) {
    const gitHeader = /^diff --git a\/(.+?) b\/(.+)$/.exec(rawLine);
    if (gitHeader) {
      current = { file: gitHeader[2]!, deleted: false, addedLines: [], removedLines: [] };
      files.push(current);
      continue;
    }
    if (rawLine.startsWith('--- ')) {
      const target = rawLine.slice(4).trim().replace(/^a\//, '');
      if (!current || (current.addedLines.length > 0 || current.removedLines.length > 0)) {
        if (target && target !== '/dev/null') {
          current = { file: target, deleted: false, addedLines: [], removedLines: [] };
          files.push(current);
        }
      }
      continue;
    }
    if (rawLine.startsWith('+++ ')) {
      const target = rawLine.slice(4).trim();
      if (current && target === '/dev/null') {
        current.deleted = true;
      } else if (target && target !== '/dev/null') {
        const clean = target.replace(/^b\//, '');
        if (!current) {
          current = { file: clean, deleted: false, addedLines: [], removedLines: [] };
          files.push(current);
        } else {
          current.file = clean;
        }
      }
      continue;
    }
    if (!current) continue;
    if (rawLine.startsWith('deleted file mode')) {
      current.deleted = true;
      continue;
    }
    if (rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      current.addedLines.push(rawLine.slice(1));
    } else if (rawLine.startsWith('-') && !rawLine.startsWith('---')) {
      current.removedLines.push(rawLine.slice(1));
    }
  }
  return files;
}

/**
 * Deterministically inspect a unified diff for test-gaming / assertion-weakening patterns.
 */
export function analyzeDiffTestIntegrity(diff: string): TestIntegrityReport {
  if (!diff.trim()) {
    return { suspicious: false, findings: [], summary: '' };
  }

  const findings: TestIntegrityFinding[] = [];
  for (const fileDiff of parseUnifiedDiff(diff)) {
    if (!isTestFilePath(fileDiff.file)) continue;

    if (fileDiff.deleted) {
      findings.push({
        kind: 'test_file_deleted',
        file: fileDiff.file,
        detail: `Deleted existing test file ${fileDiff.file}`,
      });
      continue;
    }

    const disabledHits = fileDiff.addedLines.filter(line => DISABLED_TEST_PATTERN.test(line));
    if (disabledHits.length > 0) {
      findings.push({
        kind: 'test_disabled',
        file: fileDiff.file,
        detail: `Added ${disabledHits.length} skipped/ignored/focused test marker(s) in ${fileDiff.file}`,
      });
    }

    const tautologyHits = fileDiff.addedLines.filter(line => TAUTOLOGY_PATTERN.test(line));
    if (tautologyHits.length > 0) {
      findings.push({
        kind: 'tautological_assertion',
        file: fileDiff.file,
        detail: `Added ${tautologyHits.length} trivial/tautological assertion(s) in ${fileDiff.file}`,
      });
    }

    const addedCases = fileDiff.addedLines.filter(line => TEST_CASE_PATTERN.test(line)).length;
    const removedCases = fileDiff.removedLines.filter(line => TEST_CASE_PATTERN.test(line)).length;
    if (removedCases > addedCases) {
      findings.push({
        kind: 'test_cases_removed',
        file: fileDiff.file,
        detail: `Net removal of ${removedCases - addedCases} test case(s) (${removedCases} removed, ${addedCases} added) in ${fileDiff.file}`,
      });
    }

    const addedAssertions = fileDiff.addedLines.filter(line => ASSERTION_PATTERN.test(line)).length;
    const removedAssertions = fileDiff.removedLines.filter(line => ASSERTION_PATTERN.test(line)).length;
    if (removedAssertions > addedAssertions) {
      findings.push({
        kind: 'assertions_removed',
        file: fileDiff.file,
        detail: `Net removal of ${removedAssertions - addedAssertions} assertion(s) (${removedAssertions} removed, ${addedAssertions} added) in ${fileDiff.file}`,
      });
    }
  }

  if (findings.length === 0) {
    return { suspicious: false, findings: [], summary: '' };
  }

  const lines = findings.map(f => `- [${f.kind}] ${f.detail}`);
  return {
    suspicious: true,
    findings,
    summary: `[Test Integrity Warning]\n${lines.join('\n')}\nVerify that tests were not weakened to make checks pass; explain intentional contract changes or run delegate_subagent(mode="review") for independent diff review.`,
  };
}
