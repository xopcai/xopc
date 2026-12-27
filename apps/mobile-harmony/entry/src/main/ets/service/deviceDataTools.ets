import { signedHttpRequest } from './requestProof';
import { abilityAccessCtrl, bundleManager, common, Permissions } from '@kit.AbilityKit';
import { UIContext } from '@kit.ArkUI';
import { util } from '@kit.ArkTS';
import { contact } from '@kit.ContactsKit';
import { calendarManager } from '@kit.CalendarKit';
import { i18n } from '@kit.LocalizationKit';
import { http } from '@kit.NetworkKit';
import { DEVICE_TOOL_REVISIONS } from '../common/deviceToolCatalog';
import { XopcChatAttachment } from '../model/chat';
import { layoutState } from './layoutState';
import { gatewaySession } from './gatewaySession';
import { pickChatAttachment } from './chatAttachmentPicker';
import { pickChatPhoto } from './chatPhotoPicker';
import { normalizeArtifactSegments, readMobileArtifactFile, sha256Hex, writeMobileArtifactFile } from './deviceArtifactFs';
import { openDeviceLocationConsent, XopcLocationConsentHandle } from './deviceLocationConsent';

interface XopcDeviceDataArgs {
  field?: string;
  startAt?: number;
  endAt?: number;
  title?: string;
  workspaceId?: string;
  relativePath?: string;
  uploadUrl?: string;
  maxBytes?: number;
  artifactUri?: string;
  downloadUrl?: string;
  expectedSha256?: string;
  expectedSize?: number;
}
interface XopcDeviceDataGrant { path: string; token: string; maxBytes: number; expiresAt: number; }
interface XopcDeviceDataInvocation { invocationId: string; toolName: string; arguments: XopcDeviceDataArgs; descriptorRevision: string; confirmationRequired: boolean; gatewayCapabilityAuthorized?: boolean; deadlineAt: number; uploadGrant?: XopcDeviceDataGrant; }
interface XopcDeviceDataStatus { invocationId: string; code?: string; message?: string; }
interface XopcDeviceDataContact { id: string; name: string; phones: string[]; emails: string[]; }
interface XopcDeviceDataEvent { startAt: number; endAt: number; allDay: boolean; busy: boolean; title?: string; }
interface XopcDeviceDataCalendar { capturedAt: number; startAt: number; endAt: number; timeZone: string; accessScope: string; truncated: boolean; events: XopcDeviceDataEvent[]; }
interface XopcCreatedEvent { id: string; }
interface XopcArtifactExportPayload { artifactUri: string; sha256: string; size: number; mimeType: string; }
interface XopcArtifactImportPayload { relativePath: string; sha256: string; size: number; }
interface XopcArtifactEnvelope { ok: boolean; error?: string; result?: XopcArtifactExportPayload | XopcArtifactImportPayload; }
interface XopcDeviceDataJson { type: string; value: XopcDeviceDataContact | XopcDeviceDataCalendar | XopcCreatedEvent | XopcArtifactEnvelope; }
interface XopcDeviceDataFile { type: string; fileId: string; name: string; mimeType: string; size: number; sha256: string; }
interface XopcDeviceDataFileEnvelope { ok: boolean; payload?: XopcDeviceDataFile; }
interface XopcDeviceDataResult { invocationId: string; content: (XopcDeviceDataJson | XopcDeviceDataFile)[]; }
interface XopcDeviceDataHeaders { Authorization: string; 'Content-Type': string; 'x-endpoint-id': string; 'x-endpoint-upload-token': string; }
interface XopcDeviceDataPending { cancel: () => void; backgroundSafe: boolean; }
let xopcDeviceDataContext: common.UIAbilityContext | undefined;
let xopcDeviceDataUi: UIContext | undefined;
let xopcDeviceDataBusy: boolean = false;
let xopcDeviceDataPicker: boolean = false;
const xopcDeviceDataPending: Map<string, XopcDeviceDataPending> = new Map<string, XopcDeviceDataPending>();
export function attachDeviceDataTools(context: common.UIAbilityContext, ui: UIContext): void { xopcDeviceDataContext = context; xopcDeviceDataUi = ui; }
export function hasActiveDeviceDataPicker(): boolean { return xopcDeviceDataPicker; }
export function cancelDeviceDataTool(id: string): void { xopcDeviceDataPending.get(id)?.cancel(); }
export function cancelAllDeviceDataTools(): void { xopcDeviceDataPending.forEach((pending: XopcDeviceDataPending): void => { pending.cancel(); }); }
export function cancelForegroundDeviceDataTools(): void {
  xopcDeviceDataPending.forEach((pending: XopcDeviceDataPending): void => {
    if (!pending.backgroundSafe) pending.cancel();
  });
}
export async function prepareDeviceCapabilityPermission(name: string): Promise<void> {
  let permissions: Permissions[] = [];
  if (name === 'mobile.calendar.query_events' || name === 'mobile.calendar.query_free_busy') {
    permissions = ['ohos.permission.READ_CALENDAR'];
  } else if (name === 'mobile.calendar.create_event') {
    permissions = ['ohos.permission.READ_CALENDAR', 'ohos.permission.WRITE_CALENDAR'];
  } else if (name === 'mobile.device.get_location') {
    permissions = ['ohos.permission.APPROXIMATELY_LOCATION'];
  }
  if (!permissions.length) return;
  if (!xopcDeviceDataContext || xopcDeviceDataBusy || xopcDeviceDataPicker) throw new Error('TOOL_BUSY');
  xopcDeviceDataBusy = true;
  xopcDeviceDataPicker = true;
  try {
    const grant = await abilityAccessCtrl.createAtManager().requestPermissionsFromUser(xopcDeviceDataContext, permissions);
    if (grant.authResults.length !== permissions.length || grant.authResults.some((value: number): boolean => value !== 0)) {
      throw new Error('PERMISSION_DENIED');
    }
  } finally {
    xopcDeviceDataPicker = false;
    xopcDeviceDataBusy = false;
  }
}

export function invokeDeviceDataTool(payload: Object, send: (kind: string, body: Object) => void): void {
  const request = payload as XopcDeviceDataInvocation;
  const names: string[] = ['mobile.file.pick', 'mobile.media.pick', 'mobile.camera.capture', 'mobile.contacts.pick', 'mobile.calendar.query_events', 'mobile.calendar.query_free_busy', 'mobile.calendar.create_event', 'mobile.artifact.export', 'mobile.artifact.import'];
  const index: number = names.indexOf(request.toolName);
  const fail = (code: string): void => { const status: XopcDeviceDataStatus = { invocationId: request.invocationId, code, message: 'Device data request failed: ' + code }; send('tool.error', status); };
  if (index < 0) { fail('TOOL_NOT_FOUND'); return; }
  if (request.descriptorRevision !== DEVICE_TOOL_REVISIONS[index + 3]) { fail('TOOL_REVISION_MISMATCH'); return; }
  const calendar: boolean = index === 4 || index === 5;
  const create: boolean = index === 6;
  const contactPick: boolean = index === 3;
  const artifactExport: boolean = index === 7;
  const artifactImport: boolean = index === 8;
  const artifact: boolean = artifactExport || artifactImport;
  const args: XopcDeviceDataArgs = request.arguments;
  const argKeys: string[] = args ? Object.keys(args) : [];
  const validArtifactExport: boolean = artifactExport
    && typeof args?.relativePath === 'string' && args.relativePath.length >= 1 && args.relativePath.length <= 4096
    && typeof args?.uploadUrl === 'string' && args.uploadUrl.length >= 8 && args.uploadUrl.length <= 2048
    && argKeys.every((k: string): boolean => ['relativePath', 'uploadUrl', 'workspaceId', 'maxBytes'].includes(k));
  const validArtifactImport: boolean = artifactImport
    && typeof args?.artifactUri === 'string' && args.artifactUri.length >= 16
    && typeof args?.downloadUrl === 'string' && args.downloadUrl.length >= 8 && args.downloadUrl.length <= 2048
    && typeof args?.expectedSha256 === 'string' && args.expectedSha256.length === 64
    && typeof args?.relativePath === 'string' && args.relativePath.length >= 1 && args.relativePath.length <= 4096
    && argKeys.every((k: string): boolean => ['artifactUri', 'downloadUrl', 'expectedSha256', 'expectedSize', 'relativePath', 'workspaceId'].includes(k));
  if (!args || request.confirmationRequired !== (create || artifact)
    || ((calendar || create) && (argKeys.length !== (create ? 3 : 2) || !Number.isSafeInteger(args.startAt) || !Number.isSafeInteger(args.endAt) || args.startAt! < 0 || args.endAt! <= args.startAt! || args.endAt! - args.startAt! > 7 * 86400000))
    || (contactPick && (argKeys.length !== 1 || ['phone', 'email'].indexOf(args.field ?? '') < 0))
    || (create && (typeof args.title !== 'string' || !args.title.trim() || args.title.length > 500))
    || (artifactExport && !validArtifactExport)
    || (artifactImport && !validArtifactImport)
    || (!create && !calendar && !contactPick && !artifact && argKeys.length !== 0)) { fail('INVALID_ARGUMENTS'); return; }
  if (request.deadlineAt <= Date.now()) { fail('TOOL_TIMEOUT'); return; }
  const allowBackground: boolean = calendar;
  if (!xopcDeviceDataContext || (!allowBackground && (!layoutState.foreground || !xopcDeviceDataUi))) { fail('ENDPOINT_NOT_FOREGROUND'); return; }
  if (xopcDeviceDataBusy) { fail('TOOL_BUSY'); return; }
  xopcDeviceDataBusy = true;
  const revision: number = gatewaySession.connectionRevision();
  let alive: boolean = true;
  let consent: XopcLocationConsentHandle | undefined;
  let upload: http.HttpRequest | undefined;
  const finish = (): void => { alive = false; clearTimeout(timer); consent?.cancel(); upload?.destroy(); xopcDeviceDataPending.delete(request.invocationId); };
  const cancel = (): void => { if (!alive) return; finish(); const status: XopcDeviceDataStatus = { invocationId: request.invocationId }; send('tool.cancelled', status); };
  const timer: number = setTimeout((): void => { if (!alive) return; finish(); fail('TOOL_TIMEOUT'); }, Math.min(120000, request.deadlineAt - Date.now()));
  xopcDeviceDataPending.set(request.invocationId, { cancel, backgroundSafe: allowBackground });
  const received: XopcDeviceDataStatus = { invocationId: request.invocationId }; send('tool.received', received);
  const assertActive = (): void => { if (!alive) throw new Error('TOOL_CANCELLED'); gatewaySession.assertConnection(revision); if (!allowBackground && !layoutState.foreground) throw new Error('ENDPOINT_NOT_FOREGROUND'); };
  const waitForeground = async (): Promise<void> => { while (alive && !layoutState.foreground) { await new Promise<void>((resolve): void => { setTimeout(resolve, 30); }); } assertActive(); };
  const hasPermissionGranted = (permission: Permissions): boolean => {
    try {
      const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION);
      const tokenId: number = info.appInfo.accessTokenId;
      return abilityAccessCtrl.createAtManager().checkAccessTokenSync(tokenId, permission) === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
    } catch (_error) {
      return false;
    }
  };
  const requestCalendarPermissions = async (permissions: Permissions[]): Promise<void> => {
    if (permissions.every((item: Permissions): boolean => hasPermissionGranted(item))) {
      return;
    }
    if (!layoutState.foreground) {
      throw new Error('ENDPOINT_NOT_FOREGROUND');
    }
    xopcDeviceDataPicker = true;
    try {
      const grant = await abilityAccessCtrl.createAtManager().requestPermissionsFromUser(xopcDeviceDataContext!, permissions);
      await waitForeground();
      if (grant.authResults.length !== permissions.length || grant.authResults.some((value: number): boolean => value !== 0)) {
        throw new Error('PERMISSION_DENIED');
      }
    } finally { xopcDeviceDataPicker = false; }
  };
  const work = async (): Promise<void> => {
    try {
      assertActive();
      let content: XopcDeviceDataJson | XopcDeviceDataFile;
      if (calendar) {
        await requestCalendarPermissions(['ohos.permission.READ_CALENDAR']);
        const calendars: calendarManager.Calendar[] = await calendarManager.getCalendarManager(xopcDeviceDataContext!).getAllCalendars();
        assertActive();
        const entries: XopcDeviceDataEvent[] = [];
        let truncated: boolean = false;
        const keys: (keyof calendarManager.Event)[] = ['instanceStartTime', 'instanceEndTime', 'startTime', 'endTime', 'isAllDay'];
        if (index === 4) keys.push('title');
        for (let c: number = 0; c < calendars.length; c++) {
          const events: calendarManager.Event[] = await calendars[c].queryEventInstances(args.startAt!, args.endAt!, undefined, keys);
          assertActive();
          for (let e: number = 0; e < events.length; e++) {
            const event: calendarManager.Event = events[e];
            const startAt: number = event.instanceStartTime ?? event.startTime;
            const endAt: number = event.instanceEndTime ?? event.endTime;
            if (endAt <= args.startAt! || startAt >= args.endAt!) continue;
            if (entries.length >= 50) { truncated = true; break; }
            const entry: XopcDeviceDataEvent = { startAt, endAt, allDay: event.isAllDay ?? false, busy: true };
            if (index === 4) entry.title = (event.title ?? '').slice(0, 500);
            entries.push(entry);
          }
        }
        entries.sort((a: XopcDeviceDataEvent, b: XopcDeviceDataEvent): number => a.startAt - b.startAt);
        const value: XopcDeviceDataCalendar = { capturedAt: Date.now(), startAt: args.startAt!, endAt: args.endAt!, timeZone: i18n.getTimeZone().getID(), accessScope: 'app_only', truncated, events: entries };
        content = { type: 'json', value };
      } else if (create) {
        if (request.gatewayCapabilityAuthorized !== true && !await gatewaySession.deviceCapabilityAllowed(request.toolName, revision)) {
          assertActive();
          consent = openDeviceLocationConsent(xopcDeviceDataUi!, '允许后，当前 Gateway 可以继续使用「创建日程」。', '允许 Gateway 创建日程？');
          if (!await consent.answer) { if (alive) { finish(); fail('USER_DENIED'); } return; }
          assertActive();
          await gatewaySession.allowDeviceCapability(request.toolName, revision);
        }
        assertActive();
        await requestCalendarPermissions(['ohos.permission.READ_CALENDAR', 'ohos.permission.WRITE_CALENDAR']);
        const target: calendarManager.Calendar = await calendarManager.getCalendarManager(xopcDeviceDataContext!).getCalendar();
        assertActive();
        const event: calendarManager.Event = { type: calendarManager.EventType.NORMAL, title: args.title!.trim(), startTime: args.startAt!, endTime: args.endAt! };
        const id: number = await target.addEvent(event);
        const value: XopcCreatedEvent = { id: id.toString() };
        content = { type: 'json', value };
      } else if (contactPick) {
        xopcDeviceDataPicker = true;
        const selected: contact.Contact[] = await contact.selectContacts({ isMultiSelect: false, maxSelectable: 1 });
        xopcDeviceDataPicker = false; await waitForeground();
        if (!selected.length) throw new Error('USER_DENIED');
        const chosen: contact.Contact = selected[0];
        const phones: string[] = args.field === 'phone' ? (chosen.phoneNumbers ?? []).slice(0, 1).map((phone: contact.PhoneNumber): string => phone.phoneNumber.slice(0, 100)) : [];
        const emails: string[] = args.field === 'email' ? (chosen.emails ?? []).slice(0, 1).map((email: contact.Email): string => email.email.slice(0, 320)) : [];
        const value: XopcDeviceDataContact = { id: request.invocationId, name: (chosen.name?.fullName || 'Selected contact').slice(0, 500), phones, emails };
        content = { type: 'json', value };
      } else if (artifactExport) {
        const promptTitle: string = '允许导出手机中转文件？';
        const promptBody: string = '确认从手机中转目录导出「' + args.relativePath!.slice(0, 120) + '」到跨端中转站。';
        consent = openDeviceLocationConsent(xopcDeviceDataUi!, promptBody, promptTitle);
        if (!await consent.answer) { if (alive) { finish(); fail('USER_DENIED'); } return; }
        assertActive();
        if (!/^https?:\/\//i.test(args.uploadUrl!)) {
          content = { type: 'json', value: { ok: false, error: 'ARTIFACT_INVALID_UPLOAD_URL' } };
        } else {
          const segments: string[] | undefined = normalizeArtifactSegments(args.relativePath!);
          if (!segments) {
            content = { type: 'json', value: { ok: false, error: 'ARTIFACT_PATH_DENIED' } };
          } else {
            const limit: number = typeof args.maxBytes === 'number' && args.maxBytes > 0
              ? Math.min(Math.trunc(args.maxBytes), 50 * 1024 * 1024)
              : 50 * 1024 * 1024;
            const readRes = await readMobileArtifactFile(xopcDeviceDataContext!, segments, limit);
            assertActive();
            if (!readRes.ok || !readRes.bytes) {
              content = { type: 'json', value: { ok: false, error: readRes.error ?? 'ARTIFACT_NOT_FOUND' } };
            } else {
              const bytes: Uint8Array = readRes.bytes;
              const mimeType: string = readRes.mimeType ?? 'application/octet-stream';
              upload = http.createHttp();
              try {
                const digest: string = await sha256Hex(bytes);
                const putHeaders: Record<string, string> = { 'Content-Type': mimeType, 'X-Artifact-Sha256': digest };
                const response = await upload.request(args.uploadUrl!, {
                  method: http.RequestMethod.PUT,
                  header: putHeaders,
                  extraData: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
                  maxRedirects: 0,
                  readTimeout: 60000,
                  expectDataType: http.HttpDataType.STRING,
                  usingCache: false,
                });
                assertActive();
                if (response.responseCode < 200 || response.responseCode >= 300) {
                  content = { type: 'json', value: { ok: false, error: 'ARTIFACT_UPLOAD_FAILED' } };
                } else {
                  content = {
                    type: 'json',
                    value: {
                      ok: true,
                      result: {
                        artifactUri: 'artifact://sha256/' + digest,
                        sha256: digest,
                        size: bytes.byteLength,
                        mimeType,
                      },
                    },
                  };
                }
              } finally {
                bytes.fill(0);
                upload.destroy();
                upload = undefined;
              }
            }
          }
        }
      } else if (artifactImport) {
        const promptTitle: string = '允许保存跨端产物到手机？';
        const promptBody: string = '确认校验并保存跨端文件到「' + args.relativePath!.slice(0, 120) + '」。';
        consent = openDeviceLocationConsent(xopcDeviceDataUi!, promptBody, promptTitle);
        if (!await consent.answer) { if (alive) { finish(); fail('USER_DENIED'); } return; }
        assertActive();
        const expectedSha256: string = args.expectedSha256!.trim();
        if (!/^[a-f0-9]{64}$/.test(expectedSha256) || args.artifactUri!.trim() !== 'artifact://sha256/' + expectedSha256) {
          content = { type: 'json', value: { ok: false, error: 'ARTIFACT_INVALID_DIGEST' } };
        } else if (!/^https?:\/\//i.test(args.downloadUrl!)) {
          content = { type: 'json', value: { ok: false, error: 'ARTIFACT_INVALID_DOWNLOAD_URL' } };
        } else {
          const segments: string[] | undefined = normalizeArtifactSegments(args.relativePath!);
          if (!segments) {
            content = { type: 'json', value: { ok: false, error: 'ARTIFACT_PATH_DENIED' } };
          } else {
            const mobileMax: number = 50 * 1024 * 1024;
            const expectedSize: number | undefined = typeof args.expectedSize === 'number' && args.expectedSize >= 0
              ? Math.trunc(args.expectedSize)
              : undefined;
            if (expectedSize !== undefined && expectedSize > mobileMax) {
              content = { type: 'json', value: { ok: false, error: 'ARTIFACT_TOO_LARGE' } };
            } else {
              upload = http.createHttp();
              try {
                const response = await upload.request(args.downloadUrl!, {
                  method: http.RequestMethod.GET,
                  maxRedirects: 0,
                  readTimeout: 60000,
                  expectDataType: http.HttpDataType.ARRAY_BUFFER,
                  usingCache: false,
                });
                assertActive();
                if (response.responseCode < 200 || response.responseCode >= 300 || !(response.result instanceof ArrayBuffer)) {
                  content = { type: 'json', value: { ok: false, error: 'ARTIFACT_DOWNLOAD_FAILED' } };
                } else {
                  const bytes: Uint8Array = new Uint8Array(response.result);
                  try {
                    const limit: number = expectedSize !== undefined ? Math.min(expectedSize, mobileMax) : mobileMax;
                    if (bytes.byteLength > limit) {
                      content = { type: 'json', value: { ok: false, error: 'ARTIFACT_TOO_LARGE' } };
                    } else if (expectedSize !== undefined && bytes.byteLength !== expectedSize) {
                      content = { type: 'json', value: { ok: false, error: 'ARTIFACT_INTEGRITY_FAILED' } };
                    } else {
                      const actualSha256: string = await sha256Hex(bytes);
                      if (actualSha256 !== expectedSha256) {
                        content = { type: 'json', value: { ok: false, error: 'ARTIFACT_INTEGRITY_FAILED' } };
                      } else {
                        const written = await writeMobileArtifactFile(xopcDeviceDataContext!, segments, bytes);
                        assertActive();
                        if (!written.ok) {
                          content = { type: 'json', value: { ok: false, error: written.error ?? 'ARTIFACT_IMPORT_FAILED' } };
                        } else {
                          content = {
                            type: 'json',
                            value: {
                              ok: true,
                              result: {
                                relativePath: segments.join('/'),
                                sha256: actualSha256,
                                size: bytes.byteLength,
                              },
                            },
                          };
                        }
                      }
                    }
                  } finally {
                    bytes.fill(0);
                  }
                }
              } finally {
                upload.destroy();
                upload = undefined;
              }
            }
          }
        }
      } else {
        xopcDeviceDataPicker = true;
        const file: XopcChatAttachment | undefined = index === 0 ? await pickChatAttachment(xopcDeviceDataContext!, []) : await pickChatPhoto(xopcDeviceDataContext!, [], index === 2);
        xopcDeviceDataPicker = false; await waitForeground();
        if (!file) throw new Error('USER_DENIED');
        const grant: XopcDeviceDataGrant | undefined = request.uploadGrant;
        if (!grant || grant.path !== '/api/endpoint-tools/invocations/' + request.invocationId + '/files' || grant.expiresAt <= Date.now()) throw new Error('PERMISSION_DENIED');
        if (file.size > grant.maxBytes) throw new Error('RESULT_TOO_LARGE');
        const auth = await gatewaySession.transferAuth(); assertActive();
        const profile = gatewaySession.currentProfile(); if (!profile) throw new Error('PERMISSION_DENIED');
        const bytes: Uint8Array = await new util.Base64Helper().decode(file.data ?? '');
        if (bytes.byteLength === 0 || bytes.byteLength > grant.maxBytes) {
          bytes.fill(0);
          throw new Error('RESULT_TOO_LARGE');
        }
        const uploadName: string = (file.name || 'selected-file').slice(0, 255);
        const headers: XopcDeviceDataHeaders = { Authorization: 'Bearer ' + auth.token, 'Content-Type': file.mimeType || 'application/octet-stream', 'x-endpoint-id': 'harmonyos:' + profile.deviceId, 'x-endpoint-upload-token': grant.token };
        upload = http.createHttp();
        try {
          const response = await signedHttpRequest(upload, auth.origin + grant.path + '?name=' + encodeURIComponent(uploadName), { method: http.RequestMethod.POST, header: headers, extraData: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), maxRedirects: 0, readTimeout: 60000, expectDataType: http.HttpDataType.STRING, usingCache: false });
          assertActive();
          const result = JSON.parse(response.result as string) as XopcDeviceDataFileEnvelope;
          if (response.responseCode !== 201 || !result.ok || !result.payload) throw new Error('PERMISSION_DENIED');
          content = result.payload;
        } finally { bytes.fill(0); upload.destroy(); upload = undefined; }
      }
      assertActive(); finish(); const result: XopcDeviceDataResult = { invocationId: request.invocationId, content: [content] }; send('tool.result', result);
    } catch (error) {
      if (alive) { const message: string = (error as Error).message; finish(); fail(['USER_DENIED', 'ENDPOINT_NOT_FOREGROUND', 'RESULT_TOO_LARGE'].includes(message) ? message : 'PERMISSION_DENIED'); }
    } finally { xopcDeviceDataPicker = false; xopcDeviceDataBusy = false; }
  };
  work();
}
