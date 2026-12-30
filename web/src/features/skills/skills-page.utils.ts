import type {
  MarketplacePackageItem,
  SkillCatalogEntry,
  SkillDiagnostic,
  SkillInstallSpecApi,
} from '@/features/skills/skill.types';

export function storeSkillPackageName(row: Pick<MarketplacePackageItem, 'id' | 'name'>): string {
  return row.name.trim() || row.id;
}

export function safeHttpUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function interpolate(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(params[key] ?? ''));
}

export function displayableSkillDiagnostics(
  diagnostics: SkillDiagnostic[],
): SkillDiagnostic[] {
  return diagnostics.filter((diagnostic) => diagnostic.type !== 'collision');
}

export function installSpecSummary(spec: SkillInstallSpecApi): string {
  const parts = [spec.kind];
  if (spec.label?.trim()) parts.push(spec.label.trim());
  if (spec.package?.trim()) parts.push(spec.package.trim());
  if (spec.formula?.trim()) parts.push(spec.formula.trim());
  if (spec.module?.trim()) parts.push(spec.module.trim());
  if (spec.url?.trim()) parts.push(spec.url.trim());
  return parts.join(' · ');
}

export function normalizeCatalogEntry(r: SkillCatalogEntry): SkillCatalogEntry {
  return {
    ...r,
    enabled: r.enabled ?? true,
    disableModelInvocation: r.disableModelInvocation ?? false,
  };
}
