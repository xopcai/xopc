import { Cable, Cloud, Globe, Laptop, MonitorSmartphone, Plus, Server, Settings2, Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import useSWR, { useSWRConfig } from 'swr';
import useSWRSubscription from 'swr/subscription';
import type { EndpointKind, EndpointLifecycle } from '@xopcai/endpoint-tools-protocol';

import { PopoverSelect, type PopoverSelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchManagedDevices, managedDevicesKey, type ManagedDevice, type ManagedEndpoint } from '@/features/endpoint-tools/management-api';
import { apiFetch, fetchJson } from '@/lib/fetch';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { useDeadlineReached } from '@/lib/use-deadline-reached';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { ArtifactTransfer } from './artifact-transfer';
import { DevicePairingWizard } from './device-pairing-wizard';
import { readStoredEndpointId } from './identity';
import { getActiveEndpointId } from './turn-claim';

export type ExecutionTargetSnapshot = {
  endpointId: string;
  principalId: string;
  connectionId: string;
  expiresAt: number;
  displayName?: string;
  kind?: EndpointKind;
  lifecycle?: EndpointLifecycle;
  workspaceId?: string;
  workspaceLabel?: string;
};

export function executionTargetPath(conversationId: string | null | undefined): string | null {
  return conversationId && /^[0-9a-f-]{36}$/i.test(conversationId)
    ? apiUrl(`/api/endpoint-tools/targets/${encodeURIComponent(conversationId)}`)
    : null;
}

export async function fetchExecutionTarget(url: string): Promise<ExecutionTargetSnapshot | null> {
  const response = await apiFetch(`${url}?optional=1`);
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) throw new Error('Device target unavailable');
  return (await response.json() as { payload: ExecutionTargetSnapshot | null }).payload;
}

export function useExecutionTarget(conversationId: string | null | undefined) {
  const path = executionTargetPath(conversationId);
  const { mutate } = useSWRConfig();
  const target = useSWR(path, fetchExecutionTarget, {
    revalidateOnFocus: false, revalidateOnReconnect: false,
    shouldRetryOnError: false,
  });
  const pinned = Boolean(target.data);
  useSWRSubscription(path ? [path, pinned] : null, () => {
    const refresh = () => { void mutate(path); };
    const onChange = (event: Event) => {
      if ((event as CustomEvent<{ conversationId?: string }>).detail?.conversationId === conversationId) refresh();
    };
    window.addEventListener('session-endpoint-target-changed', onChange);
    window.addEventListener('gateway-realtime-connected', refresh);
    if (pinned) window.addEventListener('endpoint-registry-changed', refresh);
    return () => {
      window.removeEventListener('session-endpoint-target-changed', onChange);
      window.removeEventListener('gateway-realtime-connected', refresh);
      window.removeEventListener('endpoint-registry-changed', refresh);
    };
  });
  return target;
}

function formatKindBadge(kind: EndpointKind, zh: boolean): string {
  if (kind === 'sandbox') return zh ? '云工作区' : 'Cloud Workspace';
  if (kind === 'desktop') return zh ? '电脑' : 'Computer';
  if (kind === 'mobile') return zh ? '手机' : 'Phone';
  if (kind === 'browser') return 'Chrome';
  if (kind === 'bridge') return zh ? '桥接端' : 'Bridge';
  if (kind === 'web') return zh ? '网页' : 'Web';
  return kind;
}

function nameIncludesKindHint(name: string, kind: EndpointKind, badge: string): boolean {
  const lower = name.toLocaleLowerCase();
  if (lower.includes(badge.toLocaleLowerCase())) return true;
  if (kind === 'browser') return lower.includes('chrome') || lower.includes('浏览器');
  if (kind === 'sandbox') return lower.includes('sandbox') || lower.includes('沙箱') || lower.includes('云工作区');
  if (kind === 'mobile') return lower.includes('phone') || lower.includes('android') || lower.includes('iphone') || lower.includes('手机');
  if (kind === 'web') return lower.includes('web') || lower.includes('browser') || lower.includes('网页') || lower.includes('浏览器');
  return false;
}

function endpointIconComponent(kind: EndpointKind | undefined) {
  if (kind === 'sandbox') return Server;
  if (kind === 'mobile') return Smartphone;
  if (kind === 'desktop') return Laptop;
  if (kind === 'browser' || kind === 'web') return Globe;
  if (kind === 'bridge') return Cable;
  return MonitorSmartphone;
}

function formatEndpointDisplayName(
  deviceName: string,
  kind: EndpointKind | undefined,
  endpointId: string,
  currentEndpointId: string | undefined,
  zh: boolean,
): string {
  if (kind === 'web') {
    if (!currentEndpointId || endpointId === currentEndpointId) {
      return zh ? '当前浏览器标签页' : 'Current browser tab';
    }
    return zh ? '其他浏览器标签页' : 'Other browser tab';
  }
  return deviceName;
}

function formatEndpointOptionLabel(
  device: ManagedDevice,
  endpoint: ManagedEndpoint,
  currentEndpointId: string | undefined,
  zh: boolean,
): string {
  const stateSuffix = endpoint.lifecycle === 'wakeable'
    ? (zh ? ' · 休眠可唤醒' : ' · Hibernated')
    : '';
  if (endpoint.kind === 'web') {
    return `${formatEndpointDisplayName(device.displayName, 'web', endpoint.endpointId, currentEndpointId, zh)}${stateSuffix}`;
  }
  const rootLabel = endpoint.workspaceSummary?.rootLabels[0];
  const rootSuffix = rootLabel ? ` (${rootLabel})` : '';
  const badge = formatKindBadge(endpoint.kind, zh);
  const badgeSuffix = nameIncludesKindHint(device.displayName, endpoint.kind, badge) ? '' : ` · ${badge}`;
  return `${device.displayName}${rootSuffix}${badgeSuffix}${stateSuffix}`;
}

export function selectVisibleEndpoints(
  activeDevices: ManagedDevice[],
  currentEndpointId: string | undefined,
  selectedEndpointId: string | undefined,
): Array<{ device: ManagedDevice; endpoint: ManagedEndpoint }> {
  const pairs = activeDevices.flatMap(device =>
    device.endpoints
      .filter(endpoint => endpoint.lifecycle !== 'offline')
      .map(endpoint => ({ device, endpoint })),
  );

  const webPairs = pairs.filter(({ endpoint }) => endpoint.kind === 'web');
  const keepWebIds = new Set<string>();
  if (currentEndpointId && webPairs.some(({ endpoint }) => endpoint.endpointId === currentEndpointId)) {
    keepWebIds.add(currentEndpointId);
  }
  if (selectedEndpointId && webPairs.some(({ endpoint }) => endpoint.endpointId === selectedEndpointId)) {
    keepWebIds.add(selectedEndpointId);
  }
  if (keepWebIds.size === 0 && webPairs.length > 0) {
    const preferred = [...webPairs].sort((a, b) => {
      const fgDiff = Number(b.endpoint.availability === 'foreground') - Number(a.endpoint.availability === 'foreground');
      if (fgDiff !== 0) return fgDiff;
      return b.endpoint.lastHeartbeatAt - a.endpoint.lastHeartbeatAt;
    })[0];
    if (preferred) keepWebIds.add(preferred.endpoint.endpointId);
  }

  return pairs.filter(({ endpoint }) => endpoint.kind !== 'web' || keepWebIds.has(endpoint.endpointId));
}

export function ExecutionDevicePicker({ conversationId, disabled }: { conversationId: string | null; disabled: boolean }) {
  const zh = useLocaleStore(state => state.language) === 'zh';
  const cloudMode = useGatewayStore(state => state.cloudMode) || isCloudModeEnabled();
  const inRouter = useInRouterContext();
  const path = executionTargetPath(conversationId);
  const target = useExecutionTarget(conversationId);
  const devices = useSWR(path ? managedDevicesKey() : null, fetchManagedDevices, { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false });
  const { mutate: refreshDevices } = devices;
  useEffect(() => {
    if (!path) return;
    const refresh = () => { void refreshDevices(); };
    window.addEventListener('endpoint-registry-changed', refresh);
    window.addEventListener('gateway-realtime-connected', refresh);
    return () => {
      window.removeEventListener('endpoint-registry-changed', refresh);
      window.removeEventListener('gateway-realtime-connected', refresh);
    };
  }, [path, refreshDevices]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [pairingOpen, setPairingOpen] = useState(false);
  const expired = useDeadlineReached(target.data?.expiresAt);
  if (!path) return null;

  const activeDevices = (devices.data ?? []).filter(device => !device.principal?.revokedAt && !device.access?.revokedAt);
  const hasMobile = activeDevices.some(device => device.kind === 'mobile');
  const hasBrowser = activeDevices.some(device => device.kind === 'browser');
  const defaultSandbox = activeDevices
    .flatMap(device => device.endpoints.map(ep => ({ device, ep })))
    .find(({ ep }) => ep.kind === 'sandbox' && ep.lifecycle !== 'offline');

  const currentEndpointId = getActiveEndpointId() ?? readStoredEndpointId();
  const selected = target.data;
  const visiblePairs = selectVisibleEndpoints(activeDevices, currentEndpointId, selected?.endpointId);

  const options: PopoverSelectOption[] = visiblePairs.map(({ device, endpoint }) => {
    const OptionIcon = endpointIconComponent(endpoint.kind);
    return {
      value: endpoint.endpointId,
      label: formatEndpointOptionLabel(device, endpoint, currentEndpointId, zh),
      icon: <OptionIcon className="size-4 shrink-0 text-fg-muted" strokeWidth={1.75} aria-hidden />,
    };
  });

  const device = (devices.data ?? []).find(row => row.id === selected?.principalId);
  const matchedEndpoint = device?.endpoints.find(endpoint => endpoint.endpointId === selected?.endpointId);
  const connected = Boolean(
    matchedEndpoint && (
      matchedEndpoint.connectionId === selected?.connectionId
      || matchedEndpoint.lifecycle === 'wakeable'
      || selected?.connectionId === 'wakeable'
    ),
  ) || selected?.lifecycle === 'wakeable' || selected?.lifecycle === 'online';
  const unavailable = Boolean(selected && (!connected || expired));
  const effectiveKind = matchedEndpoint?.kind ?? selected?.kind ?? device?.kind;
  const rawSelectedName = device?.displayName ?? selected?.displayName ?? (zh ? '所选设备' : 'Selected device');
  const selectedName = selected
    ? formatEndpointDisplayName(rawSelectedName, effectiveKind, selected.endpointId, currentEndpointId, zh)
    : rawSelectedName;
  const label = selected
    ? `${selectedName}${unavailable ? (zh ? ' · 需要重新选择' : ' · Reselect required') : ''}`
    : undefined;
  if (selected && !options.some(option => option.value === selected.endpointId)) {
    const FallbackIcon = endpointIconComponent(effectiveKind);
    options.push({
      value: selected.endpointId,
      label: label!,
      disabled: true,
      icon: <FallbackIcon className="size-4 shrink-0 text-fg-muted" strokeWidth={1.75} aria-hidden />,
    });
  }

  const TriggerIcon = selected
    ? endpointIconComponent(effectiveKind)
    : defaultSandbox
      ? Server
      : MonitorSmartphone;
  const autoPlaceholder = defaultSandbox
    ? (zh ? '默认云工作区（按需自动唤醒）' : 'Cloud Workspace (auto-wake by default)')
    : (zh ? '自动（按对话选择）' : 'Auto (chosen in chat)');
  const connectLabel = cloudMode
    ? (!hasMobile
        ? (zh ? '连接手机或本机伴侣' : 'Connect phone or companion')
        : (zh ? '连接其他设备' : 'Connect device'))
    : !hasMobile && !hasBrowser
      ? (zh ? '配对手机或 Chrome' : 'Pair phone or Chrome')
      : !hasMobile
        ? (zh ? '配对手机或其他设备' : 'Pair phone or device')
        : !hasBrowser
          ? (zh ? '配对 Chrome 或其他设备' : 'Pair Chrome or device')
          : (zh ? '配对新设备' : 'Pair device');

  return <section className="space-y-2 border-t border-edge-subtle px-2 pt-3">
    <h3 className="text-xs font-medium text-fg-subtle">{zh ? '执行设备' : 'Execution device'}</h3>
    {target.isLoading || devices.isLoading ? <Skeleton className="h-10 w-full rounded-lg" /> : <PopoverSelect value={selected?.endpointId ?? ''} options={options} allowEmpty
      emptyLabel={autoPlaceholder} placeholder={autoPlaceholder}
      title={label} selectedLabel={label} ariaLabel={zh ? '选择执行设备' : 'Select execution device'}
      triggerIcon={<TriggerIcon className="size-4 shrink-0 text-fg-muted" strokeWidth={1.75} aria-hidden />}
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
      <p className="flex items-center gap-1.5 text-xs text-fg-muted">
        <Cloud className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
        <span className="truncate">
          {zh
            ? `未指定个人设备时默认使用「${defaultSandbox.device.displayName}」；也可在输入框用 @ 点名设备`
            : `Uses “${defaultSandbox.device.displayName}” by default; type @ in chat to target a personal device`}
        </span>
      </p>
    ) : !selected && !devices.isLoading && !devices.error ? (
      <p className="text-xs leading-relaxed text-fg-muted">
        {options.length > 0
          ? (zh ? '未指定时按工具自动选择，也可在输入框用 @ 点名设备' : 'Chosen automatically by tool, or type @ in chat to target a device')
          : (zh ? '暂无在线设备，可连接手机、Chrome 或电脑端' : 'No online devices. Connect a phone, Chrome, or computer.')}
      </p>
    ) : null}
    {!devices.isLoading && !devices.error && !disabled ? (
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          onClick={() => setPairingOpen(true)}
        >
          <Plus className="size-3.5 shrink-0" aria-hidden />
          <span>{connectLabel}</span>
        </button>
        {inRouter ? (
          <Link
            to="/capabilities/devices"
            className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <Settings2 className="size-3.5 shrink-0" aria-hidden />
            <span>{zh ? '管理设备' : 'Manage'}</span>
          </Link>
        ) : null}
      </div>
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
