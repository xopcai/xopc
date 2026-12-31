import { isCloudCellMode } from '../infra/cloud-cell-mode.js';
import type { PlatformConfig } from '../platform/contracts.js';
import {
  ResolvedComplianceProfileSchema,
  type AigcImplicitMetadataMode,
  type ChatNoticeMode,
  type ComplianceConfig,
  type ComplianceOverrides,
  type ComplianceProfile,
  type ResolvedComplianceProfile,
  type VoiceAudioCueMode,
} from './config.js';

export const COMPLIANCE_PROFILE_ENV = 'XOPC_COMPLIANCE_PROFILE';
export const COMPLIANCE_LOCKED_ENV = 'XOPC_COMPLIANCE_LOCKED';
export const COMPLIANCE_CLOUD_REGION_ENV = 'XOPC_CLOUD_REGION';
export const COMPLIANCE_CONTENT_PRODUCER_ENV = 'XOPC_COMPLIANCE_CONTENT_PRODUCER';
export const COMPLIANCE_CONTENT_PROPAGATOR_ENV = 'XOPC_COMPLIANCE_CONTENT_PROPAGATOR';

export const DEFAULT_CONTENT_PRODUCER = 'xopc';
export const DEFAULT_CONTENT_PROPAGATOR = 'xopc-share';

export type ComplianceResolutionSource =
  | 'env_locked'
  | 'env'
  | 'config'
  | 'platform_region'
  | 'default';

export interface ComplianceMediaPolicy {
  preferUpstreamWatermark: boolean;
  preserveUpstreamMetadata: boolean;
  embedImplicitMetadata: AigcImplicitMetadataMode;
  explicitPreviewBadge: boolean;
  explicitDownloadWatermark: boolean;
  /** Distinguish "AI生成" (text/reference generation) from "AI合成" (source editing/I2V). */
  distinguishSynthesisFromGeneration: boolean;
}

export interface ComplianceSharePolicy {
  explicitBanner: boolean;
  propagatorMetadataOnDownload: boolean;
  /** Embed implicit AIGC metadata when exporting unmodified AI-generated text files. */
  unmodifiedExportImplicitMetadata: boolean;
}

export interface ComplianceChatPolicy {
  persistentNotice: ChatNoticeMode;
  backgroundNotificationTag: boolean;
  preserveOnCancelled: boolean;
  distinguishVerbatimQuotes: boolean;
  minContrastRatio: number;
}

export interface ComplianceOfficePolicy {
  fullGenerationBadge: boolean;
  partialAssistIndicator: boolean;
  /** Exempt non-generative operations (file lookup, format conversion, pure ASR transcription). */
  exemptMechanicalActions: boolean;
}

export interface ComplianceVoicePolicy {
  screenBadge: boolean;
  audioOnlyCue: VoiceAudioCueMode;
  /** TC260 intelligent dialogue 8.2b: 600Hz-1000Hz, recommended 800Hz. */
  audioCueFrequencyHz: number;
  /** TC260 intelligent dialogue 8.2b: base short unit t in 100ms-150ms. */
  audioCueUnitMs: number;
  /** TC260 intelligent dialogue 8.2b: A-weighted level diff in -3dB..0dB. */
  audioCueRelativeDb: number;
}

export interface ComplianceInboundPolicy {
  inspectAigcMetadata: boolean;
  surfaceProvenanceHint: boolean;
}

export interface ComplianceIdentityPolicy {
  contentProducer: string;
  contentPropagator: string;
  reservedCode1?: string;
  reservedCode2?: string;
}

export interface CompliancePolicyPreset {
  media: ComplianceMediaPolicy;
  share: ComplianceSharePolicy;
  chat: ComplianceChatPolicy;
  office: ComplianceOfficePolicy;
  voice: ComplianceVoicePolicy;
  inbound: ComplianceInboundPolicy;
}

export interface ResolvedCompliancePolicy extends CompliancePolicyPreset {
  configuredProfile: ComplianceProfile;
  profile: ResolvedComplianceProfile;
  source: ComplianceResolutionSource;
  locked: boolean;
  identity: ComplianceIdentityPolicy;
}

export interface ComplianceProfileDescriptor {
  id: ComplianceProfile;
  label: string;
  description: string;
}

export const COMPLIANCE_PROFILE_PRESETS: Record<ResolvedComplianceProfile, CompliancePolicyPreset> = {
  off: {
    media: {
      preferUpstreamWatermark: false,
      preserveUpstreamMetadata: false,
      embedImplicitMetadata: 'off',
      explicitPreviewBadge: false,
      explicitDownloadWatermark: false,
      distinguishSynthesisFromGeneration: false,
    },
    share: {
      explicitBanner: false,
      propagatorMetadataOnDownload: false,
      unmodifiedExportImplicitMetadata: false,
    },
    chat: {
      persistentNotice: 'off',
      backgroundNotificationTag: false,
      preserveOnCancelled: false,
      distinguishVerbatimQuotes: false,
      minContrastRatio: 4.5,
    },
    office: {
      fullGenerationBadge: false,
      partialAssistIndicator: false,
      exemptMechanicalActions: true,
    },
    voice: {
      screenBadge: false,
      audioOnlyCue: 'off',
      audioCueFrequencyHz: 800,
      audioCueUnitMs: 120,
      audioCueRelativeDb: -1.5,
    },
    inbound: {
      inspectAigcMetadata: false,
      surfaceProvenanceHint: false,
    },
  },
  minimal: {
    media: {
      preferUpstreamWatermark: true,
      preserveUpstreamMetadata: true,
      embedImplicitMetadata: 'cloud-only',
      explicitPreviewBadge: true,
      explicitDownloadWatermark: false,
      distinguishSynthesisFromGeneration: true,
    },
    share: {
      explicitBanner: true,
      propagatorMetadataOnDownload: false,
      unmodifiedExportImplicitMetadata: false,
    },
    chat: {
      persistentNotice: 'subtle',
      backgroundNotificationTag: false,
      preserveOnCancelled: true,
      distinguishVerbatimQuotes: true,
      minContrastRatio: 4.5,
    },
    office: {
      fullGenerationBadge: true,
      partialAssistIndicator: true,
      exemptMechanicalActions: true,
    },
    voice: {
      screenBadge: true,
      audioOnlyCue: 'off',
      audioCueFrequencyHz: 800,
      audioCueUnitMs: 120,
      audioCueRelativeDb: -1.5,
    },
    inbound: {
      inspectAigcMetadata: true,
      surfaceProvenanceHint: false,
    },
  },
  'cn-gb45438': {
    media: {
      preferUpstreamWatermark: true,
      preserveUpstreamMetadata: true,
      embedImplicitMetadata: 'all',
      explicitPreviewBadge: true,
      explicitDownloadWatermark: true,
      distinguishSynthesisFromGeneration: true,
    },
    share: {
      explicitBanner: true,
      propagatorMetadataOnDownload: true,
      unmodifiedExportImplicitMetadata: true,
    },
    chat: {
      persistentNotice: 'prominent',
      backgroundNotificationTag: true,
      preserveOnCancelled: true,
      distinguishVerbatimQuotes: true,
      minContrastRatio: 4.5,
    },
    office: {
      fullGenerationBadge: true,
      partialAssistIndicator: true,
      exemptMechanicalActions: true,
    },
    voice: {
      screenBadge: true,
      audioOnlyCue: 'morse-ai',
      audioCueFrequencyHz: 800,
      audioCueUnitMs: 120,
      audioCueRelativeDb: -1.5,
    },
    inbound: {
      inspectAigcMetadata: true,
      surfaceProvenanceHint: true,
    },
  },
};

export const COMPLIANCE_PROFILE_DESCRIPTORS: readonly ComplianceProfileDescriptor[] = [
  {
    id: 'auto',
    label: 'Auto',
    description: 'Off by default for local installs; xopc Cloud deployments auto-select by region (GB 45438 in China, Minimal elsewhere).',
  },
  {
    id: 'off',
    label: 'Off',
    description: 'Disables built-in AIGC labeling and metadata enrichment for local development or custom setups.',
  },
  {
    id: 'minimal',
    label: 'Minimal',
    description: 'Preserves upstream media watermarks/metadata and displays subtle AI disclosures without intrusive overlays.',
  },
  {
    id: 'cn-gb45438',
    label: 'China GB 45438-2025',
    description: 'Enables full explicit labels, implicit AIGC file metadata, background notification tags, and audio-only cues.',
  },
] as const;

function parseEnvProfile(env: NodeJS.ProcessEnv): ResolvedComplianceProfile | undefined {
  const raw = env[COMPLIANCE_PROFILE_ENV]?.trim();
  if (!raw) return undefined;
  const parsed = ResolvedComplianceProfileSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function isTruthyEnvFlag(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function resolveCloudRegion(platform?: PlatformConfig, env?: NodeJS.ProcessEnv): string | undefined {
  const fromEnv = env?.[COMPLIANCE_CLOUD_REGION_ENV]?.trim();
  if (fromEnv) return fromEnv;
  if (platform?.mode === 'connected') {
    const fromPlatform = platform.discovery.region.trim();
    if (fromPlatform) return fromPlatform;
  }
  return undefined;
}

function isChinaRegion(region?: string): boolean {
  return Boolean(region && /^cn(?:[-_]|$)/i.test(region.trim()));
}

function mergeDefined<T extends object>(base: T, patch?: Partial<T>): T {
  if (!patch) return { ...base };
  const merged: T = { ...base };
  for (const [key, value] of Object.entries(patch) as Array<[keyof T, T[keyof T] | undefined]>) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return merged;
}

function applyOverrides(preset: CompliancePolicyPreset, overrides?: ComplianceOverrides): CompliancePolicyPreset {
  if (!overrides) {
    return {
      media: { ...preset.media },
      share: { ...preset.share },
      chat: { ...preset.chat },
      office: { ...preset.office },
      voice: { ...preset.voice },
      inbound: { ...preset.inbound },
    };
  }
  return {
    media: mergeDefined(preset.media, overrides.media),
    share: mergeDefined(preset.share, overrides.share),
    chat: mergeDefined(preset.chat, overrides.chat),
    office: mergeDefined(preset.office, overrides.office),
    voice: mergeDefined(preset.voice, overrides.voice),
    inbound: mergeDefined(preset.inbound, overrides.inbound),
  };
}

/**
 * Returns true when environment policy locks the active compliance profile
 * (used by managed enterprise deployments and app-store distribution builds).
 */
export function isComplianceLocked(env: NodeJS.ProcessEnv = process.env): boolean {
  return isTruthyEnvFlag(env[COMPLIANCE_LOCKED_ENV]) && (Boolean(parseEnvProfile(env)) || isCloudCellMode(env));
}

export function listComplianceProfiles(): readonly ComplianceProfileDescriptor[] {
  return COMPLIANCE_PROFILE_DESCRIPTORS;
}

/**
 * Resolve the effective compliance policy for runtime consumers (media, share,
 * chat, office, voice, and inbound inspection).
 *
 * Precedence:
 * 1. Locked environment policy (`XOPC_COMPLIANCE_LOCKED=1` with `XOPC_COMPLIANCE_PROFILE` or inside a hosted Cloud Cell) — ignores user profile & overrides.
 * 2. Environment profile (`XOPC_COMPLIANCE_PROFILE`) — applies preset, still respects explicit user overrides.
 * 3. Configured non-`auto` `compliance.profile` in `xopc.json`.
 * 4. Hosted xopc Cloud Cell (`XOPC_CLOUD_CELL=true`) — selects `cn-gb45438` for `cn*` regions and `minimal` elsewhere.
 * 5. Local / self-hosted installs — defaults to `off`.
 */
export function resolveCompliancePolicy(
  config?: { compliance?: ComplianceConfig; platform?: PlatformConfig },
  options?: { env?: NodeJS.ProcessEnv },
): ResolvedCompliancePolicy {
  const env = options?.env ?? process.env;
  const configured = config?.compliance;
  const configuredProfile: ComplianceProfile = configured?.profile ?? 'auto';
  const envProfile = parseEnvProfile(env);
  const cloudCell = isCloudCellMode(env);
  const locked = isComplianceLocked(env);

  let profile: ResolvedComplianceProfile;
  let source: ComplianceResolutionSource;

  if (locked && envProfile) {
    profile = envProfile;
    source = 'env_locked';
  } else if (locked && cloudCell) {
    const region = resolveCloudRegion(config?.platform, env);
    profile = isChinaRegion(region) ? 'cn-gb45438' : 'minimal';
    source = 'env_locked';
  } else if (envProfile) {
    profile = envProfile;
    source = 'env';
  } else if (configuredProfile !== 'auto') {
    profile = configuredProfile;
    source = 'config';
  } else if (cloudCell) {
    const region = resolveCloudRegion(config?.platform, env);
    profile = isChinaRegion(region) ? 'cn-gb45438' : 'minimal';
    source = region ? 'platform_region' : 'default';
  } else {
    profile = 'off';
    source = 'default';
  }

  const preset = COMPLIANCE_PROFILE_PRESETS[profile];
  const resolved = locked ? applyOverrides(preset) : applyOverrides(preset, configured?.overrides);

  const envProducer = env[COMPLIANCE_CONTENT_PRODUCER_ENV]?.trim();
  const envPropagator = env[COMPLIANCE_CONTENT_PROPAGATOR_ENV]?.trim();
  const identity: ComplianceIdentityPolicy = {
    contentProducer: (locked && envProducer) || configured?.identity?.contentProducer || envProducer || DEFAULT_CONTENT_PRODUCER,
    contentPropagator: (locked && envPropagator) || configured?.identity?.contentPropagator || envPropagator || DEFAULT_CONTENT_PROPAGATOR,
    ...(configured?.identity?.reservedCode1 ? { reservedCode1: configured.identity.reservedCode1 } : {}),
    ...(configured?.identity?.reservedCode2 ? { reservedCode2: configured.identity.reservedCode2 } : {}),
  };

  return {
    configuredProfile,
    profile,
    source,
    locked,
    identity,
    ...resolved,
  };
}
