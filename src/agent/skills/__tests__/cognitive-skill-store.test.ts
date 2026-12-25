import { describe, expect, it } from 'vitest';

import {
  InMemoryCognitiveSkillStore,
  createSkillLoader,
  loadSkills,
  runWithCognitiveSkillStore,
} from '../index.js';

describe('CognitiveSkillStore (diskless Cloud Brain skills)', () => {
  it('loads, prioritizes, and formats skills entirely in memory with tenant isolation', async () => {
    const tenantAStore = new InMemoryCognitiveSkillStore([
      {
        name: 'data-analyst',
        originId: 'bundled',
        scope: 'builtin',
        priority: 200,
        rawContent: '---\nname: data-analyst\ndescription: Base builtin data analyst skill.\n---\n# Base Analyst\nUse standard charts.',
      },
      {
        name: 'data-analyst',
        originId: 'xopc-global',
        scope: 'global',
        priority: 400,
        category: 'analytics',
        rawContent: '---\nname: data-analyst\ndescription: Tenant A custom financial analyst skill.\n---\n# Financial Analyst\nUse GAAP metrics.',
      },
    ]);

    const tenantBStore = new InMemoryCognitiveSkillStore([
      {
        name: 'code-reviewer',
        originId: 'xopc-global',
        scope: 'global',
        priority: 400,
        rawContent: '---\nname: code-reviewer\ndescription: Tenant B strict security code reviewer.\n---\n# Security Review\nCheck OWASP top 10.',
      },
    ]);

    const [resA, resB] = await Promise.all([
      Promise.resolve().then(() =>
        runWithCognitiveSkillStore(tenantAStore, () => {
          const loader = createSkillLoader({ agentId: 'tenant-a-main' });
          return loader.load();
        }),
      ),
      Promise.resolve().then(() =>
        runWithCognitiveSkillStore(tenantBStore, () => loadSkills({ agentId: 'tenant-b-main' })),
      ),
    ]);

    expect(resA.skills).toHaveLength(1);
    expect(resA.skills[0]?.name).toBe('data-analyst');
    expect(resA.skills[0]?.description).toBe('Tenant A custom financial analyst skill.');
    expect(resA.skills[0]?.category).toBe('analytics');
    expect(resA.diagnostics.some(d => d.type === 'collision' && d.skillName === 'data-analyst')).toBe(true);
    expect(resA.prompt).toContain('data-analyst');
    expect(resA.prompt).not.toContain('code-reviewer');

    expect(resB.skills).toHaveLength(1);
    expect(resB.skills[0]?.name).toBe('code-reviewer');
    expect(resB.prompt).toContain('Tenant B strict security code reviewer.');
    expect(resB.prompt).not.toContain('data-analyst');
  });
});
