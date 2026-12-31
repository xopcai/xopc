/**
 * Shared types for system-settings IPC (main process). Renderers mirror in web types.
 */

export type TccTriState = 'granted' | 'denied' | 'unknown';

/** Best-effort permission / consent flags (TCC on macOS, where supported on win32, else unknown on linux). */
export type ShellPermissionSnapshot = {
  fullDisk: TccTriState;
  screen: TccTriState;
  microphone: TccTriState;
  accessibility: TccTriState;
  /** No reliable read on most systems; use open-privacy. */
  automation: TccTriState;
  notifications: TccTriState;
  location: TccTriState;
};

export type PrivacyPaneKind =
  | 'fullDisk'
  | 'storage'
  | 'screen'
  | 'microphone'
  | 'accessibility'
  | 'automation'
  | 'notifications'
  | 'location'
  | 'camera';

export type GuidedPrivacyPane = Extract<PrivacyPaneKind, 'accessibility' | 'screen' | 'fullDisk'>;
export type PermissionGuideTarget = GuidedPrivacyPane;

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
