import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { scaffoldLocalApp } from '../scaffold.js';

type ValidateResult = {
  valid: boolean;
  extensionId: string | null;
  errors: string[];
  warnings: string[];
  smoke: {
    executed: boolean;
    checks: Array<{ id: string; status: string }>;
    scenarios: Array<{ id: string; status: string; message: string }>;
  } | null;
};

async function loadValidator() {
  const scriptPath = resolve(process.cwd(), 'skills/engineering/build-xopc-local-app/scripts/validate-local-app.mjs');
  return import(pathToFileURL(scriptPath).href) as Promise<{
    validateLocalAppDirectory: (rootDir: string, options?: { smoke?: boolean }) => Promise<ValidateResult>;
  }>;
}

describe('local app pre-flight validator and quality metrics', () => {
  const tempDirs: string[] = [];

  function createScaffoldedApp(name = 'Focus Safe App') {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-local-app-val-'));
    tempDirs.push(dir);
    scaffoldLocalApp({
      workspaceRoot: dir,
      extensionId: 'local-focus-safe-1',
      name,
      idea: 'Verify scaffold validation and smoke tests',
    });
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes static and headless smoke checks for a freshly scaffolded app', async () => {
    const dir = createScaffoldedApp();
    const { validateLocalAppDirectory } = await loadValidator();
    const result = await validateLocalAppDirectory(dir, { smoke: true });

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.smoke?.executed).toBe(true);
    expect(result.smoke?.scenarios).toEqual([
      { id: 'start-app', status: 'passed', message: 'Passed' },
    ]);
  });

  it('catches non-native role=button missing tabindex, inline onclick, and unnamed buttons statically', async () => {
    const dir = createScaffoldedApp();
    writeFileSync(
      join(dir, 'ui/index.html'),
      `<!doctype html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="./styles.css"></head>
<body>
  <div role="button" data-xopc-test-id="primary-action" onclick="alert(1)">Start</div>
  <button type="button"><svg width="16" height="16"></svg></button>
  <script type="module" src="./app.js"></script>
</body>
</html>`,
      'utf8',
    );
    const { validateLocalAppDirectory } = await loadValidator();
    const result = await validateLocalAppDirectory(dir);

    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('missing tabindex="0"'))).toBe(true);
    expect(result.errors.some((e) => e.includes('Inline event handler "onclick"'))).toBe(true);
    expect(result.errors.some((e) => e.includes('missing aria-label'))).toBe(true);
  });

  it('catches localStorage usage, JS syntax errors, and missing acceptance target IDs', async () => {
    const dir = createScaffoldedApp();
    writeFileSync(
      join(dir, 'ui/app.js'),
      `const x = localStorage.getItem('k');\nfunction broken( {\n`,
      'utf8',
    );
    writeFileSync(
      join(dir, '.xopc/acceptance.json'),
      JSON.stringify({
        schemaVersion: 1,
        scenarios: [{
          id: 'missing-id',
          name: 'Missing target',
          steps: [{ action: 'click', target: 'non-existent-btn' }],
        }],
      }),
      'utf8',
    );
    const { validateLocalAppDirectory } = await loadValidator();
    const result = await validateLocalAppDirectory(dir);

    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('localStorage'))).toBe(true);
    expect(result.errors.some((e) => e.includes('Syntax check failed'))).toBe(true);
    expect(result.errors.some((e) => e.includes('non-existent-btn'))).toBe(true);
  });
});
