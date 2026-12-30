import type {
  AfterToolCallContext,
  AfterToolCallResult,
  AgentTurnContext,
  BeforeToolCallContext,
  BeforeToolCallResult,
} from '@earendil-works/pi-agent-core';

export interface AfterToolCallPolicyResult extends AfterToolCallResult {
  /** Optional host-injected guidance appended to the tool result before the next model request. */
  appendText?: string;
}

export interface ToolLoopSignal {
  toolName: string;
  streak: number;
  alternating: boolean;
}

export interface AgentTurnPolicy {
  reset(): void;
  beforeToolCall(
    context: BeforeToolCallContext,
    signal?: AbortSignal,
  ): Promise<BeforeToolCallResult | undefined>;
  afterToolCall(context: AfterToolCallContext): Promise<AfterToolCallPolicyResult | undefined>;
  shouldStopAfterTurn(context: AgentTurnContext): boolean;
  /** One bounded continuation requested by a policy, e.g. a budget handoff. */
  takeContinuationMessage?(): string | undefined;
  /** Recheck limits at dispatch, including requests made by recovery paths. */
  beforeModelRequest?(signal?: AbortSignal): string | undefined;
  /** Optional host-synthesized reply when the turn succeeded with empty assistant text. */
  resolveFallbackAssistantText?(): string | undefined;
  /** Notify policies when repeated no-progress tool loops are detected. */
  onToolLoopDetected?(signal: ToolLoopSignal): void;
  stopReason?(): 'completed' | 'limit';
  /** Specific diagnostic reason when this policy stopped execution due to a limit. */
  stopMessage?(): string | undefined;
}

type ToolLimit = { id: string; maxCalls: number };

/** Keep both the gateway's aggregate budget and any narrower operation policy. */
export function toolPolicyIds(toolName: string, args: unknown): string[] {
  if (toolName === 'xopc_settings' || toolName === 'xopc_agent') return ['xopc_use', toolName];
  const ref = (args as { toolRef?: unknown } | undefined)?.toolRef;
  return toolName === 'xopc_tool_execute' && typeof ref === 'string' && ref && ref !== toolName
    ? [toolName, ref] : [toolName];
}

export interface AgentTurnPolicyOptions {
  maxTurns?: number;
  maxToolFailures?: number;
  resolveToolLimit?: (
    toolName: string,
    args: unknown,
  ) => ToolLimit | ToolLimit[] | undefined;
  authorizeToolCall?: (
    context: BeforeToolCallContext,
    signal?: AbortSignal,
  ) => Promise<BeforeToolCallResult | undefined>;
}

/** One user-visible run policy. A fresh instance is created for every embedded run. */
export function createAgentTurnPolicy(options: AgentTurnPolicyOptions): AgentTurnPolicy {
  const toolCalls = new Map<string, number>();
  let toolFailures = 0;
  let assistantTurns = 0;
  let limitReason: string | undefined;

  return {
    reset() {
      toolCalls.clear();
      toolFailures = 0;
      assistantTurns = 0;
      limitReason = undefined;
    },

    async beforeToolCall(context, signal) {
      signal?.throwIfAborted();
      const limits = options.resolveToolLimit?.(context.toolCall.name, context.args) ?? [];
      for (const limit of Array.isArray(limits) ? limits : [limits]) {
        const count = (toolCalls.get(limit.id) ?? 0) + 1;
        toolCalls.set(limit.id, count);
        if (count > limit.maxCalls) {
          limitReason = `${limit.id} exceeded its per-turn call limit (${count}/${limit.maxCalls}).`;
          return { block: true, terminate: true, reason: limitReason };
        }
      }
      const decision = await options.authorizeToolCall?.(context, signal);
      if (decision?.block) {
        if (decision.terminate && decision.reason) limitReason ??= decision.reason;
        return decision;
      }
      return undefined;
    },

    async afterToolCall(context) {
      if (context.isError) toolFailures += 1;
      return undefined;
    },

    shouldStopAfterTurn(_context) {
      assistantTurns += 1;
      if (options.maxTurns && assistantTurns >= options.maxTurns) {
        limitReason = `Maximum turns per run reached (${assistantTurns}/${options.maxTurns}).`;
        return true;
      }
      if (options.maxToolFailures && toolFailures >= options.maxToolFailures) {
        limitReason = `Maximum tool failures per turn reached (${toolFailures}/${options.maxToolFailures}).`;
        return true;
      }
      return false;
    },

    stopReason() {
      return limitReason ? 'limit' : 'completed';
    },

    stopMessage() {
      return limitReason;
    },
  };
}

/** Compose multiple turn policies sequentially while preserving optional lifecycle hooks. */
export function composeAgentTurnPolicies(...policies: ReadonlyArray<AgentTurnPolicy | undefined>): AgentTurnPolicy {
  const active = policies.filter((policy): policy is AgentTurnPolicy => Boolean(policy));
  if (active.length === 1) return active[0]!;
  let stoppedByLimit = false;
  return {
    reset() {
      stoppedByLimit = false;
      for (const policy of active) policy.reset();
    },
    beforeModelRequest(signal) {
      for (const policy of active) {
        const stop = policy.beforeModelRequest?.(signal);
        if (stop) {
          stoppedByLimit = true;
          return stop;
        }
      }
      return undefined;
    },
    async beforeToolCall(context, signal) {
      for (const policy of active) {
        const decision = await policy.beforeToolCall(context, signal);
        if (decision?.block) {
          if (decision.terminate) stoppedByLimit = true;
          return decision;
        }
      }
      return undefined;
    },
    async afterToolCall(context) {
      const appended: string[] = [];
      for (const policy of active) {
        const result = await policy.afterToolCall(context);
        if (result && typeof result === 'object' && result.appendText?.trim()) {
          appended.push(result.appendText.trim());
        }
      }
      return appended.length > 0 ? { appendText: appended.join('\n\n') } : undefined;
    },
    shouldStopAfterTurn(context) {
      let stopped = false;
      for (const policy of active) {
        if (policy.shouldStopAfterTurn(context)) {
          stopped = true;
          if (policy.stopReason?.() !== 'completed') {
            stoppedByLimit = true;
          }
        }
      }
      return stopped;
    },
    takeContinuationMessage() {
      for (const policy of active) {
        const message = policy.takeContinuationMessage?.();
        if (message) return message;
      }
      return undefined;
    },
    resolveFallbackAssistantText() {
      for (const policy of active) {
        const text = policy.resolveFallbackAssistantText?.();
        if (text?.trim()) return text;
      }
      return undefined;
    },
    onToolLoopDetected(signal) {
      for (const policy of active) {
        policy.onToolLoopDetected?.(signal);
      }
    },
    stopReason() {
      if (stoppedByLimit) return 'limit';
      for (const policy of active) {
        if (policy.stopReason?.() === 'limit') return 'limit';
      }
      return 'completed';
    },
    stopMessage() {
      for (const policy of active) {
        const message = policy.stopMessage?.();
        if (message?.trim()) return message.trim();
      }
      return undefined;
    },
  };
}
