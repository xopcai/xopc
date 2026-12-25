import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadSkills } from '../index.js';

const bundledSkillsDir = join(process.cwd(), 'skills');

describe('bundled capability packs', () => {
  const isolatedStateDir = mkdtempSync(join(tmpdir(), 'xopc-bundled-packs-'));
  let previousStateDir: string | undefined;

  beforeAll(() => {
    previousStateDir = process.env.XOPC_STATE_DIR;
    process.env.XOPC_STATE_DIR = isolatedStateDir;
  });

  afterAll(() => {
    if (previousStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = previousStateDir;
    rmSync(isolatedStateDir, { recursive: true, force: true });
  });

  it('loads the approved built-in packs with their intended tool gates', () => {
    const result = loadSkills({
      builtinDir: bundledSkillsDir,
      agentsDir: join(isolatedStateDir, 'agents-skills'),
    });
    const byName = new Map(result.skills.map((skill) => [skill.name, skill]));

    expect([...byName.keys()]).toEqual(expect.arrayContaining([
      'build-xopc-local-app',
      'chat-charts',
      'configure-xopc',
      'define-task',
      'design-agent',
      'doc-coauthoring',
      'docx',
      'find-skills',
      'pdf',
      'pptx',
      'workspace-brief',
      'xlsx',
    ]));
    expect(byName.get('configure-xopc')?.toolConditions?.requiresTools).toEqual(['xopc_use']);
    expect(byName.get('design-agent')?.toolConditions?.requiresTools).toEqual(['xopc_agent']);
    expect(byName.get('design-agent')?.description.length).toBeLessThanOrEqual(150);
    expect(byName.get('workspace-brief')?.toolConditions?.requiresTools).toEqual([
      'read_file',
      'list_dir',
    ]);
    expect(byName.get('workspace-brief')?.disableModelInvocation).toBe(false);
    expect(byName.get('workspace-brief')?.description.length).toBeLessThanOrEqual(140);
    expect(byName.get('pdf')?.toolConditions?.requiresTools).toEqual([
      'read_file',
      'write_file',
      'exec_command',
    ]);
    expect(byName.get('define-task')?.toolConditions?.requiresTools).toEqual([
      'xopc_use',
    ]);
    expect(byName.get('xlsx')?.toolConditions?.requiresTools).toEqual([
      'read_file',
      'write_file',
      'exec_command',
    ]);
    expect(byName.get('find-skills')?.toolConditions?.requiresTools).toEqual([
      'skills_list',
    ]);
    expect(byName.get('build-xopc-local-app')?.metadata.xopc?.activatesCapabilities).toEqual([
      'extension-authoring',
    ]);
    for (const removed of [
      'algorithmic-art',
      'design-recurring-work',
      'diagnose',
      'frontend-design',
      'github',
      'summarize',
      'tdd',
      'theme-factory',
      'webapp-testing',
    ]) {
      expect(byName.has(removed)).toBe(false);
    }
  });

  it('ships a provenance notice without restricted reference material', () => {
    const notice = join(bundledSkillsDir, 'THIRD_PARTY_NOTICES.md');

    expect(existsSync(notice)).toBe(true);
    expect(readFileSync(notice, 'utf8')).toContain('clean-room');
    expect(existsSync(join(bundledSkillsDir, 'documents/xlsx/LICENSE.txt'))).toBe(false);
  });

  it('ships executable resources and references alongside the capability packs', () => {
    const resources = [
      'documents/pdf/scripts/inspect_pdf.py',
      'documents/pdf/scripts/render_pdf.py',
      'documents/docx/scripts/inspect_ooxml.py',
      'documents/docx/scripts/render_docx.py',
      'documents/pptx/scripts/inspect_ooxml.py',
      'documents/pptx/scripts/render_pptx.py',
      'documents/xlsx/scripts/inspect_xlsx.py',
      'documents/xlsx/scripts/render_xlsx.py',
      'documents/xlsx/references/qa-checklist.md',
      'engineering/define-task/references/task-contract-rubric.md',
      'tools/workspace-brief/references/deep-profile.md',
      'tools/workspace-brief/references/pkm-and-exports.md',
    ];

    for (const resource of resources) {
      expect(existsSync(join(bundledSkillsDir, resource))).toBe(true);
    }
  });
});
