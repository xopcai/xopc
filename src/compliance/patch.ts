import { z } from 'zod';

import type { Config } from '../config/schema.js';
import {
  ComplianceChatOverridesSchema,
  ComplianceConfigSchema,
  ComplianceIdentityConfigSchema,
  ComplianceInboundOverridesSchema,
  ComplianceMediaOverridesSchema,
  ComplianceOfficeOverridesSchema,
  ComplianceProfileSchema,
  ComplianceShareOverridesSchema,
  ComplianceVoiceOverridesSchema,
  type ComplianceConfig,
} from './config.js';
import {
  isComplianceLocked,
  listComplianceProfiles,
  resolveCompliancePolicy,
  type ComplianceProfileDescriptor,
  type ResolvedCompliancePolicy,
} from './profiles.js';

function nullableFields<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [key, field] of Object.entries(schema.shape)) {
    shape[key] = (field as z.ZodTypeAny).nullable().optional();
  }
  return z.object(shape).strict();
}

const ComplianceIdentityPatchSchema = nullableFields(ComplianceIdentityConfigSchema);

const ComplianceOverridesPatchSchema = z
  .object({
    media: z.union([nullableFields(ComplianceMediaOverridesSchema), z.null()]).optional(),
    share: z.union([nullableFields(ComplianceShareOverridesSchema), z.null()]).optional(),
    chat: z.union([nullableFields(ComplianceChatOverridesSchema), z.null()]).optional(),
    office: z.union([nullableFields(ComplianceOfficeOverridesSchema), z.null()]).optional(),
    voice: z.union([nullableFields(ComplianceVoiceOverridesSchema), z.null()]).optional(),
    inbound: z.union([nullableFields(ComplianceInboundOverridesSchema), z.null()]).optional(),
  })
  .strict();

const ComplianceConfigPatchSchema = z
  .object({
    profile: ComplianceProfileSchema.optional(),
    identity: z.union([ComplianceIdentityPatchSchema, z.null()]).optional(),
    overrides: z.union([ComplianceOverridesPatchSchema, z.null()]).optional(),
  })
  .strict();

function mergeNullableObject(
  current: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = { ...(current ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === '') {
      delete next[key];
    } else if (value !== undefined) {
      next[key] = value;
    }
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export type CompliancePatchResult =
  | { ok: true }
  | { ok: false; message: string; status: 400 | 403 };

/**
 * Validate and merge a partial `compliance` patch into `config`.
 * Sending `null` for an override section, identity block, or individual field
 * clears that override back to the active profile preset.
 */
export function mergeComplianceConfigPatch(
  config: Config,
  patch: Record<string, unknown>,
  options?: { env?: NodeJS.ProcessEnv },
): CompliancePatchResult {
  if (isComplianceLocked(options?.env)) {
    return {
      ok: false,
      status: 403,
      message: 'Compliance profile is locked by environment policy (XOPC_COMPLIANCE_LOCKED).',
    };
  }

  const parsed = ComplianceConfigPatchSchema.safeParse(patch);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      message: parsed.error.issues.map((issue) => issue.message).join('; '),
    };
  }

  const current: ComplianceConfig = ComplianceConfigSchema.parse(config.compliance ?? {});
  const next: Record<string, unknown> = {
    profile: parsed.data.profile ?? current.profile,
    ...(current.identity ? { identity: { ...current.identity } } : {}),
    ...(current.overrides ? { overrides: structuredClone(current.overrides) } : {}),
  };

  if (parsed.data.identity !== undefined) {
    if (parsed.data.identity === null) {
      delete next.identity;
    } else {
      const mergedIdentity = mergeNullableObject(
        current.identity as Record<string, unknown> | undefined,
        parsed.data.identity as Record<string, unknown>,
      );
      if (mergedIdentity) next.identity = mergedIdentity;
      else delete next.identity;
    }
  }

  if (parsed.data.overrides !== undefined) {
    if (parsed.data.overrides === null) {
      delete next.overrides;
    } else {
      const nextOverrides: Record<string, unknown> = {
        ...((current.overrides as Record<string, unknown> | undefined) ?? {}),
      };
      for (const [section, sectionPatch] of Object.entries(parsed.data.overrides)) {
        if (sectionPatch === undefined) continue;
        if (sectionPatch === null) {
          delete nextOverrides[section];
          continue;
        }
        const mergedSection = mergeNullableObject(
          nextOverrides[section] as Record<string, unknown> | undefined,
          sectionPatch as Record<string, unknown>,
        );
        if (mergedSection) nextOverrides[section] = mergedSection;
        else delete nextOverrides[section];
      }
      if (Object.keys(nextOverrides).length > 0) next.overrides = nextOverrides;
      else delete next.overrides;
    }
  }

  const validated = ComplianceConfigSchema.safeParse(next);
  if (!validated.success) {
    return {
      ok: false,
      status: 400,
      message: validated.error.issues.map((issue) => issue.message).join('; '),
    };
  }

  config.compliance = validated.data;
  return { ok: true };
}

export interface WebComplianceConfigPayload {
  profile: ComplianceConfig['profile'];
  identity: NonNullable<ComplianceConfig['identity']>;
  overrides: NonNullable<ComplianceConfig['overrides']>;
  effective: ResolvedCompliancePolicy;
  locked: boolean;
  source: ResolvedCompliancePolicy['source'];
  availableProfiles: readonly ComplianceProfileDescriptor[];
}

export function resolveComplianceConfigForWeb(
  config: Config,
  options?: { env?: NodeJS.ProcessEnv },
): WebComplianceConfigPayload {
  const configured = ComplianceConfigSchema.parse(config.compliance ?? {});
  const effective = resolveCompliancePolicy(config, options);
  return {
    profile: configured.profile,
    identity: configured.identity ?? {},
    overrides: configured.overrides ?? {},
    effective,
    locked: effective.locked,
    source: effective.source,
    availableProfiles: listComplianceProfiles(),
  };
}
