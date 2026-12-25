import { settingsInputFocusClass } from '@/lib/form-field-width';

export const mcpInputClass = 'min-w-0 w-full rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg placeholder:text-fg-subtle ' + settingsInputFocusClass;
export const mcpLabelClass = 'block text-xs font-medium text-fg-muted';

export function formatMcpTime(timestamp: number, zh: boolean): string {
  return new Date(timestamp).toLocaleString(zh ? 'zh-CN' : undefined);
}
