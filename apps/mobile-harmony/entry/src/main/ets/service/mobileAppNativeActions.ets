import { common } from '@kit.AbilityKit';
import { uniformTypeDescriptor as utd } from '@kit.ArkData';
import { BusinessError, pasteboard } from '@kit.BasicServicesKit';
import { notificationManager } from '@kit.NotificationKit';
import { scanBarcode, scanCore } from '@kit.ScanKit';
import { systemShare } from '@kit.ShareKit';
import { MobileAppReminderResult, MobileAppScanResult } from './mobileAppToolBridge';

let reminderCounter: number = 1000;

export async function nativeClipboardWrite(text: string): Promise<void> {
  const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
  await pasteboard.getSystemPasteboard().setData(data);
}

export async function nativeShareContent(
  context: common.UIAbilityContext,
  text: string,
  title: string,
): Promise<void> {
  if (text.length * 3 > 190000) throw new Error('SHARE_TOO_LARGE');
  const shared = new systemShare.SharedData({
    utd: utd.UniformDataType.PLAIN_TEXT,
    content: text,
    title: title || 'xopc',
  });
  await new systemShare.ShareController(shared).show(context, {
    selectionMode: systemShare.SelectionMode.SINGLE,
    previewMode: systemShare.SharePreviewMode.DEFAULT,
  });
}

export async function nativeScheduleReminder(
  context: common.UIAbilityContext,
  title: string,
  body: string,
  afterSeconds: number,
): Promise<MobileAppReminderResult> {
  let enabled = await notificationManager.isNotificationEnabled();
  if (!enabled) {
    try {
      await notificationManager.requestEnableNotification(context);
      enabled = await notificationManager.isNotificationEnabled();
    } catch (_) {
      enabled = false;
    }
  }
  if (!enabled) {
    throw new Error('PERMISSION_DENIED');
  }
  reminderCounter += 1;
  const notificationId = reminderCounter;
  const reminderId = 'xopc-reminder-' + Date.now().toString() + '-' + notificationId.toString();
  const fireAtMs = Date.now() + afterSeconds * 1000;
  setTimeout((): void => {
    const req: notificationManager.NotificationRequest = {
      id: notificationId,
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: {
          title,
          text: body || title,
        },
      },
    };
    void notificationManager.publish(req).catch((): void => {});
  }, afterSeconds * 1000);
  return {
    scheduled: true,
    reminderId,
    fireAtMs,
  };
}

export async function nativeScanDocument(
  context: common.UIAbilityContext,
  mode: string,
): Promise<MobileAppScanResult> {
  if (mode === 'document') {
    throw new Error('CAPABILITY_UNSUPPORTED');
  }
  if (!canIUse('SystemCapability.Multimedia.Scan.ScanBarcode')) {
    throw new Error('CAPABILITY_UNSUPPORTED');
  }
  const options: scanBarcode.ScanOptions = {
    scanTypes: [scanCore.ScanType.ALL],
    enableMultiMode: false,
    enableAlbum: true,
  };
  const result = await new Promise<scanBarcode.ScanResult>((resolve, reject): void => {
    scanBarcode.startScanForResult(context, options, (error: BusinessError, value: scanBarcode.ScanResult): void => {
      if (error) {
        if (error.code === 1000500002) reject(new Error('CANCELLED'));
        else reject(error);
      } else {
        resolve(value);
      }
    });
  });
  return {
    mode: 'qr',
    text: (result.originalValue || '').slice(0, 50000),
    pageCount: 1,
  };
}
