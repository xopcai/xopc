import { Cloud, Laptop, Monitor, Plus, Server, Smartphone } from 'lucide-react';
import { useState } from 'react';
import useSWR from 'swr';
import type { EndpointKind, EndpointLifecycle } from '@xopcai/endpoint-tools-protocol';

import { PopoverSelect, type PopoverSelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchManagedDevices, managedDevicesKey } from '@/features/endpoint-tools/management-api';
import { apiFetch, fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';
import { ArtifactTransfer } from './artifact-transfer';
import { DevicePairingWizard } from './device-pairing-wizard';

export type ExecutionTargetSnapshot = {
  endpointId: string;
  principalId: string;
  connectionId: string;
  expiresAt: number;
  displayName?: string;
  kind?: EndpointKind;
  lifecycle?: EndpointLifecycle;
};

export function executionTargetPath(conversationId: string | null | undefined): string | null {
  return conversationId && /^[0-9a-f-]{36}$/i.test(conversationId)
    ? apiUrl(`/api/endpoint-tools/targets/${encodeURIComponent(conversationId)}`)
    : null;
}

export async function fetchExecutionTarget(url: string): Promise<ExecutionTargetSnapshot | null> {
  const response = await apiFetch(url);
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) throw new Error('Device target unavailable');
  return (await response.json() as { payload: ExecutionTargetSnapshot }).payload;
}

function formatKindBadge(kind: EndpointKind, zh: boolean): string {
  if (kind === 'sandbox') return zh ? '云工作区' : 'Cloud Workspace';
  if (kind === 'desktop') return zh ? '电脑' : 'Computer';
  if (kind === 'mobile') return zh ? '手机' : 'Phone';
  if (kind === 'browser') return 'Chrome';
  if (kind === 'bridge') return zh ? '桥接端' : 'Bridge';
  return kind;
}

export function ExecutionDevicePicker({ conversationId, disabled }: { conversationId: string | null; disabled: boolean }) {
  const zh = useLocaleStore(state => state.language) === 'zh';
  const path = executionTargetPath(conversationId);
  const target = useSWR(path, fetchExecutionTarget, { refreshInterval: 5_000, shouldRetryOnError: false });
  const devices = useSWR(path ? managedDevicesKey() : null, fetchManagedDevices, { refreshInterval: 30_000, shouldRetryOnError: false });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [pairingOpen, setPairingOpen] = useState(false);
  if (!path) return null;

  const activeDevices = (devices.data ?? []).filter(device => !device.principal?.revokedAt && !device.access?.revokedAt);
  const hasMobile = activeDevices.some(device => device.kind === 'mobile');
  const defaultSandbox = activeDevices
    .flatMap(device => device.endpoints.map(ep => ({ device, ep })))
    .find(({ ep }) => ep.kind === 'sandbox' && ep.lifecycle !== 'offline');

  const options: PopoverSelectOption[] = activeDevices.flatMap(device =>
    device.endpoints.map(endpoint => {
      const stateSuffix = endpoint.lifecycle === 'wakeable'
        ? (zh ? ' · 休眠可唤醒' : ' · Hibernated')
        : '';
      const rootLabel = endpoint.workspaceSummary?.rootLabels[0];
      const rootSuffix = rootLabel ? ` (${rootLabel})` : '';
      return {
        value: endpoint.endpointId,
        label: `${device.displayName}${rootSuffix} · ${formatKindBadge(endpoint.kind, zh)}${stateSuffix}`,
      };
    }));

  const selected = target.data;
  const device = (devices.data ?? []).find(row => row.id === selected?.principalId);
  const matchedEndpoint = device?.endpoints.find(endpoint => endpoint.endpointId === selected?.endpointId);
  const connected = Boolean(
    matchedEndpoint && (
      matchedEndpoint.connectionId === selected?.connectionId
      || matchedEndpoint.lifecycle === 'wakeable'
      || selected?.connectionId === 'wakeable'
    ),
  ) || selected?.lifecycle === 'wakeable' || selected?.lifecycle === 'online';
  const unavailable = Boolean(selected && (!connected || selected.expiresAt <= Date.now()));
  const selectedName = device?.displayName ?? selected?.displayName ?? (zh ? '所选设备' : 'Selected device');
  const label = selected
    ? `${selectedName}${unavailable ? (zh ? ' · 需要重新选择' : ' · Reselect required') : ''}`
    : undefined;
  if (selected && !options.some(option => option.value === selected.endpointId)) {
    options.push({ value: selected.endpointId, label: label!, disabled: true });
  }

  const effectiveKind = matchedEndpoint?.kind ?? selected?.kind ?? device?.kind;
  const TriggerIcon = effectiveKind === 'sandbox'
    ? Server
    : effectiveKind === 'mobile'
      ? Smartphone
      : effectiveKind === 'desktop'
        ? Laptop
        : Monitor;
  const autoPlaceholder = defaultSandbox
    ? (zh ? '默认云工作区（按需自动唤醒）' : 'Cloud Workspace (auto-wake by default)')
    : (zh ? '由对话选择' : 'Choose in conversation');

  return <section className="mt-3 space-y-2 border-t border-edge-subtle px-2 pt-3">
    <h3 className="text-sm text-fg-subtle">{zh ? '执行端点' : 'Execution endpoint'}</h3>
    {target.isLoading || devices.isLoading ? <Skeleton className="h-10 w-full rounded-lg" /> : <PopoverSelect value={selected?.endpointId ?? ''} options={options} allowEmpty
      emptyLabel={autoPlaceholder} placeholder={autoPlaceholder}
      title={label} selectedLabel={label} ariaLabel={zh ? '选择执行端点' : 'Select execution endpoint'}
      triggerIcon={<TriggerIcon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />}
      triggerClassName="justify-start [&>span]:flex-1"
      side="bottom" disabled={disabled || saving || Boolean(devices.error || target.error)}
      onChange={async endpointId => {
        if (saving) return;
        setSaving(true); setError(false);
        try {
          await fetchJson(path, { method: endpointId ? 'PUT' : 'DELETE', ...(endpointId ? { body: JSON.stringify({ endpointId }) } : {}) });
          await target.mutate();
        } catch { setError(true); await target.mutate(); }
        finally { setSaving(false); }
      }} />}
    {!selected && defaultSandbox ? (
      <p className="flex items-center gap-1.5 px-1 text-xs text-fg-muted">
        <Cloud className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
        <span className="truncate">
          {zh
            ? `未指定个人设备时默认使用「${defaultSandbox.device.displayName}」；也可在输入框用 @ 点名设备`
            : `Uses “${defaultSandbox.device.displayName}” by default; type @ in chat to target a personal device`}
        </span>
      </p>
    ) : null}
    {!devices.isLoading && !devices.error && !hasMobile && !disabled ? (
      <button
        type="button"
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        onClick={() => setPairingOpen(true)}
      >
        <Plus className="size-3.5 shrink-0" aria-hidden />
        <span>{zh ? '连接手机或 Chrome' : 'Connect phone or Chrome'}</span>
      </button>
    ) : null}
    <DevicePairingWizard
      open={pairingOpen}
      onOpenChange={setPairingOpen}
      onPaired={() => void devices.mutate()}
    />
    {conversationId && selected && !unavailable && !disabled ? <ArtifactTransfer key={selected.connectionId}
      conversationId={conversationId} deviceName={selectedName} zh={zh} /> : null}
    {error ? <span role="alert" className="text-xs text-danger">{zh ? '无法更改设备，请先结束正在进行的操作并重试。' : 'Unable to change device. Finish active operations and retry.'}</span> : null}
  </section>;
}
