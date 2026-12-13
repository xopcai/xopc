import { XopcCoreMobileTab, XopcMobileTab } from './mobileTabNavigation';

export type XopcReplaceableMobileTab = 'conversations' | 'workbench' | 'notes' | 'library';

export interface XopcSpaceVisibilitySchedule {
  id: string;
  enabled: boolean;
  /** 0 = Sunday .. 6 = Saturday */
  weekdays: number[];
  startMinute: number;
  endMinute: number;
  timezone?: string;
}

export interface XopcSpaceMobilePinEntry {
  slot: number;
  extensionId: string;
  mode: 'fixed' | 'scheduled' | string;
}

export interface XopcSpacesLayout {
  desktopPins: string[];
  mobilePins: XopcSpaceMobilePinEntry[];
  replacedMobileTabs: XopcReplaceableMobileTab[];
  mobileTabOrder?: string[];
  dynamicSlotIndex?: number;
  schedules: Record<string, XopcSpaceVisibilitySchedule[]>;
  updatedAt?: string;
}

export interface XopcSpaceSummary {
  id: string;
  extensionId: string;
  name: string;
  description: string;
  status: string;
  activeReleaseId?: string;
  activeReleaseVersion?: number;
  conversationId?: string;
  updatedAt: string;
  sourceKind?: string;
  storePackageName?: string;
  storeVersion?: string;
  customized?: boolean;
  icon?: string;
  iconUrl?: string;
  accentPreset?: string;
  seedRecordCount?: number;
  suggestedRefinements?: string[];
}

export type XopcSpaceAccentPreset = 'default' | 'emerald' | 'clay' | 'slate';

export interface XopcSpaceQuickSettingsPatch {
  name?: string;
  description?: string;
  icon?: string;
  accentPreset?: XopcSpaceAccentPreset;
}

export interface XopcSpaceClearSeedResponse {
  appId: string;
  extensionId: string;
  clearedCount: number;
}

export interface XopcSpaceReleaseSummary {
  id: string;
  version: number;
  healthStatus: string;
  createdAt: number;
  isActive: boolean;
}

export interface XopcSpaceDetailWithReleases {
  id: string;
  extensionId: string;
  name: string;
  permissions: string[];
  releases: XopcSpaceReleaseSummary[];
}

export interface XopcStoreAppItem {
  name: string;
  displayName: string;
  description: string;
  category?: string;
  categories?: string[];
  iconUrl?: string;
  latestVersion: string;
  verified: boolean;
  riskTier: string;
  recommendedMobilePin: boolean;
  installedAppId?: string;
  installedVersion?: string;
  updateAvailable: boolean;
}

export interface XopcSpaceBundleFile {
  path: string;
  mimeType: string;
  sha256: string;
  size: number;
  encoding: string;
  content: string;
}

export interface XopcSpaceBundleManifest {
  appId: string;
  extensionId: string;
  releaseId: string;
  version: number;
  sourceHash: string;
  entrypoint: string;
  permissions: string[];
  etag: string;
  files: XopcSpaceBundleFile[];
}

export interface XopcSpaceRecordDTO {
  extensionId: string;
  collection: string;
  recordId: string;
  dataJson: string;
  version: number;
  updatedAtMs: number;
  updatedBy: string;
  deletedAtMs?: number;
}

export interface XopcSpaceRecordsListDTO {
  collection: string;
  records: XopcSpaceRecordDTO[];
  cursorMs: number;
}

export interface XopcSpaceRecordMutationItem {
  clientMutationId: string;
  op: 'upsert' | 'delete' | string;
  collection: string;
  recordId: string;
  dataJson?: string;
  expectedVersion?: number;
  createdAtMs: number;
}

export interface XopcSpaceRecordConflictItem {
  clientMutationId: string;
  collection: string;
  recordId: string;
  serverRecord: XopcSpaceRecordDTO;
  clientDataJson?: string;
  clientOp: string;
}

export interface XopcSpaceRecordsSyncApplied {
  clientMutationId: string;
  record: XopcSpaceRecordDTO;
  deduplicated: boolean;
}

export interface XopcSpaceRecordsSyncResponse {
  applied: XopcSpaceRecordsSyncApplied[];
  conflicts: XopcSpaceRecordConflictItem[];
  cursorMs: number;
}

export interface XopcSpaceMobileRefineResponse {
  appId: string;
  conversationId: string;
  runId?: string;
  accepted: boolean;
}

export type XopcSpaceApprovalKind = 'permission' | 'automationProposal' | 'resourceRequest';

export interface XopcSpacePendingApproval {
  id: string;
  kind: XopcSpaceApprovalKind;
  title: string;
  summary: string;
  details: string[];
  extensionId: string;
}

export interface XopcResolvedMobileTabLayout {
  visibleBottomTabs: XopcMobileTab[];
  relocatedCoreTabs: XopcReplaceableMobileTab[];
  activeScheduledSpaceIds: string[];
  mobilePinOrigins?: Record<string, string>;
}

export function createEmptySpacesLayout(): XopcSpacesLayout {
  return {
    desktopPins: [],
    mobilePins: [],
    replacedMobileTabs: [],
    mobileTabOrder: [],
    dynamicSlotIndex: undefined,
    schedules: {},
    updatedAt: undefined,
  };
}

export function isReplaceableMobileTab(raw: string): boolean {
  return raw === 'conversations' || raw === 'workbench' || raw === 'notes' || raw === 'library';
}

export function toCoreMobileTab(tab: XopcReplaceableMobileTab): XopcCoreMobileTab {
  return tab;
}
