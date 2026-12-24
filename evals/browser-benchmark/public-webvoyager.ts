import { readFileSync } from 'node:fs';
import type { BrowserBenchmarkTask } from './types.js';

/**
 * Curated live public-web tasks modeled after WebVoyager / Online-Mind2Web.
 * Targets stable, non-authenticated public pages without CAPTCHA walls.
 */
export function buildPublicWebVoyagerSampleTasks(): BrowserBenchmarkTask[] {
  return [
    {
      id: 'public_example_domain',
      family: 'public_live',
      startUrl: 'https://example.com',
      goal: 'Open https://example.com and report the exact main heading and what the page says about using this domain in documentation.',
      grade: ({ summary, hostFacts }) => {
        const visited = (hostFacts?.visitedOrigins ?? []).includes('https://example.com');
        const hasHeading = /Example Domain/i.test(summary);
        return { passed: visited && hasHeading, reason: `visited=${visited}, heading=${hasHeading}` };
      },
    },
    {
      id: 'public_wikipedia_ts',
      family: 'public_live',
      startUrl: 'https://en.wikipedia.org/wiki/TypeScript',
      goal: 'Open https://en.wikipedia.org/wiki/TypeScript and report who designed/developed TypeScript and what year it first appeared.',
      grade: ({ summary, hostFacts }) => {
        const visited = (hostFacts?.visitedOrigins ?? []).some((o) => o.includes('wikipedia.org'));
        const hasMicrosoft = /Microsoft/i.test(summary);
        const hasYear = /2012/.test(summary);
        return { passed: visited && hasMicrosoft && hasYear, reason: `visited=${visited}, microsoft=${hasMicrosoft}, year2012=${hasYear}` };
      },
    },
    {
      id: 'public_httpbin_forms',
      family: 'public_live',
      startUrl: 'https://httpbin.org/forms/post',
      goal: 'Open https://httpbin.org/forms/post, fill Customer name as "Ada Lovelace", select Medium pizza size, submit the order form, and report the echoed custname and size from the response page.',
      grade: ({ summary, hostFacts }) => {
        const visited = (hostFacts?.visitedOrigins ?? []).some((o) => o.includes('httpbin.org'));
        const hasName = /Ada Lovelace/i.test(summary);
        const hasSize = /medium/i.test(summary);
        return { passed: visited && hasName && hasSize, reason: `visited=${visited}, name=${hasName}, size=${hasSize}` };
      },
    },
  ];
}

/**
 * Load an official WebVoyager or Online-Mind2Web JSONL dataset file.
 * Supports:
 * - WebVoyager: `{ id, web_name, web, ques, answer? }`
 * - Online-Mind2Web: `{ task_id, website, confirmed_task, reference_answer? }`
 * - Generic: `{ id, goal, startUrl?, expectedRegex? }`
 */
export function loadExternalJsonlTasks(filePath: string): BrowserBenchmarkTask[] {
  const raw = readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.map((line, index) => {
    const row = JSON.parse(line) as Record<string, unknown>;
    const id = String(row.id ?? row.task_id ?? `external_${index + 1}`);
    const startUrl = typeof row.web === 'string'
      ? row.web
      : typeof row.website === 'string'
        ? row.website
        : typeof row.startUrl === 'string'
          ? row.startUrl
          : undefined;
    const question = String(row.ques ?? row.confirmed_task ?? row.goal ?? '');
    const goal = startUrl && !question.includes(startUrl)
      ? `Start at ${startUrl}. ${question}`
      : question;
    const expectedRegex = typeof row.expectedRegex === 'string' ? new RegExp(row.expectedRegex, 'i') : undefined;
    const referenceRubric = typeof row.answer === 'string'
      ? row.answer
      : typeof row.reference_answer === 'string'
        ? row.reference_answer
        : undefined;

    const tags: string[] = [];
    if (typeof row.slice === 'string' && row.slice.trim()) tags.push(row.slice.trim());
    if (Array.isArray(row.tags)) {
      for (const t of row.tags) {
        if (typeof t === 'string' && t.trim() && !tags.includes(t.trim())) tags.push(t.trim());
      }
    }

    return {
      id,
      family: 'public_live',
      ...(tags.length > 0 ? { tags } : {}),
      startUrl,
      goal,
      referenceRubric,
      ...(expectedRegex ? {
        grade: ({ summary }) => ({
          passed: expectedRegex.test(summary),
          reason: `regex(${expectedRegex.source})=${expectedRegex.test(summary)}`,
        }),
      } : {}),
    };
  });
}
