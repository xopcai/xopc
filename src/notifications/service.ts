import { type ProductNotificationType } from '@xopcai/gateway-contract';

import { resolveCompliancePolicy } from '../compliance/profiles.js';
import type { Config } from '../config/schema.js';
import { createLogger } from '../utils/logger.js';

import { getNotificationDevice, listDeliverableNotificationDevices, listRevokedPlatformPushDevices,
  removeNotificationDevice, replaceNotificationPushReference } from './device-store.js';
import { isTaskInputNotificationActionable, notificationPlanFromGatewayEvent, type NotificationPlan } from './planner.js';
import {
  createNotificationEvent,
  cancelNotificationDelivery,
  expireUndeliverableNotificationDeliveries,
  listDeliveredPushTargetsByDedupeKey,
  listDueNotificationDeliveries,
  markNotificationDeliveryAccepted,
  markNotificationDeliveryDead,
  pruneNotificationEvents,
  rescheduleNotificationDelivery,
  type NotificationDelivery,
} from './store.js';
import type { NotificationPreferences } from './types.js';
import { platformPushEndpoint, registerPlatformPushDevice, removePlatformPushDevice, sendPlatformPush } from './platform-push.js';
import { getOrCreateGatewayIdentity } from '../storage/sqlite/gateway-identity-repository.js';
import { flushClarificationNotifications, isClarificationNotificationActionable } from './clarification.js';
import {
  extractBrowserPushAlertMeta,
  flushBrowserAssistanceNotifications,
  isBrowserAssistanceNotificationActionable,
} from './browser-assistance.js';
import {
  pendingBrowserAssistanceDismissals,
  settleBrowserAssistanceDismissal,
} from '../browser/assistance.js';

const log = createLogger('Notifications');
const MAX_DELIVERY_ATTEMPTS = 5;
const RETRY_DELAYS_MS = [30_000, 120_000, 600_000, 3_600_000, 21_600_000];

const STANDARD_PREFERENCES: Partial<Record<ProductNotificationType, keyof NotificationPreferences | true>> = {
  'chat.needs_input': 'chatNeedsInput', 'chat.completed': 'chatCompleted', 'chat.failed': 'chatFailed',
  'task.needs_input': 'taskNeedsInput', 'task.blocked': 'taskBlocked',
  'task.failed': 'taskFailed', 'task.completed': 'taskCompleted',
  'automation.completed': 'automationCompleted', 'automation.failed': 'automationFailed',
};

function preferenceAllows(type: ProductNotificationType, preferences: NotificationPreferences): boolean {
  const key = STANDARD_PREFERENCES[type];
  return key === true || (key !== undefined && preferences[key]);
}

function retryAt(attempts: number, now: number): number {
  return now + RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length - 1)]!;
}

export class NotificationService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private draining = false;
  private drainAgain = false;
  private lastMaintenanceAt = 0;

  constructor(private readonly options: {
    publish: (type: string, payload: unknown) => void;
    fetch?: typeof fetch;
    allowsNotification?: (notification: NotificationPlan['notification']) => boolean;
    sendPush?: typeof sendPlatformPush;
    getConfig?: () => Config | undefined;
  }) {}

  start(): void {
    if (this.timer) return;
    void this.drain();
    this.timer = setInterval(() => void this.drain(), 30_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  handleGatewayEvent(type: string, payload: unknown): void {
    try {
      if (type === 'clarification.created' || type === 'browser.assistance.required' || type === 'browser.assistance.settled') {
        void this.drain();
        return;
      }
      const notification = this.persistGatewayEvent(type, payload);
      if (!notification) return;
      this.options.publish('notification.created', notification);
      void this.drain();
    } catch (err) {
      log.error({ err, eventType: type }, 'Notification event persistence failed');
    }
  }

  /** Throws on persistence failure so durable producers can retry the handoff. */
  persistGatewayEvent(type: string, payload: unknown) {
    const compliancePolicy = this.options.getConfig ? resolveCompliancePolicy(this.options.getConfig()) : undefined;
    const plan = notificationPlanFromGatewayEvent(type, payload, compliancePolicy);
    if (!plan) return null;
    return this.persistPlan(plan);
  }

  persistPlan(plan: NotificationPlan) {
    if (this.options.allowsNotification?.(plan.notification) === false) return null;
    const devices = listDeliverableNotificationDevices()
      .filter((device) => preferenceAllows(plan.notification.type, device.preferences));
    const result = createNotificationEvent({ ...plan, deviceIds: devices.map((device) => device.id) });
    return result.created ? result.notification : null;
  }

  async drain(): Promise<void> {
    if (this.draining) {
      this.drainAgain = true;
      return;
    }
    this.draining = true;
    try {
      const now = Date.now();
      if (now - this.lastMaintenanceAt >= 60 * 60 * 1_000) {
        expireUndeliverableNotificationDeliveries(now);
        pruneNotificationEvents(now - 30 * 24 * 60 * 60 * 1_000);
        this.lastMaintenanceAt = now;
      }
      for (const notification of flushClarificationNotifications(plan => this.persistPlan(plan))) this.options.publish('notification.created', notification);
      for (const notification of flushBrowserAssistanceNotifications(plan => this.persistPlan(plan))) this.options.publish('notification.created', notification);
      await this.deliverPending();
      await this.flushBrowserAssistanceDismissals();
      for (const device of listRevokedPlatformPushDevices(Date.now())) {
        try {
          await removePlatformPushDevice(device.pushToken);
          removeNotificationDevice(device.id);
        } catch {
          // Keep the disabled reference for retry until the platform lease expires.
          break;
        }
      }
    } catch (err) {
      log.warn({ err }, 'Notification delivery pass failed');
    } finally {
      this.draining = false;
      if (this.drainAgain) {
        this.drainAgain = false;
        void this.drain();
      }
    }
  }

  private async deliverPending(): Promise<void> {
    if (process.env.XOPC_DISABLE_EXTERNAL_PUSH === '1' || process.env.XOPC_DISABLE_EXTERNAL_PUSH === 'true') {
      return;
    }
    const deliveries = listDueNotificationDeliveries('pending');
    await Promise.all(deliveries.map((delivery) => this.send(delivery)));
  }

  private async send(delivery: NotificationDelivery): Promise<void> {
    if (!isClarificationNotificationActionable(delivery.event) || !isTaskInputNotificationActionable(delivery.event)
      || !isBrowserAssistanceNotificationActionable(delivery.event)) {
      cancelNotificationDelivery(delivery.event.id, delivery.deviceId);
      return;
    }
    if (this.options.allowsNotification?.(delivery.event) === false) {
      markNotificationDeliveryDead(delivery.event.id, delivery.deviceId, 'Notification policy changed');
      return;
    }
    if (delivery.event.type === 'chat.needs_input' && !getNotificationDevice(delivery.deviceId)?.preferences.chatNeedsInput) {
      cancelNotificationDelivery(delivery.event.id, delivery.deviceId);
      return;
    }
    const fetchImpl = this.options.fetch ?? fetch;
    try {
      const expiresAt = Math.min(delivery.event.createdAt + 24 * 60 * 60 * 1000,
        delivery.event.type === 'chat.needs_input' && typeof delivery.event.payload.expiresAt === 'number'
          ? delivery.event.payload.expiresAt : Number.POSITIVE_INFINITY);
      if (expiresAt <= Date.now()) {
        cancelNotificationDelivery(delivery.event.id, delivery.deviceId);
        return;
      }
      let endpointId = platformPushEndpoint(delivery.pushToken);
      if (!endpointId && !this.options.sendPush) {
        if (delivery.platform !== 'harmonyos') {
          markNotificationDeliveryDead(delivery.event.id, delivery.deviceId, 'Cloud push registration required');
          return;
        }
        const reference = await registerPlatformPushDevice(getOrCreateGatewayIdentity().id, delivery.deviceId, delivery.pushToken);
        if (!replaceNotificationPushReference(delivery.deviceId, delivery.pushToken, reference)) {
          const current = getNotificationDevice(delivery.deviceId);
          if (current?.pushToken !== reference) await removePlatformPushDevice(reference);
          return;
        }
        endpointId = platformPushEndpoint(reference);
      }
      const alertMeta = extractBrowserPushAlertMeta(delivery.event);
      const ticket = await (this.options.sendPush ?? sendPlatformPush)({
        endpointId: endpointId ?? delivery.pushToken, eventId: delivery.event.id, locale: delivery.locale,
        target: delivery.event.target, expiresAt,
        ...(alertMeta ? { alertMeta } : {}),
      }, fetchImpl);
      // The platform queue has accepted the job; the device has not acknowledged it yet.
      markNotificationDeliveryAccepted(delivery.event.id, delivery.deviceId, ticket, Number.MAX_SAFE_INTEGER);
    } catch (err) {
      this.retryOrFail(delivery, err);
    }
  }

  private async flushBrowserAssistanceDismissals(): Promise<void> {
    if (process.env.XOPC_DISABLE_EXTERNAL_PUSH === '1' || process.env.XOPC_DISABLE_EXTERNAL_PUSH === 'true') {
      return;
    }
    const fetchImpl = this.options.fetch ?? fetch;
    const sender = this.options.sendPush ?? sendPlatformPush;
    for (const [waitId] of pendingBrowserAssistanceDismissals()) {
      const delivered = listDeliveredPushTargetsByDedupeKey(`browser.assistance:${waitId}`);
      await Promise.all(delivered.map(async (item) => {
        if (item.platform === 'harmonyos') return;
        const endpointId = platformPushEndpoint(item.pushToken);
        if (!endpointId && !this.options.sendPush) return;
        const alertMeta = extractBrowserPushAlertMeta(item.event);
        try {
          await sender({
            endpointId: endpointId ?? item.pushToken,
            eventId: `dismiss:${waitId}:${item.deviceId}`.slice(0, 160),
            locale: item.locale,
            target: item.event.target,
            ...(alertMeta ? { alertMeta } : {}),
            action: 'dismiss',
            expiresAt: Date.now() + 10 * 60_000,
          }, fetchImpl);
        } catch (err) {
          log.debug({ err, waitId, deviceId: item.deviceId }, 'Silent browser takeover dismissal push failed');
        }
      }));
      settleBrowserAssistanceDismissal(waitId);
    }
  }

  private retryOrFail(
    delivery: NotificationDelivery,
    error: unknown,
    status: 'pending' | 'accepted' = 'pending',
  ): void {
    const message = error instanceof Error ? error.message : String(error);
    if (delivery.attempts + 1 >= MAX_DELIVERY_ATTEMPTS) {
      markNotificationDeliveryDead(delivery.event.id, delivery.deviceId, message);
      log.warn(
        { eventId: delivery.event.id, deviceId: delivery.deviceId, errorMessage: message },
        `Notification delivery exhausted retries: ${message}`,
      );
      return;
    }
    rescheduleNotificationDelivery(
      delivery.event.id,
      delivery.deviceId,
      status,
      retryAt(delivery.attempts, Date.now()),
      message,
    );
  }
}
