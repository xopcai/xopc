import { readFileSync } from 'node:fs';

/** Keep inline and on-demand configuration guidance in sync. */
export const candidateGuide = readFileSync('skills/tools/configure-xopc/SKILL.md', 'utf8')
  .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
