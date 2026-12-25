/**
 * CLI stream renderer for agent events
 *
 * Consumes processDirectStreaming events and renders human-readable
 * thinking summaries, Subject-Verb-Object tool steps, and response tokens.
 */

import type { AgentService } from '../../../agent/index.js';
import { formatCliToolLine } from '../../../agent/messaging/public-tool-status.js';
import { prependEnvelopeTimestamp } from '../../../channels/envelope-timestamp.js';

/** Styled labels for terminal output */
const STYLE = {
  dim: '\x1b[2m',
  reset: '\x1b[0m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
};

function summarizeThinkingSnippet(raw: string): string {
  const line = raw
    .split('\n')
    .map((part) => part.replace(/^#+\s+|\*\*/g, '').trim())
    .find((part) => part.length >= 6);
  if (!line) return '';
  return line.length > 96 ? `${line.slice(0, 95).trimEnd()}…` : line;
}

function extractAssistantMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const rec = block as { type?: unknown; text?: unknown };
      return rec.type === 'text' && typeof rec.text === 'string' ? rec.text : '';
    })
    .join('');
}

/**
 * Consume the processDirectStreaming async generator and render
 * thinking / tool-call / response tokens to stdout.
 *
 * Returns the final aggregated response text, or an empty string if the turn errored.
 */
export async function renderStreamToTerminal(
  agent: AgentService,
  message: string,
  conversationId: string,
): Promise<string> {
  // Prepend envelope timestamp so the model knows the current date/time,
  // matching the behavior of channel pipelines and webchat gateway.
  // Skip for slash commands — parseSlashCommand requires lines starting with '/'.
  const stamped = message.trimStart().startsWith('/')
    ? message
    : prependEnvelopeTimestamp(message);
  const stream = agent.turnDispatcher.processDirectStreaming(
    stamped,
    conversationId,
    { type: 'system', source: 'cli' },
  );

  const showRawThinking = process.env.XOPC_CLI_RAW_THINKING === '1';

  let responseText = '';
  let isFirstTokenInMessage = true;
  let hasVisibleResponse = false;
  let streamedTextForCurrentMessage = false;
  let hadError = false;
  let lastErrorText = '';
  let isInThinking = false;
  let hasThinking = false;
  let thinkingBuffer = '';
  let thinkingStartedAt: number | null = null;
  let lastProgress = '';
  const activeTools = new Map<string, { args: unknown; startedAt: number }>();

  const startThinking = () => {
    if (isInThinking) return;
    isInThinking = true;
    hasThinking = true;
    thinkingStartedAt = Date.now();
    thinkingBuffer = '';
    process.stdout.write(`\n${STYLE.dim}${STYLE.magenta}💭 Thinking…${STYLE.reset}\n`);
  };

  const appendThinking = (content: string) => {
    if (!content) return;
    startThinking();
    thinkingBuffer += content;
    if (showRawThinking) {
      process.stdout.write(`${STYLE.dim}${content}${STYLE.reset}`);
    }
  };

  const flushThinkingSummary = () => {
    if (!isInThinking) return;
    isInThinking = false;
    if (showRawThinking) {
      process.stdout.write('\n');
    } else {
      const elapsedSec = thinkingStartedAt != null
        ? ((Date.now() - thinkingStartedAt) / 1000).toFixed(1)
        : null;
      const snippet = summarizeThinkingSnippet(thinkingBuffer);
      const meta = [snippet, elapsedSec ? `${elapsedSec}s` : ''].filter(Boolean).join(' · ');
      if (meta) {
        process.stdout.write(`${STYLE.dim}   ${meta}${STYLE.reset}\n`);
      }
    }
    thinkingBuffer = '';
    thinkingStartedAt = null;
  };

  const appendResponseText = (content: string) => {
    if (!content) return;
    flushThinkingSummary();
    if (isFirstTokenInMessage) {
      process.stdout.write('\n');
      isFirstTokenInMessage = false;
    }
    process.stdout.write(content);
    responseText += content;
    hasVisibleResponse = true;
  };

  const reportError = (rawMessage: unknown) => {
    flushThinkingSummary();
    hadError = true;
    const text = typeof rawMessage === 'string' && rawMessage.trim()
      ? rawMessage.trim()
      : 'Unknown error';
    if (text === lastErrorText) return;
    lastErrorText = text;
    if (!isFirstTokenInMessage) {
      process.stdout.write('\n');
      isFirstTokenInMessage = true;
    }
    process.stdout.write(`\n${STYLE.red}❌ ${text}${STYLE.reset}\n`);
  };

  for await (const event of stream) {
    switch (event.type) {
      case 'thinking': {
        const content = event.content as string | undefined;
        const status = event.status as string | undefined;
        if (status === 'started') {
          startThinking();
          break;
        }
        if (content) appendThinking(content);
        break;
      }

      case 'message_start': {
        const msg = event.message as { role?: unknown } | undefined;
        if (msg?.role === 'assistant') {
          streamedTextForCurrentMessage = false;
        }
        break;
      }

      case 'message_update': {
        const sub = event.assistantMessageEvent as { type?: unknown; delta?: unknown } | undefined;
        if (!sub || typeof sub !== 'object') break;
        if (sub.type === 'thinking_start') {
          startThinking();
        } else if (sub.type === 'thinking_delta' && typeof sub.delta === 'string') {
          appendThinking(sub.delta);
        } else if (sub.type === 'thinking_end') {
          flushThinkingSummary();
        } else if (sub.type === 'text_delta' && typeof sub.delta === 'string' && sub.delta) {
          streamedTextForCurrentMessage = true;
          appendResponseText(sub.delta);
        }
        break;
      }

      case 'tool_start':
      case 'tool_execution_start': {
        const toolName = event.toolName as string;
        const args = event.args;
        const toolCallId = (event.toolCallId as string | undefined) ?? toolName;

        flushThinkingSummary();
        activeTools.set(toolCallId, { args, startedAt: Date.now() });

        const line = formatCliToolLine(toolName, args, 'start');
        process.stdout.write(`${STYLE.cyan}${line}${STYLE.reset}\n`);
        break;
      }

      case 'tool_end':
      case 'tool_execution_end': {
        const toolName = event.toolName as string;
        const isError = Boolean(event.isError);
        const toolCallId = (event.toolCallId as string | undefined) ?? toolName;
        const active = activeTools.get(toolCallId);
        activeTools.delete(toolCallId);
        const durationMs = active ? Math.max(0, Date.now() - active.startedAt) : undefined;
        const line = formatCliToolLine(toolName, active?.args, isError ? 'error' : 'done', durationMs);

        if (isError) {
          process.stdout.write(`${STYLE.red}   ${line}${STYLE.reset}\n`);
        } else {
          process.stdout.write(`${STYLE.green}   ${line}${STYLE.reset}\n`);
        }
        break;
      }

      case 'token': {
        const content = event.content as string;
        if (!content) break;
        streamedTextForCurrentMessage = true;
        appendResponseText(content);
        break;
      }

      case 'message_end': {
        flushThinkingSummary();
        const msg = event.message as {
          role?: unknown;
          content?: unknown;
          stopReason?: unknown;
          errorMessage?: unknown;
        } | undefined;
        if (msg?.role === 'assistant') {
          if (msg.stopReason === 'error') {
            reportError(msg.errorMessage);
          } else if (!streamedTextForCurrentMessage) {
            const finalText = extractAssistantMessageText(msg.content);
            if (finalText) appendResponseText(finalText);
          }
        }
        if (!isFirstTokenInMessage) {
          process.stdout.write('\n');
          isFirstTokenInMessage = true;
        }
        streamedTextForCurrentMessage = false;
        break;
      }

      case 'error': {
        reportError(event.content ?? event.message);
        break;
      }

      case 'progress': {
        const progressMsg = typeof event.message === 'string' ? event.message.trim() : '';
        if (progressMsg && progressMsg !== lastProgress && !hasVisibleResponse) {
          lastProgress = progressMsg;
          process.stdout.write(`${STYLE.dim}· ${progressMsg}${STYLE.reset}\n`);
        }
        break;
      }

      default:
        break;
    }
  }

  flushThinkingSummary();

  if (!isFirstTokenInMessage) {
    process.stdout.write('\n');
  }

  if (!hasVisibleResponse && !hasThinking && !hadError) {
    process.stdout.write('\n(no response)\n');
  }

  return hadError ? '' : responseText;
}
