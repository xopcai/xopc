import { z } from 'zod';

const DmPolicySchema = z.enum(['pairing', 'allowlist', 'open', 'disabled']);
const GroupPolicySchema = z.enum(['open', 'allowlist', 'disabled']);

export const WeComGroupRuleSchema = z
  .object({
    enabled: z.boolean().optional(),
    users: z.array(z.string()).optional(),
    ambient: z.boolean().optional(),
    systemPrompt: z.string().optional(),
  })
  .passthrough();

export const WeComAccountFieldsSchema = z.object({
  enabled: z.boolean().optional(),
  botId: z.string().optional(),
  secret: z.string().optional(),
  dmPolicy: DmPolicySchema.optional(),
  allowFrom: z.array(z.string()).optional(),
  groupPolicy: GroupPolicySchema.optional(),
  groupAllowFrom: z.array(z.string()).optional(),
  groups: z.record(z.string(), WeComGroupRuleSchema).optional(),
  debounceMs: z.number().int().min(0).max(5000).optional(),
  mediaMaxMb: z.number().min(1).max(20).optional(),
  textChunkLimit: z.number().int().min(500).max(4096).optional(),
  streaming: z
    .object({
      enabled: z.boolean().optional(),
      throttleMs: z.number().int().min(200).max(5000).optional(),
    })
    .passthrough()
    .optional(),
  actions: z
    .object({
      messages: z.boolean().optional(),
      files: z.boolean().optional(),
      status: z.boolean().optional(),
    })
    .passthrough()
    .optional(),
  events: z
    .object({
      systemEvents: z.boolean().optional(),
      ambientGroups: z.array(z.string()).optional(),
    })
    .passthrough()
    .optional(),
});

export const WeComAccountConfigSchema = WeComAccountFieldsSchema.passthrough();
export const WeComConfigSchema = WeComAccountFieldsSchema.extend({
  accounts: z.record(z.string(), WeComAccountConfigSchema).optional(),
}).passthrough();

export type WeComGroupRule = z.infer<typeof WeComGroupRuleSchema>;
export type WeComAccountConfig = z.infer<typeof WeComAccountConfigSchema>;
export type WeComConfig = z.infer<typeof WeComConfigSchema>;
