import type { ConfiguredModel } from '@/features/chat/api/registry-api';

export type ModelCapabilitiesFilter = 'vision';

export function buildPickerModels(
  models: ConfiguredModel[],
  capabilitiesFilter: ModelCapabilitiesFilter | undefined,
  valueTrimmed: string,
): ConfiguredModel[] {
  if (capabilitiesFilter !== 'vision') return models;
  const visionOk = models.filter((m) => m.vision === true);
  if (!valueTrimmed) return visionOk;
  if (visionOk.some((m) => m.id === valueTrimmed)) return visionOk;
  const current = models.find((m) => m.id === valueTrimmed);
  if (current) return [current, ...visionOk];
  const slash = valueTrimmed.indexOf('/');
  const provider = slash >= 0 ? valueTrimmed.slice(0, slash) : '';
  const mid = slash >= 0 ? valueTrimmed.slice(slash + 1) : valueTrimmed;
  return [{ id: valueTrimmed, name: mid || valueTrimmed, provider: provider || '—', vision: false }, ...visionOk];
}
