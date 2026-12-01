import { APP_TOOL_REVISIONS } from '../common/deviceToolCatalog';

export interface MobileAppUIStateSnapshot {
  activeTab: string;
  visibleTabs: string[];
  appearance: string;
  colorPreset: string;
  language: string;
}

export interface MobileAppAppearanceResult {
  appearance: string;
  colorPreset: string;
}

export interface MobileAppReminderResult {
  scheduled: boolean;
  reminderId: string;
  fireAtMs: number;
}

export interface MobileAppScanResult {
  mode: string;
  text: string;
  pageCount: number;
}

export interface MobileAppToolHooks {
  readUIState: () => MobileAppUIStateSnapshot;
  openUI: (target: string, tab: string, spaceId: string) => boolean;
  setAppearance: (appearance: string, colorPreset: string) => Promise<MobileAppAppearanceResult>;
  clipboardWrite: (text: string) => Promise<void>;
  shareContent: (text: string, title: string) => Promise<void>;
  scheduleReminder: (title: string, body: string, afterSeconds: number) => Promise<MobileAppReminderResult>;
  scanDocument: (mode: string) => Promise<MobileAppScanResult>;
}

interface MobileAppInvocation {
  invocationId: string;
  toolName: string;
  arguments: Record<string, Object | string | number | boolean>;
  descriptorRevision: string;
  confirmationRequired: boolean;
  deadlineAt: number;
}

interface ToolEnvelopeItem {
  type: string;
  value: Object;
}

interface ToolResultPayload {
  invocationId: string;
  content: ToolEnvelopeItem[];
}

interface ToolErrorPayload {
  invocationId: string;
  code: string;
  message: string;
}

interface ToolIdPayload {
  invocationId: string;
}

interface CheckInteractiveValue { active: boolean; }
interface OpenUIValue { opened: boolean; target: string; }
interface ClipboardWriteValue { copied: boolean; length: number; }
interface ShareContentValue { presented: boolean; }

const WRITE_TOOLS: string[] = [
  'provider_mobile_app.open_ui',
  'provider_mobile_app.set_appearance',
  'provider_mobile_app.clipboard_write',
  'provider_mobile_app.share_content',
  'provider_mobile_app.schedule_reminder',
];

const VALID_OPEN_TARGETS: string[] = ['tab', 'space', 'spaces_hub', 'bottom_tab_editor', 'settings', 'search'];
const VALID_TABS: string[] = ['ada', 'conversations', 'workbench', 'notes', 'library'];
const VALID_APPEARANCES: string[] = ['system', 'light', 'dark'];
const VALID_PRESETS: string[] = ['default', 'porcelain', 'emerald', 'clay'];

let activeHooks: MobileAppToolHooks | undefined = undefined;
const cancelledInvocations: Set<string> = new Set<string>();

export function registerMobileAppToolHooks(hooks: MobileAppToolHooks | undefined): void {
  activeHooks = hooks;
}

export function cancelMobileAppTool(invocationId: string): void {
  cancelledInvocations.add(invocationId);
}

function failTool(
  send: (kind: string, body: Object) => void,
  invocationId: string,
  code: string,
  message: string = 'Mobile app tool unavailable: ' + code,
): void {
  const err: ToolErrorPayload = { invocationId, code, message };
  send('tool.error', err);
}

function sendToolResult(
  send: (kind: string, body: Object) => void,
  invocationId: string,
  value: Object,
): void {
  const result: ToolResultPayload = { invocationId, content: [{ type: 'json', value }] };
  send('tool.result', result);
}

function stringArg(args: Record<string, Object | string | number | boolean>, key: string): string {
  const raw = args[key];
  return typeof raw === 'string' ? raw : '';
}

function numberArg(args: Record<string, Object | string | number | boolean>, key: string): number {
  const raw = args[key];
  return typeof raw === 'number' ? raw : -1;
}

export function invokeMobileAppTool(
  payload: Object,
  send: (kind: string, body: Object) => void,
  appProviderReady: boolean,
): void {
  const request = payload as MobileAppInvocation;
  const id = request.invocationId;
  const expectedRevision = APP_TOOL_REVISIONS[request.toolName];
  if (!expectedRevision) {
    failTool(send, id, 'TOOL_NOT_FOUND');
    return;
  }
  if (!appProviderReady) {
    failTool(send, id, 'ENDPOINT_NOT_FOREGROUND');
    return;
  }
  if (request.descriptorRevision !== expectedRevision) {
    failTool(send, id, 'TOOL_REVISION_MISMATCH');
    return;
  }
  const expectedConfirm = WRITE_TOOLS.includes(request.toolName);
  if (request.confirmationRequired !== expectedConfirm || !request.arguments || typeof request.arguments !== 'object') {
    failTool(send, id, 'INVALID_ARGUMENTS');
    return;
  }
  if (request.deadlineAt <= Date.now()) {
    failTool(send, id, 'TOOL_TIMEOUT');
    return;
  }

  const received: ToolIdPayload = { invocationId: id };
  send('tool.received', received);

  if (request.toolName === 'provider_mobile_app.check_interactive') {
    if (Object.keys(request.arguments).length !== 0) {
      failTool(send, id, 'INVALID_ARGUMENTS');
      return;
    }
    const active: CheckInteractiveValue = { active: true };
    sendToolResult(send, id, active);
    return;
  }

  void executeMobileAppAsync(request, send);
}

async function executeMobileAppAsync(
  request: MobileAppInvocation,
  send: (kind: string, body: Object) => void,
): Promise<void> {
  const id = request.invocationId;
  const args = request.arguments;
  const hooks: MobileAppToolHooks | undefined = activeHooks;
  if (!hooks) {
    failTool(send, id, 'ENDPOINT_NOT_FOREGROUND', 'Foreground UI hooks are unavailable');
    return;
  }
  cancelledInvocations.delete(id);

  try {
    let value: Object;
    if (request.toolName === 'provider_mobile_app.get_ui_state') {
      if (Object.keys(args).length !== 0) {
        failTool(send, id, 'INVALID_ARGUMENTS');
        return;
      }
      value = hooks.readUIState();
    } else if (request.toolName === 'provider_mobile_app.open_ui') {
      const target = stringArg(args, 'target');
      const tab = stringArg(args, 'tab');
      const spaceId = stringArg(args, 'spaceId');
      if (!VALID_OPEN_TARGETS.includes(target)) {
        failTool(send, id, 'INVALID_ARGUMENTS');
        return;
      }
      if (target === 'tab' && !VALID_TABS.includes(tab)) {
        failTool(send, id, 'INVALID_ARGUMENTS');
        return;
      }
      if (target === 'space' && spaceId.trim().length === 0) {
        failTool(send, id, 'INVALID_ARGUMENTS');
        return;
      }
      const opened = hooks.openUI(target, tab, spaceId);
      const result: OpenUIValue = { opened, target };
      value = result;
    } else if (request.toolName === 'provider_mobile_app.set_appearance') {
      const appearance = stringArg(args, 'appearance');
      const colorPreset = stringArg(args, 'colorPreset');
      if (appearance.length > 0 && !VALID_APPEARANCES.includes(appearance)) {
        failTool(send, id, 'INVALID_ARGUMENTS');
        return;
      }
      if (colorPreset.length > 0 && !VALID_PRESETS.includes(colorPreset)) {
        failTool(send, id, 'INVALID_ARGUMENTS');
        return;
      }
      const appearanceChange: Promise<MobileAppAppearanceResult> = hooks.setAppearance(appearance, colorPreset);
      value = await appearanceChange;
    } else if (request.toolName === 'provider_mobile_app.clipboard_write') {
      const text = stringArg(args, 'text');
      if (text.length === 0 || text.length > 20000) {
        failTool(send, id, 'INVALID_ARGUMENTS');
        return;
      }
      const clipboardWrite: Promise<void> = hooks.clipboardWrite(text);
      await clipboardWrite;
      const result: ClipboardWriteValue = { copied: true, length: text.length };
      value = result;
    } else if (request.toolName === 'provider_mobile_app.share_content') {
      const text = stringArg(args, 'text');
      const title = stringArg(args, 'title');
      if (text.length === 0 || text.length > 20000 || title.length > 200) {
        failTool(send, id, 'INVALID_ARGUMENTS');
        return;
      }
      const shareContent: Promise<void> = hooks.shareContent(text, title);
      await shareContent;
      const result: ShareContentValue = { presented: true };
      value = result;
    } else if (request.toolName === 'provider_mobile_app.schedule_reminder') {
      const title = stringArg(args, 'title').trim();
      const body = stringArg(args, 'body').slice(0, 500);
      const afterSeconds = Math.floor(numberArg(args, 'afterSeconds'));
      if (title.length === 0 || title.length > 200 || afterSeconds < 5 || afterSeconds > 604800) {
        failTool(send, id, 'INVALID_ARGUMENTS');
        return;
      }
      const reminder: Promise<MobileAppReminderResult> = hooks.scheduleReminder(title, body, afterSeconds);
      value = await reminder;
    } else if (request.toolName === 'provider_mobile_app.scan_document') {
      const mode = stringArg(args, 'mode');
      if (mode !== 'document' && mode !== 'qr') {
        failTool(send, id, 'INVALID_ARGUMENTS');
        return;
      }
      const scan: Promise<MobileAppScanResult> = hooks.scanDocument(mode);
      value = await scan;
    } else {
      failTool(send, id, 'TOOL_NOT_FOUND');
      return;
    }

    if (cancelledInvocations.has(id)) {
      cancelledInvocations.delete(id);
      const cancelled: ToolIdPayload = { invocationId: id };
      send('tool.cancelled', cancelled);
      return;
    }
    if (request.deadlineAt <= Date.now()) {
      failTool(send, id, 'TOOL_TIMEOUT');
      return;
    }
    sendToolResult(send, id, value);
  } catch (err) {
    if (cancelledInvocations.has(id)) {
      cancelledInvocations.delete(id);
      const cancelled: ToolIdPayload = { invocationId: id };
      send('tool.cancelled', cancelled);
      return;
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    const code = rawMsg === 'CAPABILITY_UNSUPPORTED' || rawMsg === 'PERMISSION_DENIED' || rawMsg === 'CANCELLED'
      ? rawMsg
      : 'PERMISSION_DENIED';
    if (code === 'CANCELLED') {
      const cancelled: ToolIdPayload = { invocationId: id };
      send('tool.cancelled', cancelled);
      return;
    }
    failTool(send, id, code, rawMsg);
  }
}
