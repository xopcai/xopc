import { useMemo } from 'react';

import { revalidateGatewayConfig, useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

export type ComplianceProfileId = 'auto' | 'off' | 'minimal' | 'cn-gb45438';
export type ResolvedComplianceProfileId = 'off' | 'minimal' | 'cn-gb45438';
export type ComplianceResolutionSource = 'env_locked' | 'env' | 'config' | 'platform_region' | 'default';
export type AigcCreationKind = 'generate' | 'synthesize';

export interface CompliancePolicySnapshot {
  configuredProfile: ComplianceProfileId;
  profile: ResolvedComplianceProfileId;
  source: ComplianceResolutionSource;
  locked: boolean;
  identity: {
    contentProducer: string;
    contentPropagator: string;
    reservedCode1?: string;
    reservedCode2?: string;
  };
  media: {
    preferUpstreamWatermark: boolean;
    preserveUpstreamMetadata: boolean;
    embedImplicitMetadata: 'off' | 'cloud-only' | 'all';
    explicitPreviewBadge: boolean;
    explicitDownloadWatermark: boolean;
    distinguishSynthesisFromGeneration: boolean;
  };
  share: {
    explicitBanner: boolean;
    propagatorMetadataOnDownload: boolean;
    unmodifiedExportImplicitMetadata: boolean;
  };
  chat: {
    persistentNotice: 'off' | 'subtle' | 'prominent';
    backgroundNotificationTag: boolean;
    preserveOnCancelled: boolean;
    distinguishVerbatimQuotes: boolean;
    minContrastRatio: number;
  };
  office: {
    fullGenerationBadge: boolean;
    partialAssistIndicator: boolean;
    exemptMechanicalActions: boolean;
  };
  voice: {
    screenBadge: boolean;
    audioOnlyCue: 'off' | 'morse-ai' | 'speech';
    audioCueFrequencyHz: number;
    audioCueUnitMs: number;
    audioCueRelativeDb: number;
  };
  inbound: {
    inspectAigcMetadata: boolean;
    surfaceProvenanceHint: boolean;
  };
}

export interface ComplianceProfileOption {
  id: ComplianceProfileId;
  label: string;
  description: string;
}

export interface WebComplianceConfigState {
  profile: ComplianceProfileId;
  identity: {
    contentProducer?: string;
    contentPropagator?: string;
    reservedCode1?: string;
    reservedCode2?: string;
  };
  overrides: Record<string, Record<string, unknown>>;
  effective: CompliancePolicySnapshot;
  locked: boolean;
  source: ComplianceResolutionSource;
  availableProfiles: ComplianceProfileOption[];
}

export const DEFAULT_COMPLIANCE_POLICY: CompliancePolicySnapshot = {
  configuredProfile: 'auto',
  profile: 'minimal',
  source: 'default',
  locked: false,
  identity: {
    contentProducer: 'xopc',
    contentPropagator: 'xopc-share',
  },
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
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function parseWebComplianceConfig(rawConfig: unknown): WebComplianceConfigState | null {
  const root = asRecord(rawConfig);
  const comp = asRecord(root?.compliance);
  if (!comp) return null;
  const effective = asRecord(comp.effective) as CompliancePolicySnapshot | null;
  if (!effective || typeof effective.profile !== 'string') return null;
  return {
    profile: (comp.profile as ComplianceProfileId) ?? 'auto',
    identity: (asRecord(comp.identity) as WebComplianceConfigState['identity']) ?? {},
    overrides: (asRecord(comp.overrides) as WebComplianceConfigState['overrides']) ?? {},
    effective,
    locked: comp.locked === true,
    source: (comp.source as ComplianceResolutionSource) ?? 'default',
    availableProfiles: Array.isArray(comp.availableProfiles)
      ? comp.availableProfiles as ComplianceProfileOption[]
      : [],
  };
}

export function useComplianceConfig() {
  const hasToken = Boolean(useGatewayStore((s) => s.conversationId));
  const swr = useGatewayConfigSwr(hasToken);
  const compliance = useMemo(
    () => parseWebComplianceConfig(swr.data?.payload?.config),
    [swr.data],
  );
  return {
    compliance,
    policy: compliance?.effective ?? DEFAULT_COMPLIANCE_POLICY,
    isLoading: hasToken && swr.isLoading,
    error: swr.error,
  };
}

export function useCompliancePolicy(): CompliancePolicySnapshot {
  return useComplianceConfig().policy;
}

export async function saveComplianceConfigPatch(patch: {
  profile?: ComplianceProfileId;
  identity?: {
    contentProducer?: string | null;
    contentPropagator?: string | null;
  } | null;
  overrides?: Record<string, unknown> | null;
}): Promise<WebComplianceConfigState | null> {
  const response = await fetchJson<{ ok?: boolean; payload?: { config?: unknown }; error?: { message?: string } | string }>(
    apiUrl('/api/config'),
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ compliance: patch }),
    },
  );
  await revalidateGatewayConfig();
  return parseWebComplianceConfig(response.payload?.config);
}

export function formatAigcMediaLabel(
  kind: AigcCreationKind,
  policy: CompliancePolicySnapshot,
  language: 'zh' | 'en',
): string {
  const effectiveKind: AigcCreationKind = policy.media.distinguishSynthesisFromGeneration ? kind : 'generate';
  if (language === 'en') {
    return effectiveKind === 'synthesize' ? 'AI-synthesized' : 'AI-generated';
  }
  return effectiveKind === 'synthesize' ? 'AI 合成' : 'AI 生成';
}
