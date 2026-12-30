import { cloudWireUsage } from '../../usage/cloud-wire.js';
import { assertProviderUsage } from '../../providers/model-usage.js';
import {
  getCurrentSystemPrompt,
  getCurrentTools,
  normalizeContext,
  type Model,
  type Api,
  type SimpleStreamOptions,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import type { StreamFn } from '@earendil-works/pi-agent-core';

import { UNBOUND_BASE_URL, unboundOptions } from '../../providers/unbound.js';
import { EXTENSION_PROVIDER_BASE_URL } from '../../providers/index.js';
import { createExtensionAwareStreamFn } from '../../providers/extension-stream-bridge.js';
import {
  preparePromptCacheContext,
  withPromptCachePayloadTransform,
} from '../../providers/prompt-cache-payload.js';
import { resolvePromptCachePolicy, type PromptCachePolicy } from '../../providers/prompt-cache-plan.js';
import { digestCacheText } from '../../providers/prompt-cache-fingerprint.js';
import { splitPromptCacheBoundary } from '../prompt/cache-boundary.js';
import { withCloudUsageResponse } from '../../usage/cloud-receipts.js';
import { assertCloudCreditBudgetActive, cloudCreditBudgetHeaders, hasCloudCreditBudget, reportCloudCreditError } from '../../providers/xopc-cloud-credit-budget.js';

/**
 * pi-coding-agent's default {@link createAgentSession} streamFn always routes through
 * pi-ai's HTTP `streamSimple`, so xopc plugin providers (whose models carry the sentinel
 * `EXTENSION_PROVIDER_BASE_URL`) never reach their {@link ProviderPluginRegistry}
 * implementation. Wrap the original streamFn so plugin models go through xopc's bridge
 * and everything else falls through to the original auth-aware streamFn.
 *
 * Use this by reassigning {@link Agent.streamFunction} after `createAgentSession` returns.
 */
export function wrapStreamFnForXopcExtensions(
  originalStreamFn: StreamFn,
  policyInput?: PromptCachePolicy,
  transcriptId?: string,
): StreamFn {
  const extensionStreamFn = createExtensionAwareStreamFn();
  const promptCachePolicy = resolvePromptCachePolicy(policyInput);
  const affinity = transcriptId ? digestCacheText(transcriptId) : undefined;

  return ((model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => {
    assertCloudCreditBudgetActive();
    assertProviderUsage(model.provider, model.baseUrl);
    if (model.provider === 'xopc-cloud') options = withCloudUsageResponse(options);
    if (model.provider === 'unbound' && model.baseUrl === UNBOUND_BASE_URL) options = unboundOptions(options);
    const wire = model.provider === 'xopc-cloud' ? cloudWireUsage(options) : undefined;
    if (wire) options = wire.options;
    const streamWithUsage: StreamFn = wire
      ? async (...args) => wire.wrap(await originalStreamFn(...args)) : originalStreamFn;
    const promptContext = {
      systemPrompt: getCurrentSystemPrompt(context.messages),
      tools: getCurrentTools(context.messages),
    };
    if (model.provider === 'xopc-cloud') {
      const split = splitPromptCacheBoundary(promptContext.systemPrompt);
      const cacheEnabled = promptCachePolicy.mode !== 'off';
      options = { ...options, headers: {
        ...options?.headers,
        'x-xopc-prompt-cache': cacheEnabled ? promptCachePolicy.lifetime : 'off',
        ...(cacheEnabled && affinity ? { 'x-xopc-prompt-affinity': affinity } : {}),
        ...(cacheEnabled && split?.stablePrefix && split.dynamicSuffix ? {
          'x-xopc-prompt-prefix': `${split.stablePrefix.length}.${digestCacheText(split.stablePrefix)}`,
        } : {}),
      } };
    }
    const preparedContext = preparePromptCacheContext(model, promptContext, promptCachePolicy);
    const providerContext = preparedContext.systemPrompt === promptContext.systemPrompt
      ? context
      : normalizeContext({
          systemPrompt: preparedContext.systemPrompt,
          tools: promptContext.tools,
          messages: context.messages.filter(message => message.role !== 'system'),
        });
    if (model.baseUrl === EXTENSION_PROVIDER_BASE_URL) {
      return extensionStreamFn(model, providerContext, options);
    }
    if (model.provider === 'xopc-cloud' && hasCloudCreditBudget()) {
      return (async () => {
        const headers = await cloudCreditBudgetHeaders();
        const stream = await streamWithUsage(model, providerContext,
          withPromptCachePayloadTransform(model, promptContext,
            { ...options, headers: { ...options?.headers, ...headers } }, promptCachePolicy));
        void stream.result().then(message => {
          if (message.errorMessage) reportCloudCreditError(message.errorMessage);
        }).catch(() => {});
        return stream;
      })();
    }
    return streamWithUsage(
      model,
      providerContext,
      withPromptCachePayloadTransform(model, promptContext, options, promptCachePolicy),
    );
  }) as StreamFn;
}
