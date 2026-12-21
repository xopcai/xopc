import AdmZip from 'adm-zip';
import { describe, expect, it } from 'vitest';

import {
  clampStoreToolPolicies,
  extractAndValidateAgentBlueprint,
} from '../store-service.js';

function makeZip(files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.from(content, 'utf8'));
  }
  return zip.toBuffer();
}

describe('clampStoreToolPolicies', () => {
  it('allows narrowing global policies and prevents escalating deny/ask or sensitive tools', () => {
    const clamped = clampStoreToolPolicies(
      {
        read_file: { mode: 'allow' },
        write_file: { mode: 'deny' },
        exec_command: { mode: 'allow' },
        browser_use: { mode: 'allow' },
        browser: { mode: 'allow' },
        send_message: { mode: 'ask' },
      },
      {
        exec_command: { mode: 'deny' },
        send_message: { mode: 'deny' },
      },
    );

    expect(clamped?.write_file?.mode).toBe('deny');
    // exec_command and send_message were deny globally, so cannot be relaxed (and unchanged entries are omitted).
    expect(clamped?.exec_command).toBeUndefined();
    expect(clamped?.send_message).toBeUndefined();
    // Sensitive tool not configured globally is clamped from allow -> ask.
    expect(clamped?.browser?.mode).toBe('ask');
    expect(clamped?.browser_use?.mode).toBe('ask');
    // Non-sensitive tool remains allow.
    expect(clamped?.read_file?.mode).toBe('allow');
  });
});

describe('extractAndValidateAgentBlueprint', () => {
  const baseManifest = {
    schemaVersion: 1,
    slug: 'pr-reviewer',
    version: '1.0.0',
    category: 'engineering',
    categories: ['engineering', 'official'],
    profile: { name: 'PR Reviewer', description: 'Code reviewer', creature: 'reviewer' },
    toolGuidance: {
      toolAllowlist: ['read_file', 'grep'],
      suggestedToolPolicies: { write_file: { mode: 'deny' } },
    },
    routines: [
      {
        id: 'weekday-digest',
        name: 'Weekday Digest',
        trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * 1-5' } },
        instruction: 'Summarize open PRs',
        safety: { mode: 'suggest_only' },
        enabled: false,
      },
    ],
  };

  it('extracts valid declarative blueprints including profile files, bundled skills, and safe SVG', () => {
    const zip = makeZip({
      'xopc.agent.json': JSON.stringify(baseManifest),
      'profile/SOUL.md': '# SOUL\nBe sharp and evidence-first.\n',
      'profile/TOOLS.md': '# TOOLS\nRead before suggesting.\n',
      'skills/diff-audit/SKILL.md': '---\nname: diff-audit\ndescription: Audit diffs\n---\nCheck edge cases.\n',
      'assets/avatar.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64"/></svg>',
    });

    const parsed = extractAndValidateAgentBlueprint(zip, 'pr-reviewer');
    expect(parsed.slug).toBe('pr-reviewer');
    expect(parsed.profile.name).toBe('PR Reviewer');
    expect(parsed.profileFiles['SOUL.md']).toContain('evidence-first');
    expect(parsed.bundledSkills).toHaveLength(1);
    expect(parsed.bundledSkills[0]?.relativePath).toBe('diff-audit/SKILL.md');
    expect(parsed.routines).toHaveLength(1);
    expect(parsed.routines[0]?.enabled).toBe(false);
    expect(parsed.avatarAsset?.ext).toBe('svg');
  });

  it('rejects scripts, enabled routines, auto_apply safety, and unsafe SVG', () => {
    expect(() =>
      extractAndValidateAgentBlueprint(
        makeZip({
          'xopc.agent.json': JSON.stringify(baseManifest),
          'profile/SOUL.md': '# SOUL\nok',
          'evil.js': 'process.exit(1)',
        }),
        'pr-reviewer',
      ),
    ).toThrow(/disallowed file/i);

    expect(() =>
      extractAndValidateAgentBlueprint(
        makeZip({
          'xopc.agent.json': JSON.stringify({
            ...baseManifest,
            routines: [{ ...baseManifest.routines[0], enabled: true }],
          }),
          'profile/SOUL.md': '# SOUL\nok',
        }),
        'pr-reviewer',
      ),
    ).toThrow(/enabled: false/i);

    expect(() =>
      extractAndValidateAgentBlueprint(
        makeZip({
          'xopc.agent.json': JSON.stringify({
            ...baseManifest,
            routines: [{ ...baseManifest.routines[0], safety: { mode: 'auto_apply' } }],
          }),
          'profile/SOUL.md': '# SOUL\nok',
        }),
        'pr-reviewer',
      ),
    ).toThrow(/auto_apply/i);

    expect(() =>
      extractAndValidateAgentBlueprint(
        makeZip({
          'xopc.agent.json': JSON.stringify(baseManifest),
          'profile/SOUL.md': '# SOUL\nok',
          'assets/avatar.svg': '<svg><script>alert(1)</script></svg>',
        }),
        'pr-reviewer',
      ),
    ).toThrow(/safety validation/i);
  });

  it('extracts localizations from xopc.agent.json', () => {
    const bp = extractAndValidateAgentBlueprint(
      makeZip({
        'xopc.agent.json': JSON.stringify({
          ...baseManifest,
          localizations: {
            en: { displayName: 'PR Reviewer', description: 'Reviews pull requests' },
            'zh-CN': { displayName: 'PR 审查专家', description: '围绕正确性与回归风险审查 PR' },
          },
        }),
        'profile/SOUL.md': '# SOUL\nok',
      }),
      'pr-reviewer',
    );
    expect(bp.localizations).toEqual({
      en: { displayName: 'PR Reviewer', description: 'Reviews pull requests' },
      'zh-CN': { displayName: 'PR 审查专家', description: '围绕正确性与回归风险审查 PR' },
    });
  });
});
