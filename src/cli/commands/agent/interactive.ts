/**
 * Interactive chat mode for agent command
 */

import type { Interface as _Interface } from 'readline';
import type { AgentService } from '../../../agent/index.js';
import { maybePrintStarPrompt, recordCompletedConversationTurn } from '../../../infra/star-prompt.js';
import { getSessionIndex } from '../../utils/session.js';
import { listSessions } from './sessions.js';
import { renderStreamToTerminal } from './stream-renderer.js';

export interface InteractiveOptions {
  workspace: string;
  conversationId: string;
  continuingSession: boolean;
}

/**
 * Start interactive chat mode
 */
export async function startInteractiveChat(
  agent: AgentService,
  options: InteractiveOptions
): Promise<void> {
  const { conversationId: initialConversationId, continuingSession } = options;
  
  let conversationId = initialConversationId;

  if (continuingSession) {
    console.log('🧠 Interactive chat mode - Continuing session\n');
  } else {
    console.log('🧠 Interactive chat mode (Ctrl+C to exit)\n');
  }

  const readline = await import('readline');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });

  rl.on('line', async (input) => {
    const trimmed = input.trim();
    
    // Handle special commands
    if (trimmed === ':sessions' || trimmed === ':list') {
      rl.pause();
      await listSessions();
      rl.resume();
      rl.prompt();
      return;
    }
    
    if (trimmed.startsWith(':session ')) {
      const newConversationId = trimmed.slice(9).trim();
      const manager = await getSessionIndex();
      const session = await manager.getSessionMetadata(newConversationId);
      if (session) {
        conversationId = newConversationId;
        console.log(`🔄 Switched to session: ${conversationId}\n`);
      } else {
        console.log(`❌ Session not found: ${newConversationId}\n`);
      }
      rl.prompt();
      return;
    }

    if (trimmed === ':help') {
      printHelp();
      rl.prompt();
      return;
    }

    if (trimmed === ':quit' || trimmed === ':exit') {
      rl.close();
      return;
    }

    if (!trimmed) {
      rl.prompt();
      return;
    }

    rl.pause();
    try {
      const response = await renderStreamToTerminal(agent, input, conversationId);
      if (response.trim()) recordCompletedConversationTurn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`\n❌ Error: ${msg}`);
    } finally {
      rl.resume();
      rl.prompt();
    }
  });

  rl.on('close', () => {
    console.log('\n👋 Goodbye!');
    maybePrintStarPrompt();
    process.exit(0);
  });

  rl.setPrompt('You: ');
  rl.prompt();
}

function printHelp(): void {
  console.log(`
📖 Available commands:
  :sessions, :list    - List available sessions
  :session <key>     - Switch to another session
  :quit, :exit       - Exit interactive mode
  :help              - Show this help
`);
}
