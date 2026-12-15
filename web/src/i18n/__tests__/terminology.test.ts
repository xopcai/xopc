import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const localesRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../locales');

/** Product nouns this PR removes from user-facing locale copy. Bare 会话 / session and 任务 / Task stay. */
const ZH_BANNED = [
  '独立会话',
  '全部会话',
  '会话记录',
  '应用工坊',
  '插件应用',
  '自定义应用',
  '定时任务',
] as const;

const EN_BANNED: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'App Studio', pattern: /App Studio/ },
  { label: 'Plugin apps', pattern: /Plugin apps/ },
  { label: 'Standalone conversations', pattern: /standalone conversations/i },
  { label: 'Conversation history', pattern: /conversation history/i },
  { label: 'All sessions', pattern: /\ball sessions\b/i },
  { label: 'Custom app', pattern: /\bcustom app\b/i },
  { label: 'scheduled task(s)', pattern: /\bscheduled tasks?\b/i },
];

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function readLocale(language: 'zh' | 'en'): Map<string, Json> {
  const dir = path.join(localesRoot, language);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
  return new Map(files.map((file) => [file, JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as Json]));
}

function collectKeys(value: Json, prefix: string, out: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectKeys(item, `${prefix}[${index}]`, out));
    return;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value).sort()) {
      const next = prefix ? `${prefix}.${key}` : key;
      out.push(next);
      collectKeys(value[key], next, out);
    }
  }
}

function collectStrings(value: Json, prefix: string, out: Array<{ path: string; text: string }>): void {
  if (typeof value === 'string') {
    if (prefix) out.push({ path: prefix, text: value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectStrings(item, `${prefix}[${index}]`, out));
    return;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      collectStrings(value[key], prefix ? `${prefix}.${key}` : key, out);
    }
  }
}

describe('web locale terminology', () => {
  const zh = readLocale('zh');
  const en = readLocale('en');

  it('keeps the same files and key paths in zh and en', () => {
    expect([...zh.keys()]).toEqual([...en.keys()]);
    for (const file of zh.keys()) {
      const zhKeys: string[] = [];
      const enKeys: string[] = [];
      collectKeys(zh.get(file)!, '', zhKeys);
      collectKeys(en.get(file)!, '', enKeys);
      expect(zhKeys, file).toEqual(enKeys);
    }
  });

  it('does not use retired chat, automation, or app names', () => {
    const violations: string[] = [];
    for (const [file, data] of zh) {
      const strings: Array<{ path: string; text: string }> = [];
      collectStrings(data, '', strings);
      for (const entry of strings) {
        for (const term of ZH_BANNED) {
          if (entry.text.includes(term)) violations.push(`zh/${file} ${entry.path}: ${term}`);
        }
      }
    }
    for (const [file, data] of en) {
      const strings: Array<{ path: string; text: string }> = [];
      collectStrings(data, '', strings);
      for (const entry of strings) {
        for (const term of EN_BANNED) {
          if (term.pattern.test(entry.text)) violations.push(`en/${file} ${entry.path}: ${term.label}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
