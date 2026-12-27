import { readAigcMetadata, type Gb45438AigcPayload } from './aigc-metadata.js';
import type { ResolvedCompliancePolicy } from './profiles.js';

export interface InboundAigcInspectionResult {
  inspected: boolean;
  detected: boolean;
  metadata: Gb45438AigcPayload | null;
  provenanceHint: string | null;
}

export function formatInboundAigcProvenanceHint(
  metadata: Gb45438AigcPayload,
  locale: 'zh' | 'en' = 'en',
): string {
  const parts = [
    `ContentProducer=${metadata.ContentProducer}`,
    `ProduceID=${metadata.ProduceID}`,
    ...(metadata.ContentPropagator ? [`ContentPropagator=${metadata.ContentPropagator}`] : []),
    ...(metadata.PropagateID ? [`PropagateID=${metadata.PropagateID}`] : []),
  ];
  if (locale === 'zh') {
    return `[AIGC 溯源提示：该文件携带 GB 45438 AI 生成合成元数据（${parts.join(', ')}）]`;
  }
  return `[AIGC Provenance: file carries GB 45438 AI-generated metadata (${parts.join(', ')})]`;
}

/**
 * Lightweight, header-only (< 2ms, zero-ML) inspection of inbound media/HTML
 * buffers for GB 45438 implicit AIGC metadata.
 */
export function inspectInboundAigcMetadata(
  buffer: Buffer,
  mimeType: string,
  policy: ResolvedCompliancePolicy,
  options?: { locale?: 'zh' | 'en' },
): InboundAigcInspectionResult {
  if (!policy.inbound.inspectAigcMetadata) {
    return { inspected: false, detected: false, metadata: null, provenanceHint: null };
  }
  const metadata = readAigcMetadata(buffer, mimeType);
  if (!metadata) {
    return { inspected: true, detected: false, metadata: null, provenanceHint: null };
  }
  const provenanceHint = policy.inbound.surfaceProvenanceHint
    ? formatInboundAigcProvenanceHint(metadata, options?.locale ?? 'en')
    : null;
  return {
    inspected: true,
    detected: true,
    metadata,
    provenanceHint,
  };
}
