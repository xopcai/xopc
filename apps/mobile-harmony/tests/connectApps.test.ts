import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(globalThis, {
    $r: (name: string) => name,
    ObservedV2: (value: unknown) => value,
    Trace: () => undefined,
    Computed: () => undefined,
  });
});

vi.mock('../entry/src/main/ets/service/transport', () => ({
  rawHttpRequest: vi.fn(),
}));
vi.mock('../entry/src/main/ets/repository/capabilitiesRepository', () => ({
  loadCapabilities: vi.fn(),
}));
vi.mock('../entry/src/main/ets/repository/deviceConnectionsRepository', () => ({
  loadDeviceConnections: vi.fn(),
  setDeviceCapability: vi.fn(),
}));
vi.mock('../entry/src/main/ets/service/gatewaySession', () => ({
  gatewaySession: {
    currentProfile: vi.fn(() => ({ gatewayId: 'gw-1', deviceId: 'dev-1' })),
    connectionRevision: vi.fn(() => 1),
  },
}));

import {
  classifyConnectCapability,
  deviceCapabilitySymbol,
  effectiveCapabilityStatus,
  filterCapabilityItems,
  filterDeviceCapabilities,
  isCapabilityDisabled,
  isConnectorConnected,
  isPluginInstalled,
  matchesCustomMcpQuery,
  needsCapabilityAttention,
  selectConnectAppsPreviewItems,
  XopcConnectAppsViewModel,
} from '../entry/src/main/ets/viewmodel/connectAppsViewModel.ets';
import { XopcCloudRuntimeStatus } from '../entry/src/main/ets/service/cloudAuth.ets';
import { loadCapabilities } from '../entry/src/main/ets/repository/capabilitiesRepository';
import { loadDeviceConnections, setDeviceCapability } from '../entry/src/main/ets/repository/deviceConnectionsRepository';
import { gatewaySession } from '../entry/src/main/ets/service/gatewaySession';
import type { XopcCapabilityItem } from '../entry/src/main/ets/repository/capabilitiesRepository';
import type { XopcReportedCapability } from '../entry/src/main/ets/repository/deviceConnectionsRepository';

const mockLoadCapabilities = vi.mocked(loadCapabilities);
const mockLoadDeviceConnections = vi.mocked(loadDeviceConnections);
const mockSetDeviceCapability = vi.mocked(setDeviceCapability);
const mockConnectionRevision = vi.mocked(gatewaySession.connectionRevision);

beforeEach(() => {
  vi.clearAllMocks();
  mockConnectionRevision.mockReturnValue(1);
});

describe('ConnectAppsViewModel & unified Connect Apps sheet', () => {
  it('classifies disabled, attention (including account_missing), and configured items consistently across views', () => {
    const connections: XopcCapabilityItem[] = [
      { id: 'c1', name: 'Notion', group: 'connected', iconUrl: 'https://example.com/notion.png' },
      { id: 'c2', name: 'Linear', group: 'available', iconUrl: 'https://example.com/linear.png' },
      { id: 'c3', name: 'Slack', group: 'attention', status: 'auth_expired' },
      { id: 'c4', name: 'Calendar', group: 'attention', status: 'account_missing' },
      { id: 'c5', name: 'CustomMCP', group: 'configured', status: 'account_missing' },
      { id: 'c6', name: 'DisabledConn', group: 'disabled', status: 'disabled' },
      { id: 'mcp:setup', name: 'Add MCP', group: 'connected', status: 'ready' },
    ];
    const plugins: XopcCapabilityItem[] = [
      { id: 'p1', name: 'Weather', group: 'installed', iconUrl: 'https://example.com/weather.png' },
      { id: 'p2', name: 'Jira', group: 'available', status: 'not_installed' },
      { id: 'p3', name: 'GitHub', group: 'installed', iconUrl: 'https://example.com/github.png' },
      { id: 'p4', name: 'DisabledTool', group: 'disabled' },
      { id: 'p5', name: 'PreparingTool', group: 'attention', status: 'not_installed' },
      { id: 'p6', name: 'BlockedTool', group: 'attention', status: 'account_missing' },
      { id: 'p7', name: 'ConfiguredPlugin', group: 'configured', status: 'account_missing' },
      { id: 'p8', name: 'InstalledMissingAcct', group: 'installed', status: 'account_missing' },
    ];

    expect(effectiveCapabilityStatus('connections', connections[0])).toBe('ready');
    expect(isConnectorConnected(connections[0])).toBe(true);
    expect(isConnectorConnected(connections[1])).toBe(false);
    expect(isConnectorConnected(connections[2])).toBe(true);
    expect(needsCapabilityAttention('connections', connections[2])).toBe(true);

    // Attention items stay connected; configured & synthetic mcp:setup are excluded from connected counts (matching iOS & Android)
    expect(isConnectorConnected(connections[3])).toBe(true);
    expect(needsCapabilityAttention('connections', connections[3])).toBe(true);
    expect(classifyConnectCapability('connections', connections[4])).toBe('configured');
    expect(isConnectorConnected(connections[4])).toBe(false);
    expect(needsCapabilityAttention('connections', connections[4])).toBe(false);
    expect(isConnectorConnected(connections[6])).toBe(false);

    // Disabled items are explicitly flagged disabled and excluded from connected/installed counts
    expect(isCapabilityDisabled('connections', connections[5])).toBe(true);
    expect(isConnectorConnected(connections[5])).toBe(false);
    expect(needsCapabilityAttention('connections', connections[5])).toBe(false);

    expect(isPluginInstalled(plugins[0])).toBe(true);
    expect(isPluginInstalled(plugins[1])).toBe(false);
    expect(isCapabilityDisabled('plugins', plugins[3])).toBe(true);
    expect(isPluginInstalled(plugins[3])).toBe(false);
    expect(isPluginInstalled(plugins[4])).toBe(true);
    expect(needsCapabilityAttention('plugins', plugins[4])).toBe(true);
    expect(isPluginInstalled(plugins[5])).toBe(true);
    expect(needsCapabilityAttention('plugins', plugins[5])).toBe(true);
    expect(classifyConnectCapability('plugins', plugins[6])).toBe('configured');
    expect(isPluginInstalled(plugins[6])).toBe(false);
    expect(classifyConnectCapability('plugins', plugins[7])).toBe('configured');
    expect(isPluginInstalled(plugins[7])).toBe(false);

    // Ready connectors -> ready plugins -> enabled devices -> attention items (cap 3)
    const preview = selectConnectAppsPreviewItems(connections, plugins, [], 3);
    expect(preview.map((item) => `${item.category}:${item.id}`)).toEqual([
      'connections:c1',
      'plugins:p1',
      'plugins:p3',
    ]);
  });

  it('fills sidebar preview tiles with enabled device capabilities when connectors/plugins < 3', () => {
    const connections: XopcCapabilityItem[] = [
      { id: 'c1', name: 'Notion', group: 'connected', iconUrl: 'https://example.com/notion.png' },
    ];
    const caps: XopcReportedCapability[] = [
      { name: 'mobile.calendar.query_events', title: 'Calendar', titleZh: '日历', allowed: true },
      { name: 'mobile.contacts.pick', title: 'Contacts', titleZh: '通讯录', allowed: false },
      { name: 'mobile.device.get_location', title: 'Location', titleZh: '位置', allowed: true },
      { name: 'mobile.file.pick', title: 'Files', titleZh: '文件', allowed: true },
    ];

    const preview = selectConnectAppsPreviewItems(connections, [], caps, 3);
    expect(preview.map((item) => `${item.category}:${item.id}`)).toEqual([
      'connections:c1',
      'device:mobile.calendar.query_events',
      'device:mobile.device.get_location',
    ]);
    expect(deviceCapabilitySymbol('mobile.calendar.query_events')).toBe('sys.symbol.calendar');
    expect(deviceCapabilitySymbol('mobile.device.get_location')).toBe('sys.symbol.position');
    expect(deviceCapabilitySymbol('mobile.file.pick')).toBe('sys.symbol.folder');
  });

  it('filters capabilities, device capabilities, and custom MCP row by query', () => {
    const items: XopcCapabilityItem[] = [
      { id: 'mcp:github', name: 'GitHub', description: 'Issues and PRs', group: 'connected' },
      { id: 'mcp:notion', name: 'Notion', description: 'Docs and wiki', group: 'available' },
    ];
    expect(filterCapabilityItems(items, 'pr').map((i) => i.id)).toEqual(['mcp:github']);
    expect(filterCapabilityItems(items, '').map((i) => i.id)).toEqual(['mcp:github', 'mcp:notion']);

    const caps: XopcReportedCapability[] = [
      { name: 'mobile.calendar.query_events', title: 'Calendar', titleZh: '日历', allowed: true },
      { name: 'mobile.contacts.pick', title: 'Contacts', titleZh: '通讯录', allowed: false },
    ];
    expect(filterDeviceCapabilities(caps, '日历').map((c) => c.name)).toEqual(['mobile.calendar.query_events']);
    expect(filterDeviceCapabilities(caps, 'contact').map((c) => c.name)).toEqual(['mobile.contacts.pick']);

    expect(matchesCustomMcpQuery('', 'Add custom MCP', 'Connect a custom MCP server URL')).toBe(true);
    expect(matchesCustomMcpQuery('mcp', 'Add custom MCP', 'Connect a custom MCP server URL')).toBe(true);
    expect(matchesCustomMcpQuery('自定义', '添加自定义 MCP', '配置自定义 MCP 服务地址')).toBe(true);
    expect(matchesCustomMcpQuery('notion', 'Add custom MCP', 'Connect a custom MCP server URL')).toBe(false);
  });

  it('optimistically updates device capability with targeted reload and preserves generation guard', async () => {
    mockLoadCapabilities.mockImplementation(async (category: string) => {
      if (category === 'connections') {
        return {
          items: [
            { id: 'conn-1', name: 'Notion', group: 'connected', iconUrl: 'https://example.com/n.png' },
            { id: 'conn-2', name: 'Gmail', group: 'available' },
          ],
        };
      }
      return {
        items: [
          { id: 'plug-1', name: 'Search', group: 'installed', iconUrl: 'https://example.com/s.png' },
        ],
      };
    });
    const baseDevice = {
      id: 'dev-1',
      name: 'Mate 70 Pro',
      kind: 'mobile',
      platform: 'harmonyos',
      availability: 'online',
      tools: [],
      folders: [],
      capabilities: [
        { name: 'mobile.calendar.query_events', title: 'Calendar', titleZh: '日历', allowed: true },
        { name: 'mobile.contacts.pick', title: 'Contacts', titleZh: '通讯录', allowed: false },
      ],
    };
    mockLoadDeviceConnections.mockResolvedValueOnce({
      currentDeviceId: 'dev-1',
      devices: [baseDevice],
    });
    mockSetDeviceCapability.mockResolvedValue();

    const vm = new XopcConnectAppsViewModel();
    await vm.load();
    expect(vm.loaded).toBe(true);
    expect(vm.connectedConnectors).toHaveLength(1);
    expect(vm.installedPlugins).toHaveLength(1);
    expect(vm.enabledDeviceCapabilities).toHaveLength(1);
    expect(vm.connectedTotalCount).toBe(3);
    expect(vm.previewItems.map((i) => `${i.category}:${i.id}`)).toEqual([
      'connections:conn-1',
      'plugins:plug-1',
      'device:mobile.calendar.query_events',
    ]);

    // Targeted reload succeeds without re-fetching remote connectors/plugins
    mockLoadCapabilities.mockClear();
    mockLoadDeviceConnections.mockResolvedValueOnce({
      currentDeviceId: 'dev-1',
      devices: [{
        ...baseDevice,
        capabilities: [
          { name: 'mobile.calendar.query_events', title: 'Calendar', titleZh: '日历', allowed: true },
          { name: 'mobile.contacts.pick', title: 'Contacts', titleZh: '通讯录', allowed: true },
        ],
      }],
    });
    const toggled = await vm.toggleDeviceCapability('mobile.contacts.pick', true);
    expect(toggled).toBe(true);
    expect(mockSetDeviceCapability).toHaveBeenCalledWith('mobile.contacts.pick', true, 'dev-1');
    expect(mockLoadCapabilities).not.toHaveBeenCalled();
    expect(vm.enabledDeviceCapabilities).toHaveLength(2);
    expect(vm.busyDeviceTool).toBe('');

    // Optimistic update stays applied even when targeted reload fails (returning false & setting devicesError)
    mockLoadDeviceConnections.mockRejectedValueOnce(new Error('OFFLINE'));
    const reloadFailed = await vm.toggleDeviceCapability('mobile.contacts.pick', false);
    expect(reloadFailed).toBe(false);
    expect(vm.devicesError).toBe(true);
    expect(vm.enabledDeviceCapabilities.map((c) => c.name)).toEqual(['mobile.calendar.query_events']);
    expect(vm.busyDeviceTool).toBe('');

    // Gateway switch (reset) while toggle is in flight must not clobber new busyDeviceTool or mutate state
    let resolveToggle!: () => void;
    mockSetDeviceCapability.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveToggle = resolve; }));
    const inFlight = vm.toggleDeviceCapability('mobile.calendar.query_events', false);
    expect(vm.busyDeviceTool).toBe('mobile.calendar.query_events');
    vm.reset();
    expect(vm.busyDeviceTool).toBe('');
    vm.busyDeviceTool = 'other.tool';
    resolveToggle();
    expect(await inFlight).toBe(false);
    expect(vm.busyDeviceTool).toBe('other.tool');
  });

  it('tracks per-source errors and preserves cached data on offline refresh', async () => {
    mockLoadCapabilities.mockImplementation(async (category: string) => {
      if (category === 'connections') {
        return { items: [{ id: 'conn-1', name: 'Notion', group: 'connected' }] };
      }
      throw new Error('PLUGINS_OFFLINE');
    });
    mockLoadDeviceConnections.mockRejectedValueOnce(new Error('DEVICES_OFFLINE'));

    const vm = new XopcConnectAppsViewModel();
    await vm.load();
    expect(vm.loaded).toBe(true);
    expect(vm.error).toBe('');
    expect(vm.connectionsError).toBe(false);
    expect(vm.pluginsError).toBe(true);
    expect(vm.devicesError).toBe(true);
    expect(vm.hasPartialError).toBe(true);
    expect(vm.connections).toHaveLength(1);

    // Offline full refresh must preserve cached data and keep loaded = true
    mockLoadCapabilities.mockRejectedValue(new Error('ALL_OFFLINE'));
    mockLoadDeviceConnections.mockRejectedValueOnce(new Error('ALL_OFFLINE'));
    await vm.load(true);
    expect(vm.loaded).toBe(true);
    expect(vm.connections).toHaveLength(1);
    expect(vm.connectionsError).toBe(true);
    expect(vm.pluginsError).toBe(true);
    expect(vm.devicesError).toBe(true);
    expect(vm.error).toBe('LOAD_FAILED');
  });

  it('notifies subscribers via XopcCloudRuntimeStatus.setIdentity', () => {
    const status = new XopcCloudRuntimeStatus();
    const seen: Array<{ email: string; displayName: string }> = [];
    const unsubscribe = status.subscribe((s) => {
      seen.push({ email: s.email, displayName: s.displayName });
    });
    status.setIdentity('alice@example.com', 'Alice');
    unsubscribe();
    expect(seen).toEqual([
      { email: '', displayName: '' },
      { email: 'alice@example.com', displayName: 'Alice' },
    ]);
  });

  it('wires ConnectAppsSheet, HomeView back/focus/cloud-gating, and 4-corner ChatSidebar fixes', () => {
    const sheet = readFileSync(new URL('../entry/src/main/ets/view/ConnectAppsSheet.ets', import.meta.url), 'utf8');
    const sidebar = readFileSync(new URL('../entry/src/main/ets/view/ChatSidebar.ets', import.meta.url), 'utf8');
    const home = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');
    const gateway = readFileSync(new URL('../entry/src/main/ets/service/gatewaySession.ets', import.meta.url), 'utf8');

    // Sheet structure & View 1/2 wiring
    expect(sheet).toContain("id('connect-apps-close')");
    expect(sheet).toContain("id('connect-apps-installed-pill')");
    expect(sheet).toContain("id('connect-apps-back')");
    expect(sheet).toContain("id('connect-apps-add-mcp')");
    expect(sheet).toContain("id: 'mcp:setup'");
    expect(sheet).toContain('XopcCapabilityPanelView({');
    expect(sheet).toContain("xopcSheetOptions('large'");
    expect(sheet).toContain('this.store.toggleDeviceCapability(');

    // P0/P1 fixes in ConnectAppsSheet
    expect(sheet).toContain("@Param activeView: string = 'discover';");
    expect(sheet).toContain('@Event onActiveViewChange: (view: string) => void');
    expect(sheet).toContain("@Monitor('activeView')");
    expect(sheet).toContain('if (this.detailOpen) return;');
    expect(sheet).toContain('this.detailItem = undefined;');
    expect(sheet).toContain('this.layout.keyboardVisible');
    expect(sheet).toContain("$r('app.string.capability_disabled')");
    expect(sheet).toContain("$r('app.string.capability_configured')");
    expect(sheet).toContain('.flexShrink(1)');
    expect(sheet).toContain('.flexShrink(0)');
    expect(sheet).not.toContain("maxWidth: showKindPill ? '70%' : '100%'");
    expect(sheet).not.toContain('+ this.store.busyDeviceTool');
    expect(sheet).not.toContain('(this.selectedCategory === chip.id)');

    // P0/P1 fixes in HomeView
    expect(home).toContain("@Local connectAppsView: string = 'discover';");
    expect(home).toContain('pendingConnectAppsPrompt');
    expect(home).toContain('keyboardAvoidMode: SheetKeyboardAvoidMode.RESIZE_ONLY');
    expect(home).toContain("action.reason === DismissReason.PRESS_BACK && this.connectAppsView === 'installed'");
    expect(home).toContain('if (this.connection.activeIsCloud)');

    // Cloud identity notification in gatewaySession
    expect(gateway).toContain('cloudRuntimeStatus.setIdentity(');

    // P1/P2 fixes in ChatSidebar
    expect(sidebar).toContain('@Param userDisplayName: string');
    expect(sidebar).toContain('@Param connectedPreviewItems: XopcConnectAppsPreviewItem[]');
    expect(sidebar).toContain('@Event onOpenConnectApps: () => void');
    expect(sidebar).toContain('XopcCapabilityLogo({');
    expect(sidebar).toContain('deviceCapabilitySymbol(item.id)');
    expect(sidebar).toContain("'cap-tile:' + index + ':' + item.category + ':' + item.id");
    expect(sidebar).toContain("$r('app.string.connect_apps_connected_count', this.connectedAppsCount)");
    expect(sidebar).toContain('Math.min(236, Math.max(180, effectiveDrawerWidth - 28))');
  });
});
