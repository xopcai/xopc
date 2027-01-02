import { isExecutableDesktopDevice, type ExecutionDevice, type ExecutionWorkspace } from '@xopcai/endpoint-tools-protocol';
import { Cloud, FolderGit2, Laptop, Lock, PauseCircle, Sparkles, WifiOff } from 'lucide-react';
import { useMemo, useState } from 'react';

import { PopoverSelect, type PopoverSelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { useDeadlineReached } from '@/lib/use-deadline-reached';
import { useLocaleStore } from '@/stores/locale-store';
import { executionTargetPath, useExecutionTarget } from './execution-device-picker';
import { useExecutionEnvironments } from './execution-plane-api';

const AUTO_VALUE = '';
const WORKSPACE_SEPARATOR = '::ws::';

function formatTierBadge(tier: ExecutionWorkspace['tier'], zh: boolean): string {
  if (tier === 'dev_exec') return zh ? '读写执行' : 'Read/Edit/Exec';
  if (tier === 'code_edit') return zh ? '代码读写' : 'Read/Edit';
  return zh ? '只读' : 'Read-only';
}

function formatLifecycleSuffix(device: ExecutionDevice, zh: boolean): string {
  if (device.lifecycle === 'online') return zh ? '在线' : 'Online';
  if (device.lifecycle === 'standby' || device.lifecycle === 'waking') return zh ? '待机' : 'Standby';
  if (device.lifecycle === 'paused') return zh ? '已暂停' : 'Paused';
  if (device.lifecycle === 'screen_locked') return zh ? '锁屏' : 'Locked';
  return zh ? '离线' : 'Offline';
}

function encodeSelection(endpointId: string, workspaceId?: string): string {
  return workspaceId ? `${endpointId}${WORKSPACE_SEPARATOR}${workspaceId}` : endpointId;
}

function decodeSelection(value: string): { endpointId: string; workspaceId?: string } {
  const idx = value.indexOf(WORKSPACE_SEPARATOR);
  if (idx === -1) return { endpointId: value };
  return {
    endpointId: value.slice(0, idx),
    workspaceId: value.slice(idx + WORKSPACE_SEPARATOR.length) || undefined,
  };
}

/**
 * Direct chat-composer execution environment selector (ADR 0005).
 * Lets users bind a real `(endpointId, workspaceId)` directly without typing `@` mentions.
 */
export function ComposerExecutionPicker({
  conversationId,
  disabled = false,
}: {
  conversationId: string | null | undefined;
  disabled?: boolean;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const path = executionTargetPath(conversationId);
  const target = useExecutionTarget(conversationId);
  const environments = useExecutionEnvironments(Boolean(path));
  const [saveError, setSaveError] = useState(false);
  const [saving, setSaving] = useState(false);
  const expired = useDeadlineReached(target.data?.expiresAt);

  const devices = useMemo(
    () => (environments.data ?? []).filter((d) => d.kind === 'sandbox' || isExecutableDesktopDevice(d)),
    [environments.data],
  );

  const desktopDevices = useMemo(
    () => devices.filter((d) => d.kind === 'desktop'),
    [devices],
  );

  const workspaceMetaMap = useMemo(() => {
    const map = new Map<string, { device: ExecutionDevice; workspace?: ExecutionWorkspace }>();
    for (const dev of devices) {
      if (!dev.endpointId) continue;
      map.set(encodeSelection(dev.endpointId), { device: dev });
      for (const ws of dev.workspaces) {
        map.set(encodeSelection(dev.endpointId, ws.workspaceId), { device: dev, workspace: ws });
      }
    }
    return map;
  }, [devices]);

  const options = useMemo<PopoverSelectOption[]>(() => {
    const list: PopoverSelectOption[] = [];
    const sandboxes = devices.filter(d => d.kind === 'sandbox' && d.endpointId);
    for (const sandbox of sandboxes) {
      if (!sandbox.endpointId) continue;
      list.push({
        value: encodeSelection(sandbox.endpointId),
        label: sandboxes.length > 1 ? sandbox.displayName : (zh ? '云端工作区' : 'Cloud Workspace'),
        group: zh ? '云端' : 'Cloud',
        icon: <Cloud className="size-3.5 shrink-0 text-accent-fg" aria-hidden />,
      });
    }

    for (const dev of desktopDevices) {
      const groupTitle = `${dev.displayName} · ${formatLifecycleSuffix(dev, zh)}`;
      const unavailable = dev.lifecycle !== 'online' || !dev.endpointId;
      const DeviceIcon = dev.lifecycle === 'paused'
        ? PauseCircle
        : dev.lifecycle === 'screen_locked'
          ? Lock
          : Laptop;

      if (dev.workspaces.length > 0 && dev.endpointId) {
        for (const ws of dev.workspaces) {
          list.push({
            value: encodeSelection(dev.endpointId, ws.workspaceId),
            label: `${ws.label}${dev.workspaces.some(other => other !== ws && other.label === ws.label) ? ' · ' + ws.workspaceId.slice(0, 8) : ''} (${formatTierBadge(ws.tier, zh)})`,
            group: groupTitle,
            disabled: unavailable,
            icon: <FolderGit2 className="size-3.5 shrink-0 text-fg-muted" aria-hidden />,
          });
        }
      } else {
        list.push({
          value: dev.endpointId ?? `unavailable:${dev.deviceId}`,
          label: `${dev.displayName} · ${formatLifecycleSuffix(dev, zh)}`,
          group: zh ? '本机设备' : 'Local devices',
          disabled: unavailable,
          icon: <DeviceIcon className="size-3.5 shrink-0 text-fg-muted" aria-hidden />,
        });
      }
    }
    return list;
  }, [desktopDevices, devices, zh]);

  if (!path) return null;
  if (environments.isLoading) {
    return <Skeleton className="h-7 w-28 rounded-lg" />;
  }
  if (environments.error) {
    return <button type="button" className="text-xs text-danger" onClick={() => void environments.mutate()}>
      {zh ? '执行环境不可用，请检查版本或重试' : 'Execution unavailable. Check version or retry'}
    </button>;
  }
  // Keep the composer clean when no desktop companion is connected or configured
  if (desktopDevices.length === 0 && !target.data) {
    return null;
  }

  const currentValue = target.data
    ? encodeSelection(target.data.endpointId, target.data.workspaceId)
    : AUTO_VALUE;

  const targetUnavailable = Boolean(
    target.data && (
      target.data.lifecycle === 'offline'
      || expired
      || (workspaceMetaMap.get(currentValue)?.device.lifecycle !== undefined
        && workspaceMetaMap.get(currentValue)?.device.lifecycle !== 'online')
    ),
  );

  const selectedLabel = target.data
    ? (() => {
        const deviceName = target.data.displayName ?? target.data.endpointId;
        const base = target.data.workspaceLabel
          ? `${deviceName} / ${target.data.workspaceLabel}`
          : workspaceMetaMap.get(currentValue)?.workspace
            ? `${workspaceMetaMap.get(currentValue)!.device.displayName} / ${workspaceMetaMap.get(currentValue)!.workspace!.label}`
            : deviceName;
        return targetUnavailable ? `${base} · ${zh ? '不可用' : 'Unavailable'}` : base;
      })()
    : (zh ? '自动选择' : 'Auto');

  const resolvedOptions: PopoverSelectOption[] =
    !target.data || options.some((opt) => opt.value === currentValue)
      ? options
      : [
          ...options,
          {
            value: currentValue,
            label: selectedLabel,
            disabled: true,
            icon: <WifiOff className="size-3.5 shrink-0 text-danger" aria-hidden />,
          },
        ];

  const TriggerIcon = targetUnavailable
    ? WifiOff
    : target.data
      ? target.data.kind === 'sandbox'
        ? Cloud
        : Laptop
      : Sparkles;

  return (
    <div data-composer-execution-picker className="shrink-0">
      <PopoverSelect
        value={currentValue}
        options={resolvedOptions}
        allowEmpty
        emptyLabel={zh ? '自动选择' : 'Auto select'}
        placeholder={zh ? '自动选择' : 'Auto select'}
        selectedLabel={selectedLabel}
        ariaLabel={zh ? '选择执行环境' : 'Select execution environment'}
        triggerIcon={<TriggerIcon className={cn('size-3.5 shrink-0', targetUnavailable ? 'text-danger' : 'text-fg-muted')} strokeWidth={1.75} aria-hidden />}
        triggerClassName={cn(
          'h-7 max-w-52 rounded-lg px-2 text-xs font-medium',
          targetUnavailable
            ? 'border-danger/30 bg-danger-soft text-danger hover:bg-danger-soft'
            : 'border-edge-subtle bg-surface-inset text-fg hover:bg-surface-hover',
        )}
        side="top"
        align="start"
        disabled={disabled || saving}
        onChange={async (nextValue) => {
          if (saving) return;
          setSaving(true);
          setSaveError(false);
          try {
            if (!nextValue) {
              await fetchJson(path, { method: 'DELETE' });
            } else {
              const { endpointId, workspaceId } = decodeSelection(nextValue);
              const meta = workspaceMetaMap.get(nextValue);
              await fetchJson(path, {
                method: 'PUT',
                body: JSON.stringify({
                  endpointId,
                  ...(workspaceId ? { workspaceId } : {}),
                  ...(meta?.workspace?.label ? { workspaceLabel: meta.workspace.label } : {}),
                }),
              });
            }
            await target.mutate();
          } catch {
            setSaveError(true);
            await target.mutate();
          } finally {
            setSaving(false);
          }
        }}
      />
      {saveError ? <span role="alert" className="text-xs text-danger">{zh ? '未能切换执行环境' : 'Target change failed'}</span> : null}
    </div>
  );
}
