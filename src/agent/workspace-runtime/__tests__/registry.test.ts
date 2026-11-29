import { describe, expect, it } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import type { AgentEntry } from '../../../agent-config/index.js';
import { ConfigSchema } from '../../../config/schema.js';
import { WorkspaceRuntimeRegistry } from '../registry.js';

function agent(id: string): AgentEntry {
  return {
    id,
    enabled: true,
    profile: { name: id },
    workspace: '/shared',
  };
}

describe('WorkspaceRuntimeRegistry', () => {
  it('isolates skill and prompt runtimes per agent even when sharing a workspace', async () => {
    initializeTestAgentCatalog({
      agents: [agent('main'), agent('research')],
    });
    const config = ConfigSchema.parse({});
    const registry = new WorkspaceRuntimeRegistry({
      getConfig: () => config,
      bundledSkillsDir: '/tmp/xopc-test-bundled-skills',
    });

    try {
      const main = registry.getOrCreate('/shared', 'main');
      const research = registry.getOrCreate('/shared', 'research');

      expect(main).not.toBe(research);
      expect(registry.getOrCreate('/shared', 'main')).toBe(main);
      expect(main.skillManager).not.toBe(research.skillManager);
    } finally {
      await registry.clearAll();
    }
  });
});
