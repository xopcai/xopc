import { Compass, Eye, Gauge, Globe, Laptop, LockKeyhole } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { NumberInput } from '@/components/ui/number-input';
import { PopoverSelect } from '@/components/ui/popover-select';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

import { resetManagedBrowserProfile } from './browser-control-api';
import { BrowserPlaybooksPanel } from './browser-playbooks-panel';
import { BrowserSettingsDisclosure } from './browser-settings-disclosure';
import { BrowserSettingsRouteLayout } from './browser-settings-route-layout';
import { BrowserStatusPanel, type BrowserEffectiveStatusState } from './browser-status-panel';
import { BrowserVaultPanel } from './browser-vault-panel';
import { useBrowserSettingsForm } from './use-browser-settings-form';

const driverKinds = ['managed_chrome', 'chrome_attach', 'extension', 'electron', 'playwright', 'cdp'] as const;
type BrowserSettingsTab = 'connection' | 'assets' | 'security';

function resolveInitialTab(params: URLSearchParams): BrowserSettingsTab {
  const explicit = params.get('tab');
  if (explicit === 'connection' || explicit === 'assets' || explicit === 'security') {
    return explicit;
  }
  if (
    params.get('browser-access') === '1'
    || params.get('browser-private-hosts') === '1'
    || params.get('browser-domain-policy') === '1'
    || params.get('browser-execution') === '1'
  ) {
    return 'security';
  }
  if (params.get('browser-playbooks') === '1') {
    return 'assets';
  }
  return 'connection';
}

export function AgentBrowserSettingsPage() {
  const language = useLocaleStore((state) => state.language);
  const zh = language === 'zh';
  const vm = useBrowserSettingsForm(zh ? '保存失败' : 'Failed to save', zh);
  const form = vm.form;
  const [searchParams, setSearchParams] = useSearchParams();
  const appliedDeepLink = useRef(false);
  const [connectionState, setConnectionState] = useState<BrowserEffectiveStatusState>('syncing');
  const [showVaultWhenDisabled, setShowVaultWhenDisabled] = useState(false);

  const activeTab = resolveInitialTab(searchParams);

  const setActiveTab = (tab: BrowserSettingsTab) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', tab);
      return next;
    }, { replace: true });
  };

  useEffect(() => {
    if (!form || appliedDeepLink.current) return;
    appliedDeepLink.current = true;
    const requested = searchParams.get('driver');
    if (driverKinds.includes(requested as typeof driverKinds[number]) && requested !== form.driverKind) {
      vm.update({ driverKind: requested as typeof form.driverKind });
    }
  }, [form, searchParams, vm.update]);

  const isCustomEngine = form?.driverKind === 'electron' || form?.driverKind === 'playwright' || form?.driverKind === 'cdp';
  const primaryIntent = form?.driverKind === 'chrome_attach' || form?.driverKind === 'extension'
    ? 'my_chrome'
    : isCustomEngine
      ? 'custom'
      : 'managed';

  const customDriverSummary = form?.driverKind === 'electron'
    ? (zh ? 'Electron 内嵌浏览器' : 'Electron embedded')
    : form?.driverKind === 'playwright'
      ? (zh ? 'Playwright Chromium（兼容模式）' : 'Playwright Chromium')
      : form?.driverKind === 'cdp'
        ? (zh ? '自定义 CDP 浏览器' : 'Custom CDP')
        : 'Electron / Playwright / CDP';

  return (
    <BrowserSettingsRouteLayout
      sectionId="agent-browser"
      aiSetup="browser"
      vm={vm}
    >
      {form ? (
        <>
          <section className="rounded-2xl bg-surface-base p-4 sm:p-5" aria-label={zh ? '浏览器控制设置' : 'Browser control settings'}>
            <div className="flex items-center gap-3">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface-inset text-fg-muted">
                <Globe className="size-6" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <Toggle
                  label={zh ? '启用浏览器控制' : 'Enable browser control'}
                  description={zh ? '让 AI 帮你访问网页、整理信息或完成表单操作。' : 'Let AI browse web pages, gather information, and complete web tasks.'}
                  checked={form.enabled}
                  onChange={(enabled) => vm.update({ enabled })}
                />
              </div>
            </div>
          </section>

          {!form.enabled ? (
            <>
              <section className="rounded-2xl bg-surface-base px-5 py-7 text-center">
                <h2 className="text-sm font-semibold text-fg">{zh ? '浏览器控制已关闭' : 'Browser control is off'}</h2>
                <p className="mx-auto mt-1.5 max-w-md text-xs leading-5 text-fg-muted">
                  {zh
                    ? '你的连接方式、凭据库和安全策略配置已保留，重新开启上方开关即可立即恢复使用。'
                    : 'Your connection settings, saved credentials, and access policies are preserved. Turn browser control back on at any time.'}
                </p>
                <div className="mt-4">
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-9"
                    onClick={() => setShowVaultWhenDisabled((prev) => !prev)}
                  >
                    {showVaultWhenDisabled
                      ? (zh ? '收起凭据库' : 'Hide vault')
                      : (zh ? '管理已保存的凭据库' : 'Manage saved vault')}
                  </Button>
                </div>
              </section>
              {showVaultWhenDisabled ? <BrowserVaultPanel zh={zh} /> : null}
            </>
          ) : (
            <>
              <nav
                role="tablist"
                aria-label={zh ? '浏览器配置分组' : 'Browser settings sections'}
                className="inline-flex flex-wrap items-center gap-1 self-start rounded-xl bg-surface-base p-1"
              >
                <button
                  type="button"
                  role="tab"
                  id="browser-tab-connection"
                  aria-controls="browser-tabpanel-connection"
                  aria-selected={activeTab === 'connection'}
                  onClick={() => setActiveTab('connection')}
                  className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    activeTab === 'connection'
                      ? 'bg-surface-panel font-semibold text-fg shadow-surface'
                      : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  {zh ? '连接与状态' : 'Connection & status'}
                  {connectionState === 'ready' || connectionState === 'needs_attention' ? (
                    <span
                      className={`size-2 rounded-full ${
                        connectionState === 'ready' ? 'bg-success' : 'bg-warning-solid'
                      }`}
                      aria-hidden
                    />
                  ) : null}
                </button>
                <button
                  type="button"
                  role="tab"
                  id="browser-tab-assets"
                  aria-controls="browser-tabpanel-assets"
                  aria-selected={activeTab === 'assets'}
                  onClick={() => setActiveTab('assets')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    activeTab === 'assets'
                      ? 'bg-surface-panel font-semibold text-fg shadow-surface'
                      : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  {zh ? '凭据与站点记忆' : 'Vault & playbooks'}
                </button>
                <button
                  type="button"
                  role="tab"
                  id="browser-tab-security"
                  aria-controls="browser-tabpanel-security"
                  aria-selected={activeTab === 'security'}
                  onClick={() => setActiveTab('security')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    activeTab === 'security'
                      ? 'bg-surface-panel font-semibold text-fg shadow-surface'
                      : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  {zh ? '安全与高级' : 'Security & advanced'}
                </button>
              </nav>

              {activeTab === 'connection' ? (
                <div role="tabpanel" id="browser-tabpanel-connection" aria-labelledby="browser-tab-connection" className="space-y-5">
                  <Section
                    title={zh ? '连接方式' : 'Browser connection'}
                    description={zh ? '选择 AI 执行网页任务时使用的浏览器环境。' : 'Choose which browser environment the assistant uses.'}
                  >
                    <div className="grid gap-3 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => vm.update({ driverKind: 'managed_chrome' })}
                        aria-pressed={primaryIntent === 'managed'}
                        className={`rounded-xl border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                          primaryIntent === 'managed'
                            ? 'border-accent bg-accent-soft/60'
                            : 'border-edge bg-surface-panel hover:border-edge-strong'
                        }`}
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className={`inline-flex size-8 items-center justify-center rounded-lg ${
                            primaryIntent === 'managed' ? 'bg-accent-soft text-accent-fg' : 'bg-surface-base text-fg-muted'
                          }`}>
                            <Laptop className="size-4" aria-hidden />
                          </span>
                          <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
                            {zh ? '推荐' : 'Recommended'}
                          </span>
                        </div>
                        <p className="text-sm font-semibold text-fg">{zh ? '内置托管浏览器' : 'Managed browser'}</p>
                        <p className="mt-1 text-xs leading-5 text-fg-muted">
                          {zh
                            ? '独立隔离的真实 Chrome，后台执行不抢焦点，遇到登录/支付自动贴靠接管。'
                            : 'Isolated real Chrome with quiet background runs and automatic dock-on-takeover for logins or checkout.'}
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => vm.update({ driverKind: form.driverKind === 'extension' ? 'extension' : 'chrome_attach' })}
                        aria-pressed={primaryIntent === 'my_chrome'}
                        className={`rounded-xl border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                          primaryIntent === 'my_chrome'
                            ? 'border-accent bg-accent-soft/60'
                            : 'border-edge bg-surface-panel hover:border-edge-strong'
                        }`}
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className={`inline-flex size-8 items-center justify-center rounded-lg ${
                            primaryIntent === 'my_chrome' ? 'bg-accent-soft text-accent-fg' : 'bg-surface-base text-fg-muted'
                          }`}>
                            <Compass className="size-4" aria-hidden />
                          </span>
                          <span className="rounded-full bg-surface-inset px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                            {zh ? '复用登录态' : 'Reuse sign-ins'}
                          </span>
                        </div>
                        <p className="text-sm font-semibold text-fg">{zh ? '连接我的 Chrome' : 'Use my Chrome'}</p>
                        <p className="mt-1 text-xs leading-5 text-fg-muted">
                          {zh
                            ? '附着到日常使用的 Chrome，新开独立标签页执行任务，免重复登录。'
                            : 'Attaches to your daily Chrome in a dedicated tab, reusing existing sign-ins without disturbing your tabs.'}
                        </p>
                      </button>
                    </div>

                    {primaryIntent === 'my_chrome' ? (
                      <div className="space-y-3">
                        <div>
                          <span className="mb-2 block text-xs font-medium text-fg">{zh ? 'Chrome 连接协议' : 'Chrome connection method'}</span>
                          <div className="grid gap-1.5 rounded-xl bg-surface-inset p-1 sm:grid-cols-2">
                            <button
                              type="button"
                              aria-pressed={form.driverKind === 'chrome_attach'}
                              onClick={() => vm.update({ driverKind: 'chrome_attach' })}
                              className={`rounded-lg px-3 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                                form.driverKind === 'chrome_attach'
                                  ? 'bg-surface-panel font-semibold text-fg shadow-surface'
                                  : 'font-medium text-fg-muted hover:text-fg'
                              }`}
                            >
                              {zh ? '原生远程调试 Chrome 136+' : 'Native Chrome 136+ attach'}
                              <span className="ml-1.5 text-[11px] font-normal text-fg-subtle">
                                {zh ? '推荐 · 免装扩展' : 'No extension'}
                              </span>
                            </button>
                            <button
                              type="button"
                              aria-pressed={form.driverKind === 'extension'}
                              onClick={() => vm.update({ driverKind: 'extension' })}
                              className={`rounded-lg px-3 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                                form.driverKind === 'extension'
                                  ? 'bg-surface-panel font-semibold text-fg shadow-surface'
                                  : 'font-medium text-fg-muted hover:text-fg'
                              }`}
                            >
                              {zh ? 'Chrome 扩展桥接' : 'Chrome extension bridge'}
                              <span className="ml-1.5 text-[11px] font-normal text-fg-subtle">
                                {zh ? '远程 / 旧版' : 'Remote / older'}
                              </span>
                            </button>
                          </div>
                        </div>

                        {form.driverKind === 'chrome_attach' ? (
                          <BrowserSettingsDisclosure
                            name="chrome-attach-options"
                            title={zh ? '附着选项' : 'Attach options'}
                            summary={form.attachPort.trim()
                              ? `127.0.0.1:${form.attachPort.trim()}`
                              : (zh ? '自动发现本机 Chrome' : 'Auto-detect local Chrome')}
                            inset
                          >
                            <Field label={zh ? '目标浏览器' : 'Target browser'}>
                              <PopoverSelect
                                value={form.attachChannel}
                                allowEmpty={false}
                                placeholder={zh ? '自动发现' : 'Auto detect'}
                                options={[
                                  { value: 'auto', label: zh ? '自动发现（Chrome / Edge / Brave）' : 'Auto (Chrome / Edge / Brave)' },
                                  { value: 'chrome', label: 'Google Chrome' },
                                  { value: 'edge', label: 'Microsoft Edge' },
                                  { value: 'brave', label: 'Brave Browser' },
                                  { value: 'chromium', label: 'Chromium' },
                                ]}
                                onChange={(value) => vm.update({ attachChannel: value as typeof form.attachChannel })}
                              />
                            </Field>
                            <div className="grid gap-4 sm:grid-cols-2">
                              <TextField
                                label={zh ? '远程调试端口（可选）' : 'Debug port (optional)'}
                                description={zh ? '留空自动发现本机已开启调试的 Chrome；也可手动填端口如 9222。' : 'Leave empty to auto-detect, or specify a port such as 9222.'}
                                value={form.attachPort}
                                onChange={(attachPort) => vm.update({ attachPort })}
                              />
                              <TextField
                                label={zh ? '用户数据目录（可选）' : 'User data dir (optional)'}
                                description={zh ? '留空自动检测默认浏览器数据目录。' : 'Leave empty to scan default browser data directories.'}
                                value={form.attachUserDataDir}
                                onChange={(attachUserDataDir) => vm.update({ attachUserDataDir })}
                              />
                            </div>
                          </BrowserSettingsDisclosure>
                        ) : null}
                      </div>
                    ) : null}

                    {form.driverKind === 'managed_chrome' ? (
                      <BrowserSettingsDisclosure
                        name="managed-chrome-options"
                        title={zh ? '运行选项与登录态' : 'Launch & sign-in options'}
                        summary={form.windowMode === 'headless'
                          ? (zh ? '无头后台' : 'Headless')
                          : form.startMinimized
                            ? (zh ? '后台静默 · 接管贴靠' : 'Quiet · Dock on takeover')
                            : (zh ? '始终显示窗口' : 'Visible window')}
                        inset
                      >
                        <Field
                          label={zh ? '窗口模式' : 'Window mode'}
                          description={zh ? '桌面端推荐使用真实窗口 + 后台静默启动，需要登录/扫码/支付时自动贴靠唤起。' : 'Headed with start-minimized stays unobtrusive while running and docks beside xopc on takeover.'}
                        >
                          <PopoverSelect
                            value={form.windowMode}
                            allowEmpty={false}
                            placeholder={zh ? '选择窗口模式' : 'Choose window mode'}
                            options={[
                              { value: 'headed', label: zh ? '真实窗口（推荐）' : 'Real Chrome window (recommended)' },
                              { value: 'headless', label: zh ? '无头后台' : 'Headless' },
                            ]}
                            onChange={(value) => vm.update({ windowMode: value as typeof form.windowMode })}
                          />
                        </Field>
                        {form.windowMode === 'headed' ? (
                          <Toggle
                            label={zh ? '后台静默启动（接管时贴靠唤起）' : 'Start minimized (dock on takeover)'}
                            description={zh ? '自主操作网页时不抢占焦点，右侧面板实时观看；需要人工接管时立即置顶。' : 'Avoids stealing focus during autonomous runs while streaming live preview; brings Chrome forward on takeover.'}
                            checked={form.startMinimized}
                            onChange={(startMinimized) => vm.update({ startMinimized })}
                          />
                        ) : null}
                        <Field label={zh ? '浏览器通道' : 'Browser channel'}>
                          <PopoverSelect
                            value={form.chromeChannel}
                            allowEmpty={false}
                            placeholder={zh ? '自动选择' : 'Auto detect'}
                            options={[
                              { value: 'auto', label: zh ? '自动发现（Chrome → Edge → Brave → Chromium）' : 'Auto (Chrome → Edge → Brave → Chromium)' },
                              { value: 'chrome', label: 'Google Chrome' },
                              { value: 'edge', label: 'Microsoft Edge' },
                              { value: 'brave', label: 'Brave Browser' },
                              { value: 'chromium', label: 'Chromium' },
                              { value: 'chrome-for-testing', label: 'Chrome for Testing (Playwright)' },
                            ]}
                            onChange={(value) => vm.update({ chromeChannel: value as typeof form.chromeChannel })}
                          />
                        </Field>
                        <TextField
                          label={zh ? '自定义浏览器路径（可选）' : 'Custom executable path (optional)'}
                          description={zh ? '留空时自动使用系统 Chrome / Edge / Brave，无本机浏览器时静默回退到桌面内置浏览器。' : 'Leave empty for automatic system detection with silent desktop fallback.'}
                          value={form.executablePath}
                          onChange={(executablePath) => vm.update({ executablePath })}
                        />
                        <Field label={zh ? '独立登录态配置' : 'Persistent profile'}>
                          <PopoverSelect
                            value={form.profileStorage}
                            allowEmpty={false}
                            placeholder={zh ? '选择登录态策略' : 'Choose profile storage'}
                            options={[
                              { value: 'existing', label: zh ? '持久化默认配置（记住登录态）' : 'Persistent default profile (keep sign-ins)' },
                              { value: 'named', label: zh ? '命名独立配置' : 'Named persistent profile' },
                              { value: 'temporary', label: zh ? '每次会话临时浏览' : 'Temporary per-session profile' },
                            ]}
                            onChange={(value) => vm.update({ profileStorage: value as typeof form.profileStorage })}
                          />
                        </Field>
                        {form.profileStorage === 'named' ? (
                          <TextField label={zh ? '配置名称' : 'Profile name'} value={form.profileName} onChange={(profileName) => vm.update({ profileName })} />
                        ) : null}
                        {form.profileStorage !== 'temporary' ? (
                          <ResetManagedProfile zh={zh} disabled={vm.dirty} />
                        ) : null}
                      </BrowserSettingsDisclosure>
                    ) : null}

                    <BrowserSettingsDisclosure
                      name="custom-engine"
                      title={zh ? '兼容与开发者引擎' : 'Compatibility & custom engines'}
                      summary={customDriverSummary}
                      defaultOpen={isCustomEngine}
                      inset
                    >
                      <div className="grid gap-1.5 rounded-xl bg-surface-inset p-1 sm:grid-cols-3">
                        {([
                          ['electron', zh ? 'Electron 内嵌' : 'Electron embedded'],
                          ['playwright', zh ? 'Playwright 兼容' : 'Playwright legacy'],
                          ['cdp', zh ? '自定义 CDP' : 'Custom CDP'],
                        ] as const).map(([kind, label]) => (
                          <button
                            key={kind}
                            type="button"
                            aria-pressed={form.driverKind === kind}
                            onClick={() => vm.update({ driverKind: kind })}
                            className={`rounded-lg px-3 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                              form.driverKind === kind
                                ? 'bg-surface-panel font-semibold text-fg shadow-surface'
                                : 'font-medium text-fg-muted hover:text-fg'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      {form.driverKind === 'playwright' ? (
                        <div className="space-y-4 pt-1">
                          <Toggle
                            label={zh ? '无头模式' : 'Headless mode'}
                            description={zh ? '后台运行，不显示浏览器窗口。关闭后可观察智能体的操作过程。' : 'Run in the background without a visible window. Turn off to watch the agent work.'}
                            checked={form.headless}
                            onChange={(headless) => vm.update({ headless })}
                          />
                          <TextField
                            label={zh ? 'Chromium 可执行文件（可选）' : 'Chromium executable (optional)'}
                            description={zh ? '留空时使用由 xopc 安装的 Chromium。' : 'Leave empty to use Chromium installed by xopc.'}
                            value={form.executablePath}
                            onChange={(executablePath) => vm.update({ executablePath })}
                          />
                          <Field
                            label={zh ? 'Gateway 登录状态' : 'Gateway sign-in state'}
                            description={zh ? '适用于 Gateway 托管 Chromium。Chrome 和 Electron 内置标签使用各自的登录状态。' : 'Applies to Chromium hosted by the Gateway. Chrome and Electron tabs have their own sign-in state.'}
                          >
                            <PopoverSelect
                              value={form.profileStorage}
                              allowEmpty={false}
                              placeholder={zh ? '选择登录状态' : 'Choose sign-in state'}
                              options={[
                                { value: 'existing', label: zh ? '使用现有登录状态' : 'Reuse existing sign-ins' },
                                { value: 'temporary', label: zh ? '临时浏览' : 'Temporary browsing' },
                                { value: 'named', label: zh ? '使用独立配置' : 'Use a named profile' },
                              ]}
                              onChange={(value) => vm.update({ profileStorage: value as typeof form.profileStorage })}
                            />
                          </Field>
                          {form.profileStorage === 'named' ? (
                            <TextField label={zh ? '配置名称' : 'Profile name'} value={form.profileName} onChange={(profileName) => vm.update({ profileName })} />
                          ) : null}
                          {form.profileStorage !== 'temporary' ? <ClearSiteSignIn zh={zh} disabled={vm.dirty} /> : null}
                        </div>
                      ) : null}

                      {form.driverKind === 'cdp' ? (
                        <div className="pt-1">
                          <TextField
                            label={zh ? '自定义 CDP 地址' : 'CDP endpoint'}
                            description={zh ? '例如 http://127.0.0.1:9222。目标浏览器需已开启远程调试。' : 'For example http://127.0.0.1:9222. Chrome must be started with remote debugging enabled.'}
                            value={form.cdpEndpoint}
                            onChange={(cdpEndpoint) => vm.update({ cdpEndpoint })}
                          />
                        </div>
                      ) : null}
                    </BrowserSettingsDisclosure>
                  </Section>

                  <BrowserStatusPanel
                    enabled={form.enabled}
                    driverKind={form.driverKind}
                    attachChannel={form.attachChannel}
                    autosaveStatus={vm.autosaveStatus}
                    zh={zh}
                    onStateChange={setConnectionState}
                  />
                </div>
              ) : null}

              {activeTab === 'assets' ? (
                <div role="tabpanel" id="browser-tabpanel-assets" aria-labelledby="browser-tab-assets" className="space-y-5">
                  <BrowserVaultPanel zh={zh} />
                  <BrowserPlaybooksPanel zh={zh} embedded />
                </div>
              ) : null}

              {activeTab === 'security' ? (
                <div role="tabpanel" id="browser-tabpanel-security" aria-labelledby="browser-tab-security" className="space-y-5">
                  <Section
                    title={zh ? '访问安全与域名路由' : 'Access policies & domain routing'}
                    description={zh ? '控制助手可访问的站点范围以及高风险操作的确认规则。' : 'Control allowed sites, routing rules, and confirmation gates for risky actions.'}
                    icon={<LockKeyhole className="size-4" />}
                  >
                    <div>
                      <span className="mb-2 block text-xs font-medium text-fg">{zh ? '域名策略模式' : 'Domain policy mode'}</span>
                      <div className="grid gap-1.5 rounded-xl bg-surface-inset p-1 sm:grid-cols-2">
                        <button
                          type="button"
                          aria-pressed={form.domainPolicyMode === 'open'}
                          onClick={() => vm.update({ domainPolicyMode: 'open' })}
                          className={`rounded-lg px-3 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                            form.domainPolicyMode === 'open'
                              ? 'bg-surface-panel font-semibold text-fg shadow-surface'
                              : 'font-medium text-fg-muted hover:text-fg'
                          }`}
                        >
                          {zh ? '开放访问（拦截黑名单与支付页）' : 'Open (block denylist & payment pages)'}
                        </button>
                        <button
                          type="button"
                          aria-pressed={form.domainPolicyMode === 'allowlist'}
                          onClick={() => vm.update({ domainPolicyMode: 'allowlist' })}
                          className={`rounded-lg px-3 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                            form.domainPolicyMode === 'allowlist'
                              ? 'bg-surface-panel font-semibold text-fg shadow-surface'
                              : 'font-medium text-fg-muted hover:text-fg'
                          }`}
                        >
                          {zh ? '严格白名单（仅允许指定域名）' : 'Strict allowlist (listed domains only)'}
                        </button>
                      </div>
                    </div>

                    <Toggle
                      label={zh ? '支付与结账页强制人工接管' : 'Force manual takeover on payment & checkout pages'}
                      description={zh ? '命中 Stripe / 支付宝 / 微信支付 / 结账确认页时始终暂停并交由你本人操作。' : 'Always pause and hand over to you on payment and checkout flows.'}
                      checked={form.protectedPaymentPatterns}
                      onChange={(protectedPaymentPatterns) => vm.update({ protectedPaymentPatterns })}
                    />

                    <div className="grid gap-4 sm:grid-cols-3">
                      <Policy zh={zh} label={zh ? '跨域导航' : 'Cross-domain navigation'} value={form.crossDomainNavigation} onChange={(crossDomainNavigation) => vm.update({ crossDomainNavigation })} />
                      <Policy zh={zh} label={zh ? '高影响动作' : 'Consequential actions'} value={form.consequentialActions} onChange={(consequentialActions) => vm.update({ consequentialActions })} />
                      <Policy zh={zh} label={zh ? '文件上传' : 'File uploads'} value={form.uploads} onChange={(uploads) => vm.update({ uploads })} />
                    </div>

                    <BrowserSettingsDisclosure
                      name="domain-policy"
                      title={zh ? '域名名单与混合路由' : 'Domain lists & local Chrome routing'}
                      summary={form.domainPolicyMode === 'allowlist' ? (zh ? '白名单模式' : 'Allowlist mode') : (zh ? '黑名单与本机路由' : 'Denylist & routing')}
                      defaultOpen={form.domainPolicyMode === 'allowlist' || Boolean(form.domainDenylist.trim() || form.localChromeDomains.trim())}
                      inset
                    >
                      {form.domainPolicyMode === 'allowlist' ? (
                        <TextField
                          label={zh ? '允许访问的域名（白名单）' : 'Allowed domains (allowlist)'}
                          description={zh ? '每行一个域名或 *.example.com 通配符。' : 'One lowercase domain or *.example.com wildcard per line.'}
                          multiline
                          value={form.domainAllowlist}
                          onChange={(domainAllowlist) => vm.update({ domainAllowlist })}
                        />
                      ) : null}
                      <TextField
                        label={zh ? '禁止访问的域名（黑名单）' : 'Blocked domains (denylist)'}
                        description={zh ? '每行一个域名或 *.example.com 通配符，命中后直接阻断。' : 'One lowercase domain or *.example.com wildcard per line.'}
                        multiline
                        value={form.domainDenylist}
                        onChange={(domainDenylist) => vm.update({ domainDenylist })}
                      />
                      <TextField
                        label={zh ? '优先走本机 Chrome 的域名' : 'Domains routed to local Chrome'}
                        description={zh ? '每行一个域名或 *.example.com，适合需要本机登录态的特定站点。' : 'One domain or *.example.com per line to prefer your local Chrome.'}
                        multiline
                        value={form.localChromeDomains}
                        onChange={(localChromeDomains) => vm.update({ localChromeDomains })}
                      />
                    </BrowserSettingsDisclosure>

                    <BrowserSettingsDisclosure
                      name="private-hosts"
                      title={zh ? '私网访问例外' : 'Private network exceptions'}
                      summary={form.allowedPrivateHosts || (zh ? '未设置私网例外' : 'No private network exceptions')}
                      inset
                    >
                      <TextField
                        label={zh ? '允许访问的私网主机' : 'Allowed private hosts'}
                        description={zh ? '每行一个主机名或 IP，不支持通配符。' : 'One hostname or IP per line. Wildcards are not supported.'}
                        multiline
                        value={form.allowedPrivateHosts}
                        onChange={(allowedPrivateHosts) => vm.update({ allowedPrivateHosts })}
                      />
                    </BrowserSettingsDisclosure>
                  </Section>

                  <Section
                    title={zh ? '页面理解与超时限制' : 'Observation & timeout limits'}
                    description={zh ? '调整视觉截图策略、超时阈值和页面解析预算。' : 'Tune visual fallback, timeouts, and observation budgets.'}
                    icon={<Gauge className="size-4" />}
                  >
                    <Toggle
                      label={zh ? '需要时附加页面截图' : 'Attach screenshots when needed'}
                      description={zh ? '当页面结构难以纯文本理解时自动截取视觉画面辅助判断。' : 'Captures screenshots automatically when semantic page structure is not enough.'}
                      checked={form.visualFallback}
                      onChange={(visualFallback) => vm.update({ visualFallback })}
                    />

                    <div className="grid gap-4 sm:grid-cols-2">
                      <NumberField
                        label={zh ? '单步操作超时（秒）' : 'Action timeout (seconds)'}
                        description="1–120"
                        min={1}
                        max={120}
                        step={1}
                        value={Math.round(form.actionTimeoutMs / 1_000)}
                        onChange={(seconds) => vm.update({ actionTimeoutMs: Math.round(seconds) * 1_000 })}
                      />
                      <NumberField
                        label={zh ? '会话空闲超时（分钟）' : 'Session timeout (minutes)'}
                        description="1–60"
                        min={1}
                        max={60}
                        step={1}
                        value={Math.round(form.sessionTimeoutMs / 60_000)}
                        onChange={(minutes) => vm.update({ sessionTimeoutMs: Math.round(minutes) * 60_000 })}
                      />
                    </div>

                    <BrowserSettingsDisclosure
                      name="execution"
                      title={zh ? '页面解析上限（高级）' : 'Observation budgets (advanced)'}
                      summary={zh ? `${form.maxNodes} 节点 · ${form.maxCharacters.toLocaleString()} 字符` : `${form.maxNodes} nodes · ${form.maxCharacters.toLocaleString()} chars`}
                      icon={<Eye className="size-4" />}
                      inset
                    >
                      <div className="grid gap-4 sm:grid-cols-2">
                        <NumberField
                          label={zh ? '语义节点上限' : 'Semantic node limit'}
                          description="20–500"
                          min={20}
                          max={500}
                          value={form.maxNodes}
                          onChange={(maxNodes) => vm.update({ maxNodes })}
                        />
                        <NumberField
                          label={zh ? '文本字符上限' : 'Text character limit'}
                          description="1,000–50,000"
                          min={1_000}
                          max={50_000}
                          step={1_000}
                          value={form.maxCharacters}
                          onChange={(maxCharacters) => vm.update({ maxCharacters })}
                        />
                      </div>
                    </BrowserSettingsDisclosure>
                  </Section>
                </div>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </BrowserSettingsRouteLayout>
  );
}

function ResetManagedProfile({ zh, disabled }: { zh: boolean; disabled: boolean }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [notice, setNotice] = useState<{ error?: boolean; text: string }>();

  const runReset = async () => {
    setConfirmOpen(false);
    setResetting(true);
    setNotice(undefined);
    try {
      const result = await resetManagedBrowserProfile();
      setNotice({
        text: result.payload.cleared
          ? (zh ? `已清理托管浏览器配置「${result.payload.slug}」的本地登录态与缓存。` : `Cleared saved sign-in data for managed profile "${result.payload.slug}".`)
          : (zh ? '当前托管浏览器配置尚无已保存的登录数据。' : 'This managed browser profile has no saved data yet.'),
      });
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="border-t border-edge-subtle pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-fg">{zh ? '清理托管浏览器登录态' : 'Reset managed browser profile'}</p>
          <p className="mt-1 text-xs leading-5 text-fg-muted">
            {zh ? '清空内置托管浏览器保存的 Cookie、登录态与缓存（不影响你的日常 Chrome）。' : 'Clears cookies, sign-ins, and cache in the managed Chrome profile (does not affect your daily Chrome).'}
          </p>
        </div>
        <Button type="button" variant="secondary" className="h-9" disabled={disabled || resetting} onClick={() => setConfirmOpen(true)}>
          {resetting ? (zh ? '清理中…' : 'Clearing…') : (zh ? '清空登录态' : 'Reset profile')}
        </Button>
      </div>
      {notice ? (
        <p className={`mt-2 rounded-lg px-3 py-2 text-xs ${notice.error ? 'bg-danger-soft text-danger' : 'bg-success-soft text-success'}`} role={notice.error ? 'alert' : 'status'}>
          {notice.text}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirmOpen}
        title={zh ? '清空托管浏览器登录态' : 'Reset managed browser profile'}
        description={zh ? '将关闭当前运行中的托管浏览器并清空其持久化登录态与缓存，不影响你日常使用的 Chrome。确认继续？' : 'This closes any running managed browser instance and clears its persistent sign-in data and cache. Your daily Chrome is unaffected. Continue?'}
        destructive
        confirmLabel={zh ? '清空' : 'Reset'}
        cancelLabel={zh ? '取消' : 'Cancel'}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => { if (!disabled) void runReset(); }}
      />
    </div>
  );
}

function ClearSiteSignIn({ zh, disabled }: { zh: boolean; disabled: boolean }) {
  const [site, setSite] = useState('');
  const [pending, setPending] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ error?: boolean; text: string }>();
  const clear = async (origin: string) => {
    setPending('');
    setSaving(true);
    setNotice(undefined);
    try {
      const result = await fetchJson<{ cookies: number; origins: number }>(apiUrl('/api/browser/profile/clear-site'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin }),
      });
      setNotice({
        text: result.cookies || result.origins
          ? zh ? `${origin} 的已保存登录数据已清除。` : `Cleared saved sign-in data for ${origin}.`
          : zh ? '当前配置没有此网站的登录数据。' : 'This profile has no saved sign-in data for this site.',
      });
      setSite('');
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-2">
      <TextField
        label={zh ? '要清除登录数据的网站' : 'Website whose sign-in data will be cleared'}
        description={zh ? '输入网站地址，例如 https://example.com。清除前请停止使用此配置的浏览器任务。' : 'Enter an origin such as https://example.com. Stop browser tasks using this profile before clearing.'}
        value={site}
        onChange={setSite}
        autoComplete="off"
      />
      <Button type="button" variant="secondary" disabled={disabled || !site.trim() || saving} onClick={() => setPending(site.trim())}>
        {zh ? '清除网站登录数据' : 'Clear site sign-in data'}
      </Button>
      {notice ? <p className="break-words text-sm" role={notice.error ? 'alert' : 'status'}>{notice.text}</p> : null}
      <ConfirmDialog
        open={Boolean(pending)}
        title={zh ? '清除网站登录数据' : 'Clear site sign-in data'}
        description={zh ? `从当前 Gateway 浏览器配置清除 ${pending} 的登录数据？使用共享 Cookie 的关联站点可能需要重新登录。` : `Clear saved sign-in data for ${pending} from the current Gateway browser profile? Related sites using shared cookies may also require sign-in.`}
        destructive
        confirmLabel={zh ? '清除' : 'Clear'}
        cancelLabel={zh ? '取消' : 'Cancel'}
        onCancel={() => setPending('')}
        onConfirm={() => { if (!disabled) void clear(pending); }}
      />
    </div>
  );
}

function Section({ title, description, icon, children }: { title: string; description?: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl bg-surface-base p-4 sm:p-5">
      <div className="mb-4 flex items-start gap-2">
        {icon && <span className="mt-0.5 text-fg-subtle" aria-hidden>{icon}</span>}
        <div>
          <h2 className="text-sm font-semibold text-fg">{title}</h2>
          {description ? <p className="mt-1 text-xs leading-5 text-fg-muted">{description}</p> : null}
        </div>
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function Field({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return (
    <label className="block text-sm text-fg">
      <span className="mb-1.5 block font-medium">{label}</span>
      {children}
      {description ? <span className="mt-1.5 block text-xs leading-5 text-fg-subtle">{description}</span> : null}
    </label>
  );
}

function TextField({ label, description, value, onChange, type = 'text', multiline = false, autoComplete }: { label: string; description?: string; value: string; onChange: (value: string) => void; type?: string; multiline?: boolean; autoComplete?: string }) {
  const className = 'w-full rounded-lg border border-edge bg-surface-inset px-3 py-2 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';
  return (
    <Field label={label} description={description}>
      {multiline
        ? <textarea rows={3} value={value} onChange={(event) => onChange(event.target.value)} className={className} />
        : <input type={type} autoComplete={autoComplete} value={value} onChange={(event) => onChange(event.target.value)} className={className} />}
    </Field>
  );
}

function NumberField({ label, description, value, onChange, min, max, step = 1 }: { label: string; description?: string; value: number; onChange: (value: number) => void; min: number; max: number; step?: number }) {
  return (
    <Field label={label} description={description}>
      <NumberInput
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) onChange(next);
        }}
        className="h-10 w-full rounded-lg border border-edge bg-surface-inset px-3 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      />
    </Field>
  );
}

function Toggle({ label, description, checked, onChange }: { label: string; description?: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <span className="block text-sm font-semibold text-fg">{label}</span>
        {description && <p className="mt-1 text-xs leading-5 text-fg-muted">{description}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className="touch-target flex shrink-0 items-center rounded-lg px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className={`flex h-6 w-11 items-center rounded-full p-0.5 transition-colors motion-reduce:transition-none ${checked ? 'bg-accent' : 'bg-fg-muted/30'}`}>
          <span className={`size-5 rounded-full bg-white transition-transform motion-reduce:transition-none ${checked ? 'translate-x-5' : 'translate-x-0'}`} />
        </span>
      </button>
    </div>
  );
}

function Policy({ zh, label, value, onChange }: { zh: boolean; label: string; value: 'allow' | 'ask' | 'deny'; onChange: (value: 'allow' | 'ask' | 'deny') => void }) {
  const options = [
    { value: 'allow', label: zh ? '允许' : 'Allow' },
    { value: 'ask', label: zh ? '操作前确认' : 'Ask before acting' },
    { value: 'deny', label: zh ? '拒绝' : 'Deny' },
  ];
  return (
    <Field label={label}>
      <PopoverSelect value={value} options={options} placeholder={zh ? '选择策略' : 'Choose a policy'} allowEmpty={false} onChange={(next) => onChange(next as typeof value)} />
    </Field>
  );
}
