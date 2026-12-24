import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { SkillManager } from '../../src/agent/skills/skill-manager.js';
import { createSkillViewTool } from '../../src/agent/tools/skills-tools.js';

/** Load repository skills only, after the worker has isolated its state directory. */
export function evaluationSkills(stateDir: string, workspace: string, skillAllowlist: string[], tools: string[]) {
  writeFileSync(join(stateDir, 'skills.json'), JSON.stringify({
    allowBundled: skillAllowlist,
    load: { sources: { agentsGlobal: { enabled: false } } },
  }), { flag: 'wx' });
  const manager = new SkillManager(workspace, resolve('skills'));
  const registeredToolNames = [...tools, 'skill_view'];
  const context = { skillAllowlist, registeredToolNames };
  const visible = manager.getEnabledSkillsForAgentSession(context);
  for (const name of skillAllowlist) {
    if (!visible.some(skill => skill.source === 'builtin' && skill.name === name)) {
      throw new Error(`Evaluation skill unavailable: ${name}`);
    }
  }
  return {
    tool: createSkillViewTool({ getSkillManager: () => manager, getSkillIndexingContext: () => context }),
    prompt: manager.getPromptForSkillAllowlist(skillAllowlist, registeredToolNames),
  };
}
