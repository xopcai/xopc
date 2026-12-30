import {
  loadCapabilities,
  XopcCapabilityItem,
  XopcCapabilityPage,
} from '../repository/capabilitiesRepository';
import {
  loadDeviceConnections,
  setDeviceCapability,
  XopcConnectedDevice,
  XopcDeviceConnections,
  XopcReportedCapability,
} from '../repository/deviceConnectionsRepository';
import { gatewaySession } from '../service/gatewaySession';

export interface XopcConnectAppsPreviewItem {
  id: string;
  category: 'connections' | 'plugins' | 'device';
  name: string;
  iconUrl?: string;
}

export function deviceCapabilitySymbol(name: string): Resource {
  if (name === 'mobile.file.pick') return $r('sys.symbol.folder');
  if (name === 'mobile.media.pick' || name.startsWith('mobile.media.') || name.startsWith('mobile.camera.')) {
    return $r('sys.symbol.picture');
  }
  if (name === 'mobile.contacts.pick' || name.startsWith('mobile.contacts.')) return $r('sys.symbol.contacts_book');
  if (name === 'mobile.calendar.query_events' || name.startsWith('mobile.calendar.')) return $r('sys.symbol.calendar');
  if (name === 'mobile.device.get_location') return $r('sys.symbol.position');
  return $r('sys.symbol.phone');
}

export function effectiveCapabilityStatus(category: string, item: XopcCapabilityItem): string {
  if (item.status) return item.status;
  if (item.group === 'connected' || item.group === 'installed') return 'ready';
  if (item.group === 'attention') return category === 'connections' ? 'auth_expired' : 'account_missing';
  if (item.group === 'configured') return 'account_missing';
  if (item.group === 'disabled') return 'disabled';
  if (item.group === 'available') return category === 'plugins' ? 'not_installed' : 'account_missing';
  return '';
}

export type XopcConnectCapabilityClassification =
  | 'ready'
  | 'attention'
  | 'configured'
  | 'disabled'
  | 'available';

export function classifyConnectCapability(
  category: string,
  item: XopcCapabilityItem,
): XopcConnectCapabilityClassification {
  const status = effectiveCapabilityStatus(category, item);
  if (status === 'disabled' || item.group === 'disabled') return 'disabled';
  if (status === 'auth_expired' || status === 'device_offline' || item.group === 'attention') return 'attention';
  if (status === 'ready') return 'ready';
  if (
    item.group === 'configured'
    || (category === 'plugins' && item.group === 'installed' && status === 'account_missing')
  ) {
    return 'configured';
  }
  if (item.group === 'connected' || item.group === 'installed') return 'ready';
  return 'available';
}

export function isCapabilityDisabled(category: string, item: XopcCapabilityItem): boolean {
  return classifyConnectCapability(category, item) === 'disabled';
}

export function needsCapabilityAttention(category: string, item: XopcCapabilityItem): boolean {
  return classifyConnectCapability(category, item) === 'attention';
}

export function isConnectorConnected(item: XopcCapabilityItem): boolean {
  if (item.id === 'mcp:setup') return false;
  const state = classifyConnectCapability('connections', item);
  return state === 'ready' || state === 'attention';
}

export function isPluginInstalled(item: XopcCapabilityItem): boolean {
  const state = classifyConnectCapability('plugins', item);
  return state === 'ready' || state === 'attention';
}

export function selectConnectAppsPreviewItems(
  connections: XopcCapabilityItem[],
  plugins: XopcCapabilityItem[],
  enabledDeviceCapabilities: XopcReportedCapability[] = [],
  limit: number = 3,
): XopcConnectAppsPreviewItem[] {
  const readyConnectors: XopcConnectAppsPreviewItem[] = [];
  const attentionConnectors: XopcConnectAppsPreviewItem[] = [];
  for (const item of connections) {
    if (item.id === 'mcp:setup') continue;
    const state = classifyConnectCapability('connections', item);
    if (state === 'ready') {
      readyConnectors.push({ id: item.id, category: 'connections', name: item.name, iconUrl: item.iconUrl });
    } else if (state === 'attention') {
      attentionConnectors.push({ id: item.id, category: 'connections', name: item.name, iconUrl: item.iconUrl });
    }
  }
  const readyPlugins: XopcConnectAppsPreviewItem[] = [];
  const attentionPlugins: XopcConnectAppsPreviewItem[] = [];
  for (const item of plugins) {
    const state = classifyConnectCapability('plugins', item);
    if (state === 'ready') {
      readyPlugins.push({ id: item.id, category: 'plugins', name: item.name, iconUrl: item.iconUrl });
    } else if (state === 'attention') {
      attentionPlugins.push({ id: item.id, category: 'plugins', name: item.name, iconUrl: item.iconUrl });
    }
  }
  const enabledDevices: XopcConnectAppsPreviewItem[] = [];
  for (const cap of enabledDeviceCapabilities) {
    if (cap.allowed) {
      enabledDevices.push({ id: cap.name, category: 'device', name: cap.title || cap.name });
    }
  }
  const maxCount = Math.max(0, limit);
  return readyConnectors
    .concat(readyPlugins)
    .concat(enabledDevices)
    .concat(attentionConnectors)
    .concat(attentionPlugins)
    .slice(0, maxCount);
}

export function filterCapabilityItems(items: XopcCapabilityItem[], rawQuery: string): XopcCapabilityItem[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return items;
  return items.filter((item: XopcCapabilityItem): boolean => {
    const name = item.name.toLowerCase();
    const id = item.id.toLowerCase();
    const description = (item.description ?? '').toLowerCase();
    return name.includes(query) || id.includes(query) || description.includes(query);
  });
}

export function filterDeviceCapabilities(items: XopcReportedCapability[], rawQuery: string): XopcReportedCapability[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return items;
  return items.filter((cap: XopcReportedCapability): boolean =>
    cap.title.toLowerCase().includes(query)
      || cap.titleZh.toLowerCase().includes(query)
      || cap.name.toLowerCase().includes(query));
}

export function matchesCustomMcpQuery(
  rawQuery: string,
  titleLabel: string = '',
  descLabel: string = '',
): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  return 'mcp'.includes(query)
    || query.includes('mcp')
    || titleLabel.toLowerCase().includes(query)
    || descLabel.toLowerCase().includes(query);
}

@ObservedV2
export class XopcConnectAppsViewModel {
  @Trace connections: XopcCapabilityItem[] = [];
  @Trace plugins: XopcCapabilityItem[] = [];
  @Trace deviceConnections?: XopcDeviceConnections;
  @Trace loading: boolean = false;
  @Trace loaded: boolean = false;
  @Trace error: string = '';
  @Trace connectionsError: boolean = false;
  @Trace pluginsError: boolean = false;
  @Trace devicesError: boolean = false;
  @Trace busyDeviceTool: string = '';
  private generation: number = 0;
  private lastGatewayRevision: number = -1;

  @Computed get visibleConnections(): XopcCapabilityItem[] {
    return this.connections.filter((item: XopcCapabilityItem): boolean => item.id !== 'mcp:setup');
  }

  @Computed get connectedConnectors(): XopcCapabilityItem[] {
    return this.visibleConnections.filter((item: XopcCapabilityItem): boolean => isConnectorConnected(item));
  }

  @Computed get installedPlugins(): XopcCapabilityItem[] {
    return this.plugins.filter((item: XopcCapabilityItem): boolean => isPluginInstalled(item));
  }

  @Computed get currentDevice(): XopcConnectedDevice | undefined {
    const catalog = this.deviceConnections;
    if (!catalog) return undefined;
    return catalog.devices.find((device: XopcConnectedDevice): boolean => device.id === catalog.currentDeviceId);
  }

  @Computed get deviceCapabilities(): XopcReportedCapability[] {
    return this.currentDevice?.capabilities ?? [];
  }

  @Computed get enabledDeviceCapabilities(): XopcReportedCapability[] {
    return this.deviceCapabilities.filter((cap: XopcReportedCapability): boolean => cap.allowed);
  }

  @Computed get connectedTotalCount(): number {
    return this.connectedConnectors.length + this.installedPlugins.length + this.enabledDeviceCapabilities.length;
  }

  @Computed get previewItems(): XopcConnectAppsPreviewItem[] {
    return selectConnectAppsPreviewItems(this.connections, this.plugins, this.enabledDeviceCapabilities, 3);
  }

  @Computed get hasPartialError(): boolean {
    return this.connectionsError || this.pluginsError || this.devicesError;
  }

  reset(): void {
    this.generation++;
    this.resetState();
    this.lastGatewayRevision = -1;
  }

  private resetState(): void {
    this.connections = [];
    this.plugins = [];
    this.deviceConnections = undefined;
    this.loading = false;
    this.loaded = false;
    this.error = '';
    this.connectionsError = false;
    this.pluginsError = false;
    this.devicesError = false;
    this.busyDeviceTool = '';
  }

  private applyOptimisticDeviceCapability(deviceId: string, name: string, allowed: boolean): void {
    const current = this.deviceConnections;
    if (!current) return;
    const nextDevices: XopcConnectedDevice[] = current.devices.map((device: XopcConnectedDevice): XopcConnectedDevice => {
      if (device.id !== deviceId || !device.capabilities) return device;
      const nextCaps: XopcReportedCapability[] = device.capabilities.map((cap: XopcReportedCapability): XopcReportedCapability => {
        if (cap.name !== name) return cap;
        return { name: cap.name, title: cap.title, titleZh: cap.titleZh, allowed };
      });
      return {
        id: device.id,
        name: device.name,
        kind: device.kind,
        platform: device.platform,
        endpointId: device.endpointId,
        availability: device.availability,
        tools: device.tools,
        folders: device.folders,
        capabilities: nextCaps,
      };
    });
    this.deviceConnections = {
      currentDeviceId: current.currentDeviceId,
      devices: nextDevices,
    };
  }

  async load(force: boolean = false): Promise<void> {
    if (!gatewaySession.currentProfile()) return;
    const rev = gatewaySession.connectionRevision();
    if (this.lastGatewayRevision !== rev) {
      this.resetState();
      this.lastGatewayRevision = rev;
      force = true;
    }
    if (this.loading && !force) return;
    if (!force && this.loaded) return;
    const generation = ++this.generation;
    this.loading = true;
    this.error = '';
    let connFailed = false;
    let pluginFailed = false;
    let deviceFailed = false;
    try {
      const connPromise = loadCapabilities('connections').catch((): XopcCapabilityPage | undefined => {
        connFailed = true;
        return undefined;
      });
      const pluginPromise = loadCapabilities('plugins').catch((): XopcCapabilityPage | undefined => {
        pluginFailed = true;
        return undefined;
      });
      const devicePromise = loadDeviceConnections().catch((): XopcDeviceConnections | undefined => {
        deviceFailed = true;
        return undefined;
      });
      const results = await Promise.all([connPromise, pluginPromise, devicePromise]);
      if (generation !== this.generation || rev !== gatewaySession.connectionRevision()) return;
      const connPage = results[0];
      const pluginPage = results[1];
      const devices = results[2];
      if (connPage) this.connections = connPage.items;
      if (pluginPage) this.plugins = pluginPage.items;
      if (devices) this.deviceConnections = devices;
      this.connectionsError = connFailed;
      this.pluginsError = pluginFailed;
      this.devicesError = deviceFailed;
      this.loaded = this.loaded || !!(connPage || pluginPage || devices);
      this.error = (connFailed && pluginFailed && deviceFailed) ? 'LOAD_FAILED' : '';
    } finally {
      if (generation === this.generation) {
        this.loading = false;
      }
    }
  }

  async toggleDeviceCapability(name: string, allowed: boolean): Promise<boolean> {
    const deviceId = this.currentDevice?.id;
    if (!deviceId || this.busyDeviceTool.length > 0) return false;
    const gen = this.generation;
    const rev = gatewaySession.connectionRevision();
    this.busyDeviceTool = name;
    try {
      await setDeviceCapability(name, allowed, deviceId);
      if (gen !== this.generation || rev !== gatewaySession.connectionRevision()) return false;
      this.applyOptimisticDeviceCapability(deviceId, name, allowed);
      try {
        const devices = await loadDeviceConnections();
        if (gen !== this.generation || rev !== gatewaySession.connectionRevision()) return false;
        this.deviceConnections = devices;
        this.devicesError = false;
        this.loaded = true;
        return true;
      } catch (_) {
        if (gen === this.generation && rev === gatewaySession.connectionRevision()) {
          this.devicesError = true;
        }
        return false;
      }
    } catch (_) {
      return false;
    } finally {
      if (gen === this.generation) {
        this.busyDeviceTool = '';
      }
    }
  }
}
