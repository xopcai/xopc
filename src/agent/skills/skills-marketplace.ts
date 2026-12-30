/**
 * Skills marketplace facade backed by XOPC Store (single source of truth).
 */

import type { Config } from '../../config/schema.js';
import { buildSkillMarkdownPreviewFromRaw } from './skill-markdown-preview-from-raw.js';
import {
  downloadSkillZipBuffer,
  fetchMarketplacePackageDetail,
  listSkillCategories,
  listSkillPackages,
  resolveSkillZipDownloadUrl,
  resolveSkillsStoreBaseUrl,
  skillIdForMarketplaceInstall,
  verifyStoreArtifactSha256,
  type MarketplaceCategoryOption,
  type SkillsStoreListParams,
  type UnifiedMarketplaceListResponse,
  type UnifiedMarketplacePackageDetail,
} from './marketplace/adapters/store/store-api-client.js';

export type {
  MarketplaceCategoryOption,
  MarketplacePackageDetail,
  SkillsStoreListParams,
  SkillsStoreListResponse,
  UnifiedMarketplaceListResponse,
  UnifiedMarketplacePackageDetail,
} from './marketplace/adapters/store/store-api-client.js';

export async function listMarketplaceCategories(
  config: Config,
  locale?: string,
): Promise<{ items: MarketplaceCategoryOption[] }> {
  const items = await listSkillCategories(resolveSkillsStoreBaseUrl(config), locale);
  return { items };
}

export async function listMarketplacePackages(
  config: Config,
  params: SkillsStoreListParams,
): Promise<UnifiedMarketplaceListResponse> {
  const base = resolveSkillsStoreBaseUrl(config);
  const response = await listSkillPackages(base, params);
  return {
    items: response.items.map((item) => ({
      ...item,
      categories: item.category ? [item.category] : [],
    })),
    meta: response.meta,
    provider: 'store',
  };
}

export async function getMarketplacePackageDetail(
  config: Config,
  packageName: string,
): Promise<UnifiedMarketplacePackageDetail> {
  const base = resolveSkillsStoreBaseUrl(config);
  const detail = await fetchMarketplacePackageDetail(base, packageName);
  const readme = detail.readme?.trim();
  if (!readme) {
    throw new Error(`Store skill package [${packageName}] did not include readme`);
  }
  return {
    ...detail,
    readme,
    provider: 'store',
    skillDocPreview: buildSkillMarkdownPreviewFromRaw(readme, {
      name: detail.name,
      description: detail.description,
    }),
  };
}

export async function downloadFromMarketplace(
  config: Config,
  packageName: string,
  version?: string,
): Promise<{ buffer: Buffer; skillId: string; version: string }> {
  const base = resolveSkillsStoreBaseUrl(config);
  const { downloadUrl, version: resolvedVersion, sha256 } = await resolveSkillZipDownloadUrl(
    base,
    packageName,
    version,
  );
  const buffer = await downloadSkillZipBuffer(base, downloadUrl);
  verifyStoreArtifactSha256(buffer, sha256);
  return {
    buffer,
    skillId: skillIdForMarketplaceInstall(packageName) ?? packageName,
    version: resolvedVersion,
  };
}
