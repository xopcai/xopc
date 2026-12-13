import type {
  CapabilityCall,
  CapabilityDescriptor,
  ProductReferenceLocator,
  SpaceDecisionPackListResponse,
  SpaceFeedListResponse,
  SpaceFeedSyncResponse,
  SpaceMemorySliceKey,
  SpaceMemorySliceResponse,
  SpaceRecipeListResponse,
  SpaceRecipeRunRequest,
  SpaceRecipeRunSnapshot,
  SpaceRecord,
  SpaceRecordReviewInput,
  SpaceRecordReviewResponse,
  SpaceRecordReviewState,
  SpaceRecordsListResponse,
  SpaceRecordUpsertInput,
} from '@xopcai/gateway-contract';

export enum ExtensionErrorCode {
  PermissionDenied = 4001,
  InvalidRequest = 4002,
  MethodNotFound = 4003,
  InternalError = 4004,
  Timeout = 4005,
  ExtensionNotFound = 4006,
  RateLimited = 4007,
}

export interface ThemeInfo {
  mode: 'light' | 'dark';
  tokens: Record<string, string>;
  fontFamily?: string;
  fontFamilyMono?: string;
}

export interface ExtensionRequest {
  source: 'xopc-extension';
  extensionId: string;
  type: 'request';
  requestId: string;
  method: string;
  params?: unknown;
}

export interface ExtensionEventMessage {
  source: 'xopc-extension';
  extensionId: string;
  type: 'event';
  event: string;
  data?: unknown;
}

export interface HostEnvironmentInfo {
  platform: 'web' | 'ios' | 'android' | 'harmony';
  surface: 'tab' | 'fullscreen' | 'preview';
  safeArea: { top: number; bottom: number };
  tabBarInset: number;
  connectivity: 'online' | 'offline';
}

export interface HostInit {
  source: 'xopc-host';
  type: 'init';
  extensionId: string;
  permissions: string[];
  theme: ThemeInfo;
  locale: string;
  environment?: HostEnvironmentInfo;
}

export interface HostResponse {
  source: 'xopc-host';
  type: 'response';
  requestId: string;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface HostEventMessage {
  source: 'xopc-host';
  type: 'event';
  event: string;
  data?: unknown;
}

export type HostToExtensionMessage = HostInit | HostResponse | HostEventMessage;
export type ExtensionToHostMessage = ExtensionRequest | ExtensionEventMessage;

export type StreamHandler = (payload: unknown) => void;

export interface ExtensionClient {
  files: {
    pickAttachment(): Promise<{ name: string; mimeType: string; size: number; encoding: 'base64'; content: string }>;
  };
  requests: { review(requestId: string): Promise<void> };
  automation: {
    /** Reconnectable host subscription; resumes with a current snapshot and bounded event history. */
    watchRun(runId: string, handler: StreamHandler): Promise<() => void>;
    reviewProposal(proposalId: string): Promise<void>;
  };
  capability: {
    describe(id: string): Promise<CapabilityDescriptor>;
    call(id: string, call: CapabilityCall): Promise<{ status: 'succeeded'; releaseId: string; data: unknown }>;
  };
  whenReady(): Promise<void>;
  theme: {
    getTheme(): Promise<ThemeInfo>;
    onThemeChange(handler: (t: ThemeInfo) => void): () => void;
  };
  agent: {
    sendMessage(
      message: string,
      options?: { conversationId?: string; newSession?: boolean },
    ): Promise<{ conversationId: string }>;
    onStreamEvent(conversationId: string, handler: StreamHandler): () => void;
  };
  session: {
    listSessions(): Promise<unknown[]>;
    navigateToSession(conversationId: string): Promise<void>;
  };
  config: {
    getExtensionConfig<T = Record<string, unknown>>(): Promise<T>;
    setExtensionConfig(patch: Record<string, unknown>): Promise<void>;
  };
  storage: {
    get<T = unknown>(key: string): Promise<T | undefined>;
    set(key: string, value: unknown): Promise<void>;
    remove(key: string): Promise<void>;
    keys(): Promise<string[]>;
  };
  records: {
    list(
      collection: string,
      options?: {
        sinceMs?: number;
        includeDeleted?: boolean;
        reviewState?: SpaceRecordReviewState | 'all';
        limit?: number;
        offset?: number;
      },
    ): Promise<SpaceRecordsListResponse & { offline?: boolean }>;
    upsert(
      collection: string,
      input: SpaceRecordUpsertInput,
    ): Promise<{ record: SpaceRecord; deduplicated: boolean; queuedOffline?: boolean }>;
    delete(
      collection: string,
      recordId: string,
      options?: { expectedVersion?: number; clientMutationId?: string },
    ): Promise<{ record: SpaceRecord | null; deduplicated: boolean; queuedOffline?: boolean }>;
    review(
      collection: string,
      recordId: string,
      input: SpaceRecordReviewInput,
    ): Promise<SpaceRecordReviewResponse>;
    onChange(collection: string, handler: (records: SpaceRecord[]) => void): () => void;
  };
  feeds: {
    list(): Promise<SpaceFeedListResponse>;
    syncNow(feedId: string): Promise<SpaceFeedSyncResponse>;
    onStatus(handler: (status: Record<string, unknown>) => void): () => void;
  };
  recipes: {
    list(): Promise<SpaceRecipeListResponse>;
    run(recipeId: string, request?: Partial<SpaceRecipeRunRequest>): Promise<{ run: SpaceRecipeRunSnapshot }>;
    listRuns(limit?: number): Promise<{ runs: SpaceRecipeRunSnapshot[] }>;
    onRunUpdate(handler: (payload: Record<string, unknown>) => void): () => void;
  };
  decisions: {
    list(status?: 'pending' | 'all'): Promise<SpaceDecisionPackListResponse>;
    openReview(packId: string): Promise<void>;
    onUpdate(handler: (payload: Record<string, unknown>) => void): () => void;
  };
  context: {
    getMemorySlice(slices: SpaceMemorySliceKey[]): Promise<SpaceMemorySliceResponse>;
  };
  connectivity: {
    getState(): Promise<{ state: 'online' | 'offline'; pendingMutations?: number }>;
    onChange(handler: (info: { state: 'online' | 'offline'; pendingMutations?: number }) => void): () => void;
  };
  device: {
    haptics(style?: 'light' | 'medium' | 'selection' | 'success'): Promise<void>;
  };
  media: {
    pickImage(options?: { source?: 'library' | 'camera' }): Promise<{
      name: string;
      mimeType: string;
      size: number;
      encoding: 'base64';
      content: string;
    } | null>;
  };
  ui: {
    /** Open the host's permission review. This never grants access automatically. */
    reviewPermissions(): Promise<void>;
    resize(height: number): void;
    showNotification(options: {
      type?: 'success' | 'error' | 'info';
      title: string;
      message?: string;
    }): Promise<void>;
    share(payload: { title?: string; text?: string; url?: string }): Promise<void>;
    navigate(path: string): Promise<void>;
    openProduct(reference: ProductReferenceLocator): Promise<void>;
    /** Chat/tool widget iframe: host sends the tool result via `widget.data` after load. */
    onWidgetResult(handler: (data: unknown) => void): () => void;
  };
  events: {
    emit(event: string, data?: unknown): void;
    on(event: string, handler: (data: unknown) => void): () => void;
  };
  onDispose(handler: () => void): () => void;
}
