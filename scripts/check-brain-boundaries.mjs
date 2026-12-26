#!/usr/bin/env node
/**
 * ADR 0004 architectural boundary guard for `src/brain/`.
 *
 * Ensures core stateless Brain modules (`src/brain/**`, excluding `adapters/sqlite/**`
 * and `__tests__/**`) never introduce direct dependencies on host filesystem APIs,
 * child processes, local SQLite repositories, or host-coupled sandbox/external drivers.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BRAIN_DIR = join(ROOT_DIR, 'src', 'brain');

const FORBIDDEN_SPECIFIERS = [
  { pattern: /^node:fs(\/|$)/, reason: 'Brain core must not import node:fs (use WorkspaceContextSource or CognitiveProfileStore)' },
  { pattern: /^fs(\/|$)/, reason: 'Brain core must not import fs' },
  { pattern: /^node:child_process$/, reason: 'Brain core must not import node:child_process' },
  { pattern: /^child_process$/, reason: 'Brain core must not import child_process' },
  { pattern: /^node:sqlite$/, reason: 'Brain core must not import node:sqlite' },
  { pattern: /^better-sqlite3$/, reason: 'Brain core must not import better-sqlite3' },
  { pattern: /(?:^|\/)storage\/sqlite(?:\/|$)/, reason: 'Brain core must not import SQLite repositories directly (use BrainStorageProvider)' },
  { pattern: /(?:^|\/)agent\/sandbox(?:\/|$)/, reason: 'Brain core must not import host-coupled sandbox modules directly' },
  { pattern: /(?:^|\/)agent\/external(?:\/|$)/, reason: 'Brain core must not import host-coupled external CLI drivers directly' },
];

function collectTsFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      const rel = relative(BRAIN_DIR, fullPath).replace(/\\/g, '/');
      if (rel === 'adapters/sqlite' || rel.startsWith('adapters/sqlite/') || entry === '__tests__') {
        continue;
      }
      results.push(...collectTsFiles(fullPath));
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

/** Replace comments with whitespace preserving line numbers to avoid false positives. */
function stripCommentsPreserveLines(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (line) => ' '.repeat(line.length));
}

const SPECIFIER_RE =
  /^\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|\b(?:import|require|getBuiltinModule)\s*\(\s*['"]([^'"]+)['"]\s*\)/gm;

const files = collectTsFiles(BRAIN_DIR);
const violations = [];
for (const filePath of files) {
  const rawSource = readFileSync(filePath, 'utf-8');
  const source = stripCommentsPreserveLines(rawSource);
  const relPath = relative(ROOT_DIR, filePath).replace(/\\/g, '/');
  for (const match of source.matchAll(SPECIFIER_RE)) {
    const specifier = match[1] ?? match[2];
    if (!specifier) continue;
    for (const rule of FORBIDDEN_SPECIFIERS) {
      if (rule.pattern.test(specifier)) {
        const line = source.slice(0, match.index ?? 0).split('\n').length;
        violations.push({ relPath, line, specifier, reason: rule.reason });
      }
    }
  }
}

if (violations.length > 0) {
  console.error('ADR 0004 Brain boundary check failed:\n');
  for (const v of violations) {
    console.error(`  ${v.relPath}:${v.line} -> "${v.specifier}"`);
    console.error(`    ${v.reason}`);
  }
  process.exit(1);
}

console.log(`ADR 0004 Brain boundary check passed (${files.length} files scanned).`);
