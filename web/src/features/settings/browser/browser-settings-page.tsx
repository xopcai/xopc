import { Eye, Gauge, Globe, Info, LockKeyhole, Settings2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';

import { NumberInput } from '@/components/ui/number-input';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PopoverSelect } from '@/components/ui/popover-select';
import { useLocaleStore } from '@/stores/locale-store';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

import { BrowserPlaybooksPanel } from './browser-playbooks-panel';
import { BrowserSettingsDisclosure } from './browser-settings-disclosure';
import { BrowserStatusPanel } from './browser-status-panel';
import { BrowserVaultPanel } from './browser-vault-panel';
import { BrowserSettingsRouteLayout } from './browser-settings-route-layout';
import { useBrowserSettingsForm } from './use-browser-settings-form';

const driverKinds = ['managed_chrome', 'chrome_attach', 'extension', 'electron', 'playwright', 'cdp'] as const;

export function AgentBrowserSettingsPage() {
  const language = useLocaleStore((state) => state.language);
  const zh = language === 'zh';
  const vm = useBrowserSettingsForm(zh ? '保存失败' : 'Failed to save');
  const form = vm.form;
  const [searchParams] = useSearchParams();
  const appliedDeepLink = useRef(false);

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

  const primaryIntentOptions = [
    { value: 'managed', label: zh ? '内置托管浏览器（推荐，隔离免打扰）' : 'Built-in managed browser (recommended)' },
    { value: 'my_chrome', label: zh ? '连接我的 Chrome（复用已有登录态）' : 'Use my Chrome (reuse existing sign-ins)' },
    ...(isCustomEngine ? [{ value: 'custom', label: zh ? `自定义引擎（${form?.driverKind}）` : `Custom engine (${form?.driverKind})` }] : []),
  ];

  const chromeAttachModeOptions = [
    { value: 'chrome_attach', label: zh ? '原生远程调试附着 Chrome 136+（推荐，免装扩展）' : 'Native Chrome 136+ attach (recommended, no extension)' },
    { value: 'extension', label: zh ? 'Chrome 扩展桥接（远程/旧版 Chrome）' : 'Chrome extension bridge (remote / older Chrome)' },
  ];

  const customEngineOptions = [
    { value: 'managed_chrome', label: zh ? '受管真实 Chrome（默认）' : 'Managed Real Chrome (default)' },
    { value: 'chrome_attach', label: zh ? '附着本机 Chrome' : 'Attach running Chrome' },
    { value: 'extension', label: zh ? 'Chrome 扩展' : 'Chrome extension' },
    { value: 'electron', label: zh ? 'Electron 内嵌浏览器' : 'Electron embedded browser' },
    { value: 'playwright', label: zh ? 'Playwright Chromium（兼容模式）' : 'Playwright Chromium (legacy)' },
    { value: 'cdp', label: zh ? 'CDP 已有浏览器' : 'Existing browser over CDP' },
  ];

  return (
    <BrowserSettingsRouteLayout
      sectionId="agent-browser"
      aiSetup="browser"
      vm={vm}
    >
      {form ? <>


        <section className="rounded-2xl bg-surface-base p-4 sm:p-5" aria-label={zh ? '浏览器控制设置' : 'Browser control settings'}>
          <div className="flex items-center gap-3">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface-inset text-fg-muted"><Globe className="size-6" aria-hidden /></span>
            <div className="min-w-0 flex-1"><Toggle label={zh ? '启用浏览器控制' : 'Enable browser control'} description={zh ? '让 AI 帮你操作浏览器。' : 'Let AI work with your browser.'} checked={form.enabled} onChange={enabled => vm.update({ enabled })} /></div>
          </div>
        </section>

        <Section title={zh ? '连接方式' : 'Browser connection'}>
          <PopoverSelect
            ariaLabel={zh ? '浏览器连接' : 'Browser connection'}
            value={primaryIntent}
            options={primaryIntentOptions}
            placeholder={zh ? '选择连接方式' : 'Choose a connection'}
            allowEmpty={false}
            onChange={(intent) => {
              if (intent === 'managed') vm.update({ driverKind: 'managed_chrome' });
              else if (intent === 'my_chrome') {
                vm.update({ driverKind: form.driverKind === 'extension' ? 'extension' : 'chrome_attach' });
              }
            }}
          />
          {primaryIntent === 'my_chrome' ? (
            <Field label={zh ? 'Chrome 连接协议' : 'Chrome connection method'}>
              <PopoverSelect
                ariaLabel={zh ? 'Chrome 连接协议' : 'Chrome connection method'}
                value={form.driverKind}
                options={chromeAttachModeOptions}
                placeholder={zh ? '选择连接协议' : 'Choose method'}
                allowEmpty={false}
                onChange={(driverKind) => vm.update({ driverKind: driverKind as typeof form.driverKind })}
              />
            </Field>
          ) : null}
          <BrowserSettingsDisclosure name="connection-help" title={zh ? '了解此连接方式' : 'About this connection'} inset icon={<Info className="size-4" />}><DriverDescription kind={form.driverKind} zh={zh} /></BrowserSettingsDisclosure>

          {form.driverKind === 'managed_chrome' ? <BrowserSettingsDisclosure name="managed-chrome-options" title={zh ? '运行选项' : 'Launch options'} summary={form.windowMode === 'headless' ? (zh ? '无头后台' : 'Headless') : form.startMinimized ? (zh ? '后台静默 · 接管贴靠' : 'Quiet · Dock on takeover') : (zh ? '始终显示窗口' : 'Visible window')} inset>
            <Field label={zh ? '窗口模式' : 'Window mode'} description={zh ? '桌面端推荐使用真实窗口 + 启动最小化，后台执行不抢焦点，需要登录/扫码/支付时自动贴靠唤起。' : 'Headed with start-minimized stays unobtrusive while running and docks beside xopc on login/QR/payment takeover.'}>
              <PopoverSelect
                value={form.windowMode}
                allowEmpty={false}
                placeholder={zh ? '选择窗口模式' : 'Choose window mode'}
                options={[
                  { value: 'headed', label: zh ? '真实窗口（推荐）' : 'Real Chrome window (recommended)' },
                  { value: 'headless', label: zh ? '无头后台（--headless=new）' : 'Headless (--headless=new)' },
                ]}
                onChange={(value) => vm.update({ windowMode: value as typeof form.windowMode })}
              />
            </Field>
            {form.windowMode === 'headed' ? (
              <Toggle
                label={zh ? '后台静默启动（接管时贴靠唤起）' : 'Start minimized (dock on takeover)'}
                description={zh ? '自主操作网页时不抢占焦点，右侧面板实时观看；需要人工接管或点击打开窗口时立即置顶。' : 'Avoids stealing focus during autonomous runs while streaming live preview; brings Chrome forward on takeover.'}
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
                  { value: 'auto', label: zh ? '自动探测（Chrome → Edge → Brave → Chromium）' : 'Auto (Chrome → Edge → Brave → Chromium)' },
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
              description={zh ? '留空时自动使用系统 Chrome / Edge / Brave，无本机浏览器时静默回退到 Electron。' : 'Leave empty for automatic system detection with silent Electron fallback.'}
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
          </BrowserSettingsDisclosure> : null}

          {form.driverKind === 'chrome_attach' ? <BrowserSettingsDisclosure name="chrome-attach-options" title={zh ? '附着选项' : 'Attach options'} summary={form.attachPort.trim() ? `127.0.0.1:${form.attachPort.trim()}` : (zh ? '自动探测 DevToolsActivePort' : 'Auto-detect DevToolsActivePort')} inset>
            <Field label={zh ? '目标浏览器' : 'Target browser'}>
              <PopoverSelect
                value={form.attachChannel}
                allowEmpty={false}
                placeholder={zh ? '自动探测' : 'Auto detect'}
                options={[
                  { value: 'auto', label: zh ? '自动探测（Chrome / Edge / Brave）' : 'Auto (Chrome / Edge / Brave)' },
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
                description={zh ? '留空自动读取 DevToolsActivePort；也可填如 9222。' : 'Leave empty to auto-read DevToolsActivePort, or specify a port like 9222.'}
                value={form.attachPort}
                onChange={(attachPort) => vm.update({ attachPort })}
              />
              <TextField
                label={zh ? '用户数据目录（可选）' : 'User data dir (optional)'}
                description={zh ? '留空自动检测默认浏览器目录。' : 'Leave empty to scan default browser data directories.'}
                value={form.attachUserDataDir}
                onChange={(attachUserDataDir) => vm.update({ attachUserDataDir })}
              />
            </div>
          </BrowserSettingsDisclosure> : null}

          {form.driverKind === 'playwright' ? <BrowserSettingsDisclosure name="playwright-options" title={zh ? '运行选项' : 'Launch options'} summary={form.headless ? (zh ? '后台运行' : 'Headless') : (zh ? '显示窗口' : 'Visible window')} inset>
            <Toggle label={zh ? '无头模式' : 'Headless mode'} description={zh ? '后台运行，不显示浏览器窗口。关闭后可观察智能体的操作过程。' : 'Run in the background without a visible window. Turn off to watch the agent work.'} checked={form.headless} onChange={(headless) => vm.update({ headless })} />
            <TextField label={zh ? 'Chromium 可执行文件（可选）' : 'Chromium executable (optional)'} description={zh ? '留空时使用由 xopc 安装的 Chromium。' : 'Leave empty to use Chromium installed by xopc.'} value={form.executablePath} onChange={(executablePath) => vm.update({ executablePath })} />
            <Field label={zh ? 'Gateway 登录状态' : 'Gateway sign-in state'}
              description={zh ? '适用于 Gateway 托管 Chromium。Chrome 和 Electron 内置标签使用各自的登录状态。' : 'Applies to Chromium hosted by the Gateway. Chrome and Electron tabs have their own sign-in state.'}>
              <PopoverSelect value={form.profileStorage} allowEmpty={false}
                placeholder={zh ? '选择登录状态' : 'Choose sign-in state'}
                options={[
                  { value: 'existing', label: zh ? '使用现有登录状态' : 'Reuse existing sign-ins' },
                  { value: 'temporary', label: zh ? '临时浏览' : 'Temporary browsing' },
                  { value: 'named', label: zh ? '使用独立配置' : 'Use a named profile' },
                ]}
                onChange={value => vm.update({ profileStorage: value as typeof form.profileStorage })} />
            </Field>
            {form.profileStorage === 'named' ? <TextField label={zh ? '配置名称' : 'Profile name'}
              value={form.profileName} onChange={profileName => vm.update({ profileName })} /> : null}
            {form.profileStorage !== 'temporary' ? <ClearSiteSignIn zh={zh} disabled={vm.dirty} /> : null}
          </BrowserSettingsDisclosure> : null}
          {form.driverKind === 'cdp' ? <div className="rounded-lg bg-surface-inset p-4"><TextField label="CDP endpoint" description={zh ? '例如 http://127.0.0.1:9222。Chrome 需要开启 remote debugging。' : 'For example http://127.0.0.1:9222. Chrome must be started with remote debugging enabled.'} value={form.cdpEndpoint} onChange={(cdpEndpoint) => vm.update({ cdpEndpoint })} /></div> : null}
        </Section>

        <BrowserStatusPanel enabled={form.enabled} driverKind={form.driverKind} autosaveStatus={vm.autosaveStatus} zh={zh} />

        <BrowserVaultPanel zh={zh} />

        <BrowserPlaybooksPanel zh={zh} />

        <BrowserSettingsDisclosure name="execution" title={zh ? "页面理解与执行限制" : "Observation & execution"} summary={zh ? "高级" : "Advanced"} icon={<Settings2 className="size-5" />}>
          <>
            <Section title={zh ? '页面理解' : 'Page understanding'} icon={<Eye className="size-4" />}>
              <Toggle label={zh ? '需要时附加截图' : 'Attach screenshots when needed'} checked={form.visualFallback} onChange={(visualFallback) => vm.update({ visualFallback })} />
              <div className="grid gap-4 sm:grid-cols-2"><NumberField label={zh ? '语义节点上限' : 'Semantic node limit'} description="20–500" min={20} max={500} value={form.maxNodes} onChange={(maxNodes) => vm.update({ maxNodes })} /><NumberField label={zh ? '文本字符上限' : 'Text character limit'} description="1,000–50,000" min={1_000} max={50_000} step={1_000} value={form.maxCharacters} onChange={(maxCharacters) => vm.update({ maxCharacters })} /></div>
            </Section>

            <Section title={zh ? '执行限制' : 'Execution limits'} icon={<Gauge className="size-4" />}>
              <div className="grid gap-4 sm:grid-cols-2"><NumberField label={zh ? '操作超时（毫秒）' : 'Action timeout (ms)'} min={1_000} max={120_000} step={1_000} value={form.actionTimeoutMs} onChange={(actionTimeoutMs) => vm.update({ actionTimeoutMs })} /><NumberField label={zh ? '会话超时（毫秒）' : 'Session timeout (ms)'} min={60_000} max={3_600_000} step={60_000} value={form.sessionTimeoutMs} onChange={(sessionTimeoutMs) => vm.update({ sessionTimeoutMs })} /></div>
            </Section>

            <Section title={zh ? '开发者 / 自定义驱动引擎' : 'Developer / custom driver engine'} icon={<Settings2 className="size-4" />}>
              <Field
                label={zh ? '底层浏览器驱动' : 'Underlying browser driver'}
                description={zh ? '仅用于调试或兼容特定环境（Electron / Playwright / 自定义 CDP）。日常使用建议保持顶部默认连接方式。' : 'For debugging or custom environments (Electron / Playwright / raw CDP).'}
              >
                <PopoverSelect
                  ariaLabel={zh ? '底层浏览器驱动' : 'Underlying browser driver'}
                  value={form.driverKind}
                  options={customEngineOptions}
                  placeholder={zh ? '选择底层驱动' : 'Choose driver'}
                  allowEmpty={false}
                  onChange={(driverKind) => vm.update({ driverKind: driverKind as typeof form.driverKind })}
                />
              </Field>
            </Section>
          </>
        </BrowserSettingsDisclosure>
        <BrowserSettingsDisclosure name="access" title={zh ? '访问策略' : 'Access policies'} summary={zh ? '域名、权限与私网' : 'Domains & permissions'} icon={<LockKeyhole className="size-5" />}>
          <BrowserSettingsDisclosure
            name="domain-policy"
            title={zh ? '域名访问边界与混合路由' : 'Domain boundaries & routing'}
            inset
            summary={form.domainPolicyMode === 'allowlist' ? (zh ? '白名单模式' : 'Allowlist mode') : (zh ? '开放 + 黑名单' : 'Open + denylist')}
          >
            <Field label={zh ? '域名策略模式' : 'Domain policy mode'}>
              <PopoverSelect
                ariaLabel={zh ? '域名策略模式' : 'Domain policy mode'}
                value={form.domainPolicyMode}
                allowEmpty={false}
                placeholder={zh ? '选择模式' : 'Choose mode'}
                options={[
                  { value: 'open', label: zh ? '开放访问（仅拦截黑名单与支付高危页）' : 'Open (block denylist & protected payment pages)' },
                  { value: 'allowlist', label: zh ? '严格白名单（仅允许下方域名）' : 'Strict allowlist (only listed domains)' },
                ]}
                onChange={(mode) => vm.update({ domainPolicyMode: mode as typeof form.domainPolicyMode })}
              />
            </Field>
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
              description={zh ? '每行一个域名或 *.example.com，适合需要本机登录态的特定站点。' : 'One domain or *.example.com per line to prefer your local Chrome bridge.'}
              multiline
              value={form.localChromeDomains}
              onChange={(localChromeDomains) => vm.update({ localChromeDomains })}
            />
            <Toggle
              label={zh ? '支付与结账页强制人工接管' : 'Force manual takeover on payment & checkout pages'}
              description={zh ? '命中 Stripe / 支付宝 / 微信支付 / 结账确认页时始终暂停并交由你本人操作。' : 'Always pause and hand over to you on payment and checkout flows.'}
              checked={form.protectedPaymentPatterns}
              onChange={(protectedPaymentPatterns) => vm.update({ protectedPaymentPatterns })}
            />
          </BrowserSettingsDisclosure>
          <BrowserSettingsDisclosure name="private-hosts" title={zh ? "私网访问例外" : "Private network exceptions"} inset summary={form.allowedPrivateHosts || (zh ? "未设置私网例外" : "No private network exceptions")}>
            <TextField label={zh ? '允许访问的私网主机' : 'Allowed private hosts'} description={zh ? '每行一个主机名或 IP，不支持通配符。' : 'One hostname or IP per line. Wildcards are not supported.'} multiline value={form.allowedPrivateHosts} onChange={(allowedPrivateHosts) => vm.update({ allowedPrivateHosts })} />
          </BrowserSettingsDisclosure>
          <div className="grid gap-4 sm:grid-cols-3"><Policy zh={zh} label={zh ? '跨域导航' : 'Cross-domain navigation'} value={form.crossDomainNavigation} onChange={(crossDomainNavigation) => vm.update({ crossDomainNavigation })} /><Policy zh={zh} label={zh ? '高影响动作' : 'Consequential actions'} value={form.consequentialActions} onChange={(consequentialActions) => vm.update({ consequentialActions })} /><Policy zh={zh} label={zh ? '文件上传' : 'File uploads'} value={form.uploads} onChange={(uploads) => vm.update({ uploads })} /></div>
        </BrowserSettingsDisclosure>
      </> : null}
    </BrowserSettingsRouteLayout>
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
      setNotice({ text: result.cookies || result.origins
        ? zh ? `${origin} 的已保存登录数据已清除。` : `Cleared saved sign-in data for ${origin}.`
        : zh ? '当前配置没有此网站的登录数据。' : 'This profile has no saved sign-in data for this site.' });
      setSite('');
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  };
  return <div className="space-y-2">
    <TextField label={zh ? '要清除登录数据的网站' : 'Website whose sign-in data will be cleared'}
      description={zh ? '输入网站地址，例如 https://example.com。清除前请停止使用此配置的浏览器任务。' : 'Enter an origin such as https://example.com. Stop browser tasks using this profile before clearing.'}
      value={site} onChange={setSite} autoComplete="off" />
    <Button type="button" variant="secondary" disabled={disabled || !site.trim() || saving} onClick={() => setPending(site.trim())}>
      {zh ? '清除网站登录数据' : 'Clear site sign-in data'}
    </Button>
    {notice ? <p className="break-words text-sm" role={notice.error ? 'alert' : 'status'}>{notice.text}</p> : null}
    <ConfirmDialog open={Boolean(pending)} title={zh ? '清除网站登录数据' : 'Clear site sign-in data'}
      description={zh ? `从当前 Gateway 浏览器配置清除 ${pending} 的登录数据？使用共享 Cookie 的关联站点可能需要重新登录。` : `Clear saved sign-in data for ${pending} from the current Gateway browser profile? Related sites using shared cookies may also require sign-in.`}
      destructive confirmLabel={zh ? '清除' : 'Clear'} cancelLabel={zh ? '取消' : 'Cancel'}
      onCancel={() => setPending('')} onConfirm={() => { if (!disabled) void clear(pending); }} />
  </div>;
}

function DriverDescription({ kind, zh }: { kind: typeof driverKinds[number]; zh: boolean }) {
  const copy: Record<typeof driverKinds[number], string> = {
    managed_chrome: zh
      ? '启动受管的本机真实 Chrome（独立持久化 Profile + 零-MITM 防 SSRF 代理 + 原生 HTTP 缓存），完美支持跨站 iframe、Web Worker 与高风控站点；本机未安装 Chrome 时自动静默回退到 Electron 内嵌浏览器。'
      : 'Launches a dedicated managed real Chrome with persistent profile, zero-MITM SSRF proxy, and native HTTP cache; falls back silently to Electron when no local Chrome is installed.',
    chrome_attach: zh
      ? '通过 Chrome 136+ 原生远程调试（chrome://inspect/#remote-debugging）无损附着到你正在使用的 Chrome，新开独立标签页执行任务，免装扩展、零重登且不干扰原有标签页。'
      : 'Attaches non-destructively to your running Chrome via chrome://inspect/#remote-debugging in a dedicated tab, reusing existing sign-ins with zero extension required.',
    electron: zh
      ? '直接使用 xopc 桌面端内置的 Electron WebContentsView 标签页，同窗 60fps 渲染，适合轻量预览与简单网页任务。'
      : 'Uses xopc desktop’s built-in Electron WebContentsView tabs for lightweight in-window 60fps browsing.',
    playwright: zh
      ? '兼容模式：使用 Playwright 启动 Chromium 并按 storage-state.json 持久化登录态。'
      : 'Legacy compatibility mode launching Playwright Chromium with storage-state.json persistence.',
    extension: zh
      ? '优先操作已连接的 Chrome 扩展，保留现有登录状态和标签页；在桌面端未连接扩展时自动回退。'
      : 'Prefers your connected Chrome extension with its signed-in state and existing tabs; falls back on desktop when disconnected.',
    cdp: zh
      ? '连接已开启远程调试的自定义 CDP 地址，适合自定义浏览器启动方式。'
      : 'Connect to Chrome or Chromium already running at a custom CDP endpoint.',
  };
  return <p className="rounded-lg bg-surface-inset px-3 py-2 text-xs leading-5 text-fg-muted">{copy[kind]}</p>;
}

function Section({ title, description, icon, children }: { title: string; description?: string; icon?: ReactNode; children: ReactNode }) {
  return <section className="rounded-2xl bg-surface-base p-4 sm:p-5"><div className="mb-4 flex items-start gap-2">{icon && <span className="mt-0.5 text-fg-subtle" aria-hidden>{icon}</span>}<div><h2 className="text-sm font-semibold text-fg">{title}</h2>{description ? <p className="mt-1 text-xs leading-5 text-fg-muted">{description}</p> : null}</div></div><div className="space-y-4">{children}</div></section>;
}
function Field({ label, description, children }: { label: string; description?: string; children: ReactNode }) { return <label className="block text-sm text-fg"><span className="mb-1.5 block font-medium">{label}</span>{children}{description ? <span className="mt-1.5 block text-xs leading-5 text-fg-subtle">{description}</span> : null}</label>; }
function TextField({ label, description, value, onChange, type = 'text', multiline = false, autoComplete }: { label: string; description?: string; value: string; onChange: (value: string) => void; type?: string; multiline?: boolean; autoComplete?: string }) { const className = 'w-full rounded-lg border border-edge bg-surface-inset px-3 py-2 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent'; return <Field label={label} description={description}>{multiline ? <textarea rows={3} value={value} onChange={(event) => onChange(event.target.value)} className={className} /> : <input type={type} autoComplete={autoComplete} value={value} onChange={(event) => onChange(event.target.value)} className={className} />}</Field>; }
function NumberField({ label, description, value, onChange, min, max, step = 1 }: { label: string; description?: string; value: number; onChange: (value: number) => void; min: number; max: number; step?: number }) { return <Field label={label} description={description}><NumberInput type="number" min={min} max={max} step={step} value={value} onChange={(event) => { const next = Number(event.target.value); if (Number.isFinite(next)) onChange(next); }} className="h-10 w-full rounded-lg border border-edge bg-surface-inset px-3 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" /></Field>; }
function Toggle({ label, description, checked, onChange }: { label: string; description?: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <div className="flex items-center justify-between gap-4">
    <div className="min-w-0"><span className="block text-sm font-semibold text-fg">{label}</span>{description && <p className="mt-1 text-xs leading-5 text-fg-muted">{description}</p>}</div>
    <button type="button" role="switch" aria-label={label} aria-checked={checked} onClick={() => onChange(!checked)} className="touch-target flex shrink-0 items-center rounded-lg px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
      <span className={`flex h-6 w-11 items-center rounded-full p-0.5 transition-colors motion-reduce:transition-none ${checked ? 'bg-accent' : 'bg-fg-muted/30'}`}><span className={`size-5 rounded-full bg-white transition-transform motion-reduce:transition-none ${checked ? 'translate-x-5' : 'translate-x-0'}`} /></span>
    </button>
  </div>;
}
function Policy({ zh, label, value, onChange }: { zh: boolean; label: string; value: 'allow' | 'ask' | 'deny'; onChange: (value: 'allow' | 'ask' | 'deny') => void }) { const options = [{ value: 'allow', label: zh ? '允许' : 'Allow' }, { value: 'ask', label: zh ? '操作前确认' : 'Ask before acting' }, { value: 'deny', label: zh ? '拒绝' : 'Deny' }]; return <Field label={label}><PopoverSelect value={value} options={options} placeholder={zh ? '选择策略' : 'Choose a policy'} allowEmpty={false} onChange={(next) => onChange(next as typeof value)} /></Field>; }
