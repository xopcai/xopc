import { z } from 'zod';

export const StoreAppCategorySchema = z.enum([
  'daily',
  'life',
  'productivity',
  'finance',
  'utility',
]);

export const StoreAppRiskTierSchema = z.enum([
  'local-only',
  'device',
  'capabilities',
]);

export const StoreAppLocalizationSchema = z.strictObject({
  displayName: z.string().min(1),
  description: z.string().optional(),
});

export const StoreAppCatalogItemSchema = z.strictObject({
  name: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string(),
  localizations: z.partialRecord(z.enum(['en', 'zh-CN']), StoreAppLocalizationSchema).optional(),
  category: z.string().min(1).optional(),
  categories: z.array(z.string().min(1)).default([]),
  tags: z.array(z.string().min(1)).default([]),
  latestVersion: z.string().min(1),
  downloads: z.number().int().nonnegative().default(0),
  verified: z.boolean().default(false),
  author: z.string().optional(),
  iconUrl: z.string().optional(),
  source: z.enum(['store', 'local-catalog']).default('store'),
  riskTier: StoreAppRiskTierSchema.default('local-only'),
  permissions: z.array(z.string()).default([]),
  collections: z.array(z.string()).default([]),
  recommendedFeeds: z.array(z.string()).default([]).optional(),
  recommendedRecipes: z.array(z.string()).default([]).optional(),
  hasSampleData: z.boolean().default(false).optional(),
  recommendedMobilePin: z.boolean().default(false),
  installedAppId: z.string().min(1).optional(),
  installedVersion: z.string().min(1).optional(),
  installedCustomized: z.boolean().optional(),
  updateAvailable: z.boolean().default(false),
});

export const StoreAppCatalogResponseSchema = z.strictObject({
  items: z.array(StoreAppCatalogItemSchema),
  source: z.enum(['store', 'local-catalog', 'mixed']),
  storeReachable: z.boolean(),
  meta: z.strictObject({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
  }),
});

export const StoreAppDetailSchema = StoreAppCatalogItemSchema.extend({
  readme: z.string().nullable().optional(),
  changelog: z.string().nullable().optional(),
  publishedAt: z.string().optional(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
});

export const StoreAppInstallRequestSchema = z.strictObject({
  packageName: z.string().trim().min(1).max(120),
  version: z.string().trim().min(1).max(64).optional(),
  remix: z.boolean().optional(),
});

export const StoreAppUpgradeRequestSchema = z.strictObject({
  version: z.string().trim().min(1).max(64).optional(),
});

export const StoreAppRemoveResultSchema = z.strictObject({
  removed: z.literal(true),
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  deletedRecords: z.boolean(),
});

export type StoreAppCategory = z.infer<typeof StoreAppCategorySchema>;
export type StoreAppRiskTier = z.infer<typeof StoreAppRiskTierSchema>;
export type StoreAppLocalization = z.infer<typeof StoreAppLocalizationSchema>;
export type StoreAppCatalogItem = z.infer<typeof StoreAppCatalogItemSchema>;
export type StoreAppCatalogResponse = z.infer<typeof StoreAppCatalogResponseSchema>;
export type StoreAppDetail = z.infer<typeof StoreAppDetailSchema>;
export type StoreAppInstallRequest = z.infer<typeof StoreAppInstallRequestSchema>;
export type StoreAppUpgradeRequest = z.infer<typeof StoreAppUpgradeRequestSchema>;
export type StoreAppRemoveResult = z.infer<typeof StoreAppRemoveResultSchema>;
