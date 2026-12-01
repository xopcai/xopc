/**
 * Offline local-app quality regression harness & historical acceptance telemetry analyzer.
 *
 * Usage:
 *   pnpm run test:local-apps:quality
 *   tsx scripts/verify-local-app-quality.mts --db ~/.xopc/xopc.db
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { JSDOM } from 'jsdom';

import {
  summarizeLocalAppAcceptanceQuality,
  type LocalAppAcceptanceCheck,
  type LocalAppAcceptanceRun,
} from '../src/local-apps/index.js';
import { injectLocalAppRuntimeBridge } from '../src/local-apps/preview-runtime-bridge.js';
import { scaffoldLocalApp } from '../src/local-apps/scaffold.js';

interface BenchmarkCase {
  id: string;
  description: string;
  setup: (root: string) => void;
  expectStaticValid: boolean;
  expectBridgeStatus: 'passed' | 'failed';
  simulateUnfocusedFrame?: boolean;
  expectedErrorSubstring?: string;
}

const validatorModule = (await import(
  pathToFileURL(resolve(process.cwd(), 'skills/engineering/build-xopc-local-app/scripts/validate-local-app.mjs')).href
)) as {
  validateLocalAppDirectory: (root: string, options?: { smoke?: boolean }) => Promise<{
    valid: boolean;
    errors: string[];
    warnings: string[];
  }>;
};

async function runBridgeInJsdom(html: string, simulateUnfocusedFrame = false) {
  const injected = injectLocalAppRuntimeBridge(html);
  const dom = new JSDOM(injected, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'http://localhost/quality-harness',
    beforeParse(window) {
      window.HTMLElement.prototype.getBoundingClientRect = () => ({
        x: 0, y: 0, width: 120, height: 44, top: 0, left: 0, bottom: 44, right: 120, toJSON() {},
      });
      if (simulateUnfocusedFrame) {
        window.HTMLElement.prototype.focus = () => {};
      }
    },
  });
  const messages: Array<{ type?: string; detail?: Record<string, unknown> }> = [];
  await new Promise((r) => setTimeout(r, 15));
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
    source: dom.window,
    data: { source: 'xopc-local-app-host', version: 1, type: 'connect' },
    ports: [{
      close() {},
      start() {},
      postMessage(msg: unknown) { messages.push(msg as { type?: string; detail?: Record<string, unknown> }); },
    } as MessagePort],
  }));
  for (let i = 0; i < 40 && !messages.some((m) => m.type === 'acceptance'); i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
  const acceptance = messages.find((m) => m.type === 'acceptance')?.detail as {
    status: 'passed' | 'failed';
    checks: LocalAppAcceptanceCheck[];
  } | undefined;
  dom.window.close();
  assert.ok(acceptance, 'Expected runtime bridge to emit acceptance result');
  return acceptance;
}

const CASES: BenchmarkCase[] = [
  {
    id: 'golden-scaffold',
    description: 'Default scaffold passes static, smoke, and bridge checks',
    setup: () => {},
    expectStaticValid: true,
    expectBridgeStatus: 'passed',
  },
  {
    id: 'unfocused-cross-origin-iframe',
    description: 'Valid app inside unfocused cross-origin iframe does not trigger focus false positive',
    setup: () => {},
    expectStaticValid: true,
    expectBridgeStatus: 'passed',
    simulateUnfocusedFrame: true,
  },
  {
    id: 'role-button-missing-tabindex',
    description: 'Non-native <div role="button"> without tabindex is blocked statically and by bridge',
    setup: (root) => {
      writeFileSync(
        join(root, 'ui/index.html'),
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="./styles.css"></head><body><main><div class="cta" role="button" data-xopc-test-id="primary-action">Start</div></main><script type="module" src="./app.js"></script></body></html>`,
      );
    },
    expectStaticValid: false,
    expectBridgeStatus: 'failed',
    expectedErrorSubstring: 'tabindex="0"',
  },
  {
    id: 'icon-button-missing-label',
    description: 'Icon-only button without aria-label is blocked statically and by bridge',
    setup: (root) => {
      writeFileSync(
        join(root, 'ui/index.html'),
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="./styles.css"></head><body><main><button type="button" data-xopc-test-id="primary-action"><svg width="16" height="16"></svg></button></main><script type="module" src="./app.js"></script></body></html>`,
      );
    },
    expectStaticValid: false,
    expectBridgeStatus: 'failed',
    expectedErrorSubstring: 'aria-label',
  },
  {
    id: 'inline-onclick-and-localstorage',
    description: 'CSP-blocked onclick handler and sandbox-blocked localStorage are caught statically',
    setup: (root) => {
      writeFileSync(
        join(root, 'ui/index.html'),
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="./styles.css"></head><body><main><button type="button" data-xopc-test-id="primary-action" onclick="run()">Start</button></main><script type="module" src="./app.js"></script></body></html>`,
      );
      writeFileSync(join(root, 'ui/app.js'), `localStorage.setItem('a', '1');\n`);
    },
    expectStaticValid: false,
    expectBridgeStatus: 'passed',
    expectedErrorSubstring: 'localStorage',
  },
];

async function runBenchmarkSuite() {
  const workDir = mkdtempSync(join(tmpdir(), 'xopc-local-app-quality-'));
  let passed = 0;
  try {
    for (const testCase of CASES) {
      const appDir = join(workDir, testCase.id);
      scaffoldLocalApp({
        workspaceRoot: appDir,
        extensionId: `local-${testCase.id}`,
        name: testCase.id,
        idea: testCase.description,
      });
      testCase.setup(appDir);
      const staticResult = await validatorModule.validateLocalAppDirectory(appDir, { smoke: true });
      assert.equal(
        staticResult.valid,
        testCase.expectStaticValid,
        `[${testCase.id}] static valid mismatch: errors=${JSON.stringify(staticResult.errors)}`,
      );
      if (testCase.expectedErrorSubstring) {
        assert.ok(
          staticResult.errors.some((err) => err.includes(testCase.expectedErrorSubstring!)),
          `[${testCase.id}] expected error containing "${testCase.expectedErrorSubstring}", got ${JSON.stringify(staticResult.errors)}`,
        );
      }

      const { readFileSync } = await import('node:fs');
      const bridgeResult = await runBridgeInJsdom(
        readFileSync(join(appDir, 'ui/index.html'), 'utf8'),
        testCase.simulateUnfocusedFrame,
      );
      assert.equal(
        bridgeResult.status,
        testCase.expectBridgeStatus,
        `[${testCase.id}] bridge status mismatch: ${JSON.stringify(bridgeResult.checks)}`,
      );
      passed += 1;
      console.log(`  PASS  ${testCase.id} — ${testCase.description}`);
    }
    console.log(`\nLocal app quality regression suite: ${passed}/${CASES.length} passed.`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function printDatabaseQualityReport(dbPath: string) {
  if (!existsSync(dbPath)) {
    console.error(`Database not found: ${dbPath}`);
    process.exitCode = 1;
    return;
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare(`
      SELECT run_id, app_id, source_hash, status, checks_json, interactive_count, created_at
      FROM local_app_acceptance_runs
      ORDER BY created_at ASC
    `).all() as Array<{
      run_id: string;
      app_id: string;
      source_hash: string;
      status: 'passed' | 'failed';
      checks_json: string;
      interactive_count: number;
      created_at: number;
    }>;
    const runs: LocalAppAcceptanceRun[] = rows.map((row) => ({
      id: row.run_id,
      appId: row.app_id,
      sourceHash: row.source_hash,
      status: row.status,
      checks: JSON.parse(row.checks_json) as LocalAppAcceptanceCheck[],
      interactiveCount: row.interactive_count,
      createdAt: row.created_at,
    }));
    const summary = summarizeLocalAppAcceptanceQuality(runs);
    console.log('\nHistorical Local App Acceptance Quality Report:');
    console.log(`  Apps evaluated : ${summary.totalApps}`);
    console.log(`  Total runs     : ${summary.totalRuns}`);
    console.log(`  Pass@1         : ${summary.passAt1Count}/${summary.totalApps} (${(summary.passAt1Rate * 100).toFixed(1)}%)`);
    console.log(`  Auto-recovered : ${summary.recoveredCount}`);
    console.log(`  Final pass rate: ${summary.finalPassCount}/${summary.totalApps} (${(summary.finalPassRate * 100).toFixed(1)}%)`);
    if (summary.topFailures.length) {
      console.log('  Top failures:');
      for (const failure of summary.topFailures.slice(0, 5)) {
        console.log(`    - ${failure.code} (${failure.count}): ${failure.sampleMessage}`);
      }
    }
  } finally {
    db.close();
  }
}

await runBenchmarkSuite();
const dbFlagIndex = process.argv.indexOf('--db');
if (dbFlagIndex >= 0 && process.argv[dbFlagIndex + 1]) {
  printDatabaseQualityReport(resolve(process.argv[dbFlagIndex + 1]));
}
