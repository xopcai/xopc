import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandRegistry } from '../registry.js';
import type { CommandContext } from '../types.js';

vi.mock('../../personal-agent/repository.js', () => ({
  isPersonalConversation: (id: string) => id === 'personal-conversation',
}));

const context = (conversationId: string) => ({ conversationId, isGroup: false }) as CommandContext;

describe('Personal AI commands', () => {
  let registry: CommandRegistry;
  beforeEach(() => { registry = new CommandRegistry(); });

  it.each(['model', 'skill', 'abort'])('executes /%s and its aliases uniformly in Personal AI', async name => {
    const handler = vi.fn(async () => ({ content: 'ok', success: true }));
    registry.register({ id: `test.${name}`, name, aliases: ['alias'], category: 'system', scope: ['global'], description: name, handler });
    for (const command of [name, 'alias']) {
      expect(await registry.execute(command, context('personal-conversation'))).toMatchObject({ success: true, content: 'ok' });
    }
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
