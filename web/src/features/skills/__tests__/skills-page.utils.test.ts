import { describe, expect, it } from 'vitest';

import type { SkillDiagnostic } from '../skill.types';
import { displayableSkillDiagnostics, safeHttpUrl } from '../skills-page.utils';

describe('safeHttpUrl', () => {
  it('allows only http and https URLs', () => {
    expect(safeHttpUrl('https://github.com/xopcai/skills')).toBe('https://github.com/xopcai/skills');
    expect(safeHttpUrl('http://localhost:3000/repo')).toBe('http://localhost:3000/repo');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('data:text/html,hi')).toBeNull();
    expect(safeHttpUrl('not a url')).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });
});

describe('displayableSkillDiagnostics', () => {
  it('hides source precedence collisions from the skills page', () => {
    const diagnostics: SkillDiagnostic[] = [
      {
        type: 'collision',
        skillName: 'find-skills',
        message: 'An agents-global skill shadows the bundled skill.',
      },
    ];

    expect(displayableSkillDiagnostics(diagnostics)).toEqual([]);
  });

  it('keeps diagnostics that may require user action', () => {
    const diagnostics: SkillDiagnostic[] = [
      { type: 'warning', message: 'Missing optional dependency.' },
      { type: 'error', message: 'SKILL.md could not be parsed.' },
      { type: 'skipped', message: 'Skill requirements are unmet.' },
    ];

    expect(displayableSkillDiagnostics(diagnostics)).toEqual(diagnostics);
  });
});
