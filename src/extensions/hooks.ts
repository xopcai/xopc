/**
 * Extension Hook System
 */

import type {
  ExtensionHookEvent,
  ExtensionHookHandler,
  HookAgentContext as HookContext,
  AgentMessage,
  BeforeAgentStartContext,
  BeforeToolCallContext,
  BeforeToolCallResult,
  MessageSendingContext,
  MessageSendingResult,
  MessageSentContext,
} from './types/hooks.js';

import { ExtensionRegistryImpl as ExtensionRegistry } from './extension-registry-impl.js';
import { HOOK_EXECUTION_MODES } from './types/hooks.js';

const DEFAULT_HOOK_TIMEOUT_MS = 15_000;

// ============================================================================
// Hook Runner Options
// ============================================================================

export interface HookRunnerOptions {
  catchErrors?: boolean;
  timeoutMs?: number;
  logger?: HookLogger;
}

export interface HookLogger {
  debug?: (message: string) => void;
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

// ============================================================================
// Extension Hook Runner
// ============================================================================

export class ExtensionHookRunner {
  private registry: ExtensionRegistry;
  private options: Required<Pick<HookRunnerOptions, 'catchErrors' | 'timeoutMs'>> & Pick<HookRunnerOptions, 'logger'>;

  constructor(registry: ExtensionRegistry, options?: HookRunnerOptions) {
    this.registry = registry;
    this.options = {
      catchErrors: options?.catchErrors ?? true,
      timeoutMs: options?.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
      logger: options?.logger,
    };
  }

  getRegistry(): ExtensionRegistry {
    return this.registry;
  }

  private async invokeHandler(
    event: ExtensionHookEvent,
    handler: ExtensionHookHandler,
    eventData: unknown,
    context: HookContext,
  ): Promise<unknown> {
    const owner = this.registry.getHookOwner(event, handler);
    const label = owner ? `Hook "${event}" (${owner})` : `Hook "${event}"`;
    return runWithTimeout(
      Promise.resolve().then(() => handler(eventData as never, context)),
      this.options.timeoutMs,
      label,
    );
  }

  private formatHookError(event: ExtensionHookEvent, handler: ExtensionHookHandler, error: unknown): string {
    const owner = this.registry.getHookOwner(event, handler);
    const detail = error instanceof Error ? error.message : String(error);
    return owner ? `[${owner}] ${event}: ${detail}` : `${event}: ${detail}`;
  }

  async runHooks<K extends ExtensionHookEvent>(
    event: K,
    eventData: unknown,
    context: HookContext,
  ): Promise<{ success: boolean; results: unknown[] }> {
    const handlers = this.registry.getHooks(event);
    const results: unknown[] = [];

    for (const handler of handlers) {
      try {
        const result = await this.invokeHandler(event, handler, eventData, context);
        results.push({ success: true, result });
      } catch (error) {
        results.push({
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });

        if (!this.options.catchErrors) {
          throw error;
        }

        this.options.logger?.error?.(`Hook error in ${this.formatHookError(event, handler, error)}`);
      }
    }

    return { success: true, results };
  }

  async runHooksWithResult<K extends ExtensionHookEvent>(
    event: K,
    eventData: BeforeAgentStartContext,
    context: HookContext,
  ): Promise<BeforeAgentStartContext> {
    const handlers = this.registry.getHooks(event);
    let modifiedData = { ...eventData };

    for (const handler of handlers) {
      try {
        const result = await this.invokeHandler(event, handler, modifiedData, context);
        if (result && typeof result === 'object') {
          modifiedData = { ...modifiedData, ...(result as Partial<BeforeAgentStartContext>) };
        }
      } catch (error) {
        if (!this.options.catchErrors) {
          throw error;
        }
        this.options.logger?.warn?.(`Hook modification error in ${this.formatHookError(event, handler, error)}`);
      }
    }

    return modifiedData;
  }

  async runBeforeToolCall(
    toolName: string,
    params: Record<string, unknown>,
    context: HookContext,
  ): Promise<{ allowed: boolean; params?: Record<string, unknown>; reason?: string }> {
    let modifiedParams = { ...params };
    const event: BeforeToolCallContext = {
      ...context,
      toolName,
      params: modifiedParams,
      timestamp: new Date(),
    };

    const handlers = this.registry.getHooks('before_tool_call');
    let blocked = false;
    let blockReason: string | undefined;

    for (const handler of handlers) {
      try {
        const result = await this.invokeHandler('before_tool_call', handler, event, context);
        if (result && typeof result === 'object') {
          const typedResult = result as BeforeToolCallResult;
          if (typedResult.block) {
            blocked = true;
            blockReason = typedResult.blockReason;
          }
          if (typedResult.params) {
            modifiedParams = typedResult.params;
            event.params = modifiedParams;
          }
        }
      } catch (error) {
        if (!this.options.catchErrors) {
          throw error;
        }
        this.options.logger?.warn?.(`before_tool_call hook error in ${this.formatHookError('before_tool_call', handler, error)}`);
      }
    }

    if (blocked) {
      return { allowed: false, reason: blockReason };
    }

    return { allowed: true, params: modifiedParams };
  }

  async runMessageSending(
    to: string,
    content: string,
    context: HookContext,
    opts?: { channel?: string },
  ): Promise<{ send: boolean; content?: string; reason?: string }> {
    let modifiedContent = content;
    const event: MessageSendingContext = {
      ...context,
      to,
      content: modifiedContent,
      channel: opts?.channel,
      timestamp: new Date(),
    };

    const handlers = this.registry.getHooks('message_sending');
    let cancelled = false;
    let cancelReason: string | undefined;

    for (const handler of handlers) {
      try {
        const result = await this.invokeHandler('message_sending', handler, event, context);
        if (result && typeof result === 'object') {
          const typedResult = result as MessageSendingResult;
          if (typedResult.cancel) {
            cancelled = true;
            cancelReason = typedResult.cancelReason;
          }
          if (typedResult.content !== undefined) {
            modifiedContent = typedResult.content;
            event.content = modifiedContent;
          }
        }
      } catch (error) {
        if (!this.options.catchErrors) {
          throw error;
        }
        this.options.logger?.warn?.(`message_sending hook error in ${this.formatHookError('message_sending', handler, error)}`);
      }
    }

    if (cancelled) {
      return { send: false, reason: cancelReason };
    }

    return { send: true, content: modifiedContent };
  }

  async runMessageSent(
    to: string,
    content: string,
    success: boolean,
    error: string | undefined,
    context: HookContext,
    opts?: { channel?: string },
  ): Promise<void> {
    const event: MessageSentContext = {
      ...context,
      to,
      content,
      success,
      error,
      channel: opts?.channel,
      timestamp: new Date(),
    };

    const handlers = this.registry.getHooks('message_sent');
    for (const handler of handlers) {
      try {
        await this.invokeHandler('message_sent', handler, event, context);
      } catch (err) {
        if (!this.options.catchErrors) {
          throw err;
        }
        this.options.logger?.warn?.(`message_sent hook error in ${this.formatHookError('message_sent', handler, err)}`);
      }
    }
  }

  async runContextHook(
    messages: AgentMessage[],
    context?: HookContext,
  ): Promise<{ messages: AgentMessage[]; modified: boolean }> {
    const handlers = this.registry.getHooks('context');

    if (handlers.length === 0) {
      return { messages, modified: false };
    }

    let currentMessages = [...messages];
    let modified = false;

    const event = {
      messages: currentMessages,
      timestamp: new Date(),
      ...context,
    };

    for (const handler of handlers) {
      try {
        const result = await this.invokeHandler('context', handler, event, context || {});

        if (result && typeof result === 'object' && 'messages' in result) {
          const typedResult = result as { messages: AgentMessage[] };
          currentMessages = typedResult.messages as AgentMessage[];
          event.messages = currentMessages;
          modified = true;
        }
      } catch (error) {
        if (!this.options.catchErrors) {
          throw error;
        }
        this.options.logger?.warn?.(`context hook error in ${this.formatHookError('context', handler, error)}`);
      }
    }

    return { messages: currentMessages as AgentMessage[], modified };
  }

  async runInputHook(
    text: string,
    images: Array<{ type: string; data: string; mimeType?: string }> | undefined,
    source: string,
    context?: HookContext,
  ): Promise<{
    text: string;
    images: Array<{ type: string; data: string; mimeType?: string }> | undefined;
    action: 'continue' | 'handled';
    skipAgent: boolean;
    response?: string;
  }> {
    const handlers = this.registry.getHooks('input');

    if (handlers.length === 0) {
      return {
        text,
        images,
        action: 'continue',
        skipAgent: false,
      };
    }

    let currentText = text;
    let currentImages = images;

    const event = {
      text: currentText,
      images: currentImages,
      source,
      timestamp: new Date(),
      ...context,
    };

    for (const handler of handlers) {
      try {
        const result = await this.invokeHandler('input', handler, event, context || {});

        if (result && typeof result === 'object') {
          const typedResult = result as {
            action: 'continue' | 'handled' | 'transform';
            text?: string;
            images?: Array<{ type: string; data: string; mimeType?: string }>;
            response?: string;
          };

          if (typedResult.action === 'transform') {
            if (typedResult.text !== undefined) {
              currentText = typedResult.text;
              event.text = currentText;
            }
            if (typedResult.images !== undefined) {
              currentImages = typedResult.images;
              event.images = currentImages;
            }
            continue;
          }

          if (typedResult.action === 'handled') {
            return {
              text: currentText,
              images: currentImages,
              action: 'handled',
              skipAgent: true,
              response: typedResult.response,
            };
          }
        }
      } catch (error) {
        if (!this.options.catchErrors) {
          throw error;
        }
        this.options.logger?.warn?.(`input hook error in ${this.formatHookError('input', handler, error)}`);
      }
    }

    return {
      text: currentText,
      images: currentImages,
      action: 'continue',
      skipAgent: false,
    };
  }

  async runVoidHook<K extends ExtensionHookEvent>(
    hookName: K,
    eventData: unknown,
    context: HookContext,
  ): Promise<void> {
    const handlers = this.registry.getHooks(hookName);
    if (handlers.length === 0) return;

    const settled = await Promise.allSettled(
      handlers.map(async (handler) => {
        try {
          await this.invokeHandler(hookName, handler, eventData, context);
        } catch (error) {
          if (!this.options.catchErrors) {
            throw error;
          }
          this.options.logger?.warn?.(`Void hook error in ${this.formatHookError(hookName, handler, error)}`);
        }
      }),
    );

    if (!this.options.catchErrors) {
      const firstRejected = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected');
      if (firstRejected) throw firstRejected.reason;
    }
  }

  async runModifyingHook<K extends ExtensionHookEvent, R = unknown>(
    hookName: K,
    eventData: unknown,
    context: HookContext,
    merge?: (current: R, next: R) => R,
  ): Promise<R | undefined> {
    const handlers = this.registry.getHooks(hookName);
    if (handlers.length === 0) return undefined;

    let result: R | undefined;

    for (const handler of handlers) {
      try {
        const handlerResult = await this.invokeHandler(hookName, handler, eventData, context);
        if (handlerResult && typeof handlerResult === 'object') {
          if (merge && result) {
            result = merge(result, handlerResult as R);
          } else if (result) {
            result = { ...result, ...(handlerResult as R) };
          } else {
            result = handlerResult as R;
          }
        }
      } catch (error) {
        if (!this.options.catchErrors) {
          throw error;
        }
        this.options.logger?.warn?.(`Modifying hook error in ${this.formatHookError(hookName, handler, error)}`);
      }
    }

    return result;
  }

  async runClaimingHook<K extends ExtensionHookEvent>(
    hookName: K,
    eventData: unknown,
    context: HookContext,
  ): Promise<{ handled: boolean; result?: unknown }> {
    const handlers = this.registry.getHooks(hookName);

    for (const handler of handlers) {
      try {
        const result = await this.invokeHandler(hookName, handler, eventData, context);

        if (result && typeof result === 'object' && 'handled' in result) {
          const typedResult = result as { handled: boolean };
          if (typedResult.handled) {
            return { handled: true, result };
          }
        }
      } catch (error) {
        if (!this.options.catchErrors) {
          throw error;
        }
        this.options.logger?.warn?.(`Claiming hook error in ${this.formatHookError(hookName, handler, error)}`);
      }
    }

    return { handled: false };
  }

  async runHooksByMode<K extends ExtensionHookEvent>(
    hookName: K,
    eventData: unknown,
    context: HookContext,
  ): Promise<{ success: boolean; result?: unknown }> {
    const mode = HOOK_EXECUTION_MODES[hookName];

    switch (mode) {
      case 'void':
        await this.runVoidHook(hookName, eventData, context);
        return { success: true };

      case 'modifying': {
        const modifyingResult = await this.runModifyingHook(hookName, eventData, context);
        return { success: true, result: modifyingResult };
      }

      case 'claiming': {
        const claimingResult = await this.runClaimingHook(hookName, eventData, context);
        return { success: true, result: claimingResult };
      }

      default: {
        const fallbackResult = await this.runHooks(hookName, eventData, context);
        return { success: fallbackResult.success };
      }
    }
  }
}

// ============================================================================
// Hook Utilities
// ============================================================================

export function createHookContext(overrides?: Partial<HookContext>): HookContext {
  return {
    timestamp: new Date(),
    ...overrides,
  };
}

export function isHookEvent(value: string): value is ExtensionHookEvent {
  const hookEvents: ExtensionHookEvent[] = [
    'before_agent_start',
    'agent_end',
    'before_compaction',
    'after_compaction',
    'message_received',
    'message_sending',
    'message_sent',
    'before_tool_call',
    'after_tool_call',
    'session_start',
    'session_end',
    'gateway_start',
    'gateway_stop',
    'context',
    'input',
    'turn_start',
    'turn_end',
    'tool_execution_start',
    'tool_execution_update',
    'tool_execution_end',
    'before_model_resolve',
    'before_prompt_build',
    'llm_input',
    'llm_output',
    'inbound_claim',
    'before_reset',
    'before_message_write',
    'subagent_spawning',
    'subagent_delivery_target',
    'subagent_ended',
    'webchat_turn_complete',
  ];
  return hookEvents.includes(value as ExtensionHookEvent);
}

export type { HookContext };
