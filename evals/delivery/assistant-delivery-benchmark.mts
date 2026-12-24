import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1] ?? fallback;
};
const root = resolve(option('--root', sourceRoot));
const suite = option('--suite', 'p0');
if (suite !== 'p0' && suite !== 'p1' && suite !== 'p2') throw new Error('Expected --suite p0, p1 or p2');
const version = 5;
const output = resolve(option('--output', join(sourceRoot, `.xopc-evals/personal/${suite}-current.json`)));
const label = option('--label', 'candidate');
const testFiles = [
  'src/tasks/__tests__/task-result-delivery.test.ts',
  'src/assistant/__tests__/reply-result.test.ts',
];
if (suite !== 'p0') testFiles.push(
  'src/tasks/__tests__/task-application-service.test.ts',
  'src/tasks/__tests__/task-run-dispatcher.test.ts',
  'src/tasks/result-reader/__tests__/result-reader.test.ts',
);
if (suite === 'p2') testFiles.push(
  'src/tasks/__tests__/assistant-follow-up-and-fast-track.test.ts',
  'src/tasks/__tests__/harness-budget-guardrails.test.ts',
  'src/tasks/__tests__/task-visibility-and-fast-routing.test.ts',
  'src/agent/tools/__tests__/delegate-task-delegation.test.ts',
);
const directory = mkdtempSync(join(tmpdir(), 'xopc-personal-benchmark-'));
const hash = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');
const git = (command: string[]) => spawnSync('git', command, { cwd: root, encoding: 'utf8' }).stdout?.trim();
const sources = [...testFiles, 'pnpm-lock.yaml', 'src/agent/tools/delegate-task-tool.ts',
  'src/tasks/task-result-delivery-repository.ts', 'src/tasks/task-result-delivery-service.ts',
  'src/assistant/reply-result.ts', 'src/tasks/result-reader/result-reader.ts',
  'src/tasks/task-application-service.ts', 'src/tasks/task-run-dispatcher.ts'];
const fingerprints = () => Object.fromEntries(sources.map(path => [path, hash(readFileSync(join(root, path)))]));
const initialHashes = fingerprints();
try {
  const rawPath = join(directory, 'vitest.json');
  const result = spawnSync(process.execPath, [join(sourceRoot, 'node_modules/vitest/vitest.mjs'), 'run', '--maxWorkers=3', ...testFiles,
    '--reporter=json', `--outputFile=${rawPath}`], { cwd: root, encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, XOPC_LOG_LEVEL: 'fatal' }, maxBuffer: 4 * 1024 * 1024 });
  if (result.error) throw result.error;
  const raw: { startTime: number; testResults: Array<{ name: string; assertionResults: Array<{
    fullName: string; status: string; duration?: number; failureMessages: string[];
  }> }> } = JSON.parse(readFileSync(rawPath, 'utf8'));
  const cases = testFiles.flatMap(path => {
    const file = raw.testResults.find(file => file.name === join(root, path));
    if (!file?.assertionResults.length) throw new Error(`Missing tests in ${path}`);
    return file.assertionResults.map(item => ({
      id: `${path}#${item.fullName}`, name: item.fullName, status: item.status, durationMs: item.duration ?? null,
      failures: item.failureMessages.map(message => message.replaceAll(root, '<source-root>')),
    }));
  });
  const report = { schemaVersion: 1, suite: `personal-delivery-${suite}`, suiteVersion: version,
    mode: 'deterministic', label, createdAt: new Date().toISOString(),
    manifest: { commit: git(['rev-parse', 'HEAD']), nodeVersion: process.version,
      workingTreeDirty: Boolean(git(['status', '--porcelain'])),
      hashes: initialHashes, sourceChangedDuringRun: JSON.stringify(initialHashes) !== JSON.stringify(fingerprints()),
      models: 'Local fixtures without model calls.' },
    total: cases.length, passed: cases.filter(item => item.status === 'passed').length,
    durationMs: Date.now() - raw.startTime, cases };
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ output, suite: report.suite, label, passed: report.passed, total: report.total }));
  process.exitCode = result.status === 0 && report.passed === report.total && !report.manifest.sourceChangedDuringRun ? 0 : 1;
} finally { rmSync(directory, { recursive: true, force: true }); }
