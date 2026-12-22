import { randomUUID } from 'node:crypto';
import { getExecutionAuthority } from '../infra/execution-authority.js';

import type { AssistantMessage, AssistantMessageEventStream } from '@earendil-works/pi-ai/compat';

import { startObservation, storeDebugBlob, type Observation } from '../observability/runtime.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { finishAiUsageEvent, insertAiUsageEvent } from '../storage/sqlite/ai-usage-repository.js';
import { createLogger } from '../utils/logger.js';
import { classifyCostSource, dollarsToMicrousd, pricingSnapshot } from './cost.js';
import { resolveAiUsageScenario } from './scenario-registry.js';
import type { AiUsageContext, AiUsageFinish, AiUsageModel } from './types.js';
import { getCloudUsageReport } from './cloud-wire.js';
import { withUsageReceiptContext, reconcileCloudUsageReceipt } from './cloud-receipts.js';

const log = createLogger('AiUsage');

export type AiUsageCall = {
  id: string;
  finish: (result: AiUsageFinish) => void;
  markFirstToken?: () => void;
  run: Observation['run'];
};

export function continuesAfterTool(messages: readonly { role?: string }[]): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const role = messages[index]?.role;
    if (role === 'system') continue;
    return role === 'toolResult';
  }
  return false;
}

export function startAiUsageCall(model: AiUsageModel, context: AiUsageContext, input?: unknown): AiUsageCall {
  const id = randomUUID();
  const authority = getExecutionAuthority();
  authority?.reserveModel(model, input, id);
  if (authority?.metadataOnly) context = { ...context, metadataOnly: true };
  const observation = startObservation(context.operation, 'generation', context);
  observation.update({
    'gen_ai.request.model': model.id,
    'gen_ai.system': model.provider,
    ...(context.debugAttributes ?? {}),
  });
  if (!context.metadataOnly) observation.input(input);
  const operation = context.operation;
  const scenario = resolveAiUsageScenario(operation);
  const startedAt = Date.now();
  const costSource = classifyCostSource(model);
  let persisted = false;
  try {
    if (isXopcDatabaseOpen()) {
      insertAiUsageEvent({
        otelTraceId: observation.span?.spanContext().traceId,
        otelSpanId: observation.span?.spanContext().spanId,
        id,
        traceId: context.traceId ?? context.runId ?? id,
        parentEventId: context.parentEventId,
        conversationId: context.conversationId,
        runId: context.runId,
        agentId: context.agentId,
        category: scenario.category,
        operation,
        trigger: context.trigger ?? scenario.trigger,
        reasonKey: scenario.reasonKey,
        provider: model.provider,
        model: model.id,
        status: 'running',
        startedAt,
        costSource,
        pricingSnapshot: costSource === 'unknown' ? undefined : pricingSnapshot(model),
      });
      persisted = true;
    }
  } catch (err) {
    log.error({ err, operation, provider: model.provider, modelId: model.id }, 'Failed to start AI usage record');
  }
  observation.update({ 'xopc.usageEventId': id });

  let completed = false;
  let firstTokenAt: number | undefined;
  return {
    id,
    markFirstToken() {
      if (firstTokenAt === undefined) firstTokenAt = Date.now();
    },
    run: fn => observation.run(() => withUsageReceiptContext(id, fn, operation)),
    finish(result) {
      if (completed) return;
      completed = true;
      const outputBlob = !context.metadataOnly && result.output !== undefined
        ? storeDebugBlob('generation_output', result.output)
        : undefined;
      const usageRec = result.usage as (typeof result.usage & { reasoningTokens?: number; reasoning?: number }) | undefined;
      const reasoningTokens = typeof usageRec?.reasoningTokens === 'number'
        ? usageRec.reasoningTokens
        : typeof usageRec?.reasoning === 'number'
          ? usageRec.reasoning
          : undefined;
      const ttftMs = firstTokenAt !== undefined ? Math.max(0, firstTokenAt - startedAt) : undefined;
      observation.update({
        'gen_ai.usage.input_tokens': result.usage?.input,
        'gen_ai.usage.output_tokens': result.usage?.output,
        'gen_ai.response.model': result.resolvedModel,
        'xopc.usage.totalInputTokens': result.totalInputTokens,
        ...(reasoningTokens !== undefined ? { 'xopc.usage.reasoningTokens': reasoningTokens } : {}),
        ...(ttftMs !== undefined ? { 'xopc.latency.ttftMs': ttftMs } : {}),
        'langfuse.observation.usage_details': JSON.stringify({
          input: result.usage?.input,
          output: result.usage?.output,
          cache_read: result.usage?.cacheRead,
          cache_write: result.usage?.cacheWrite,
          ...(reasoningTokens !== undefined ? { reasoning: reasoningTokens } : {}),
        }),
        'langfuse.observation.cost_details': costSource === 'unknown' ? undefined : JSON.stringify({ total: result.usage?.cost?.total }),
        'xopc.costSource': costSource,
        ...(outputBlob ? { 'xopc.debug.outputBlobHash': outputBlob.hash, 'xopc.debug.outputRawBytes': outputBlob.rawBytes } : {}),
      });
      observation.finish(result.status === 'failed' ? 'error' : result.status === 'aborted' ? 'cancelled' : 'success',
        context.metadataOnly ? undefined : result.output ?? result.errorSummary);
      const estimatedCostMicrousd = costSource === 'local'
        ? 0
        : costSource === 'unknown' ? undefined : dollarsToMicrousd(result.usage?.cost?.total);
      authority?.settleModel?.(id, result.status === 'succeeded' ? estimatedCostMicrousd : undefined);
      if (!persisted) return;
      try {
        finishAiUsageEvent(id, {
          ...result,
          ...(context.metadataOnly ? { errorSummary: undefined, output: undefined } : {}),
          estimatedCostMicrousd,
        });
        if (model.provider === 'xopc-cloud') void reconcileCloudUsageReceipt(id);
      } catch (err) {
        log.error({ err, usageEventId: id, operation }, 'Failed to finish AI usage record');
      }
    },
  };
}

function finishFromMessage(call: AiUsageCall | undefined, message: AssistantMessage): void {
  if (!call) return;
  const status = message.stopReason === 'aborted'
    ? 'aborted'
    : message.stopReason === 'error' ? 'failed' : 'succeeded';
  const cloud = getCloudUsageReport(message);
  const usage = status !== 'succeeded' && cloud?.authoritative === false ? undefined
    : cloud ? { ...message.usage, cacheRead: cloud.cacheRead, cacheWrite: cloud.cacheWrite } : message.usage;
  const totalInputTokens = cloud ? cloud.totalInputTokens
    : usage ? usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) : undefined;
  call.finish({
    status, usage, totalInputTokens, resolvedModel: cloud?.resolvedModel,
    errorSummary: message.errorMessage, output: message.content,
  });
}

export function observeAiUsageStream(
  stream: AssistantMessageEventStream,
  call: AiUsageCall | undefined,
): AssistantMessageEventStream {
  if (!call) return stream;
  if (call.markFirstToken && typeof stream[Symbol.asyncIterator] === 'function') {
    const originalIterator = stream[Symbol.asyncIterator].bind(stream);
    const markFirstToken = call.markFirstToken;
    stream[Symbol.asyncIterator] = () => {
      const iter = originalIterator();
      return {
        async next() {
          const res = await iter.next();
          if (!res.done && res.value && typeof res.value === 'object') {
            const evType = (res.value as { type?: unknown }).type;
            if (
              evType === 'text_delta'
              || evType === 'thinking_delta'
              || evType === 'toolcall_delta'
              || evType === 'text_start'
              || evType === 'thinking_start'
            ) {
              markFirstToken();
            }
          }
          return res;
        },
        return: iter.return ? (v?: unknown) => iter.return!(v) : undefined,
        throw: iter.throw ? (e?: unknown) => iter.throw!(e) : undefined,
        [Symbol.asyncIterator]() {
          return this;
        },
      };
    };
  }
  void stream.result().then(
    message => finishFromMessage(call, message),
    error => call.finish({ status: 'failed', errorSummary: error instanceof Error ? error.message : String(error) }),
  );
  return stream;
}

export function trackAiUsageStream(
  model: AiUsageModel,
  context: AiUsageContext,
  create: () => AssistantMessageEventStream | Promise<AssistantMessageEventStream>,
  input?: unknown,
): AssistantMessageEventStream | Promise<AssistantMessageEventStream> {
  const call = startAiUsageCall(model, context, input);
  try {
    const created = call.run(create);
    if (created instanceof Promise) {
      return created.then(
        stream => observeAiUsageStream(stream, call),
        error => {
          call?.finish({ status: 'failed', errorSummary: error instanceof Error ? error.message : String(error) });
          throw error;
        },
      );
    }
    return observeAiUsageStream(created, call);
  } catch (error) {
    call?.finish({ status: 'failed', errorSummary: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

export function finishAiUsageFromMessage(call: AiUsageCall | undefined, message: AssistantMessage): void {
  finishFromMessage(call, message);
}
