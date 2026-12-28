#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const TRUSTED_RUNTIME_ENTRY = '.xopc/runtime/local-ui.js';
const TRUSTED_RUNTIME_SOURCE = 'export default Object.freeze({});\n';
const TEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1 ');
}

function collectUiFiles(uiDir) {
  const files = [];
  if (!existsSync(uiDir)) return files;
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile()) files.push(fullPath);
    }
  };
  visit(uiDir);
  return files.sort();
}

function checkHtmlStatic(html, htmlPath, root, errors, warnings) {
  const relHtml = relative(root, htmlPath);
  const htmlDir = dirname(htmlPath);
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');

  if (/<script\b(?![^>]*\bsrc=)[^>]*>/i.test(withoutComments)) {
    errors.push(`${relHtml}: Inline <script> blocks are blocked by preview CSP; move code to a local ui/*.js file`);
  }

  const inlineHandlerMatch = withoutComments.match(/<([a-z][a-z0-9-]*)\b[^>]*\s(on[a-z]{2,})\s*=/i);
  if (inlineHandlerMatch) {
    errors.push(`${relHtml}: Inline event handler "${inlineHandlerMatch[2]}" on <${inlineHandlerMatch[1]}> is blocked by preview CSP; bind with addEventListener in ui/*.js`);
  }

  if (/(?:src|href|action)\s*=\s*["']https?:\/\//i.test(withoutComments)) {
    errors.push(`${relHtml}: Remote http(s):// scripts, styles, links, or frames are blocked in Phase 1 local apps`);
  }

  if (/<(?:button|input)\b[^>]*\btype\s*=\s*["']submit["'][^>]*>/i.test(withoutComments)) {
    errors.push(`${relHtml}: Native submit controls (type="submit") are blocked in the sandbox; use type="button" and explicit click/Enter handlers`);
  }

  // Catch non-native elements with role="button" that forgot tabindex.
  const roleButtonTags = withoutComments.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/gi);
  for (const match of roleButtonTags) {
    const tag = match[1].toLowerCase();
    const attrs = match[2];
    if (tag === 'button' || tag === 'input' || tag === 'a' || tag === 'summary') continue;
    if (/\brole\s*=\s*["']button["']/i.test(attrs) && !/\btabindex\s*=\s*["']\s*[0-9]+\s*["']/i.test(attrs)) {
      errors.push(`${relHtml}: Non-native <${tag} role="button"> is missing tabindex="0"; use <button type="button"> or add tabindex="0"`);
    }
  }

  // Catch obviously unnamed icon-only buttons in static HTML.
  const buttonBlocks = withoutComments.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi);
  for (const match of buttonBlocks) {
    const attrs = match[1];
    const inner = match[2].replace(/<[^>]+>/g, '').trim();
    const hasAriaLabel = /\b(?:aria-label|aria-labelledby|title)\s*=\s*["'][^"']+["']/i.test(attrs);
    if (!inner && !hasAriaLabel) {
      errors.push(`${relHtml}: Button without visible text is missing aria-label or title`);
    }
  }

  // Verify relative local asset paths exist.
  const assetRefs = withoutComments.matchAll(/\b(?:src|href)\s*=\s*["'](\.[^"']+)["']/gi);
  for (const match of assetRefs) {
    const ref = match[1].split(/[?#]/)[0];
    if (!ref || ref === '.' || ref === './') continue;
    const resolved = resolve(htmlDir, ref);
    if (!existsSync(resolved) || !statSync(resolved).isFile()) {
      errors.push(`${relHtml}: Referenced local asset does not exist: ${ref}`);
    }
  }

  if (!/<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(withoutComments)) {
    warnings.push(`${relHtml}: Missing <meta name="viewport"> tag for responsive mobile layout`);
  }
}

function checkJsStatic(source, filePath, root, errors, warnings) {
  const rel = relative(root, filePath);

  // Validate syntax using Node's native parser (supports ESM).
  try {
    execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe' });
  } catch (err) {
    const stderr = err && typeof err === 'object' && 'stderr' in err ? String(err.stderr || '').trim() : '';
    const firstLine = stderr.split('\n').find((line) => line.trim()) || 'JavaScript syntax error';
    errors.push(`${rel}: Syntax check failed (${firstLine.slice(0, 200)})`);
  }

  const stripped = stripJsComments(source);

  const storageMatch = stripped.match(/\b(localStorage|sessionStorage|indexedDB)\b/);
  if (storageMatch) {
    errors.push(`${rel}: Browser ${storageMatch[1]} is unavailable in the opaque-origin sandbox; use client.records or client.storage from @xopcai/extension-ui-sdk`);
  }

  if (/\bfetch\s*\(\s*['"`]https?:\/\//i.test(stripped)) {
    errors.push(`${rel}: Remote fetch calls are blocked by preview CSP (connect-src 'none')`);
  }

  const inlineTemplateHandler = stripped.match(/\bon(click|change|input|submit|keydown|keyup)\s*=\s*["'`]/i);
  if (inlineTemplateHandler) {
    errors.push(`${rel}: Generated HTML uses inline event handler "on${inlineTemplateHandler[1]}=" which is blocked by preview CSP; use addEventListener instead`);
  }

  if (/role=["']button["']/i.test(stripped) && !/tabindex=["']?\s*[0-9]+/i.test(stripped)) {
    warnings.push(`${rel}: Dynamic markup uses role="button" without tabindex="0"; prefer <button type="button"> or add tabindex="0"`);
  }
}

function checkCssStatic(source, filePath, root, errors) {
  const rel = relative(root, filePath);
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '');
  if (/@import\s+(?:url\s*\(\s*)?["']?https?:\/\//i.test(withoutComments) || /url\s*\(\s*["']?https?:\/\//i.test(withoutComments)) {
    errors.push(`${rel}: Remote http(s):// CSS imports or url() references are blocked in Phase 1 local apps`);
  }
}

function checkAcceptanceTargets(acceptance, uiSources, errors) {
  if (!acceptance?.scenarios?.length) return;
  const combinedSource = uiSources.join('\n');
  const missingTargets = new Set();
  for (const scenario of acceptance.scenarios) {
    for (const step of scenario.steps || []) {
      if (!step.target) continue;
      if (!combinedSource.includes(step.target)) {
        missingTargets.add(step.target);
      }
    }
  }
  for (const target of missingTargets) {
    errors.push(`.xopc/acceptance.json: Target data-xopc-test-id "${target}" was not found in any ui/ source file`);
  }
}

async function runHeadlessSmoke(root, entryPath, acceptance, errors, warnings) {
  let JSDOM;
  try {
    ({ JSDOM } = await import('jsdom'));
  } catch {
    warnings.push('Smoke check skipped because jsdom is not installed in this environment');
    return { executed: false, checks: [], scenarios: [] };
  }

  const htmlFullPath = join(root, entryPath);
  const htmlDir = dirname(htmlFullPath);
  let rawHtml = readFileSync(htmlFullPath, 'utf8');

  // Inline local classic/module scripts for isolated JSDOM execution without network I/O.
  const scriptErrors = [];
  const moduleScripts = [];
  rawHtml = rawHtml.replace(
    /<script\b([^>]*)\bsrc\s*=\s*["'](\.[^"']+)["']([^>]*)>\s*<\/script>/gi,
    (_full, before, src, after) => {
      const ref = src.split(/[?#]/)[0];
      const filePath = resolve(htmlDir, ref);
      if (!existsSync(filePath)) return '';
      const isModule = /\btype\s*=\s*["']module["']/i.test(`${before} ${after}`);
      const code = readFileSync(filePath, 'utf8');
      if (isModule) {
        moduleScripts.push({ ref, code });
        return '';
      }
      return `<script>${code}</script>`;
    },
  );

  // Strip local stylesheet <link> so JSDOM doesn't attempt file fetches.
  rawHtml = rawHtml.replace(/<link\b[^>]*rel\s*=\s*["']stylesheet["'][^>]*>/gi, '');

  const dom = new JSDOM(rawHtml, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'http://localhost/local-app-smoke/',
    beforeParse(window) {
      window.HTMLElement.prototype.getBoundingClientRect = () => ({
        x: 0, y: 0, width: 120, height: 44, top: 0, left: 0, bottom: 44, right: 120, toJSON() {},
      });
      window.addEventListener('error', (event) => {
        scriptErrors.push(String(event.message || event.error?.message || 'Uncaught script error'));
      });
      window.addEventListener('unhandledrejection', (event) => {
        scriptErrors.push(String(event.reason instanceof Error ? event.reason.message : event.reason || 'Unhandled promise rejection'));
      });
    },
  });

  // Execute extracted local module scripts in order (stripping simple local relative imports if self-contained).
  for (const mod of moduleScripts) {
    const hasImports = /^\s*import\s+/m.test(mod.code);
    if (hasImports) {
      warnings.push(`Smoke check skipped ESM module with import statements (${mod.ref}); verify in live preview`);
      continue;
    }
    try {
      const wrapped = `(async () => {\n${mod.code}\n})();`;
      const scriptEl = dom.window.document.createElement('script');
      scriptEl.textContent = wrapped;
      dom.window.document.body.appendChild(scriptEl);
    } catch (err) {
      scriptErrors.push(`${mod.ref}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Flush microtasks & initial load timers.
  await new Promise((r) => setTimeout(r, 30));

  const { document } = dom.window;
  const visible = (el) => {
    const style = dom.window.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0 || rect.width <= 0 || rect.height <= 0) return false;
    for (let cur = el.parentElement; cur && cur !== document.documentElement; cur = cur.parentElement) {
      if (cur.hasAttribute('hidden')) return false;
      const ps = dom.window.getComputedStyle(cur);
      if (ps.display === 'none' || ps.visibility === 'hidden' || Number(ps.opacity) === 0) return false;
    }
    return true;
  };
  const isInertOrDisabled = (el) => Boolean(
    el.disabled
      || el.getAttribute('aria-disabled') === 'true'
      || el.closest('[inert], [hidden], fieldset[disabled]'),
  );
  const isSemanticallyFocusable = (el) => {
    if (el.hasAttribute('tabindex')) {
      const parsed = Number.parseInt(el.getAttribute('tabindex') || '', 10);
      return Number.isFinite(parsed) && parsed >= 0;
    }
    const tag = el.tagName;
    if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'SUMMARY') return true;
    if (tag === 'INPUT') return (el.getAttribute('type') || '').toLowerCase() !== 'hidden';
    if (tag === 'A' || tag === 'AREA') return el.hasAttribute('href');
    return el.getAttribute('contenteditable') === '' || el.getAttribute('contenteditable') === 'true';
  };
  const accessibleName = (el) => {
    const labelledBy = String(el.getAttribute('aria-labelledby') || '');
    const labelledText = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent).filter(Boolean).join(' ');
    return String(
      el.getAttribute('aria-label')
        || labelledText
        || el.labels?.[0]?.textContent
        || el.textContent
        || el.getAttribute('alt')
        || el.getAttribute('title')
        || el.getAttribute('placeholder')
        || el.getAttribute('name')
        || '',
    ).trim();
  };

  const checks = [];
  const hasContent = Boolean(document.body) && Array.from(document.body.querySelectorAll('*'))
    .slice(0, 300)
    .some((el) => visible(el) && (String(el.textContent || '').trim() || /^(IMG|SVG|CANVAS|VIDEO)$/.test(el.tagName)));
  checks.push({ id: 'content', status: hasContent ? 'passed' : 'failed' });
  if (!hasContent) errors.push('Smoke check: No visible content was rendered');

  const controls = document.body
    ? Array.from(document.body.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [tabindex]:not([tabindex="-1"])'))
      .filter((el) => visible(el) && !isInertOrDisabled(el))
    : [];
  const unnamed = controls.filter((el) => !accessibleName(el));
  const unfocusable = controls.filter((el) => !isSemanticallyFocusable(el));
  if (unnamed.length) {
    errors.push(`Smoke check: ${unnamed.length} interactive control(s) lack an accessible name (first: <${unnamed[0].tagName.toLowerCase()}>)`);
    checks.push({ id: 'interaction', status: 'failed' });
  } else if (unfocusable.length) {
    errors.push(`Smoke check: ${unfocusable.length} interactive control(s) are not keyboard-focusable (first: <${unfocusable[0].tagName.toLowerCase()} role="${unfocusable[0].getAttribute('role') || ''}">)`);
    checks.push({ id: 'interaction', status: 'failed' });
  } else if (controls.length) {
    controls[0].focus();
    if (document.activeElement !== controls[0]) {
      errors.push(`Smoke check: First interactive control <${controls[0].tagName.toLowerCase()}> could not receive focus`);
      checks.push({ id: 'interaction', status: 'failed' });
    } else {
      checks.push({ id: 'interaction', status: 'passed' });
    }
  } else {
    checks.push({ id: 'interaction', status: 'skipped' });
  }

  // Run declarative scenarios when there are no external ESM imports blocking script execution.
  const scenarioResults = [];
  const skippedModuleImports = moduleScripts.some((m) => /^\s*import\s+/m.test(m.code));
  if (acceptance?.scenarios?.length && !skippedModuleImports) {
    for (const scenario of acceptance.scenarios) {
      let failure = '';
      for (let i = 0; i < scenario.steps.length; i++) {
        const step = scenario.steps[i];
        try {
          if (step.action === 'click') {
            const el = document.querySelector(`[data-xopc-test-id="${step.target}"]`);
            if (!el || !visible(el) || isInertOrDisabled(el)) throw new Error(`Target "${step.target}" was not ready`);
            el.click();
          } else if (step.action === 'fill') {
            const el = document.querySelector(`[data-xopc-test-id="${step.target}"]`);
            if (!el || !visible(el) || isInertOrDisabled(el)) throw new Error(`Target "${step.target}" was not ready`);
            el.value = step.value;
            el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
            el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
          } else if (step.assert === 'text_visible') {
            const found = Array.from(document.body.querySelectorAll('*')).some((el) => visible(el) && String(el.textContent || '').includes(step.text));
            if (!found) throw new Error(`Visible text was not found: "${step.text}"`);
          } else if (step.assert === 'element_exists') {
            if (!document.querySelector(`[data-xopc-test-id="${step.target}"]`)) throw new Error(`Target "${step.target}" was not found`);
          } else if (step.assert === 'value_equals') {
            const el = document.querySelector(`[data-xopc-test-id="${step.target}"]`);
            if (!el || el.value !== step.value) throw new Error(`Target "${step.target}" does not have expected value "${step.value}"`);
          }
          await new Promise((r) => setTimeout(r, 10));
        } catch (err) {
          failure = `Step ${i + 1}: ${err instanceof Error ? err.message : String(err)}`;
          break;
        }
      }
      scenarioResults.push({ id: scenario.id, status: failure ? 'failed' : 'passed', message: failure || 'Passed' });
      if (failure) errors.push(`Smoke scenario "${scenario.id}" failed: ${failure}`);
    }
  }

  for (const scriptError of scriptErrors) {
    errors.push(`Smoke runtime error: ${scriptError}`);
  }

  dom.window.close();
  return { executed: true, checks, scenarios: scenarioResults };
}

export async function validateLocalAppDirectory(rootDir, options = {}) {
  const root = resolve(rootDir || '.');
  const smoke = Boolean(options.smoke);
  const required = ['.xopc/app.json', 'xopc.extension.json', 'ui/index.html'];
  const errors = required.filter((file) => !existsSync(join(root, file))).map((file) => `Missing ${file}`);
  const warnings = [];

  let app = {};
  let manifest = {};
  let acceptance = null;
  try { app = JSON.parse(readFileSync(join(root, '.xopc/app.json'), 'utf8')); } catch { errors.push('Invalid .xopc/app.json'); }
  try { manifest = JSON.parse(readFileSync(join(root, 'xopc.extension.json'), 'utf8')); } catch { errors.push('Invalid xopc.extension.json'); }
  if (existsSync(join(root, '.xopc/acceptance.json'))) {
    try { acceptance = JSON.parse(readFileSync(join(root, '.xopc/acceptance.json'), 'utf8')); } catch { errors.push('Invalid .xopc/acceptance.json'); }
  }

  if (app.extensionId !== manifest.id) errors.push('App metadata and manifest ids do not match');
  if (app.capabilityLevel !== 'ui') errors.push('Phase 1 capabilityLevel must be ui');
  const legacyRuntimeSource = `export default {\n  id: ${JSON.stringify(manifest.id)},\n  name: ${JSON.stringify(manifest.name)},\n  version: '0.1.0',\n  kind: 'utility',\n  register(api) {\n    api.logger.info('Local app registered');\n  },\n};\n`;
  const recognizedRuntimeEntry = manifest.main === TRUSTED_RUNTIME_ENTRY || manifest.main === 'index.js';
  const runtimeSource = recognizedRuntimeEntry && existsSync(join(root, manifest.main))
    ? readFileSync(join(root, manifest.main), 'utf8')
    : null;
  const trustedRuntime = manifest.main === TRUSTED_RUNTIME_ENTRY && runtimeSource === TRUSTED_RUNTIME_SOURCE;
  const trustedLegacyRuntime = manifest.main === 'index.js' && runtimeSource === legacyRuntimeSource;
  if (!trustedRuntime && !trustedLegacyRuntime) errors.push(`Phase 1 runtime main must be the unchanged xopc-owned ${TRUSTED_RUNTIME_ENTRY}`);
  if (manifest.ui?.main !== app.entrypoint) errors.push('UI entrypoints do not match');
  if (manifest.ui?.contributions?.pages?.[0]?.path !== `/extensions/${manifest.id}`) {
    errors.push('Navigation path must use the stable extension id');
  }

  if (acceptance) {
    if (acceptance.schemaVersion !== 1 || !Array.isArray(acceptance.scenarios) || acceptance.scenarios.length > 10) {
      errors.push('Acceptance config must use schemaVersion 1 and contain at most 10 scenarios');
    } else {
      const ids = new Set();
      acceptance.scenarios.forEach((scenario, scenarioIndex) => {
        const label = `Acceptance scenario ${scenarioIndex + 1}`;
        if (!TEST_ID_PATTERN.test(scenario?.id || '') || ids.has(scenario.id)) errors.push(`${label} has an invalid or duplicate id`);
        else ids.add(scenario.id);
        if (typeof scenario?.name !== 'string' || !scenario.name.trim() || scenario.name.length > 120) errors.push(`${label} has an invalid name`);
        if (!Array.isArray(scenario?.steps) || !scenario.steps.length || scenario.steps.length > 20) {
          errors.push(`${label} must contain 1 to 20 steps`);
          return;
        }
        scenario.steps.forEach((step, stepIndex) => {
          const stepLabel = `${label} step ${stepIndex + 1}`;
          const hasOnly = (...keys) => Object.keys(step || {}).every((key) => keys.includes(key));
          const validTarget = typeof step.target === 'string' && TEST_ID_PATTERN.test(step.target);
          const validValue = typeof step.value === 'string' && step.value.length <= 500;
          const validText = typeof step.text === 'string' && step.text.trim() && step.text.length <= 500;
          const valid = step.action === 'click' && validTarget && hasOnly('action', 'target')
            || step.action === 'fill' && validTarget && validValue && hasOnly('action', 'target', 'value')
            || step.assert === 'text_visible' && validText && hasOnly('assert', 'text')
            || step.assert === 'element_exists' && validTarget && hasOnly('assert', 'target')
            || step.assert === 'value_equals' && validTarget && validValue && hasOnly('assert', 'target', 'value');
          if (!valid) errors.push(`${stepLabel} uses an unsupported or invalid operation`);
        });
      });
    }
  }

  // Static checks on ui/ assets.
  const uiDir = join(root, 'ui');
  const uiFiles = collectUiFiles(uiDir);
  const uiSources = [];
  for (const filePath of uiFiles) {
    const ext = extname(filePath).toLowerCase();
    if (ext === '.html' || ext === '.htm') {
      const content = readFileSync(filePath, 'utf8');
      uiSources.push(content);
      checkHtmlStatic(content, filePath, root, errors, warnings);
    } else if (ext === '.js' || ext === '.mjs') {
      const content = readFileSync(filePath, 'utf8');
      uiSources.push(content);
      checkJsStatic(content, filePath, root, errors, warnings);
    } else if (ext === '.css') {
      const content = readFileSync(filePath, 'utf8');
      checkCssStatic(content, filePath, root, errors);
    }
  }

  checkAcceptanceTargets(acceptance, uiSources, errors);

  let smokeResult = null;
  if (smoke && errors.length === 0 && typeof manifest.ui?.main === 'string' && existsSync(join(root, manifest.ui.main))) {
    smokeResult = await runHeadlessSmoke(root, manifest.ui.main, acceptance, errors, warnings);
  }

  return {
    valid: errors.length === 0,
    extensionId: manifest.id || null,
    errors,
    warnings,
    smoke: smokeResult,
  };
}

const isDirectExecution = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectExecution) {
  const args = process.argv.slice(2);
  const smoke = args.includes('--smoke');
  const json = args.includes('--json');
  const positional = args.filter((arg) => !arg.startsWith('--'));
  const targetDir = positional[0] || '.';
  const result = await validateLocalAppDirectory(targetDir, { smoke });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    if (result.warnings.length) {
      for (const warning of result.warnings) console.warn(`! ${warning}`);
    }
    if (result.errors.length) {
      for (const error of result.errors) console.error(`- ${error}`);
    } else {
      console.log(`Local app ${result.extensionId} is valid${result.smoke?.executed ? ' (smoke passed)' : ''}.`);
    }
  }
  if (!result.valid) process.exitCode = 1;
}
