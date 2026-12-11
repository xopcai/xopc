import { showActionFeedback } from '@/stores/action-feedback-store';
import { showActivity, type ActivityTone } from '@/stores/activity-store';

/**
 * Record transient action feedback in the activity center and display a
 * lightweight floating toast without changing the chat composer height.
 * Supports `{{key}}` template interpolation.
 */
export function showComposerNotification(
  level: ActivityTone,
  template: string,
  params?: Record<string, string | number>,
  options?: { duration?: number; href?: string; actionLabel?: string },
): void {
  const message = params
    ? template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(params[key] ?? ''))
    : template;

  showActivity({
    tone: level,
    title: message,
    href: options?.href,
    dedupeKey: `action-feedback:${level}:${message}`,
  });

  showActionFeedback({
    tone: level,
    message,
    href: options?.href,
    actionLabel: options?.actionLabel,
    duration: options?.duration,
  });
}
