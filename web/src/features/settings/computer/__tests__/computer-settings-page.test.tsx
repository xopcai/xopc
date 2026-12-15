// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';

const mockComputerConfig = vi.hoisted(() => ({ enabled: false, allowManagedForeground: false, reduceAnimations: false }));
vi.mock('@/features/gateway/gateway-config-swr', () => ({ useGatewayConfigSwr: () => ({ data: { payload: { config: { computer: { ...mockComputerConfig } } } }, mutate: vi.fn() }) }));
vi.mock('swr', () => ({ default: (key: string) => ({ data: key === 'gateway-configured-models'
  ? [{ id: 'dashscope-cn/gui-plus-2026-02-26', name: 'GUI-Plus', provider: 'dashscope-cn', computerUse: { profile: 'gui-plus-2026-02-26' } }]
  : { defaults: { models: {} } }, mutate: vi.fn() }) }));
vi.mock('@/features/chat/model/model-selector', () => ({ ModelSelector: ({ onChange }: any) => <>
  <button data-model="dashscope-cn/gui-plus-2026-02-26" onClick={() => onChange('dashscope-cn/gui-plus-2026-02-26')}>GUI-Plus</button>
  <button data-model="not-a-provider-model" onClick={() => onChange('not-a-provider-model')}>Invalid</button>
</> }));
vi.mock('@/features/settings/global-defaults-api', () => ({ fetchGlobalDefaults: vi.fn(), updateGlobalDefaults: vi.fn() }));
vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));
import { ComputerSettingsPanel } from '../computer-settings-page';
import { fetchJson } from '@/lib/fetch';
import { fetchGlobalDefaults, updateGlobalDefaults } from '@/features/settings/global-defaults-api';
import { messages, tabLabel } from '@/i18n/messages';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: ReturnType<typeof createRoot> | undefined;
const previousApi = window.electronAPI;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  window.electronAPI = previousApi;
  mockComputerConfig.enabled = false;
  mockComputerConfig.allowManagedForeground = false;
  mockComputerConfig.reduceAnimations = false;
  vi.clearAllMocks();
});

async function renderPanel(zh = true) {
  const container = document.createElement('div'); root = createRoot(container);
  await act(async () => root!.render(<MemoryRouter><ComputerSettingsPanel zh={zh} /></MemoryRouter>));
  return container;
}

it.each([
  { language: 'zh' as const, badge: 'macOS / Windows x64 · 实验性', notice: '请核对任务结果', label: '电脑控制' },
  { language: 'en' as const, badge: 'macOS / Windows x64 · Experimental', notice: 'Check the result', label: 'Computer use' },
])('labels computer use as experimental in $language without changing settings', async ({ language, badge, notice, label }) => {
  window.electronAPI = undefined;
  const container = await renderPanel(language === 'zh');
  expect([...container.querySelectorAll('span')].some(span => span.textContent === badge)).toBe(true);
  expect(container.textContent).toContain(notice);
  expect(tabLabel(language, 'settingsComputerUse')).toBe(label);
  expect(messages(language).settingsSections['computer-use']).toBe(label);
  expect(fetchJson).not.toHaveBeenCalled();
  expect(updateGlobalDefaults).not.toHaveBeenCalled();
});

it('offers native reenrollment even when computer control is disabled and keeps cancellation retryable', async () => {
  const status = { connected: false, reenrollmentRequired: true, permissions: { accessibility: false, screenRecording: 'unknown' } };
  const reenroll = vi.fn().mockResolvedValueOnce(status).mockResolvedValueOnce({ ...status, reenrollmentRequired: false, connected: true });
  window.electronAPI = { platform: 'darwin', computer: { status: async () => status, stop: vi.fn(), reenroll } } as any;
  const container = await renderPanel();
  const button = () => [...container.querySelectorAll('button')].find(item => item.textContent === '重新注册桌面设备');
  expect(button()).toBeDefined();
  await act(async () => button()!.click());
  expect(reenroll).toHaveBeenCalledOnce();
  expect(button()).toBeDefined();
  await act(async () => button()!.click());
  expect(reenroll).toHaveBeenCalledTimes(2);
  expect(button()).toBeUndefined();
  expect(container.textContent).toContain('桌面已连接');
});

it('changes only computer enablement and links to existing browser and model settings', async () => {
  window.electronAPI = { platform: 'darwin', computer: { status: async () => ({ connected: false, permissions: { accessibility: false, screenRecording: 'unknown' } }) } } as any;
  const container = await renderPanel();
  const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  await act(async () => toggle.click());
  expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/api/config'), expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ computer: { enabled: true } }),
  }));
  expect(container.querySelector('a[href="/settings/agent-browser"]')).not.toBeNull();
  expect(container.querySelector('a[href="/settings/capabilities/models?add=1"]')).not.toBeNull();
  expect(container.textContent).not.toContain('始终需要');
  expect(container.textContent).not.toContain('Excel');
});

it('authorizes an application from settings and can revoke it there', async () => {
  const apps = [{ appId: 'com.example.Notes', name: 'Notes', running: true }];
  let authorizedAppIds: string[] = [];
  const setAppAccess = vi.fn(async (appId: string, allowed: boolean) => {
    authorizedAppIds = allowed ? [appId] : [];
    return { apps, authorizedAppIds };
  });
  window.electronAPI = { platform: 'darwin', computer: {
    status: async () => ({ connected: true, permissions: { accessibility: true, screenRecording: 'granted' } }),
    access: async () => ({ apps, authorizedAppIds }), setAppAccess,
  } } as any;
  const container = await renderPanel();
  const button = (label: string) => [...container.querySelectorAll('button')].find(item => item.textContent === label)!;
  expect(container.textContent).toContain('还没有授权应用');
  await act(async () => button('添加应用').click());
  expect(container.textContent).toContain('Notes');
  await act(async () => button('授权').click());
  expect(setAppAccess).toHaveBeenCalledWith('com.example.Notes', true);
  expect(container.textContent).not.toContain('还没有授权应用');
  await act(async () => button('撤销').click());
  expect(setAppAccess).toHaveBeenCalledWith('com.example.Notes', false);
});

it('can allow all apps without depending on the app catalog', async () => {
  let allowAllApps = false;
  const setAllAppAccess = vi.fn(async (allowed: boolean) => ({ apps: [], authorizedAppIds: [], allowAllApps: allowed }));
  window.electronAPI = { platform: 'darwin', computer: {
    status: async () => ({ connected: true, permissions: { accessibility: true, screenRecording: 'granted' } }),
    access: async () => ({ apps: [], authorizedAppIds: [], allowAllApps }), setAllAppAccess,
  } } as any;
  const container = await renderPanel();
  const toggle = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="所有应用"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  await act(async () => toggle.click());
  allowAllApps = true;
  expect(setAllAppAccess).toHaveBeenCalledWith(true);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(container.textContent).not.toContain('还没有授权应用');
  await act(async () => toggle.click());
  expect(setAllAppAccess).toHaveBeenCalledWith(false);
});

it('orders routine setup by control, app access and model, with granted permissions condensed', async () => {
  window.electronAPI = { platform: 'darwin', computer: {
    status: async () => ({ connected: true, permissions: { accessibility: true, screenRecording: 'granted' } }),
    access: async () => ({ apps: [], authorizedAppIds: [], allowAllApps: false }),
  } } as any;
  const container = await renderPanel();
  const headings = [...container.querySelectorAll('section h2')].map(item => item.textContent);
  expect(headings).toEqual(['控制能力', '应用授权', '电脑控制模型', '本机权限', '其他控制']);
  expect(container.textContent).toContain('辅助功能与屏幕录制已授权查看');
  expect(container.textContent).not.toContain('桌面连接');
});

it('moves missing local permissions ahead of app access', async () => {
  window.electronAPI = { platform: 'darwin', computer: {
    status: async () => ({ connected: false, permissions: { accessibility: false, screenRecording: 'denied' } }),
    access: async () => ({ apps: [], authorizedAppIds: [], allowAllApps: false }),
  } } as any;
  const container = await renderPanel();
  const headings = [...container.querySelectorAll('section h2')].map(item => item.textContent);
  expect(headings).toEqual(['控制能力', '本机权限', '应用授权', '电脑控制模型', '其他控制']);
});

it('shows that app discovery is busy during an active control task', async () => {
  window.electronAPI = { platform: 'darwin', computer: {
    status: async () => ({ connected: true, permissions: { accessibility: true, screenRecording: 'granted' } }),
    access: async () => ({ apps: [], authorizedAppIds: [], allowAllApps: false, appsBusy: true }),
  } } as any;
  const container = await renderPanel();
  const add = [...container.querySelectorAll('button')].find(button => button.textContent === '添加应用')!;
  await act(async () => add.click());
  expect(container.textContent).toContain('控制任务进行中，请稍后刷新应用。');
  expect(container.textContent).not.toContain('没有找到应用');
});

it('disables computer control in the web console', async () => {
  window.electronAPI = undefined;
  const container = await renderPanel();
  const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle.disabled).toBe(true);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  await act(async () => toggle.click());
  expect(fetchJson).not.toHaveBeenCalled();
});

it('wires missing macOS permissions and keeps stop usable during a pending permission request', async () => {
  const stop = vi.fn().mockResolvedValue({ ok: true });
  let finishPermission!: () => void;
  const requestAccessibility = vi.fn(() => new Promise<void>(resolve => { finishPermission = resolve; }));
  const requestScreen = vi.fn().mockResolvedValue({});
  window.electronAPI = { platform: 'darwin',
    computer: { status: async () => ({ connected: true, permissions: { accessibility: false, screenRecording: 'denied' } }), stop },
    system: { requestAccessibility, requestScreen },
  } as any;
  const container = await renderPanel();
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="打开设置: 屏幕录制"]')!.click());
  expect(requestScreen).toHaveBeenCalledOnce();
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="打开设置: 辅助功能"]')!.click());
  expect(requestAccessibility).toHaveBeenCalledOnce();
  const stopButton = [...container.querySelectorAll('button')].find(button => button.textContent === '停止桌面控制')!;
  expect(stopButton.disabled).toBe(false);
  await act(async () => stopButton.click());
  expect(stop).toHaveBeenCalledOnce();
  await act(async () => finishPermission());
});

it('does not offer native control actions on unsupported platforms', async () => {
  window.electronAPI = { platform: 'linux', computer: { status: vi.fn() }, system: {} } as any;
  const container = await renderPanel();
  expect(container.textContent).toContain('本机桌面控制目前支持 macOS 和 Windows x64');
  expect(container.textContent).not.toContain('停止桌面控制');
  expect(window.electronAPI!.computer!.status).not.toHaveBeenCalled();
});

it('opens the two-permission guide after enabling Computer Use and refreshes on return', async () => {
  const permissions = { accessibility: false, screenRecording: 'denied' };
  const status = vi.fn(async () => ({ connected: true, permissions: { ...permissions } }));
  const openPermissionGuide = vi.fn().mockResolvedValue({ ok: true });
  const requestScreen = vi.fn();
  window.electronAPI = { platform: 'darwin', computer: { status },
    system: { openPermissionGuide, requestScreen } } as any;
  const container = await renderPanel();

  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  expect(openPermissionGuide).toHaveBeenCalledWith('computer');
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="打开设置: 屏幕录制"]')!.click());
  expect(openPermissionGuide).toHaveBeenCalledWith('screen');
  expect(requestScreen).not.toHaveBeenCalled();

  permissions.accessibility = true;
  permissions.screenRecording = 'granted';
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(container.textContent).toContain('已就绪');
  expect(container.textContent).not.toContain('设置权限');
});

it('offers Windows control without displaying macOS permission prompts', async () => {
  const requestAccessibility = vi.fn();
  const stop = vi.fn();
  window.electronAPI = { platform: 'win32', computer: { status: async () => ({ connected: true,
    permissions: { accessibility: false, screenRecording: 'unknown' }, capabilities: { supported: true, delivery: 'background', textInput: false } }), stop },
    system: { requestAccessibility } } as any;
  const container = await renderPanel();
  expect(container.textContent).toContain('停止桌面控制');
  const switchButton = container.querySelector('button[role="switch"]') as HTMLButtonElement;
  expect(switchButton.disabled).toBe(false);
  expect(container.textContent).not.toContain('打开设置');
  expect(container.textContent).not.toContain('屏幕录制');
  expect(requestAccessibility).not.toHaveBeenCalled();
});

it('reports native status failures instead of showing an unverified connection', async () => {
  window.electronAPI = { platform: 'darwin', computer: { status: vi.fn().mockRejectedValue(new Error('offline')), stop: vi.fn() } } as any;
  const container = await renderPanel();
  expect(container.textContent).toContain('无法读取桌面状态');
  expect(container.textContent).not.toContain('桌面已连接');
});

it('refreshes the stopped session without requiring a resume action', async () => {
  let stopped = false;
  const status = () => ({ connected: true, session: { status: stopped ? 'stopped' : 'ready' }, permissions: { accessibility: true, screenRecording: 'granted' } });
  const stop = vi.fn(async () => { stopped = true; return { ok: true }; });
  window.electronAPI = { platform: 'darwin', computer: { status: async () => status(), stop } } as any;
  const container = await renderPanel();
  await act(async () => [...container.querySelectorAll('button')].find(item => item.textContent === '停止桌面控制')!.click());
  expect(stop).toHaveBeenCalledOnce();
  expect(container.textContent).toContain('桌面控制已停止');
  expect(container.textContent).not.toContain('桌面控制已暂停');
  expect(container.textContent).not.toContain('恢复桌面控制');
});

it('translates an existing stop notice when the app language changes', async () => {
  window.electronAPI = { platform: 'darwin', computer: {
    status: async () => ({ connected: true, permissions: { accessibility: true, screenRecording: 'granted' } }),
    stop: async () => ({ ok: true }),
  } } as any;
  const container = await renderPanel();
  await act(async () => [...container.querySelectorAll('button')].find(item => item.textContent === '停止桌面控制')!.click());
  expect(container.textContent).toContain('桌面控制已停止');
  await act(async () => root!.render(<MemoryRouter><ComputerSettingsPanel zh={false} /></MemoryRouter>));
  expect(container.textContent).toContain('Desktop control stopped.');
  expect(container.textContent).not.toContain('桌面控制已停止');
});

async function changeModel(container: HTMLElement, value: string) {
  await act(async () => container.querySelector<HTMLButtonElement>(`[data-model="${value}"]`)!.click());
  const save = [...container.querySelectorAll('button')].find(button => button.textContent === '保存模型')!;
  await act(async () => save.click());
}

it('saves the GUI model without replacing the latest chat model and other defaults', async () => {
  window.electronAPI = undefined;
  const latest = { defaults: { models: { primary: 'existing/chat' }, tools: { exec: { mode: 'deny' } } }, builtinTools: [] };
  vi.mocked(fetchGlobalDefaults).mockResolvedValue(latest as any);
  vi.mocked(updateGlobalDefaults).mockResolvedValue(latest as any);
  const container = await renderPanel();
  await changeModel(container, 'dashscope-cn/gui-plus-2026-02-26');
  expect(updateGlobalDefaults).toHaveBeenCalledWith({
    ...latest.defaults,
    models: { ...latest.defaults.models, computerUse: { primary: 'dashscope-cn/gui-plus-2026-02-26', fallbacks: [] } },
  }, { scope: 'models', expectedModels: latest.defaults.models });
  expect(container.textContent).toContain('新任务将使用此模型');
});

it('rejects invalid model references without writing defaults', async () => {
  window.electronAPI = undefined;
  const container = await renderPanel();
  await changeModel(container, 'not-a-provider-model');
  expect(updateGlobalDefaults).not.toHaveBeenCalled();
  expect(container.textContent).toContain('此模型当前不可用');
});

it.each([
  ['COMPUTER_WINDOW_HIDDEN', '目标窗口已隐藏或最小化'],
  ['COMPUTER_WINDOW_OTHER_SPACE', '目标窗口位于其他桌面'],
  ['COMPUTER_CAPTURE_UNAVAILABLE', '暂时无法读取画面'],
  ['COMPUTER_BACKGROUND_INPUT_UNSUPPORTED', '不支持当前后台输入方式'],
  ['COMPUTER_DRIVER_CLICK_REFUSED', '原因尚不明确'],
])('explains %s without misreporting missing permissions', async (errorCode, message) => {
  window.electronAPI = { platform: 'darwin', computer: {
    status: async () => ({ connected: true, session: { status: 'stopped', errorCode, dispatch: 'completed' },
      permissions: { accessibility: true, screenRecording: 'granted' } }),
  } } as any;
  const container = await renderPanel();
  const alert = container.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain(message);
  expect(alert.textContent).toContain('上一步已执行，请勿重复操作');
  expect(container.textContent).not.toContain('系统报告桌面访问权限不可用');
});

it('shows a cancellable preparation state without claiming that a task input has executed', async () => {
  let stopped = false;
  const stop = vi.fn(async () => { stopped = true; });
  window.electronAPI = { platform: 'darwin', computer: {
    status: async () => ({ connected: true, session: stopped ? { status: 'stopped' }
      : { status: 'pending_authorization', preparation: { startedAt: Date.now() }, dispatch: 'notStarted' },
      permissions: { accessibility: true, screenRecording: 'granted' } }), stop,
  } } as any;
  const container = await renderPanel();
  expect(container.textContent).toContain('等待窗口就绪');
  expect(container.textContent).toContain('最长等待 5 秒');
  const button = [...container.querySelectorAll('button')].find(item => item.textContent === '停止桌面控制')!;
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(stop).toHaveBeenCalledOnce();
  expect(container.textContent).not.toContain('等待窗口就绪');
});

it('toggles foreground control and low-latency mode via PATCH /api/config and refreshes local permissions on demand', async () => {
  mockComputerConfig.enabled = true;
  let calls = 0;
  const status = vi.fn(async () => ({
    connected: true,
    permissions: { accessibility: ++calls > 1, screenRecording: calls > 1 ? 'granted' : 'denied' },
  }));
  window.electronAPI = { platform: 'darwin', computer: { status } } as any;
  const container = await renderPanel();

  const foregroundToggle = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="允许前台键鼠控制"]')!;
  const lowLatencyToggle = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="低延迟模式"]')!;
  expect(foregroundToggle.getAttribute('aria-checked')).toBe('false');
  expect(lowLatencyToggle.getAttribute('aria-checked')).toBe('false');

  await act(async () => foregroundToggle.click());
  expect(fetchJson).toHaveBeenCalledWith(expect.stringMatching(/\/api\/config$/), expect.objectContaining({
    method: 'PATCH',
    body: JSON.stringify({ computer: { allowManagedForeground: true } }),
  }));

  await act(async () => lowLatencyToggle.click());
  expect(fetchJson).toHaveBeenCalledWith(expect.stringMatching(/\/api\/config$/), expect.objectContaining({
    method: 'PATCH',
    body: JSON.stringify({ computer: { reduceAnimations: true } }),
  }));

  expect(container.textContent).toContain('需配置');
  const refreshButton = [...container.querySelectorAll('button')].find(item => item.textContent?.includes('刷新状态'))!;
  await act(async () => refreshButton.click());
  expect(status.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(container.textContent).toContain('已就绪');
});
