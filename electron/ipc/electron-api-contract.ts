import type {
  ComputerPreviewFrame,
  ComputerPreviewPreset,
  ComputerPreviewState,
} from '@xopcai/computer-control-contract';
import type {
  DesktopCapabilitySnapshot,
  DesktopDeviceCapabilityGrant,
  DeviceFolderChange,
  DeviceFolderSnapshot,
} from '@xopcai/endpoint-tools-protocol';
import type { NotificationTarget } from '@xopcai/gateway-contract';
import type { PermissionGuideTarget } from './system-settings-types.js';
export type { GuidedPrivacyPane, PermissionGuideTarget } from './system-settings-types.js';

export interface ExternalIntakeItem {
  id: string;
  name: string;
  size: number;
  error?: string;
}

export interface ExternalIntakeBatch {
  id: string;
  createdAt: number;
  items: ExternalIntakeItem[];
  target?: { scope: string; conversationId: string };
}

export interface ElectronIntakeAPI {
  list(): Promise<ExternalIntakeBatch[]>;
  read(id: string, itemId: string): Promise<string>;
  target(id: string, scope: string, conversationId: string): Promise<void>;
  remove(id: string): Promise<void>;
  release(id: string, scope: string): Promise<void>;
  onChanged(callback: () => void): () => void;
}

export type BrowserBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type EmbeddedBrowserControlStatus =
  | 'idle'
  | 'pending'
  | 'active'
  | 'paused'
  | 'needs_user'
  | 'cross_origin_blocked';

export type EmbeddedBrowserControlState = {
  tabId: string;
  workspaceTabId: string;
  status: EmbeddedBrowserControlStatus;
  grantId?: string;
  conversationId?: string;
  origin?: string;
  mode?: 'read' | 'act';
  epoch?: number;
  reason?: string;
  assistanceWaitId?: string;
  blockedUrl?: string;
  expiresAt?: number;
};

export type EmbeddedBrowserHandoffView = {
  available: boolean;
  providerId?: string;
  providerLabel?: string;
  transactionId?: string;
  status?: 'idle' | 'pending_external_confirm' | 'verifying' | 'completed' | 'cancelled' | 'expired' | 'conflict' | 'failed';
  accountHint?: string;
  verifiedAccount?: string;
  error?: string;
};

export type EmbeddedBrowserAvailability = {
  available: boolean;
  reason?: 'disconnected' | 'remote_gateway' | 'reused_gateway' | 'browser_disabled' | 'unsupported_gateway';
  detail?: string;
};

export type EmbeddedBrowserManagedState = {
  sessionId: string;
  conversationId: string;
  status: 'running' | 'needs_user' | 'idle';
  actionLabel?: string;
  reason?: string;
};

export type EmbeddedBrowserState = {
  id: string;
  workspaceTabId: string;
  scope: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
  notice?: string;
  crashed?: boolean;
  control?: EmbeddedBrowserControlState;
  managed?: EmbeddedBrowserManagedState;
  handoff?: EmbeddedBrowserHandoffView;
};

export type EmbeddedBrowserEvent =
  | { kind: 'state'; state: EmbeddedBrowserState }
  | { kind: 'focus-address'; workspaceTabId: string }
  | { kind: 'popup'; url: string; scope: string; sourceTabId: string }
  | { kind: 'open-managed-tab'; workspaceTabId: string; scope: string; title: string; url?: string };

export type EmbeddedBrowserGrantResult =
  | { ok: true; grantId: string; tabId: string; origin: string; mode: 'read' | 'act'; conversationId: string; expiresAt: number }
  | { ok: false; code: string; message: string; cancelled?: boolean };

export type BrowserSiteLoginRequest = { tabId: string; origin: string } & (
  | { action: 'status' | 'fill' | 'forget' }
  | { action: 'save'; username: string; password: string }
);

export type EmbeddedBrowserAPI = {
  ensure(input: { workspaceTabId: string; scope: string; identity: string }): Promise<EmbeddedBrowserState>;
  navigate(id: string, url: string): Promise<void>;
  command(id: string, command: 'back' | 'forward' | 'reload' | 'stop'): Promise<void>;
  present(id: string, bounds: BrowserBounds | null, options?: { readOnly?: boolean }): Promise<void>;
  close(id: string): Promise<boolean>;
  release(): Promise<void>;
  availability?(): Promise<EmbeddedBrowserAvailability>;
  requestGrant?(input: { tabId: string; conversationId: string; mode: 'read' | 'act' }): Promise<EmbeddedBrowserGrantResult>;
  takeover?(input: { tabId: string; reason?: string }): Promise<{ ok: boolean; waitId?: string; error?: string }>;
  resume?(input: { tabId: string; conversationId: string; waitId?: string; mode?: 'read' | 'act' }): Promise<EmbeddedBrowserGrantResult>;
  stopGrant?(input: { tabId: string; reason?: string }): Promise<{ ok: boolean }>;
  approveCrossOrigin?(input: { tabId: string; allowNavigate: boolean; reauthorize?: boolean }): Promise<{ ok: boolean; grantId?: string; error?: string }>;
  startHandoff?(input: { tabId: string }): Promise<{ ok: boolean; state?: EmbeddedBrowserHandoffView; error?: string }>;
  confirmHandoffSwitch?(input: { tabId: string; transactionId: string; allow: boolean }): Promise<{ ok: boolean; state?: EmbeddedBrowserHandoffView; error?: string }>;
  cancelHandoff?(input: { tabId: string }): Promise<{ ok: boolean }>;
  siteLogin?(input: BrowserSiteLoginRequest): Promise<{ ok: boolean; saved?: boolean; error?: string }>;
  onEvent(listener: (event: EmbeddedBrowserEvent) => void): () => void;
};

export interface ElectronComputerPreviewAPI {
  current(conversationId: string): Promise<ComputerPreviewState | undefined>;
  onState(callback: (state: ComputerPreviewState) => void): () => void;
  subscribe(
    input: { conversationId: string; runId?: string; preset: 'compact' | 'expanded' },
    receive: (message: ComputerPreviewState | ComputerPreviewFrame) => void | Promise<void>,
  ): Promise<{ subscriptionId: string }>;
  setPreset(id: string, preset: ComputerPreviewPreset): Promise<void>;
  unsubscribe(id: string): Promise<void>;
  stopControl(id: string): Promise<void>;
}

export interface ElectronComputerStatus {
  connected: boolean;
  platform?: string;
  capabilities?: { supported: boolean; delivery: string; textInput: boolean };
  claim?: { type: 'endpoint'; endpointId: string; token: string };
  error?: string;
  reenrollmentRequired?: boolean;
  session?: {
    status: string;
    errorCode?: string;
    appId?: string;
    preparation?: { startedAt: number };
    dispatch?: 'notStarted' | 'started' | 'completed' | 'unknown';
  };
  permissions: { accessibility: boolean; screenRecording: string };
}

export interface ElectronComputerAccessSnapshot {
  authorizedAppIds: string[];
  allowAllApps: boolean;
  appsBusy: boolean;
  appsUnavailable: boolean;
  apps: Array<{ appId: string; name: string; running: boolean }>;
}

export interface ElectronComputerAPI {
  focusTarget(conversationId: string, previewId: string): Promise<void>;
  preview?: ElectronComputerPreviewAPI;
  status(): Promise<ElectronComputerStatus>;
  access(): Promise<ElectronComputerAccessSnapshot>;
  setAllAppAccess(allowed: boolean): Promise<ElectronComputerAccessSnapshot>;
  setAppAccess(
    appId: string,
    allowed: boolean,
  ): Promise<{
    authorizedAppIds: string[];
    apps: Array<{ appId: string; name: string; running: boolean }>;
  }>;
  stop(): Promise<{ ok: boolean }>;
  reenroll(): Promise<ElectronComputerStatus>;
}

export interface ElectronDeviceFoldersAPI {
  status(): Promise<
    ({ endpointId?: string; ready: boolean; gatewayAccess?: boolean } & DeviceFolderSnapshot) | undefined
  >;
  change(input: DeviceFolderChange): Promise<DeviceFolderSnapshot | undefined>;
}

export interface ElectronDeviceCapabilitiesAPI {
  status(): Promise<({ endpointId?: string; ready: boolean } & DesktopCapabilitySnapshot) | undefined>;
  change(input: DesktopDeviceCapabilityGrant): Promise<DesktopCapabilitySnapshot | undefined>;
}

export interface ElectronOpenDirectoryOptions {
  defaultPath?: string;
}

export interface ElectronFileAPI {
  readFile(filePath: string): Promise<string>;
  writeFile(filePath: string, content: string): Promise<{ success: boolean }>;
  listDirectory(
    dirPath: string,
  ): Promise<Array<{ name: string; path: string; isDirectory: boolean }>>;
  openDirectory(options?: ElectronOpenDirectoryOptions): Promise<string | null>;
  openFile(options?: { defaultPath?: string; extensions?: string[] }): Promise<string | null>;
  getPathForFile(file: File): string;
  pickEndpointFile(): Promise<{
    name: string;
    mimeType: string;
    size: number;
    dataBase64: string;
  } | null>;
  saveEndpointText(input: {
    suggestedName: string;
    content: string;
  }): Promise<{ saved: true; name: string } | { saved: false }>;
  watchFile(filePath: string, callback: (content: string) => void): void;
}

export interface ElectronSearchAPI {
  ripgrep(
    query: string,
    dirPath: string,
  ): Promise<
    Array<{
      filePath: string;
      lineNumber: number;
      lineContent: string;
      matchStart: number;
      matchEnd: number;
    }>
  >;
}

export interface ElectronAgentAPI {
  sendMessage(
    message: string,
    conversationId: string,
  ): Promise<{ done: boolean; error?: string }>;
  onStream(callback: (chunk: string) => void): void;
}

export interface ElectronTerminalDescriptor {
  terminalId: string;
  conversationId: string;
  transcriptId: string;
  terminalKey: string;
  cwd: string;
  replay: string;
  replaySequence: number;
  exited: boolean;
  exitCode?: number;
  signal?: number;
}

export interface ElectronTerminalAPI {
  create(input: {
    conversationId: string;
    transcriptId: string;
    terminalKey: string;
    cols: number;
    rows: number;
  }): Promise<ElectronTerminalDescriptor>;
  write(terminalId: string, data: string): void;
  resize(terminalId: string, cols: number, rows: number): Promise<{ ok: true }>;
  dispose(transcriptId: string, terminalKey: string): Promise<{ ok: true }>;
  onData(callback: (event: { terminalId: string; data: string; sequence: number }) => void): () => void;
  onExit(callback: (event: { terminalId: string; exitCode: number; signal: number }) => void): () => void;
  onError(callback: (event: { terminalId?: string; message: string }) => void): () => void;
}

export type StartupProgressPhase =
  | 'preparing-workspace'
  | 'checking-core'
  | 'starting-core'
  | 'connecting-assistant'
  | 'opening-workspace';

export interface StartupProgressDetail {
  phase: StartupProgressPhase;
}

export type ElectronUpdateState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export type ElectronUpdateStatus = {
  state: ElectronUpdateState;
  version?: string;
  releaseNotes?: string;
  releaseDate?: string;
  percent?: number;
  bytesPerSecond?: number;
  transferred?: number;
  total?: number;
  message?: string;
};

export interface ElectronUpdaterAPI {
  getStatus(): Promise<ElectronUpdateStatus>;
  check(): Promise<{ ok: boolean }>;
  quitAndInstall(): Promise<{ ok: boolean }>;
  onStatusChanged(callback: (status: ElectronUpdateStatus) => void): () => void;
}

export interface ElectronStartupAPI {
  onProgress(callback: (detail: StartupProgressDetail) => void): () => void;
  getDiagnostic?(): Promise<Record<string, unknown> | null>;
  copyDiagnostic?(): Promise<{ ok: boolean; message?: string }>;
  openDataDir?(): Promise<{ ok: boolean; message?: string }>;
  getUpdateStatus?(): Promise<ElectronUpdateStatus>;
  checkUpdate?(): Promise<{ ok: boolean; message?: string }>;
  quitAndInstall?(): Promise<{ ok: boolean; message?: string }>;
  retryGateway?(): Promise<{ ok: boolean; message?: string }>;
  onUpdateStatusChanged?(callback: (status: ElectronUpdateStatus) => void): () => void;
}

export interface ElectronCloudCompanionDiscovery {
  platformUrl: string;
  platformId: string;
  displayName: string;
  region: string;
  deploymentMode: 'cloud' | 'private' | 'development';
  managedRuntime: boolean;
  brainOrigin: string | null;
  consoleLoginUrl: string;
  hasSavedCloudToken: boolean;
}

export interface ElectronGatewayShellAPI {
  connection(): Promise<{
    mode: 'local' | 'remote';
    origin?: string;
    remoteOrigin: string;
    hasCredential: boolean;
    endpointConnected: boolean;
    error?: string;
  }>;
  switchConnection(input: {
    mode: 'local' | 'remote';
    origin?: string;
    credential?: string;
  }): Promise<{ ok: boolean; error?: string }>;
  discoverCloud?(input?: { platformUrl?: string }): Promise<
    | { ok: true; discovery: ElectronCloudCompanionDiscovery }
    | { ok: false; error: string }
  >;
  connectCloud?(input?: { platformUrl?: string; credential?: string }): Promise<
    | { ok: true; brainOrigin: string; displayName: string }
    | {
        ok: false;
        error: string;
        code?: 'AUTH_REQUIRED' | 'MANAGED_RUNTIME_UNAVAILABLE';
        consoleLoginUrl?: string;
      }
  >;
  getCredential(): Promise<string | undefined>;
  onExited(callback: (detail: { code: number | null; signal: string | null }) => void): () => void;
  restart(): Promise<{
    ok: boolean;
    message?: string;
    token?: string;
    port?: number;
  }>;
}

export type ElectronShellOpenResult =
  | {
      ok: true;
      app?: { name: string; path: string; iconDataUrl?: string };
      error?: undefined;
      code?: undefined;
    }
  | {
      ok: false;
      error: string;
      code?:
        | 'CANCELED'
        | 'INVALID_FILE'
        | 'INVALID_PATH'
        | 'NOT_FOUND'
        | 'NOT_FILE'
        | 'INVALID_APP'
        | 'TOO_LARGE'
        | 'WRITE_FAILED'
        | 'OPEN_FAILED'
        | string;
    };

export type ElectronRecentOpenWithApp = {
  iconDataUrl?: string;
  name: string;
  path: string;
  platform: 'darwin' | 'win32' | 'linux' | string;
  lastUsedAt: number;
};

export type ElectronRecommendedOpenWithApp = {
  iconDataUrl?: string;
  name: string;
  path: string;
  platform: 'darwin' | 'win32' | 'linux' | string;
  source: 'known';
};

export interface ElectronShellAPI {
  openExternalUrl(url: string): Promise<{ ok: true } | { ok: false; error: string }>;
  openPath(filePath: string): Promise<ElectronShellOpenResult>;
  openFileResource(fileResourceId: string): Promise<ElectronShellOpenResult>;
  openTemporaryFile(input: {
    fileName: string;
    data: Uint8Array;
  }): Promise<ElectronShellOpenResult>;
  showItemInFolder(filePath: string): Promise<{ success: boolean }>;
  showFileResourceInFolder(fileResourceId: string): Promise<{ success: boolean; error?: string }>;
  copyFileResourcePath(fileResourceId: string): Promise<ElectronShellOpenResult>;
  trashFileResource(fileResourceId: string): Promise<ElectronShellOpenResult>;
  chooseAppAndOpenPath(filePath: string): Promise<ElectronShellOpenResult>;
  chooseAppAndOpenFileResource(fileResourceId: string): Promise<ElectronShellOpenResult>;
  openPathWithApp(filePath: string, appPath: string): Promise<ElectronShellOpenResult>;
  openFileResourceWithApp(fileResourceId: string, appPath: string): Promise<ElectronShellOpenResult>;
  getRecentOpenWithApps(): Promise<ElectronRecentOpenWithApp[]>;
  getOpenWithAppsForPath(filePath: string): Promise<{
    recommended: ElectronRecommendedOpenWithApp[];
    recent: ElectronRecentOpenWithApp[];
  }>;
  getOpenWithAppsForFileResource(fileResourceId: string): Promise<{
    recommended: ElectronRecommendedOpenWithApp[];
    recent: ElectronRecentOpenWithApp[];
  }>;
  clearRecentOpenWithApps(): Promise<{ ok: true }>;
}

export interface ElectronClipboardAPI {
  writeText(text: string): Promise<boolean>;
  readText(): Promise<string>;
}

export type TccTriState = 'granted' | 'denied' | 'unknown';

export type ShellPermissionSnapshot = {
  fullDisk: TccTriState;
  screen: TccTriState;
  microphone: TccTriState;
  accessibility: TccTriState;
  automation: TccTriState;
  notifications: TccTriState;
  location: TccTriState;
};

export type PrivacyPaneKind =
  | 'fullDisk'
  | 'screen'
  | 'microphone'
  | 'accessibility'
  | 'automation'
  | 'notifications'
  | 'location'
  | 'camera';

export type LidAwakeStatusReason =
  | 'inactive'
  | 'active'
  | 'paused-on-battery'
  | 'helper-not-installed'
  | 'auth-cancelled'
  | 'access-denied'
  | 'helper-missing'
  | 'unsupported'
  | 'error';

export type LidAwakeState = {
  supported: boolean;
  preferred: boolean;
  active: boolean;
  onBattery: boolean;
  helperInstalled: boolean;
  reason: LidAwakeStatusReason;
  errorMessage?: string;
};

export type SystemSettingsBehavior = {
  platform: 'darwin' | 'win32' | 'linux';
  /** False when running unpackaged (e.g. electron:dev); macOS privacy lists may show "Electron". */
  packaged: boolean;
  runInBackground: boolean;
  backgroundSupported: boolean;
  openAtLogin: boolean;
  keepAwakeEnabled: boolean;
  keepAwakePreferred: boolean;
  keepAwakeWhenLidClosedSupported: boolean;
  keepAwakeWhenLidClosedPreferred: boolean;
  keepAwakeWhenLidClosedActive: boolean;
  keepAwakeWhenLidClosedState: LidAwakeState;
  notifyEnabled: boolean;
  notifySoundEnabled: boolean;
};

export type UninstallMode = 'manual' | 'native-uninstaller' | 'unsupported';

export type LinuxPackageKind = 'appimage' | 'deb' | 'unknown';

export type UninstallErrorCode =
  | 'PENDING_UPDATE'
  | 'NOT_PACKAGED'
  | 'UNINSTALLER_NOT_FOUND'
  | 'PLATFORM_UNSUPPORTED';

export type UninstallInfo = {
  packaged: boolean;
  platform: 'darwin' | 'win32' | 'linux';
  uninstallMode: UninstallMode;
  appPath: string;
  dataPath: string;
  dataSizeBytes: number | null;
  uninstallerPath: string | null;
  pendingUpdate: boolean;
  linuxPackageKind?: LinuxPackageKind;
  linuxDebPackageName?: string;
};

export type UninstallAppResult =
  | {
      ok: true;
      mode: 'manual' | 'native-uninstaller';
      linuxPackageKind?: LinuxPackageKind;
      debPackageName?: string;
    }
  | { ok: false; error: UninstallErrorCode };

export type ClearUserDataResult = { ok: true } | { ok: false; error: UninstallErrorCode };

export type PermissionRequestOutcome =
  | 'granted'
  | 'denied'
  | 'prompted'
  | 'opened-settings'
  | 'already-granted';

export type PermissionRequestResult = {
  status: TccTriState;
  outcome: PermissionRequestOutcome;
};

export type ElectronMenuItemModel =
  | { type: 'separator' }
  | {
      type: 'item';
      id: string;
      label: string;
      accelerator?: string;
      role?: string;
    };

export type ElectronMenuGroupModel = {
  id: string;
  label: string;
  items: ElectronMenuItemModel[];
};

export type ElectronCloseActivePayload = {
  embeddedBrowserFocused?: boolean;
};

export interface ElectronMenuAPI {
  getModel(): Promise<ElectronMenuGroupModel[]>;
  invoke(id: string): Promise<{ ok: true } | { ok: false; error: 'UNKNOWN_MENU_ACTION' }>;
  onNavigate(callback: (path: string) => void): () => void;
  onTogglePalette(callback: () => void): () => void;
  onQuickCapture(callback: () => void): () => void;
  onToggleSidebar(callback: () => void): () => void;
  onHistoryNavigate(callback: (delta: -1 | 1) => void): () => void;
  onCloseActive?(callback: (payload: ElectronCloseActivePayload) => void): () => void;
}

export interface ElectronVoiceInputHotkeyAPI {
  onEvent(callback: (action: 'press' | 'release') => void): () => void;
}

export type ElectronUiLanguage = 'en' | 'zh';

export interface ElectronLocaleAPI {
  getLanguage(): Promise<ElectronUiLanguage>;
  setLanguage(language: ElectronUiLanguage): Promise<{ ok: true; language: ElectronUiLanguage }>;
  onChanged(callback: (language: ElectronUiLanguage) => void): () => void;
}

export type ElectronThemePreference = 'light' | 'dark' | 'system';
export type ElectronColorScheme = 'default' | 'porcelain' | 'emerald' | 'clay';

export interface ElectronThemeAPI {
  getPreference(): Promise<ElectronThemePreference>;
  setPreference(
    theme: ElectronThemePreference,
  ): Promise<{ ok: true; theme: ElectronThemePreference }>;
  getColorScheme?(): Promise<ElectronColorScheme>;
  setColorScheme?(
    colorScheme: ElectronColorScheme,
  ): Promise<{ ok: true; colorScheme: ElectronColorScheme }>;
}

export interface ElectronCronDisplayWakeAPI {
  setDisplaySleepPrevented(enabled: boolean): Promise<void>;
}

export interface ElectronFullscreenAPI {
  enter(): Promise<void>;
  exit(): Promise<void>;
  toggle(): Promise<void>;
  isFullscreen(): Promise<boolean>;
  onChange(callback: (isFullscreen: boolean) => void): () => void;
}

export interface ElectronSpacePopoutAPI {
  open(input: {
    extensionId: string;
    title?: string;
    alwaysOnTop?: boolean;
  }): Promise<{ ok: true } | { ok: false; error: string }>;
}

export type DesktopPetAction =
  | 'idle'
  | 'sleep'
  | 'wake'
  | 'greet'
  | 'prepare'
  | 'research'
  | 'read'
  | 'create'
  | 'execute'
  | 'wait'
  | 'success'
  | 'concern'
  | 'pet'
  | 'pickedUp'
  | 'released';

export type DesktopPetBehaviorMode = 'focus' | 'companion' | 'playful';

export type DesktopPetActivityPhase =
  | 'preparing'
  | 'planning'
  | 'researching'
  | 'reading'
  | 'editing'
  | 'running'
  | 'browsing'
  | 'compacting'
  | 'waiting';

export type DesktopPetActivity = {
  phase?: DesktopPetActivityPhase;
  detail?: string;
  completed?: number;
  total?: number;
};

export type DesktopPetAnchor = {
  x: number;
  y: number;
};

export type DesktopPetContentSize = {
  width: number;
  height: number;
};

export type DesktopPetDragPoint = {
  screenX: number;
  screenY: number;
};

export type DesktopPetAnimation = {
  imageDataUrl: string;
  frameWidth: number;
  frameHeight: number;
  frameCount: number;
  fps: number;
  loop: boolean;
  offsetX: number;
  offsetY: number;
  sheetWidth?: number;
  sheetHeight?: number;
};

export type DesktopPetPersonaTone = 'calm' | 'warm' | 'playful' | 'focused';

export type DesktopPetPersona = {
  tone: DesktopPetPersonaTone;
  warmth: number;
  energy: number;
  humor: number;
  phrases?: {
    greeting?: string[];
    success?: string[];
    waiting?: string[];
    error?: string[];
  };
};

type DesktopPetBase = {
  id: string;
  name: string;
  description: string;
  i18nKey?: string;
  sourcePrompt?: string;
  builtin: boolean;
  canvasWidth: number;
  canvasHeight: number;
  thumbnailDataUrl: string;
  persona?: DesktopPetPersona;
};

export type DesktopPetDefinition = DesktopPetBase &
  (
    | { renderer: 'loopi' }
    | { renderer: 'spritesheet'; animations: Record<DesktopPetAction, DesktopPetAnimation> }
  );

export type DesktopPetIssue = {
  dir: string;
  reason: string;
  details?: string[];
};

export type DesktopPetCreateRequest = {
  name?: string;
  prompt: string;
  description?: string;
  overwrite?: boolean;
};

export type DesktopPetCreateResult = {
  id: string;
  name: string;
  dir: string;
  manifestPath: string;
  sourcePrompt?: string;
};

export type DesktopPetPrefs = {
  enabled: boolean;
  showOnStartup: boolean;
  selectedPetId: string;
  alwaysOnTop: boolean;
  bubbleEnabled: boolean;
  clickThroughWhenIdle: boolean;
  muted: boolean;
  behaviorMode: DesktopPetBehaviorMode;
  proactiveTipsEnabled: boolean;
  interactionEnabled: boolean;
  reducedMotion: boolean;
  remindersPausedUntil?: number;
  sizePercent: number;
  collapsed: boolean;
  anchor?: DesktopPetAnchor;
};

export type PetSessionState = 'running' | 'waiting' | 'success' | 'error';

export type PetFeedback = {
  version: 2;
  taskState: 'working' | 'waiting' | 'success' | 'error';
  publicSummary?: string;
  reassurance?:
    | 'making_progress'
    | 'waiting_safely'
    | 'completed'
    | 'work_preserved'
    | 'details_available';
  nextAction?: {
    type: 'open_session' | 'confirm' | 'review_error';
    label: 'open_session' | 'confirm' | 'review_error';
  };
  sensitivity: 'public' | 'private';
  progress?: { completed: number; total: number };
};

export type PetSessionUpdate = {
  conversationId: string;
  runId: string;
  sessionLabel: string;
  sequence: number;
  timestamp: number;
  state: PetSessionState;
  phase: DesktopPetActivityPhase;
  action: string;
  animation?: DesktopPetAction;
  priority?: 'low' | 'normal' | 'high';
  detail?: string;
  progress?: { completed: number; total: number };
  outputTail?: string;
  outputLines?: string[];
  publicSummary?: string;
  feedback?: PetFeedback;
};

export type DesktopPetRelationshipMoment = 'first_meeting' | 'new_day' | 'returning';

export type DesktopPetRelationship = {
  firstMetAt: number;
  lastSeenAt: number;
  completedTaskCount: number;
  unlockedReactions: string[];
  recentCompletedRunIds: string[];
};

export type DesktopPetState = {
  prefs: DesktopPetPrefs;
  relationship: DesktopPetRelationship;
  relationshipMoment?: DesktopPetRelationshipMoment;
  pets: DesktopPetDefinition[];
  visible: boolean;
  customPetsDir: string;
  petIssues: DesktopPetIssue[];
  activities: PetSessionUpdate[];
};

export interface ElectronDesktopPetAPI {
  onPointerChanged(callback: (point: { x: number; y: number }) => void): () => void;
  getState(): Promise<DesktopPetState>;
  setPrefs(patch: Partial<DesktopPetPrefs>): Promise<DesktopPetState>;
  show(): Promise<void>;
  hide(): Promise<void>;
  toggle(): Promise<void>;
  resetPosition(): Promise<DesktopPetState>;
  openMainWindow(path?: string): Promise<void>;
  setClickThrough(enabled: boolean): Promise<void>;
  sendEvent(event: PetSessionUpdate): Promise<void>;
  acknowledgeEvent(conversationId: string, runId: string): Promise<void>;
  openCustomPetsDir(): Promise<{ ok: true } | { ok: false; error: string }>;
  createFromPrompt(
    request: DesktopPetCreateRequest,
  ): Promise<{ ok: true; result: DesktopPetCreateResult } | { ok: false; error: string }>;
  startDrag(point: DesktopPetDragPoint): Promise<void>;
  drag(point: DesktopPetDragPoint): Promise<void>;
  endDrag(): Promise<void>;
  setContentSize(size: DesktopPetContentSize): Promise<void>;
  onStateChanged(callback: (state: DesktopPetState) => void): () => void;
  onEvent(callback: (event: PetSessionUpdate) => void): () => void;
}

export interface ElectronSystemSettingsAPI {
  getBehavior(): Promise<SystemSettingsBehavior>;
  setBehavior(patch: {
    runInBackground?: boolean;
    openAtLogin?: boolean;
    keepAwakePreferred?: boolean;
    keepAwakeWhenLidClosedPreferred?: boolean;
    notifyEnabled?: boolean;
    notifySoundEnabled?: boolean;
  }): Promise<{ ok: true; behavior: SystemSettingsBehavior }>;
  onBehaviorChanged?(callback: (behavior: SystemSettingsBehavior) => void): () => void;
  uninstallLidAwakeHelper?(): Promise<
    | { ok: true; behavior: SystemSettingsBehavior }
    | { ok: false; error: string; behavior: SystemSettingsBehavior }
  >;
  openPowerSettings?(): Promise<{ ok: true } | { ok: false; error: string }>;
  getPermissions(options?: { probe?: boolean }): Promise<ShellPermissionSnapshot>;
  openPrivacy(kind: PrivacyPaneKind): Promise<{ ok: true } | { ok: false; error: string }>;
  openPermissionGuide?(target: PermissionGuideTarget): Promise<{ ok: boolean }>;
  requestMicrophone(): Promise<PermissionRequestResult>;
  requestAccessibility(): Promise<PermissionRequestResult>;
  requestNotifications(): Promise<PermissionRequestResult>;
  showEndpointNotification(input: {
    title: string;
    body: string;
  }): Promise<{ ok: true } | { ok: false; error: string }>;
  showProductNotification(input: {
    id: string;
    title: string;
    body: string;
    target: NotificationTarget;
    allowWhenFocused?: boolean;
  }): Promise<
    | { ok: true; outcome: 'shown' | 'suppressed-focused' }
    | { ok: false; error: string }
  >;
  requestScreen(): Promise<PermissionRequestResult>;
  getUninstallInfo(): Promise<UninstallInfo>;
  clearUserData(): Promise<ClearUserDataResult>;
  uninstallApp(options?: { removeUserData?: boolean }): Promise<UninstallAppResult>;
}

export type ElectronUnderstandingSourceCategory =
  | 'files'
  | 'recent_documents'
  | 'calendar'
  | 'tasks'
  | 'notes'
  | 'mail'
  | 'messages'
  | 'code_activity';

export interface ElectronUnderstandingSourceDefinition {
  id: string;
  category: ElectronUnderstandingSourceCategory;
  platform: 'darwin' | 'win32' | 'linux' | 'all';
  tier: 1 | 2 | 3;
  requiresOsPermission: boolean;
  defaultOwnerAttribution: 'user' | 'other' | 'shared' | 'unknown';
  displayName: string;
  description: string;
  availability: 'available' | 'unavailable';
  permission: 'not_requested' | 'granted' | 'denied' | 'unavailable';
  defaultAccessMode: 'once' | 'continuous';
  supportedAccessModes: Array<'once' | 'continuous'>;
  recommended: boolean;
  sensitive: boolean;
}

export interface ElectronLocalSourcePreview {
  sourceId: string;
  detected: boolean;
  itemCount: number;
  summary?: string;
}

export interface ElectronUnderstandingSourceItem {
  id: string;
  sourceId: string;
  type:
    | 'document'
    | 'calendar_event'
    | 'task'
    | 'note'
    | 'mail'
    | 'message'
    | 'code_activity'
    | 'bookmark';
  title: string;
  text?: string;
  group?: string;
  resourceUri?: string;
  occurredAt?: number;
  modifiedAt?: number;
  startsAt?: number;
  endsAt?: number;
  ownerAttribution: 'user' | 'other' | 'shared' | 'unknown';
  sensitivity: 'normal' | 'personal' | 'secret' | 'regulated';
  evidenceRef: string;
}

export interface ElectronUnderstandingSourceCollectionResult {
  sourceId: string;
  status: 'completed' | 'denied' | 'failed';
  items: ElectronUnderstandingSourceItem[];
  checkpoint?: { fingerprint: string; collectedAt: number };
  error?: string;
}

export interface ElectronUnderstandingSourceCollectOptions {
  excludeIds?: string[];
  customNoteDirectories?: string[];
}

export interface ElectronUnderstandingSourcesAPI {
  catalog(): Promise<ElectronUnderstandingSourceDefinition[]>;
  preview?(options?: { customNoteDirectories?: string[] }): Promise<ElectronLocalSourcePreview[]>;
  collect(
    sourceIds: string[],
    options?: ElectronUnderstandingSourceCollectOptions,
  ): Promise<ElectronUnderstandingSourceCollectionResult[]>;
}

export interface ElectronScreenshotHistoryItem {
  id: string;
  createdAt: number;
  width: number;
  height: number;
  action: 'copy' | 'save' | 'pin' | 'chat' | 'note';
  previewDataUrl: string;
}

export interface ElectronScreenshotDeliveryPayload {
  id: string;
  createdAt: number;
  pngBase64: string;
  fileName: string;
  width: number;
  height: number;
  prompt?: string;
  targetMode: 'chat' | 'note';
}

export interface ElectronScreenshotAPI {
  start(options?: { hideWindow?: boolean }): Promise<{ ok: boolean; reason?: string }>;
  getPreferences(): Promise<{ hideMainWindow: boolean }>;
  setPreferences(patch: { hideMainWindow?: boolean }): Promise<{ hideMainWindow: boolean }>;
  getHistory(): Promise<ElectronScreenshotHistoryItem[]>;
  takePendingDeliveries(): Promise<ElectronScreenshotDeliveryPayload[]>;
  ackDelivery?(id: string): Promise<{ ok: true }>;
  onDeliverToChat(callback: (payload: ElectronScreenshotDeliveryPayload) => void): () => void;
}

export interface ElectronScreenshotShortcutAPI {
  get(): Promise<{ shortcut: string; defaultShortcut: string; registered: boolean }>;
  setRecording(active: boolean): Promise<void>;
  set(shortcut: string): Promise<'ok' | 'invalid' | 'conflict' | 'saveFailed'>;
}

export interface ElectronAPI {
  intake?: ElectronIntakeAPI;
  browser?: EmbeddedBrowserAPI;
  computer?: ElectronComputerAPI;
  deviceFolders?: ElectronDeviceFoldersAPI;
  deviceCapabilities?: ElectronDeviceCapabilitiesAPI;
  clipboard?: ElectronClipboardAPI;
  shell?: ElectronShellAPI;
  file: ElectronFileAPI;
  search: ElectronSearchAPI;
  agent: ElectronAgentAPI;
  terminal?: ElectronTerminalAPI;
  understandingSources?: ElectronUnderstandingSourcesAPI;
  startup?: ElectronStartupAPI;
  gateway?: ElectronGatewayShellAPI;
  updater?: ElectronUpdaterAPI;
  platform: 'darwin' | 'win32' | 'linux';
  screenshot?: ElectronScreenshotAPI;
  screenshotShortcut?: ElectronScreenshotShortcutAPI;
  voiceInputHotkey?: ElectronVoiceInputHotkeyAPI;
  menu?: ElectronMenuAPI;
  locale?: ElectronLocaleAPI;
  theme?: ElectronThemeAPI;
  cron?: ElectronCronDisplayWakeAPI;
  fullscreen?: ElectronFullscreenAPI;
  spacePopout?: ElectronSpacePopoutAPI;
  pet?: ElectronDesktopPetAPI;
  system?: ElectronSystemSettingsAPI;
}

/**
 * Compile-time contract enforced on `electron/preload.ts`: requires every
 * namespace and optional method on `ElectronAPI` (`screenshot` and
 * `screenshotShortcut` may evaluate to `undefined` on unsupported platforms).
 */
export type ElectronPreloadAPI = {
  [K in keyof Required<ElectronAPI>]: K extends 'screenshot'
    ? Required<ElectronScreenshotAPI> | undefined
    : K extends 'screenshotShortcut'
      ? ElectronScreenshotShortcutAPI | undefined
      : K extends 'computer'
        ? Required<ElectronComputerAPI>
        : K extends 'gateway'
          ? Required<ElectronGatewayShellAPI>
          : K extends 'startup'
            ? Required<ElectronStartupAPI>
            : K extends 'understandingSources'
              ? Required<ElectronUnderstandingSourcesAPI>
              : NonNullable<ElectronAPI[K]>;
};
