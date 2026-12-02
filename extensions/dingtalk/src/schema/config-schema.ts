import { z } from 'zod';

const DmPolicySchema = z.enum(['pairing', 'allowlist', 'open', 'disabled']);
const GroupPolicySchema = z.enum(['open', 'allowlist', 'disabled']);

export const DingTalkGroupRuleSchema = z
  .object({
    enabled: z.boolean().optional(),
    requireMention: z.boolean().optional(),
    users: z.array(z.string()).optional(),
    ambient: z.boolean().optional(),
    systemPrompt: z.string().optional(),
  })
  .passthrough();

export const DingTalkAccountFieldsSchema = z.object({
  enabled: z.boolean().optional(),
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
  dmPolicy: DmPolicySchema.optional(),
  allowFrom: z.array(z.string()).optional(),
  groupPolicy: GroupPolicySchema.optional(),
  groupAllowFrom: z.array(z.string()).optional(),
  groups: z.record(z.string(), DingTalkGroupRuleSchema).optional(),
  requireMention: z.boolean().optional(),
  debounceMs: z.number().int().min(0).max(5000).optional(),
  mediaMaxMb: z.number().min(1).max(50).optional(),
  textChunkLimit: z.number().int().min(500).max(10_000).optional(),
  streaming: z
    .object({
      enabled: z.boolean().optional(),
      cardTemplateId: z.string().optional(),
      contentKey: z.string().optional(),
      throttleMs: z.number().int().min(300).max(5000).optional(),
    })
    .passthrough()
    .optional(),
  actions: z
    .object({
      messages: z.boolean().optional(),
      files: z.boolean().optional(),
      recall: z.boolean().optional(),
      contacts: z.boolean().optional(),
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

export const DingTalkAccountConfigSchema = DingTalkAccountFieldsSchema.passthrough();
export const DingTalkConfigSchema = DingTalkAccountFieldsSchema.extend({
  accounts: z.record(z.string(), DingTalkAccountConfigSchema).optional(),
}).passthrough();

export type DingTalkGroupRule = z.infer<typeof DingTalkGroupRuleSchema>;
export type DingTalkAccountConfig = z.infer<typeof DingTalkAccountConfigSchema>;
export type DingTalkConfig = z.infer<typeof DingTalkConfigSchema>;
