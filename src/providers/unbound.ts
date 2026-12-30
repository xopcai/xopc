import type { SimpleStreamOptions } from '@earendil-works/pi-ai';
import { z } from 'zod';

import type { AvailableCatalogModel } from './model-catalog-types.js';

export const UNBOUND_BASE_URL = 'https://api.useunbound.ai/v1';

const rate = z.string().regex(/^\d+(?:\.\d+)?$/).transform(Number).pipe(z.number().nonnegative());
const chatModel = z.object({
  id: z.string().trim().min(1).regex(/^[^\s\p{Cc}]+$/u),
  name: z.string().trim().optional(),
  type: z.literal('text'),
  operations: z.array(z.string()),
  input_modalities: z.array(z.string()),
  output_modalities: z.array(z.string()),
  context_length: z.number().int().positive(),
  max_output_tokens: z.number().int().positive(),
  simulated: z.literal(false).optional(),
  spicy: z.literal(false).optional(),
  studio: z.literal(false).optional(),
  capabilities: z.object({
    streaming: z.literal(true),
    tools: z.literal(true),
    vision: z.boolean().optional(),
    reasoning: z.boolean().optional(),
    spicy: z.literal(false).optional(),
    studio: z.literal(false).optional(),
  }),
  pricing: z.object({
    currency: z.literal('USD'),
    unit: z.literal('per_1m_tokens'),
    input: rate,
    output: rate,
    cached_input: rate.nullish(),
  }),
});

/** pi streams agent turns with tool definitions and requires both native token limits. */
export function unboundModels(data: unknown): AvailableCatalogModel[] {
  if (!Array.isArray(data)) throw new Error('Invalid Unbound AI model list.');
  const models = new Map<string, AvailableCatalogModel>();
  for (const row of data) {
    const parsed = chatModel.safeParse(row);
    if (!parsed.success) continue;
    const model = parsed.data;
    if (models.has(model.id) || !model.operations.includes('chat')
      || !model.input_modalities.includes('text') || !model.output_modalities.includes('text')
      || /spicy|studio/i.test(model.id + ' ' + (model.name ?? ''))
      || model.operations.some(op => /spicy|studio/i.test(op))) continue;
    const vision = model.capabilities.vision && model.input_modalities.includes('image');
    models.set(model.id, {
      id: model.id,
      name: model.name || model.id,
      kind: 'language',
      input: vision ? ['text', 'image'] : ['text'],
      output: ['text'],
      operations: ['chat.completions'],
      reasoning: model.capabilities.reasoning === true,
      contextWindow: model.context_length,
      maxOutputTokens: model.max_output_tokens,
      cost: {
        input: model.pricing.input,
        output: model.pricing.output,
        cacheRead: model.pricing.cached_input ?? model.pricing.input,
        cacheWrite: 0,
      },
    });
  }
  return [...models.values()];
}

/** pi's simple API inserts an estimated output budget. Let Unbound handle an omitted maximum. */
export function unboundOptions(options: SimpleStreamOptions = {}): SimpleStreamOptions {
  return {
    ...options,
    onPayload: (payload, model) => {
      if (payload && typeof payload === 'object') {
        const body = payload as Record<string, unknown>;
        delete body.max_completion_tokens;
        if (options.maxTokens === undefined) delete body.max_tokens;
        else body.max_tokens = options.maxTokens;
      }
      return options.onPayload?.(payload, model) ?? payload;
    },
  };
}
