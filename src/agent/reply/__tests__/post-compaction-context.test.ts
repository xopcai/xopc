import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  buildCodingPostCompactionSnapshot,
  extractSections,
  readPostCompactionContextFromAgentsMd,
} from '../post-compaction-context.js';

const SAMPLE_AGENTS = `# AGENTS

## Session Startup

Use runtime context first.

## Red Lines

Never exfiltrate data.

## Every Session

Read SOUL.md manually.
`;

describe('post-compaction-context', () => {
  it('extracts Session Startup and Red Lines only by default', () => {
    const found: string[] = [];
    const sections = extractSections(
      SAMPLE_AGENTS,
      ['Session Startup', 'Red Lines'],
      found,
    );
    expect(found).toEqual(['Session Startup', 'Red Lines']);
    expect(sections.join('\n')).toContain('Use runtime context first');
    expect(sections.join('\n')).not.toContain('Read SOUL.md manually');
  });

  it('does not fall back to Every Session when defaults missing', () => {
    const agentsWithoutStartup = `# AGENTS\n\n## Every Session\n\nRead files.\n`;
    const result = readPostCompactionContextFromAgentsMd(agentsWithoutStartup, {});
    expect(result).toBeNull();
  });

  it('uses the fixed default post-compaction sections', () => {
    const result = readPostCompactionContextFromAgentsMd(SAMPLE_AGENTS, {});
    expect(result).toContain('Session Startup');
    expect(result).toContain('Red Lines');
  });

  it('uses configured post-compaction sections instead of the defaults', () => {
    const result = readPostCompactionContextFromAgentsMd(SAMPLE_AGENTS, {
      sectionNames: ['Every Session'],
    });
    expect(result).toContain('Every Session');
    expect(result).toContain('Read SOUL.md manually');
    expect(result).not.toContain('Use runtime context first');
  });

  it('bounds injected context after resolving configured sections', () => {
    const result = readPostCompactionContextFromAgentsMd(SAMPLE_AGENTS, {
      sectionNames: ['Every Session'],
      maxContextChars: 20,
    });
    expect(result).toContain('...[truncated]...');
    expect(result).not.toContain('Read SOUL.md manually');
  });

  it('builds a live coding workspace state anchor with modified files, checkpoints, and failing checks', () => {
    const repo = mkdtempSync(join(tmpdir(), 'xopc-compact-anchor-'));
    try {
      execFileSync('git', ['init'], { cwd: repo });
      writeFileSync(join(repo, 'feature.ts'), 'export const x = 1;\n');
      const anchor = buildCodingPostCompactionSnapshot({
        workspace: repo,
        checkpointIds: ['cp_12345678'],
        failedChecks: ['pnpm vitest run src/feature.test.ts'],
        testIntegrityWarnings: ['Added 1 skipped test in src/feature.test.ts'],
      });
      expect(anchor).toContain('[Coding workspace state anchor]');
      expect(anchor).toContain('feature.ts');
      expect(anchor).toContain('cp_12345678');
      expect(anchor).toContain('pnpm vitest run src/feature.test.ts');
      expect(anchor).toContain('Test integrity alerts');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
