import { z } from 'zod';

export const ComplianceProfileSchema = z.enum(['auto', 'off', 'minimal', 'cn-gb45438']);
export type ComplianceProfile = z.infer<typeof ComplianceProfileSchema>;

export const ResolvedComplianceProfileSchema = z.enum(['off', 'minimal', 'cn-gb45438']);
export type ResolvedComplianceProfile = z.infer<typeof ResolvedComplianceProfileSchema>;

export const AigcImplicitMetadataModeSchema = z.enum(['off', 'cloud-only', 'all']);
export type AigcImplicitMetadataMode = z.infer<typeof AigcImplicitMetadataModeSchema>;

export const ChatNoticeModeSchema = z.enum(['off', 'subtle', 'prominent']);
export type ChatNoticeMode = z.infer<typeof ChatNoticeModeSchema>;

export const VoiceAudioCueModeSchema = z.enum(['off', 'morse-ai', 'speech']);
export type VoiceAudioCueMode = z.infer<typeof VoiceAudioCueModeSchema>;

const IdentityFieldSchema = z.string().trim().min(1).max(128);

/**
 * GB 45438-2025 AIGC metadata identity fields written into implicit file
 * metadata (`ContentProducer`, `ContentPropagator`, and reserved codes).
 */
export const ComplianceIdentityConfigSchema = z
  .object({
    contentProducer: IdentityFieldSchema.optional(),
    contentPropagator: IdentityFieldSchema.optional(),
    reservedCode1: IdentityFieldSchema.optional(),
    reservedCode2: IdentityFieldSchema.optional(),
  })
  .strict();

export type ComplianceIdentityConfig = z.infer<typeof ComplianceIdentityConfigSchema>;

export const ComplianceMediaOverridesSchema = z
  .object({
    preferUpstreamWatermark: z.boolean().optional(),
    preserveUpstreamMetadata: z.boolean().optional(),
    embedImplicitMetadata: AigcImplicitMetadataModeSchema.optional(),
    explicitPreviewBadge: z.boolean().optional(),
    explicitDownloadWatermark: z.boolean().optional(),
    distinguishSynthesisFromGeneration: z.boolean().optional(),
  })
  .strict();

export const ComplianceShareOverridesSchema = z
  .object({
    explicitBanner: z.boolean().optional(),
    propagatorMetadataOnDownload: z.boolean().optional(),
    unmodifiedExportImplicitMetadata: z.boolean().optional(),
  })
  .strict();

export const ComplianceChatOverridesSchema = z
  .object({
    persistentNotice: ChatNoticeModeSchema.optional(),
    backgroundNotificationTag: z.boolean().optional(),
    preserveOnCancelled: z.boolean().optional(),
    distinguishVerbatimQuotes: z.boolean().optional(),
    minContrastRatio: z.number().min(3).max(21).optional(),
  })
  .strict();

export const ComplianceOfficeOverridesSchema = z
  .object({
    fullGenerationBadge: z.boolean().optional(),
    partialAssistIndicator: z.boolean().optional(),
    exemptMechanicalActions: z.boolean().optional(),
  })
  .strict();

export const ComplianceVoiceOverridesSchema = z
  .object({
    screenBadge: z.boolean().optional(),
    audioOnlyCue: VoiceAudioCueModeSchema.optional(),
    audioCueFrequencyHz: z.number().int().min(600).max(1000).optional(),
    audioCueUnitMs: z.number().int().min(100).max(150).optional(),
    audioCueRelativeDb: z.number().min(-3).max(0).optional(),
  })
  .strict();

export const ComplianceInboundOverridesSchema = z
  .object({
    inspectAigcMetadata: z.boolean().optional(),
    surfaceProvenanceHint: z.boolean().optional(),
  })
  .strict();

export const ComplianceOverridesSchema = z
  .object({
    media: ComplianceMediaOverridesSchema.optional(),
    share: ComplianceShareOverridesSchema.optional(),
    chat: ComplianceChatOverridesSchema.optional(),
    office: ComplianceOfficeOverridesSchema.optional(),
    voice: ComplianceVoiceOverridesSchema.optional(),
    inbound: ComplianceInboundOverridesSchema.optional(),
  })
  .strict();

export type ComplianceOverrides = z.infer<typeof ComplianceOverridesSchema>;

export const ComplianceConfigSchema = z
  .object({
    profile: ComplianceProfileSchema.default('auto'),
    identity: ComplianceIdentityConfigSchema.optional(),
    overrides: ComplianceOverridesSchema.optional(),
  })
  .strict();

export type ComplianceConfig = z.infer<typeof ComplianceConfigSchema>;
