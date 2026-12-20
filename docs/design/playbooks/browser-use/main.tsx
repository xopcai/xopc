import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpRight,
  Bell,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  CreditCard,
  Download,
  EyeOff,
  FilePenLine,
  FileSpreadsheet,
  FileText,
  FileUp,
  Folder,
  Globe,
  Hand,
  History,
  KeyRound,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Monitor,
  Moon,
  Pause,
  Play,
  Plus,
  QrCode,
  RotateCcw,
  ScanFace,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  Sun,
  Terminal,
  Trash2,
  Upload,
  WifiOff,
  Wrench,
  X,
  Zap,
  ZoomIn,
} from 'lucide-react';

import {
  initialVaultAccounts,
  initialVaultAudit,
  phaseLabels,
  sampleFiles,
  scenarioGroups,
  scenarios,
  vaultPolicyHints,
  vaultPolicyLabels,
} from './scenarios';
import type {
  JourneyStep,
  Phase,
  Scenario,
  VaultAccount,
  VaultAuditItem,
  VaultPolicy,
  VaultSubView,
} from './scenarios';

const docsUrl = './browser-use-interaction-playbook.html';
const siteHost = 'drive.beichen.cn';
const siteName = '北辰云盘';
const activePhases: Phase[] = [
  'running',
  'approval',
  'waiting',
  'human',
  'resuming',
  'snapshot',
  'vault_ask',
  'mobile_slider',
  'payment_wait',
  'floating_bar',
  'upload_confirm',
  'schedule_expired',
  'ag_thinking',
  'ag_acting',
  'ag_waiting',
  'chat_vault_login',
  'chat_vault_otp',
  'secret_collect',
  'secret_filling',
  'wf_replay',
  'wf_heal',
];
const terminalPhases: Phase[] = ['completed', 'partial', 'stopped', 'denied', 'upload_done'];

type Viewer = 'owner' | 'other';

type BiometricRequest = {
  account: VaultAccount;
  otp: boolean;
};

type Demo = {
  phase: Phase;
  note: string;
  password: string;
  otpCode: string;
  otpExpiresAt: number | null;
  loginStage: 'credentials' | 'totp';
  accountFilled: boolean;
  siteReady: boolean;
  delivered: number;
  paneOpen: boolean;
  surface: 'chat' | 'browser';
  viewer: Viewer;
  vaultOpen: boolean;
  vaultView: VaultSubView;
  vaultNotice: string;
  biometric: BiometricRequest | null;
  mobileViewport: 'mobile' | 'desktop';
  zoomed: boolean;
  sliderValue: number;
  sliderPassed: boolean;
  sourceOverride?: 'Chrome';
  profileMode: 'persist' | 'temporary';
  siteCleared: boolean;
  paymentDone: boolean;
  draftText: string;
  feedback: string;
  chatVaultDirectOpen: boolean;
  chatVaultOtpInput: string;
  secretSpaceName: string;
  secretAdminEmail: string;
  secretPassword: string;
  secretConfirm: string;
  secretRefHandle: string;
  workflowVersion: number;
  workflowHealed: boolean;
  csvImportBanner: string;
};

function createDemo(
  scenario: Scenario,
  phase = scenario.phase,
  options: {
    viewer?: Viewer;
    vaultView?: VaultSubView;
    surface?: 'chat' | 'browser';
    mobileViewport?: 'mobile' | 'desktop';
    sourceOverride?: 'Chrome';
  } = {},
): Demo {
  const viewer = options.viewer ?? 'owner';
  const vaultView = options.vaultView ?? scenario.initialVaultView ?? 'list';
  const isVaultScenario = scenario.id === '07' || scenario.id === '17';
  const isTotpStep = vaultView === 'totp';
  const delivered = phase === 'partial'
    ? 1
    : phase === 'completed' && scenario.result !== 'read'
      ? 2
      : phase === 'stopped'
        ? (scenario.delivered ?? 1)
        : (scenario.delivered ?? 0);

  const defaultSurface: 'chat' | 'browser' = options.surface
    ?? (phase === 'human'
      || phase === 'mobile_slider'
      || phase === 'mobile_bg'
      || phase === 'vault_manage'
      || phase === 'ag_thinking'
      || phase === 'ag_acting'
      || phase === 'ag_waiting'
      || phase === 'secret_filling'
      || phase === 'wf_replay'
      || phase === 'wf_heal'
      ? 'browser'
      : phase === 'mobile_push'
        || phase === 'waiting'
        || phase === 'completed'
        || phase === 'chat_vault_login'
        || phase === 'chat_vault_otp'
        || phase === 'secret_collect'
        ? 'chat'
        : scenario.initialSurface ?? 'chat');

  return {
    phase,
    note: isTotpStep || phase === 'chat_vault_otp' ? 'finance@beichen.cn' : '',
    password: isTotpStep || phase === 'chat_vault_otp' ? '••••••••••••' : '',
    otpCode: '',
    otpExpiresAt: null,
    loginStage: isTotpStep || phase === 'chat_vault_otp' ? 'totp' : 'credentials',
    accountFilled: isTotpStep || phase === 'chat_vault_otp',
    siteReady: phase === 'running'
      || phase === 'snapshot'
      || phase === 'grant'
      || phase === 'vault_manage'
      || phase === 'floating_bar'
      || phase === 'profile_manage'
      || phase === 'ag_thinking'
      || phase === 'ag_acting'
      || phase === 'ag_waiting'
      || phase === 'secret_filling'
      || phase === 'wf_replay'
      || phase === 'wf_heal'
      || scenario.id === '23'
      || scenario.id === '24'
      || terminalPhases.includes(phase)
      || phase === 'resuming',
    delivered,
    paneOpen: phase !== 'floating_bar',
    surface: defaultSurface,
    viewer,
    vaultOpen: isVaultScenario && phase === 'human' && (vaultView === 'list' || vaultView === 'add'),
    vaultView: vaultView === 'totp' ? 'list' : vaultView,
    vaultNotice: '',
    biometric: null,
    mobileViewport: options.mobileViewport ?? 'mobile',
    zoomed: false,
    sliderValue: 10,
    sliderPassed: false,
    sourceOverride: options.sourceOverride,
    profileMode: 'persist',
    siteCleared: false,
    paymentDone: false,
    draftText: '顺便把去年同期数据也拉一下，等导出完一起对比',
    feedback: '',
    chatVaultDirectOpen: false,
    chatVaultOtpInput: '',
    secretSpaceName: '2026 审计协作空间',
    secretAdminEmail: 'audit-lead@beichen.cn',
    secretPassword: '',
    secretConfirm: '',
    secretRefHandle: phase === 'secret_filling' || (scenario.id === '26' && (phase === 'approval' || phase === 'completed')) ? 'secret-ref:8f3a9d1c…c91e' : '',
    workflowVersion: phase === 'wf_heal' ? 1 : scenario.id === '27' && phase === 'completed' ? 2 : 1,
    workflowHealed: scenario.id === '27' && phase === 'completed',
    csvImportBanner: '',
  };
}

function withPhase(demo: Demo, phase: Phase, feedback: string): Demo {
  return { ...demo, phase, feedback };
}

function stageTone(phase: Phase): 'active' | 'warning' | 'success' | 'danger' | 'neutral' {
  if (
    phase === 'waiting'
    || phase === 'approval'
    || phase === 'partial'
    || phase === 'snapshot'
    || phase === 'vault_ask'
    || phase === 'mobile_push'
    || phase === 'mobile_slider'
    || phase === 'payment_wait'
    || phase === 'upload_confirm'
    || phase === 'schedule_expired'
    || phase === 'ag_waiting'
    || phase === 'chat_vault_login'
    || phase === 'chat_vault_otp'
    || phase === 'secret_collect'
    || phase === 'wf_heal'
  ) return 'warning';
  if (phase === 'completed' || phase === 'upload_done') return 'success';
  if (phase === 'login_error') return 'danger';
  if (phase === 'stopped' || phase === 'denied' || phase === 'mobile_bg') return 'neutral';
  return 'active';
}

function StatusDot({ phase, muted = false }: { phase: Phase; muted?: boolean }) {
  const tone = muted ? 'neutral' : stageTone(phase);
  const pulse = !muted && (
    phase === 'running'
    || phase === 'resuming'
    || phase === 'waiting'
    || phase === 'approval'
    || phase === 'vault_ask'
    || phase === 'ag_thinking'
    || phase === 'ag_acting'
    || phase === 'ag_waiting'
    || phase === 'chat_vault_login'
    || phase === 'chat_vault_otp'
    || phase === 'secret_collect'
    || phase === 'secret_filling'
    || phase === 'wf_replay'
    || phase === 'wf_heal'
  );
  return <span className={`status-dot${pulse ? ' pulse' : ''}`} data-tone={tone} aria-hidden="true" />;
}

function OtpCountdown({ until }: { until: number }) {
  const [now, setNow] = useState(Date.now);
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  useEffect(() => {
    if (seconds === 0) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [seconds]);
  return (
    <span className="otp-timer">
      {seconds > 0 ? `已填入 2FA 动态码，约 ${seconds} 秒后过期` : '动态码已过期，请重新填入'}
    </span>
  );
}

function FileRow({ index }: { index: number }) {
  const file = sampleFiles[index];
  return (
    <a className="file-row" href={'data:text/csv;charset=utf-8,' + encodeURIComponent(file.content)} download={file.name}>
      <span className="file-row-icon"><FileSpreadsheet size={15} aria-hidden="true" /></span>
      <span className="file-row-main">
        <span className="file-row-name">{file.name}</span>
        <span className="file-row-meta">{file.date} · {file.size}</span>
      </span>
      <ArrowDownToLine className="file-row-action" size={14} aria-hidden="true" />
    </a>
  );
}

function MiniLivePreview({
  scenario,
  demo,
  frame,
  onOpen,
}: {
  scenario: Scenario;
  demo: Demo;
  frame: number;
  onOpen: () => void;
}) {
  const { phase, siteReady } = demo;
  const isForm = scenario.id === '03';
  const isLive = phase === 'running' || phase === 'snapshot' || phase === 'resuming' || phase === 'ag_thinking' || phase === 'ag_acting';
  const isWaitingGlow = phase === 'waiting' || phase === 'approval' || phase === 'vault_ask' || phase === 'ag_waiting';
  const showLogin = (phase === 'waiting' || phase === 'vault_ask') && !siteReady;
  const isSnapshot = phase === 'snapshot';

  const activeRow = isLive ? frame % 3 : phase === 'approval' ? 2 : -1;
  const cursorPos = activeRow === 0
    ? { left: '54%', top: '44%' }
    : activeRow === 1
      ? { left: '46%', top: '66%' }
      : { left: '50%', top: '82%' };

  const badgeText = isSnapshot
    ? '低频截图'
    : phase === 'ag_waiting'
      ? '等待接手'
      : isLive
        ? '实时画面'
        : null;

  return (
    <div className="bcard-preview-wrap">
      <button
        type="button"
        className="mini-viewport"
        onClick={onOpen}
        aria-label="放大查看网页画面"
      >
        <div className="mini-chrome">
          <span className="mini-dots" aria-hidden="true"><i /><i /><i /></span>
          <span className="mini-url">{siteHost}/billing</span>
        </div>

        <div
          className={`mini-stage${isSnapshot ? ' is-snapshot' : ''}${isLive && !isSnapshot ? ' is-ag-live' : ''}${isWaitingGlow ? ' is-ag-waiting' : ''}`}
        >
          <div className="mini-brand">
            <span className="mini-brand-dot" aria-hidden="true" />
            <span>{siteName}</span>
          </div>

          {showLogin ? (
            <div className="mini-login">
              <div className="mini-login-card">
                <div className="mini-login-title">{isForm ? '填写导出用途' : `登录${siteName}`}</div>
                <div className="mini-login-input" />
                <div className="mini-login-btn" />
              </div>
            </div>
          ) : (
            <div className="mini-files">
              <div className={`mini-folder${activeRow === 0 ? ' is-active' : ''}`}>
                <span className="mini-folder-ic" aria-hidden="true" />
                <span className="mini-folder-name">2026 年账单</span>
                <span className="mini-folder-meta">2 份</span>
              </div>
              <div className={`mini-file-line${activeRow === 1 ? ' is-active' : ''}`}>
                <span>11 月账单.csv</span>
                <small>¥348</small>
              </div>
              <div className={`mini-file-line${activeRow === 2 ? ' is-active' : ''}`}>
                <span>12 月账单.csv</span>
                <small>¥420</small>
              </div>
              {isLive ? (
                <span
                  className="mini-cursor"
                  style={{ left: cursorPos.left, top: cursorPos.top }}
                  aria-hidden="true"
                >
                  <i className="mini-cursor-ring" key={frame} />
                </span>
              ) : null}
            </div>
          )}
        </div>

        {badgeText ? (
          <span className="mini-badge" data-tone={isSnapshot || phase === 'ag_waiting' ? 'warning' : 'live'}>
            <i aria-hidden="true" />
            {badgeText}
          </span>
        ) : null}

        <span className="mini-expand" aria-hidden="true">
          <Maximize2 size={12} />
        </span>
      </button>
    </div>
  );
}

type Actions = {
  show: () => void;
  close: () => void;
  take: () => void;
  handBack: () => void;
  stop: () => void;
  approve: (allow: boolean) => void;
  approveVaultFill: (allow: boolean) => void;
  setNote: (note: string) => void;
  setPassword: (password: string) => void;
  setOtpCode: (code: string) => void;
  enterTotpStage: () => void;
  toggleVault: (open?: boolean, view?: VaultSubView) => void;
  requestVaultFill: (account: VaultAccount, otp?: boolean) => void;
  confirmBiometric: (ok: boolean) => void;
  saveVaultAccount: (data: {
    label: string;
    username: string;
    hasTotp: boolean;
    policy: VaultPolicy;
    fillAfter: boolean;
  }) => void;
  updateAccountPolicy: (id: string, policy: VaultPolicy) => void;
  prepareSite: (feedback: string) => void;
  restartLogin: () => void;
  resumeVideo: () => void;
  start: (feedback: string) => void;
  openFromPush: () => void;
  setMobileViewport: (mode: 'mobile' | 'desktop') => void;
  toggleZoom: () => void;
  setSliderValue: (val: number) => void;
  returnFromBackground: () => void;
  confirmPayment: () => void;
  approveUpload: (allow: boolean) => void;
  setProfileMode: (mode: 'persist' | 'temporary') => void;
  clearSiteLogin: () => void;
  setDraftText: (text: string) => void;
  chatVaultLoginSaved: (account: VaultAccount) => void;
  chatVaultLoginDirect: (data: { username: string; password: string; saveToVault: boolean; policy: VaultPolicy }) => void;
  chatVaultToggleDirect: () => void;
  chatVaultSubmitTotp: (account: VaultAccount) => void;
  chatVaultSubmitOtpCode: (code: string) => void;
  submitSecretCollect: (data: { spaceName: string; adminEmail: string; password: string; confirm: string }) => void;
  advanceSecretApproval: () => void;
  triggerWorkflowHeal: () => void;
  completeWorkflowReplay: (healed?: boolean) => void;
  importVaultCsv: () => void;
};

function maskDemoUsername(username: string): string {
  const value = username.trim();
  const at = value.indexOf('@');
  if (at > 0) {
    const local = value.slice(0, at);
    return `${local.slice(0, Math.min(2, local.length))}***@${value.slice(at + 1)}`;
  }
  return value.length <= 3 ? `${value[0] ?? '*'}**` : `${value.slice(0, 2)}***`;
}

function BrowserCard({
  scenario,
  demo,
  accounts,
  privacy,
  frame,
  isMobileView,
  actions,
}: {
  scenario: Scenario;
  demo: Demo;
  accounts: VaultAccount[];
  privacy: boolean;
  frame: number;
  isMobileView: boolean;
  actions: Actions;
}) {
  const [directUser, setDirectUser] = useState('');
  const [directPass, setDirectPass] = useState('');
  const [saveToVault, setSaveToVault] = useState(true);
  const [directPolicy, setDirectPolicy] = useState<VaultPolicy>('ask');
  const [otpDraft, setOtpDraft] = useState('');
  const [spaceName, setSpaceName] = useState(demo.secretSpaceName);
  const [adminEmail, setAdminEmail] = useState(demo.secretAdminEmail);
  const [spacePass, setSpacePass] = useState('');
  const [spaceConfirm, setSpaceConfirm] = useState('');
  const { phase, paneOpen, delivered } = demo;
  const siteAccounts = accounts.filter(acc => acc.host === siteHost);
  const totpAccounts = siteAccounts.filter(acc => acc.hasTotp);
  const readOnly = scenario.result === 'read';
  const isChrome = scenario.source === 'Chrome' || demo.sourceOverride === 'Chrome';
  const isForm = scenario.id === '03';
  const canStop = activePhases.includes(phase) && !privacy;

  const siteMeta = isChrome ? `电脑上的 Chrome · ${siteName}` : siteName;

  if (privacy) {
    return (
      <div className="bcard" data-tone="neutral">
        <div className="bcard-row">
          <span className="bcard-badge" data-tone="neutral"><EyeOff size={16} aria-hidden="true" /></span>
          <div className="bcard-copy">
            <div className="bcard-title">画面已自动隐藏</div>
            <div className="bcard-sub">另一台设备正在操作{siteName}</div>
          </div>
        </div>
      </div>
    );
  }

  let icon: ReactNode = <Globe size={16} aria-hidden="true" />;
  let badgeTone: 'active' | 'warning' | 'success' | 'danger' | 'neutral' = stageTone(phase);
  let title = `正在处理${siteName}`;
  let subtitle = siteMeta;
  let cardTone: 'default' | 'warning' | 'danger' = 'default';

  if (phase === 'setup') {
    icon = <Download size={16} aria-hidden="true" />;
    title = '首次需要准备浏览器组件';
    subtitle = '安装完成后会自动打开北辰云盘继续导出';
  } else if (phase === 'grant') {
    icon = <Globe size={16} aria-hidden="true" />;
    title = '确认交给助手的网页';
    subtitle = '在右侧选择「仅查看」或「允许操作」';
  } else if (phase === 'running') {
    title = readOnly ? `正在查看${siteName}账单` : `正在导出${siteName}账单`;
    subtitle = siteMeta;
  } else if (phase === 'snapshot') {
    icon = <WifiOff size={16} aria-hidden="true" />;
    badgeTone = 'warning';
    title = `正在导出${siteName}账单`;
    subtitle = `${siteMeta} · 网络较慢，已切为低频截图`;
  } else if (phase === 'waiting' || phase === 'mobile_push') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = isForm ? <FilePenLine size={16} aria-hidden="true" /> : <KeyRound size={16} aria-hidden="true" />;
    title = isForm
      ? '需要你填写导出用途'
      : isChrome
        ? `请在电脑 Chrome 中登录${siteName}`
        : `需要你登录${siteName}`;
    subtitle = isChrome && isMobileView
      ? '任务运行在你电脑的 Chrome 中，在电脑登录后这里会自动同步'
      : isForm
        ? '提交后会自动继续导出账单'
        : '登录完成后会自动继续导出账单';
  } else if (phase === 'mobile_slider') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = <SlidersHorizontal size={16} aria-hidden="true" />;
    title = '需要完成滑块安全验证';
    subtitle = '在手机画面中拖动滑块，验证通过后自动继续';
  } else if (phase === 'mobile_bg') {
    icon = <EyeOff size={16} aria-hidden="true" />;
    badgeTone = 'neutral';
    title = '已进入后台隐私保护';
    subtitle = '已自动遮罩画面并释放控制权，回来后可继续操作';
  } else if (phase === 'vault_ask') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = <KeyRound size={16} aria-hidden="true" />;
    title = '确认使用密码本填入';
    subtitle = `允许 Ada 为${siteName}填入「财务主账号」吗？`;
  } else if (phase === 'vault_manage') {
    icon = <KeyRound size={16} aria-hidden="true" />;
    badgeTone = 'active';
    title = '密码本策略已就绪';
    subtitle = '可在右侧管理各网站填充策略与使用记录';
  } else if (phase === 'human') {
    icon = <Hand size={16} aria-hidden="true" />;
    badgeTone = 'active';
    title = `你正在操作${siteName}`;
    subtitle = '助手已暂停，完成后点右侧交回';
  } else if (phase === 'approval') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = <ShieldCheck size={16} aria-hidden="true" />;
    title = '确认后继续';
    subtitle = `允许 Ada 打开${siteName}账单导出页并准备下载？`;
  } else if (phase === 'resuming') {
    title = '已交还，正在继续处理';
    subtitle = siteMeta;
  } else if (phase === 'completed') {
    icon = <Check size={16} aria-hidden="true" />;
    badgeTone = 'success';
    title = readOnly ? `已查看${siteName}` : `已导出 ${delivered} 份账单`;
    subtitle = readOnly ? `${siteMeta} · 2 份账单` : siteMeta;
  } else if (phase === 'partial') {
    icon = <CircleAlert size={16} aria-hidden="true" />;
    badgeTone = 'warning';
    title = '已导出 1 份，1 份未成功';
    subtitle = siteMeta;
  } else if (phase === 'stopped') {
    icon = <Square size={14} aria-hidden="true" />;
    badgeTone = 'neutral';
    title = '已停止任务';
    subtitle = delivered > 0 ? '已下载的文件已为你保留' : '已结束本次网页操作';
  } else if (phase === 'denied') {
    icon = <X size={16} aria-hidden="true" />;
    badgeTone = 'neutral';
    title = '已取消这次操作';
    subtitle = `未对${siteName}做任何改动`;
  } else if (phase === 'login_error') {
    cardTone = 'danger';
    badgeTone = 'danger';
    icon = <CircleAlert size={16} aria-hidden="true" />;
    title = '登录跳转未成功';
    subtitle = `${siteName}拒绝了本次第三方登录，可返回原页面重试`;
  } else if (phase === 'payment_wait') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = <CreditCard size={16} aria-hidden="true" />;
    title = '到达支付页，请你亲自核对';
    subtitle = `北辰企业版续费 ¥1,280.00 · 助手绝不代付`;
  } else if (phase === 'floating_bar') {
    title = `正在导出${siteName}账单`;
    subtitle = siteMeta;
  } else if (phase === 'upload_confirm') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = <Upload size={16} aria-hidden="true" />;
    title = '确认上传文件到北辰云盘';
    subtitle = '2026年Q4财务对账单.pdf · 1.4 MB';
  } else if (phase === 'upload_done') {
    icon = <Check size={16} aria-hidden="true" />;
    badgeTone = 'success';
    title = '文件已上传到财务归档';
    subtitle = '2026年Q4财务对账单.pdf · 北辰云盘';
  } else if (phase === 'profile_manage') {
    icon = <ShieldCheck size={16} aria-hidden="true" />;
    badgeTone = 'active';
    title = '已开启「记住登录态」';
    subtitle = '每周五定时任务将复用已保存的北辰云盘登录状态';
  } else if (phase === 'schedule_expired') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = <Clock size={16} aria-hidden="true" />;
    title = '定时拉取暂停：登录已过期';
    subtitle = '续登一次北辰云盘，之后每周五继续自动执行';
  } else if (phase === 'ag_thinking') {
    icon = <Sparkles size={16} aria-hidden="true" />;
    badgeTone = 'active';
    title = `正在查看${siteName}账单`;
    subtitle = '正在识别筛选栏与账单列表';
  } else if (phase === 'ag_acting') {
    icon = <Sparkles size={16} aria-hidden="true" />;
    badgeTone = 'active';
    title = '正在筛选并导出账单';
    subtitle = `${siteMeta} · 逐项操作中`;
  } else if (phase === 'ag_waiting') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = <Hand size={16} aria-hidden="true" />;
    title = '等待你核对筛选条件';
    subtitle = '助手已暂停，随时可点击接手操作';
  } else if (phase === 'chat_vault_login') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = <KeyRound size={16} aria-hidden="true" />;
    title = `在聊天内安全登录${siteName}`;
    subtitle = `已匹配 ${siteAccounts.length} 个密码本账号 · 密码经隔离世界直填`;
  } else if (phase === 'chat_vault_otp') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = <ShieldCheck size={16} aria-hidden="true" />;
    title = '需要 2FA 动态码或短信验证码';
    subtitle = '在下方安全卡片一键填入后自动继续导出';
  } else if (phase === 'secret_collect') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = <LockKeyhole size={16} aria-hidden="true" />;
    title = '请补充新建空间信息（含密码）';
    subtitle = `仅限 ${siteHost} · 敏感项转为一次性 secret-ref 句柄`;
  } else if (phase === 'secret_filling') {
    icon = <Sparkles size={16} aria-hidden="true" />;
    badgeTone = 'active';
    title = '正在按安全句柄自动填表';
    subtitle = `${demo.secretRefHandle || 'secret-ref:8f3a…c91e'} · 精确域名校验通过`;
  } else if (phase === 'wf_replay') {
    icon = <Zap size={16} aria-hidden="true" />;
    badgeTone = 'active';
    title = `工作流 v${demo.workflowVersion} 确定性回放中`;
    subtitle = '0 LLM Token · 沙箱 run_script · Site Playbook 已命中';
  } else if (phase === 'wf_heal') {
    cardTone = 'warning';
    badgeTone = 'warning';
    icon = <Wrench size={16} aria-hidden="true" />;
    title = '检测到网站改版，正在自动自愈';
    subtitle = '重新定位选择器并升级脚本 v1 → v2（安全/支付绝不自愈）';
  }

  const showLiveDot = phase === 'running'
    || phase === 'snapshot'
    || phase === 'resuming'
    || phase === 'floating_bar'
    || phase === 'ag_thinking'
    || phase === 'ag_acting'
    || phase === 'secret_filling'
    || phase === 'wf_replay'
    || phase === 'wf_heal';
  const showPreview = (
    phase === 'running'
    || phase === 'snapshot'
    || phase === 'resuming'
    || (phase === 'waiting' && !(isChrome && isMobileView))
    || phase === 'approval'
    || phase === 'vault_ask'
    || phase === 'ag_thinking'
    || phase === 'ag_acting'
    || phase === 'ag_waiting'
    || (phase === 'completed' && readOnly && scenario.id !== '26')
  );
  const showOpenInline = !paneOpen && !showPreview && ['setup', 'grant', 'completed', 'partial'].includes(phase);
  const showPeekLink = paneOpen && !showPreview && (phase === 'completed' || phase === 'partial');

  return (
    <div className="bcard" data-tone={cardTone}>
      <div className="bcard-row">
        <span className="bcard-badge" data-tone={badgeTone}>
          {icon}
          {showLiveDot ? <span className="bcard-live-dot" data-tone={badgeTone} aria-hidden="true" /> : null}
        </span>
        <div className="bcard-copy">
          <div className="bcard-title">{title}</div>
          <div className="bcard-sub">{subtitle}</div>
        </div>
        <div className="bcard-trail">
          {phase === 'human' ? (
            <button type="button" className="btn btn-primary btn-xs" onClick={actions.handBack}>
              交给助手
            </button>
          ) : null}
          {showOpenInline ? (
            <button type="button" className="btn btn-soft btn-xs" onClick={actions.show}>
              查看
            </button>
          ) : null}
          {showPeekLink ? (
            <button type="button" className="btn btn-soft btn-xs" onClick={actions.show}>
              查看页面
            </button>
          ) : null}
          {canStop && phase !== 'human' && phase !== 'approval' && phase !== 'vault_ask' && phase !== 'upload_confirm' ? (
            <button
              type="button"
              className="btn btn-ghost-danger btn-xs"
              aria-label="停止任务"
              title="停止任务"
              onClick={actions.stop}
            >
              <Square size={9} fill="currentColor" aria-hidden="true" />
              <span>停止</span>
            </button>
          ) : null}
        </div>
      </div>

      {showPreview ? (
        <MiniLivePreview
          scenario={scenario}
          demo={demo}
          frame={frame}
          onOpen={phase === 'waiting' && !isChrome ? actions.take : actions.show}
        />
      ) : null}

      {phase === 'waiting' ? (
        <div className={`bcard-actions${showPreview ? ' bcard-actions-flush' : ''}`}>
          {isChrome && isMobileView ? (
            <>
              <button type="button" className="btn btn-primary" onClick={actions.handBack}>
                已在电脑完成，继续
              </button>
              <button type="button" className="btn btn-soft" onClick={actions.show}>
                查看画面
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-primary" onClick={actions.take}>
                {isChrome ? '前往 Chrome' : isForm ? '去填写' : '去登录'}
              </button>
              {!isChrome && !isForm ? (
                <button type="button" className="btn btn-soft" onClick={actions.handBack}>
                  已扫码，继续
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {phase === 'mobile_slider' ? (
        <div className="bcard-actions">
          <button type="button" className="btn btn-primary" onClick={actions.show}>
            去完成验证
          </button>
        </div>
      ) : null}

      {phase === 'mobile_bg' ? (
        <div className="bcard-actions">
          <button type="button" className="btn btn-primary" onClick={actions.returnFromBackground}>
            重新接手操作
          </button>
        </div>
      ) : null}

      {phase === 'vault_ask' ? (
        <div className={`bcard-actions${showPreview ? ' bcard-actions-flush' : ''}`}>
          <button type="button" className="btn btn-primary" onClick={() => actions.approveVaultFill(true)}>
            允许本次填入
          </button>
          <button type="button" className="btn btn-soft" onClick={() => actions.approveVaultFill(false)}>
            我自己填
          </button>
        </div>
      ) : null}

      {phase === 'approval' ? (
        <div className={`bcard-actions${showPreview ? ' bcard-actions-flush' : ''}`}>
          <button type="button" className="btn btn-primary" onClick={() => actions.approve(true)}>
            允许这次
          </button>
          <button type="button" className="btn btn-soft" onClick={() => actions.approve(false)}>
            取消
          </button>
        </div>
      ) : null}

      {phase === 'login_error' ? (
        <div className="bcard-actions">
          <button type="button" className="btn btn-primary" onClick={actions.restartLogin}>
            重新登录
          </button>
          {!paneOpen ? (
            <button type="button" className="btn btn-soft" onClick={actions.show}>
              查看页面
            </button>
          ) : null}
        </div>
      ) : null}

      {phase === 'payment_wait' ? (
        <div className="bcard-actions">
          <button type="button" className="btn btn-primary" onClick={actions.take}>
            去核对支付
          </button>
          <button type="button" className="btn btn-soft" onClick={actions.stop}>
            取消续费
          </button>
        </div>
      ) : null}

      {phase === 'upload_confirm' ? (
        <div className="bcard-actions">
          <button type="button" className="btn btn-primary" onClick={() => actions.approveUpload(true)}>
            允许上传
          </button>
          <button type="button" className="btn btn-soft" onClick={() => actions.approveUpload(false)}>
            取消
          </button>
        </div>
      ) : null}

      {phase === 'schedule_expired' ? (
        <div className="bcard-actions">
          <button type="button" className="btn btn-primary" onClick={actions.take}>
            去续登一次
          </button>
          <button type="button" className="btn btn-soft" onClick={actions.stop}>
            本次跳过
          </button>
        </div>
      ) : null}

      {phase === 'ag_waiting' ? (
        <div className={`bcard-actions${showPreview ? ' bcard-actions-flush' : ''}`}>
          <button type="button" className="btn btn-primary" onClick={actions.take}>
            我来操作
          </button>
          <button type="button" className="btn btn-soft" onClick={actions.handBack}>
            继续导出
          </button>
        </div>
      ) : null}

      {phase === 'chat_vault_login' ? (
        <div className="assist-vault-box">
          <div className="assist-vault-list">
            {siteAccounts.slice(0, 3).map(acc => (
              <div key={acc.id} className="assist-vault-row">
                <div className="assist-vault-meta">
                  <div className="vault-account-title">
                    <strong>{acc.label}</strong>
                    {acc.hasTotp ? <span className="vault-totp-tag">含 2FA</span> : null}
                  </div>
                  <span className="assist-vault-hint">{maskDemoUsername(acc.username)} · {vaultPolicyLabels[acc.policy]}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  onClick={() => actions.chatVaultLoginSaved(acc)}
                >
                  一键安全登录
                </button>
              </div>
            ))}
          </div>

          <button
            type="button"
            className="btn-link assist-vault-toggle"
            onClick={actions.chatVaultToggleDirect}
          >
            {demo.chatVaultDirectOpen ? '收起其他账号登录' : '使用其他账号登录（可顺手保存）'}
          </button>

          {demo.chatVaultDirectOpen ? (
            <form
              className="assist-vault-form"
              onSubmit={event => {
                event.preventDefault();
                if (!directUser.trim() || !directPass) return;
                actions.chatVaultLoginDirect({
                  username: directUser.trim(),
                  password: directPass,
                  saveToVault,
                  policy: directPolicy,
                });
                setDirectPass('');
              }}
            >
              <input
                value={directUser}
                onChange={e => setDirectUser(e.target.value)}
                placeholder="工作邮箱或账号"
                aria-label="工作邮箱或账号"
                required
              />
              <input
                type="password"
                value={directPass}
                onChange={e => setDirectPass(e.target.value)}
                placeholder="密码（直填网页，不入聊天）"
                aria-label="登录密码"
                required
              />
              <label className="assist-vault-check">
                <input
                  type="checkbox"
                  checked={saveToVault}
                  onChange={e => setSaveToVault(e.target.checked)}
                />
                <span>安全保存到密码本（AES-256-GCM 加密）</span>
              </label>
              {saveToVault ? (
                <div className="vault-policy-grid" role="radiogroup" aria-label="保存后的填充策略">
                  {(['ask', 'manual_only'] as VaultPolicy[]).map(opt => (
                    <button
                      key={opt}
                      type="button"
                      role="radio"
                      aria-checked={directPolicy === opt}
                      className={`policy-chip${directPolicy === opt ? ' is-selected' : ''}`}
                      onClick={() => setDirectPolicy(opt)}
                    >
                      {vaultPolicyLabels[opt]}
                    </button>
                  ))}
                </div>
              ) : null}
              <button type="submit" className="btn btn-primary btn-xs btn-full">
                安全填入并继续任务
              </button>
            </form>
          ) : null}

          <div className="assist-vault-foot">
            <span>无需切走页面；扫码或验证码仍可点右侧亲自操作。</span>
            <button type="button" className="btn-link" onClick={actions.take}>改由我来操作</button>
          </div>
        </div>
      ) : null}

      {phase === 'chat_vault_otp' ? (
        <div className="assist-vault-box">
          {totpAccounts.length > 0 ? (
            <div className="assist-vault-list">
              {totpAccounts.map(acc => (
                <div key={acc.id} className="assist-vault-row">
                  <div className="assist-vault-meta">
                    <strong>{acc.label} · 2FA 验证器</strong>
                    <span className="assist-vault-hint">{maskDemoUsername(acc.username)} · RFC 6238 动态口令</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    onClick={() => actions.chatVaultSubmitTotp(acc)}
                  >
                    一键填 2FA 并继续
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <form
            className="assist-otp-inline"
            onSubmit={event => {
              event.preventDefault();
              if (!otpDraft.trim()) return;
              actions.chatVaultSubmitOtpCode(otpDraft.trim());
              setOtpDraft('');
            }}
          >
            <input
              value={otpDraft}
              onChange={e => setOtpDraft(e.target.value)}
              placeholder="或输入 6 位短信 / 邮箱验证码"
              aria-label="一次性验证码"
              maxLength={8}
            />
            <button type="submit" className="btn btn-soft btn-xs">
              安全填入
            </button>
          </form>
          <p className="assist-vault-note">验证码通过隔离世界直填表单并自动续跑，绝不留存在聊天记录中。</p>
        </div>
      ) : null}

      {phase === 'secret_collect' ? (
        <form
          className="assist-vault-box secret-collect-form"
          onSubmit={event => {
            event.preventDefault();
            const pwd = spacePass || 'Audit#2026!Safe';
            const conf = spaceConfirm || pwd;
            actions.submitSecretCollect({
              spaceName: spaceName.trim() || '2026 审计协作空间',
              adminEmail: adminEmail.trim() || 'audit-lead@beichen.cn',
              password: pwd,
              confirm: conf,
            });
            setSpacePass('');
            setSpaceConfirm('');
          }}
        >
          <div className="secret-origin-pill">
            <LockKeyhole size={12} aria-hidden="true" />
            <span>绑定目标：https://{siteHost}/spaces/new</span>
          </div>
          <label className="secret-field">
            <span>空间名称 <small>普通字段</small></span>
            <input value={spaceName} onChange={e => setSpaceName(e.target.value)} required />
          </label>
          <label className="secret-field">
            <span>管理员邮箱 <small>普通字段</small></span>
            <input value={adminEmail} onChange={e => setAdminEmail(e.target.value)} required />
          </label>
          <div className="secret-field-row">
            <label className="secret-field is-sensitive">
              <span>初始访问密码 <small>敏感 · 一次性句柄</small></span>
              <input
                type="password"
                value={spacePass}
                onChange={e => setSpacePass(e.target.value)}
                placeholder="默认填充演示强密码"
              />
            </label>
            <label className="secret-field is-sensitive">
              <span>确认密码 <small>敏感 · 复用同句柄</small></span>
              <input
                type="password"
                value={spaceConfirm}
                onChange={e => setSpaceConfirm(e.target.value)}
                placeholder="留空则与左框一致"
              />
            </label>
          </div>
          <div className="secret-collect-foot">
            <button type="submit" className="btn btn-primary btn-xs btn-full">
              安全提交（生成 secret-ref 自动填表）
            </button>
          </div>
        </form>
      ) : null}

      {phase === 'secret_filling' ? (
        <div className="bcard-actions">
          <button type="button" className="btn btn-primary" onClick={actions.advanceSecretApproval}>
            填表完成，进入提交前核对
          </button>
        </div>
      ) : null}

      {phase === 'wf_replay' ? (
        <div className="bcard-actions">
          <button type="button" className="btn btn-primary" onClick={() => actions.completeWorkflowReplay(false)}>
            0-Token 直接交付结果
          </button>
          <button type="button" className="btn btn-soft" onClick={actions.triggerWorkflowHeal}>
            模拟页面改版（触发自愈）
          </button>
        </div>
      ) : null}

      {phase === 'wf_heal' ? (
        <div className="bcard-actions">
          <button type="button" className="btn btn-primary" onClick={() => actions.completeWorkflowReplay(true)}>
            保存 v2 脚本并交付
          </button>
        </div>
      ) : null}

      {delivered > 0 ? (
        <div className="bcard-files">
          {sampleFiles.slice(0, delivered).map((file, index) => (
            <FileRow key={file.name} index={index} />
          ))}
          {phase === 'partial' ? (
            <div className="file-row file-row-error">
              <span className="file-row-icon"><CircleAlert size={15} aria-hidden="true" /></span>
              <span className="file-row-main">
                <span className="file-row-name">12 月账单.csv</span>
                <span className="file-row-meta">下载中断，可稍后重试</span>
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Chat({
  scenario,
  demo,
  accounts,
  privacy,
  frame,
  isMobileView,
  actions,
}: {
  scenario: Scenario;
  demo: Demo;
  accounts: VaultAccount[];
  privacy: boolean;
  frame: number;
  isMobileView: boolean;
  actions: Actions;
}) {
  const { phase } = demo;
  const readOnly = scenario.result === 'read';

  let followup: string | null = null;
  if (!privacy) {
    if (phase === 'resuming') followup = '好的，我来继续帮你处理剩下的步骤。';
    else if (phase === 'completed' && scenario.id === '19') followup = '已核实页面回执：北辰企业版已成功续费 1 年（订单号 #BC-20261219），有效期至 2027-12-19。';
    else if (phase === 'completed' && scenario.id === '26') followup = `已创建「${demo.secretSpaceName}」（管理员 ${demo.secretAdminEmail}）。初始密码通过一次性句柄在浏览器边界注入后即销毁，未进入对话上下文或日志。`;
    else if (phase === 'completed' && scenario.id === '27') followup = demo.workflowHealed
      ? `已完成自愈并将工作流升级为 v${demo.workflowVersion}（新选择器 [data-testid="billing-item"] 已验证入库），下次运行将恢复 0-Token 秒级回放。`
      : `已通过工作流 v${demo.workflowVersion} 完成 0-Token 确定性回放（耗时 1.2s），两份账单已整理好。`;
    else if (phase === 'completed' && readOnly) followup = '帮你查好了：11 月账单 ¥348，12 月账单 ¥420，两月合计 ¥768。';
    else if (phase === 'completed' && !readOnly) followup = '两份账单都已经导出好了，可以直接点击卡片里的文件下载。';
    else if (phase === 'upload_done') followup = '已将《2026年Q4财务对账单.pdf》上传到北辰云盘的「财务归档」目录。';
    else if (phase === 'partial') followup = '11 月账单已保存好；12 月账单在下载时中断了，你可以先取 11 月的文件，需要时我再重试。';
    else if (phase === 'denied') followup = '好的，已经取消这次操作，没有改动页面上的任何内容。';
  }

  return (
    <section className="chat-pane" aria-label="对话">
      <div className="pane-heading">
        <span className="ada-mark" aria-hidden="true">✳</span>
        <div className="pane-heading-text">
          <strong>Ada</strong>
          <span>{siteName}账单</span>
        </div>
      </div>

      {phase === 'floating_bar' ? (
        <div className="floating-chat-stage">
          <div className="floating-browser-bar">
            <button type="button" className="floating-bar-main" onClick={actions.show}>
              <span className="floating-bar-dot" aria-hidden="true" />
              <span className="floating-bar-copy">
                <strong>正在导出北辰云盘账单</strong>
                <small>点击展开实时画面</small>
              </span>
              <ArrowUpRight size={14} aria-hidden="true" />
            </button>
            <button type="button" className="btn btn-ghost-danger btn-xs" onClick={actions.stop}>
              <Square size={9} fill="currentColor" aria-hidden="true" />
              <span>停止</span>
            </button>
          </div>
          <div className="chat-thread floating-history">
            <div className="history-divider">正在翻看上方历史对话</div>
            <div className="user-message">上周对账时 10 月账单的差额原因找到了吗？</div>
            <p className="agent-followup">找到了，是 10 月中旬临时扩容了一台测试服务器产生的 ¥62 费用，已备注在财务表里。</p>
            <div className="user-message">好的，等 11、12 月账单导出完我们一起核对。</div>
          </div>
          <div className="floating-composer">
            <input
              value={demo.draftText}
              onChange={e => actions.setDraftText(e.target.value)}
              aria-label="继续输入草稿"
            />
            <span className="composer-hint">草稿保留中</span>
          </div>
        </div>
      ) : phase === 'mobile_push' ? (
        <div className="push-stage">
          <button type="button" className="push-card" onClick={actions.openFromPush}>
            <span className="push-icon"><Bell size={16} aria-hidden="true" /></span>
            <span className="push-copy">
              <span className="push-top">
                <strong>xopc · Ada</strong>
                <small>刚刚</small>
              </span>
              <span className="push-title">北辰云盘需要你登录</span>
              <span className="push-body">点此直接回到当前页面，登录完成后会自动继续导出账单。</span>
            </span>
          </button>
          <p className="push-hint">点击上方推送提醒，直达当前任务对话</p>
        </div>
      ) : (
        <div className="chat-thread">
          <div className="user-message">{scenario.prompt}</div>
          <div className="agent-turn">
            <div className="agent-name">Ada</div>
            <BrowserCard
              scenario={scenario}
              demo={demo}
              accounts={accounts}
              privacy={privacy}
              frame={frame}
              isMobileView={isMobileView}
              actions={actions}
            />
            {followup ? <p className="agent-followup">{followup}</p> : null}
          </div>
        </div>
      )}
    </section>
  );
}

function VaultOverlay({
  demo,
  accounts,
  audit,
  isMobileView,
  actions,
}: {
  demo: Demo;
  accounts: VaultAccount[];
  audit: VaultAuditItem[];
  isMobileView: boolean;
  actions: Actions;
}) {
  const [label, setLabel] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [policy, setPolicy] = useState<VaultPolicy>('ask');
  const [saveMode, setSaveMode] = useState<'fill' | 'only'>('fill');

  const siteAccounts = accounts.filter(acc => acc.host === siteHost);
  const view = demo.vaultView;

  function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!username.trim() || !password) return;
    actions.saveVaultAccount({
      label: label.trim() || '新保存的账号',
      username: username.trim(),
      hasTotp: Boolean(totpSecret.trim()),
      policy,
      fillAfter: saveMode === 'fill',
    });
    setLabel('');
    setUsername('');
    setPassword('');
    setTotpSecret('');
  }

  return (
    <div className={`vault-layer${isMobileView ? ' is-sheet' : ' is-popover'}`} role="dialog" aria-label="密码本">
      <div className="vault-head">
        {view === 'add' ? (
          <button
            type="button"
            className="icon-btn"
            aria-label="返回"
            onClick={() => actions.toggleVault(true, 'list')}
          >
            <ChevronLeft size={15} aria-hidden="true" />
          </button>
        ) : (
          <span className="vault-head-icon"><KeyRound size={15} aria-hidden="true" /></span>
        )}
        <div className="vault-head-copy">
          <strong>{view === 'add' ? '保存新账号' : '密码本'}</strong>
          <span>仅匹配 {siteHost}</span>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭密码本"
          onClick={() => actions.toggleVault(false)}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      {view !== 'add' ? (
        <div className="vault-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'list'}
            className="vault-tab"
            onClick={() => actions.toggleVault(true, 'list')}
          >
            已保存 ({siteAccounts.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'audit'}
            className="vault-tab"
            onClick={() => actions.toggleVault(true, 'audit')}
          >
            使用记录
          </button>
        </div>
      ) : null}

      <div className="vault-body">
        {view === 'add' ? (
          <form className="vault-form" onSubmit={handleSave}>
            <label>
              <span>用户名或邮箱</span>
              <input
                value={username}
                onChange={e => setUsername(e.target.value)}
                placeholder="ops@beichen.cn"
                required
              />
            </label>
            <label>
              <span>密码</span>
              <input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="输入登录密码"
                required
              />
            </label>
            <div className="vault-form-row">
              <label>
                <span>备注名称（选填）</span>
                <input value={label} onChange={e => setLabel(e.target.value)} placeholder="例如：对账专用" />
              </label>
              <label>
                <span>2FA 密钥（选填）</span>
                <input value={totpSecret} onChange={e => setTotpSecret(e.target.value)} placeholder="动态码密钥" />
              </label>
            </div>

            <div className="vault-policy-box">
              <span className="vault-policy-label">填充策略</span>
              <div className="vault-policy-grid" role="radiogroup" aria-label="填充策略">
                {(['ask', 'manual_only', 'auto'] as VaultPolicy[]).map(option => (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={policy === option}
                    className={`policy-chip${policy === option ? ' is-selected' : ''}`}
                    onClick={() => setPolicy(option)}
                  >
                    {vaultPolicyLabels[option]}
                  </button>
                ))}
              </div>
              <p className="vault-policy-hint">{vaultPolicyHints[policy]}</p>
            </div>

            <div className="vault-form-actions">
              <button type="submit" className="btn btn-primary" onClick={() => setSaveMode('fill')}>
                保存并填入
              </button>
              <button type="submit" className="btn btn-soft" onClick={() => setSaveMode('only')}>
                仅保存
              </button>
            </div>
          </form>
        ) : view === 'audit' ? (
          <ul className="vault-audit-list">
            {audit.slice(0, 5).map(item => (
              <li key={item.id}>
                <div className="vault-audit-top">
                  <strong>{item.action}</strong>
                  <span>{item.time}</span>
                </div>
                <p>{item.detail}</p>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="vault-account-list">
            {siteAccounts.map(account => (
              <li key={account.id} className="vault-account-item">
                <div className="vault-account-info">
                  <div className="vault-account-title">
                    <strong>{account.label}</strong>
                    <span className="vault-policy-pill">{vaultPolicyLabels[account.policy]}</span>
                  </div>
                  <span className="vault-account-user">{account.username}</span>
                </div>
                <div className="vault-account-actions">
                  {account.hasTotp ? (
                    <button
                      type="button"
                      className={`btn btn-xs ${demo.loginStage === 'totp' ? 'btn-primary' : 'btn-soft'}`}
                      onClick={() => actions.requestVaultFill(account, true)}
                    >
                      动态码
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={`btn btn-xs ${demo.loginStage === 'totp' ? 'btn-soft' : 'btn-primary'}`}
                    onClick={() => actions.requestVaultFill(account, false)}
                  >
                    填入
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {demo.vaultNotice ? <div className="vault-notice">{demo.vaultNotice}</div> : null}

      {view === 'list' ? (
        <div className="vault-foot">
          <button
            type="button"
            className="btn btn-soft btn-xs btn-full"
            onClick={() => actions.toggleVault(true, 'add')}
          >
            <Plus size={13} aria-hidden="true" />
            保存新账号
          </button>
          <p>{isMobileView ? '填入前需面容或指纹确认，密码不进入聊天。' : '仅匹配当前网站，填入后由你在网页核对登录。'}</p>
        </div>
      ) : null}
    </div>
  );
}

function VaultManageView({
  demo,
  accounts,
  audit,
  actions,
}: {
  demo: Demo;
  accounts: VaultAccount[];
  audit: VaultAuditItem[];
  actions: Actions;
}) {
  const [filter, setFilter] = useState<'all' | VaultPolicy | 'totp'>('all');
  const [query, setQuery] = useState('');
  const isAudit = demo.vaultView === 'audit';

  const visibleAccounts = accounts.filter(acc => {
    if (filter === 'totp' && !acc.hasTotp) return false;
    if (filter !== 'all' && filter !== 'totp' && acc.policy !== filter) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return acc.site.toLowerCase().includes(q)
      || acc.host.toLowerCase().includes(q)
      || acc.label.toLowerCase().includes(q)
      || acc.username.toLowerCase().includes(q);
  });

  return (
    <div className="vault-manage">
      <div className="vault-manage-head">
        <div>
          <div className="vault-title-row">
            <h3>密码本管理</h3>
            <span className="vault-keychain-badge" title="AES-256-GCM 静态加密，Origin:ID 绑定 AAD，主密钥由系统钥匙串托管">
              <ShieldCheck size={12} aria-hidden="true" />
              OS Keychain 已保护
            </span>
          </div>
          <p>按精确域名（Origin）加密隔离，明文永不进入 LLM 上下文。</p>
        </div>
        <div className="vault-head-tools">
          <div className="segmented" role="tablist">
            <button
              type="button"
              role="tab"
              className="segment"
              aria-pressed={!isAudit}
              onClick={() => actions.toggleVault(false, 'list')}
            >
              已保存 ({accounts.length})
            </button>
            <button
              type="button"
              role="tab"
              className="segment"
              aria-pressed={isAudit}
              onClick={() => actions.toggleVault(false, 'audit')}
            >
              <History size={13} aria-hidden="true" />
              使用记录
            </button>
          </div>
          {!isAudit ? (
            <button type="button" className="btn btn-soft btn-xs" onClick={actions.importVaultCsv}>
              <FileUp size={13} aria-hidden="true" />
              导入 CSV
            </button>
          ) : null}
        </div>
      </div>

      {demo.csvImportBanner ? (
        <div className="vault-import-banner" role="status">
          <Check size={13} aria-hidden="true" />
          <span>{demo.csvImportBanner}</span>
        </div>
      ) : null}

      {isAudit ? (
        <ul className="vault-manage-audit">
          {audit.map(item => (
            <li key={item.id}>
              <span className="audit-badge"><ShieldCheck size={14} aria-hidden="true" /></span>
              <div>
                <strong>{item.action} · {item.site}</strong>
                <p>{item.detail}</p>
              </div>
              <small>{item.time}</small>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <div className="vault-filter-bar">
            <div className="vault-search-inline">
              <Search size={13} aria-hidden="true" />
              <input
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="筛选网站、备注或账号"
                aria-label="筛选密码本账号"
              />
            </div>
            <div className="vault-filter-pills" role="group" aria-label="按策略筛选">
              {([
                { id: 'all', label: '全部' },
                { id: 'ask', label: '每次询问' },
                { id: 'manual_only', label: '仅手动' },
                { id: 'auto', label: '自动填' },
                { id: 'totp', label: '含 2FA' },
              ] as const).map(item => (
                <button
                  key={item.id}
                  type="button"
                  className={`policy-chip${filter === item.id ? ' is-selected' : ''}`}
                  onClick={() => setFilter(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="vault-manage-list">
            {visibleAccounts.map(account => (
              <div key={account.id} className="vault-manage-card">
                <div className="vault-manage-top">
                  <div>
                    <div className="vault-account-title">
                      <strong>{account.label}</strong>
                      {account.hasTotp ? <span className="vault-totp-tag">含 2FA</span> : null}
                      {account.financial ? <span className="vault-guard-tag">金融保护</span> : null}
                    </div>
                    <span className="vault-manage-sub">https://{account.host} · {account.username}</span>
                  </div>
                </div>
                <div className="vault-manage-policy">
                  {(['ask', 'manual_only', 'auto'] as VaultPolicy[]).map(option => {
                    const blocked = Boolean(account.financial && option === 'auto');
                    const active = account.policy === option;
                    return (
                      <button
                        key={option}
                        type="button"
                        disabled={blocked}
                        className={`policy-chip${active ? ' is-selected' : ''}`}
                        title={blocked ? '金融/支付类网站硬性禁止自动填入' : undefined}
                        onClick={() => actions.updateAccountPolicy(account.id, option)}
                      >
                        {vaultPolicyLabels[option]}
                      </button>
                    );
                  })}
                  {account.financial ? (
                    <span className="vault-guard-note">金融网站默认仅手动，硬性禁止自动填</span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          <div className="vault-ext-bar">
            <Terminal size={13} aria-hidden="true" />
            <span>外部密码管理器探针（只读）：1Password CLI (op v2.30) 已检测 · Bitwarden CLI 未安装 — 支持导出 CSV 一键迁移。</span>
          </div>
        </>
      )}
    </div>
  );
}

function DriveFiles({ activeRow = -1, compact = false }: { activeRow?: number; compact?: boolean }) {
  return (
    <div className={`drive-files${compact ? ' is-compact' : ''}`}>
      <div className="folder-path">
        <Folder size={13} aria-hidden="true" /> 我的文件 <ChevronRight size={12} aria-hidden="true" /> 财务账单
      </div>
      <h3>财务账单</h3>
      <p>按月份查看并下载已生成的账单。</p>
      <div className={`folder-card${activeRow === 0 ? ' is-highlighted' : ''}`} data-ag-target="row-0">
        <span><Folder size={18} aria-hidden="true" /></span>
        <div>
          <strong>2026 年账单</strong>
          <small>2 个文件</small>
        </div>
        <ChevronRight size={16} aria-hidden="true" />
      </div>
      <div className="data-heading">
        <span>文件名称</span>
        <span>账期</span>
      </div>
      {sampleFiles.map((file, index) => (
        <div
          className={`drive-file${activeRow === index + 1 ? ' is-highlighted' : ''}`}
          data-ag-target={`row-${index + 1}`}
          key={file.name}
        >
          <span><FileSpreadsheet size={15} aria-hidden="true" />{file.name}</span>
          <small>{file.date}</small>
        </div>
      ))}
    </div>
  );
}

type OverlayMode = 'off' | 'thinking' | 'acting' | 'waiting';
type TargetRect = { left: number; top: number; width: number; height: number };
type ShowcaseTarget = 'search' | 'row-1' | 'row-2' | 'export';

type ShowcaseState = {
  filterText: string;
  typing: boolean;
  checked: [boolean, boolean];
  exported: boolean;
  pressedTarget: ShowcaseTarget | null;
};

function AntigravityBillingPage({
  phase,
  compact,
  showcase,
  onManualSearch,
  onManualToggle,
  onManualExport,
  onJumpTarget,
}: {
  phase: Phase;
  compact: boolean;
  showcase: ShowcaseState;
  onManualSearch: (value: string) => void;
  onManualToggle: (index: 0 | 1) => void;
  onManualExport: () => void;
  onJumpTarget: (target: ShowcaseTarget) => void;
}) {
  const isHuman = phase === 'human';
  const isActing = phase === 'ag_acting';
  const selectedCount = (showcase.checked[0] ? 1 : 0) + (showcase.checked[1] ? 1 : 0);

  return (
    <div className="drive">
      <div className="drive-brand">
        <span><Folder size={15} aria-hidden="true" /></span>
        <strong>{siteName}</strong>
        <small>{isHuman ? '由你直接操作' : '企业财务空间'}</small>
      </div>

      <div className={`drive-files ag-showcase-files${compact ? ' is-compact' : ''}`}>
        <div className="folder-path">
          <Folder size={13} aria-hidden="true" /> 我的文件 <ChevronRight size={12} aria-hidden="true" /> 财务账单
        </div>
        <div className="ag-page-head">
          <div>
            <h3>财务账单</h3>
            <p>{isHuman ? '所有动效已自动隐藏，现在可以直接编辑筛选或勾选账单。' : '筛选并勾选需要导出的月度账单。'}</p>
          </div>
          {isActing ? (
            <span className="ag-try-hint">点击任意项可体验光标跳转</span>
          ) : null}
        </div>

        <div
          className={`ag-search-box${showcase.typing ? ' is-typing' : ''}${showcase.pressedTarget === 'search' ? ' is-pressed' : ''}`}
          data-ag-target="search"
          onClick={() => { if (isActing) onJumpTarget('search'); }}
        >
          <Search size={14} aria-hidden="true" />
          <input
            value={showcase.filterText}
            readOnly={!isHuman}
            onChange={e => onManualSearch(e.target.value)}
            placeholder="输入年份或月份筛选，例如 2026"
            aria-label="筛选账单"
          />
          {showcase.typing ? <span className="ag-typing-caret" aria-hidden="true" /> : null}
        </div>

        <div className="ag-bill-list">
          {sampleFiles.map((file, idx) => {
            const index = idx as 0 | 1;
            const targetKey: ShowcaseTarget = idx === 0 ? 'row-1' : 'row-2';
            const isChecked = showcase.checked[index];
            const amount = idx === 0 ? '¥348.00' : '¥420.00';
            return (
              <button
                type="button"
                key={file.name}
                data-ag-target={targetKey}
                className={`ag-bill-row${isChecked ? ' is-checked' : ''}${showcase.pressedTarget === targetKey ? ' is-pressed' : ''}`}
                onClick={() => {
                  if (isHuman) onManualToggle(index);
                  else if (isActing) onJumpTarget(targetKey);
                }}
              >
                <span className={`ag-checkbox${isChecked ? ' is-checked' : ''}`} aria-hidden="true">
                  {isChecked ? <Check size={11} strokeWidth={2.8} /> : null}
                </span>
                <span className="ag-bill-main">
                  <strong>{file.name}</strong>
                  <small>{file.date} · {file.size}</small>
                </span>
                <span className="ag-bill-amount">{amount}</span>
              </button>
            );
          })}
        </div>

        <div className="ag-bill-foot">
          <span className="ag-bill-summary">已选 {selectedCount} 份账单</span>
          <button
            type="button"
            data-ag-target="export"
            className={`btn btn-primary btn-xs ag-export-btn${showcase.exported ? ' is-exported' : ''}${showcase.pressedTarget === 'export' ? ' is-pressed' : ''}`}
            onClick={() => {
              if (isHuman) onManualExport();
              else if (isActing) onJumpTarget('export');
            }}
          >
            {showcase.exported ? (
              <>
                <Check size={12} aria-hidden="true" />
                <span>已发起导出</span>
              </>
            ) : (
              <>
                <Download size={12} aria-hidden="true" />
                <span>导出所选 ({selectedCount})</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

function AgentPageOverlay({
  mode,
  targetRect,
  cursorPos,
  flipPillLeft = false,
  pillText,
  ripple,
  clicking,
  showWaitingChip = true,
  compact = false,
}: {
  mode: OverlayMode;
  targetRect: TargetRect | null;
  cursorPos: { x: number; y: number } | null;
  flipPillLeft?: boolean;
  pillText: string;
  ripple: { x: number; y: number; id: number } | null;
  clicking: boolean;
  showWaitingChip?: boolean;
  compact?: boolean;
}) {
  // Calm minimalist spec: show target highlight + pointer ONLY during grounded `acting`
  // (never render a fake wandering cursor during `thinking` or duplicate bottom dock when outer chrome exists).
  const showCursor = mode === 'acting' && cursorPos !== null;
  const showTarget = mode === 'acting' && targetRect !== null;

  return (
    <div className={`ag-overlay-root${compact ? ' is-compact' : ''}`} data-mode={mode}>
      <div className="ag-frame" data-mode={mode} aria-hidden="true" />

      {showTarget && targetRect ? (
        <div
          className={`ag-target-box${clicking ? ' is-clicking' : ''}`}
          aria-hidden="true"
          style={{
            transform: `translate3d(${targetRect.left}px, ${targetRect.top}px, 0)`,
            width: `${targetRect.width}px`,
            height: `${targetRect.height}px`,
          }}
        />
      ) : null}

      {ripple && mode === 'acting' ? (
        <div
          key={ripple.id}
          className="ag-ripple"
          aria-hidden="true"
          style={{ left: `${ripple.x}px`, top: `${ripple.y}px` }}
        >
          <span className="ag-ripple-ring" />
        </div>
      ) : null}

      {mode === 'waiting' && showWaitingChip ? (
        <div className="ag-waiting-chip" role="status">
          <span className="ag-waiting-dot" aria-hidden="true" />
          <span>{pillText || '等待你操作'}</span>
        </div>
      ) : null}

      <div
        className={`ag-cursor-wrap${showCursor ? ' is-visible' : ''}${clicking ? ' is-clicking' : ''}${flipPillLeft ? ' is-flip-left' : ''}`}
        data-mode={mode}
        aria-hidden="true"
        style={cursorPos ? { transform: `translate3d(${cursorPos.x}px, ${cursorPos.y}px, 0)` } : undefined}
      >
        <div className="ag-cursor-head">
          <svg className="ag-pointer-svg" viewBox="0 0 24 24" width="20" height="20">
            <path
              d="M4.5 3.5L18.5 11.2L12.4 13.1L9.6 19.2L4.5 3.5Z"
              fill="currentColor"
              stroke="white"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        {pillText ? <span className="ag-cursor-pill">{pillText}</span> : null}
      </div>
    </div>
  );
}

function SiteContent({
  scenario,
  demo,
  frame,
  accounts,
  isMobileView,
  actions,
}: {
  scenario: Scenario;
  demo: Demo;
  frame: number;
  accounts: VaultAccount[];
  isMobileView: boolean;
  actions: Actions;
}) {
  const [installing, setInstalling] = useState(false);
  const [access, setAccess] = useState<'read' | 'act'>('act');
  const { phase, siteReady, note, password, otpCode, otpExpiresAt, loginStage } = demo;
  const fillForm = scenario.id === '03';
  const vaultFocus = scenario.id === '07' || scenario.id === '17';
  const supportsQr = scenario.id === '04' || scenario.id === '15';
  const editable = phase === 'human';
  const showForm = (
    phase === 'waiting'
    || phase === 'human'
    || phase === 'vault_ask'
    || phase === 'schedule_expired'
    || phase === 'chat_vault_login'
    || phase === 'chat_vault_otp'
  ) && !siteReady;
  const firstAccount = accounts.find(acc => acc.host === siteHost);

  useEffect(() => {
    if (!installing) return;
    const timer = window.setTimeout(() => {
      setInstalling(false);
      actions.start('浏览器组件已就绪，正在打开北辰云盘');
    }, 950);
    return () => window.clearTimeout(timer);
  }, [installing, actions]);

  if (phase === 'setup') {
    return (
      <div className="fixture-center">
        <span className="fixture-icon"><Download size={20} aria-hidden="true" /></span>
        <h3>{installing ? '正在准备浏览器组件…' : '首次使用需安装浏览器组件'}</h3>
        <p>
          {installing
            ? '正在下载并初始化内置浏览器，完成后会自动继续当前任务。'
            : '桌面端默认开箱即用；当前环境尚未安装内置浏览器，一键安装后即可自动继续导出账单。'}
        </p>
        {installing ? (
          <div className="install-progress" role="progressbar" aria-valuetext="正在安装">
            <span />
          </div>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => setInstalling(true)}>
            立即安装并继续
          </button>
        )}
      </div>
    );
  }

  if (phase === 'login_error') {
    return (
      <div className="fixture-center">
        <span className="fixture-icon error-icon"><CircleAlert size={22} aria-hidden="true" /></span>
        <h3>登录跳转未成功</h3>
        <p>第三方登录页面返回了异常，你可以回到{siteName}重新登录。</p>
        <button type="button" className="btn btn-primary" onClick={actions.restartLogin}>
          回到{siteName}重新登录
        </button>
      </div>
    );
  }

  if (phase === 'payment_wait' || (scenario.id === '19' && phase === 'human')) {
    const canPay = phase === 'human';
    return (
      <div className="drive">
        <div className="drive-brand">
          <span><CreditCard size={15} aria-hidden="true" /></span>
          <strong>{siteName} · 订单结算</strong>
          <small>安全收银台</small>
        </div>
        <div className="login-area">
          <div className="login-form">
            <div className="login-head">
              <span className="login-icon payment-icon"><CreditCard size={18} aria-hidden="true" /></span>
              <div>
                <h3>确认续费订单</h3>
                <p>北辰企业版 · 1 年期（2026-12 至 2027-12）</p>
              </div>
            </div>
            <div className="payment-summary">
              <div><span>收款方</span><strong>北辰云服务有限公司</strong></div>
              <div><span>应付金额</span><strong className="payment-amount">¥1,280.00</strong></div>
            </div>
            {demo.paymentDone ? (
              <button type="button" className="btn btn-primary btn-full" onClick={actions.handBack}>
                已支付完成，交给助手核实回执
              </button>
            ) : canPay ? (
              <button type="button" className="btn btn-primary btn-full" onClick={actions.confirmPayment}>
                本人确认并支付 ¥1,280.00
              </button>
            ) : (
              <button type="button" className="btn btn-soft btn-full" onClick={actions.take}>
                点击「去核对支付」后由你亲自付款
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (phase === 'upload_confirm' || phase === 'upload_done') {
    return (
      <div className="drive">
        <div className="drive-brand">
          <span><Folder size={15} aria-hidden="true" /></span>
          <strong>{siteName}</strong>
          <small>财务归档目录</small>
        </div>
        <div className="login-area">
          <div className="login-form">
            <div className="login-head">
              <span className="login-icon"><Upload size={18} aria-hidden="true" /></span>
              <div>
                <h3>{phase === 'upload_done' ? '上传已完成' : '等待上传文件'}</h3>
                <p>{phase === 'upload_done' ? '文件已安全存入「财务归档」目录。' : '将在你确认后上传本地文件到当前目录。'}</p>
              </div>
            </div>
            <div className="upload-file-box">
              <FileText size={16} aria-hidden="true" />
              <div>
                <strong>2026年Q4财务对账单.pdf</strong>
                <small>1.4 MB · 目标：drive.beichen.cn</small>
              </div>
              {phase === 'upload_done' ? <Check size={15} className="upload-check" /> : null}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (phase === 'profile_manage') {
    return (
      <div className="vault-manage">
        <div className="vault-manage-head">
          <div>
            <h3>网页登录态设置</h3>
            <p>决定内置浏览器是否保留网站登录状态，可随时按单个网站清理。</p>
          </div>
        </div>
        <div className="vault-manage-list">
          <div className="vault-manage-card">
            <div className="vault-account-title"><strong>登录态保留方式</strong></div>
            <div className="vault-manage-policy">
              <button
                type="button"
                className={`policy-chip${demo.profileMode === 'persist' ? ' is-selected' : ''}`}
                onClick={() => actions.setProfileMode('persist')}
              >
                记住登录态（推荐）
              </button>
              <button
                type="button"
                className={`policy-chip${demo.profileMode === 'temporary' ? ' is-selected' : ''}`}
                onClick={() => actions.setProfileMode('temporary')}
              >
                临时无痕浏览
              </button>
            </div>
            <span className="vault-manage-sub">
              {demo.profileMode === 'persist'
                ? '下次查询或定时任务无需重复登录；你随时可单独清除任意网站。'
                : '每次任务结束后自动清空 Cookie 和登录态，适合一次性敏感查询。'}
            </span>
          </div>
          <div className="vault-manage-card">
            <div className="vault-manage-top profile-site-row">
              <div>
                <div className="vault-account-title"><strong>{siteName}</strong></div>
                <span className="vault-manage-sub">
                  {demo.siteCleared ? '已清除此网站的登录数据' : '已登录 · 上次使用 10 分钟前'}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-soft btn-xs"
                disabled={demo.siteCleared}
                onClick={actions.clearSiteLogin}
              >
                <Trash2 size={12} aria-hidden="true" />
                {demo.siteCleared ? '已清除' : '清除此站登录'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (phase === 'mobile_slider') {
    const isDesktopPreset = demo.mobileViewport === 'desktop';
    return (
      <div className={`drive${isDesktopPreset ? ' is-desktop-preset' : ''}${demo.zoomed ? ' is-zoomed' : ''}`}>
        <div className="drive-brand">
          <span><Folder size={15} aria-hidden="true" /></span>
          <strong>{siteName}</strong>
          <small>{isDesktopPreset ? '桌面网页版' : '移动适配版'}</small>
        </div>
        <div className="login-area">
          <div className="login-form">
            <div className="login-head">
              <span className="login-icon"><SlidersHorizontal size={18} aria-hidden="true" /></span>
              <div>
                <h3>安全滑块验证</h3>
                <p>向右拖动滑块完成验证，通过后助手会自动继续导出账单。</p>
              </div>
            </div>
            <div className={`slider-track${demo.sliderPassed ? ' is-done' : ''}`}>
              <div className="slider-fill" style={{ width: `${demo.sliderValue}%` }}>
                <span className="slider-knob" aria-hidden="true">
                  {demo.sliderPassed ? <Check size={14} /> : <ChevronRight size={15} />}
                </span>
              </div>
              <span className="slider-text">
                {demo.sliderPassed ? '✓ 验证已通过' : '向右滑动完成拼图验证'}
              </span>
              <input
                type="range"
                min={10}
                max={100}
                value={demo.sliderValue}
                disabled={demo.sliderPassed}
                aria-label="拖动完成滑块验证"
                onChange={event => actions.setSliderValue(Number(event.target.value))}
              />
            </div>
            {demo.sliderPassed ? (
              <button type="button" className="btn btn-primary btn-full" onClick={actions.handBack}>
                验证通过，交给助手继续
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (phase === 'secret_collect' || phase === 'secret_filling' || (scenario.id === '26' && (phase === 'approval' || phase === 'completed'))) {
    const filled = phase !== 'secret_collect';
    return (
      <div className="drive">
        <div className="drive-brand">
          <span><Folder size={15} aria-hidden="true" /></span>
          <strong>{siteName} · 新建协作空间</strong>
          <small>多字段敏感表单</small>
        </div>
        <div className="login-area">
          <div className="login-form">
            <div className="login-head">
              <span className="login-icon"><LockKeyhole size={18} aria-hidden="true" /></span>
              <div>
                <h3>创建加密协作空间</h3>
                <p>
                  {phase === 'secret_collect'
                    ? '助手已识别表单必填项，正在聊天内安全采集后再自动填写。'
                    : phase === 'completed'
                      ? '空间已开通，初始密码句柄已在注入后自动销毁。'
                      : '已通过 sequence + secret-ref 句柄完成边界预填，提交单独核对。'}
                </p>
              </div>
            </div>

            {filled && demo.secretRefHandle ? (
              <div className="secret-injected-badge">
                <ShieldCheck size={13} aria-hidden="true" />
                <span>{demo.secretRefHandle} · 同源校验通过并已一次性消费</span>
              </div>
            ) : null}

            <label>
              <span>空间名称</span>
              <input value={filled ? demo.secretSpaceName : ''} readOnly placeholder="等待采集…" />
            </label>
            <label>
              <span>管理员邮箱</span>
              <input value={filled ? demo.secretAdminEmail : ''} readOnly placeholder="等待采集…" />
            </label>
            <label>
              <span>初始访问密码 / 确认密码</span>
              <input type="password" value={filled ? '••••••••••••' : ''} readOnly placeholder="敏感项将由句柄边界注入" />
            </label>
            <button
              type="button"
              data-ag-target="secret-submit"
              className="btn btn-primary btn-full"
              disabled={phase !== 'secret_filling'}
              onClick={actions.advanceSecretApproval}
            >
              {phase === 'completed' ? '✓ 空间已创建' : phase === 'approval' ? '等待你确认提交' : '确认创建空间'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (phase === 'wf_replay' || phase === 'wf_heal') {
    const isHeal = phase === 'wf_heal';
    return (
      <div className="drive">
        <div className="drive-brand">
          <span>{isHeal ? <Wrench size={15} aria-hidden="true" /> : <Zap size={15} aria-hidden="true" />}</span>
          <strong>工作流 · 北辰月度账单汇总</strong>
          <small>{isHeal ? 'LLM 自愈中' : '0 LLM Token'}</small>
        </div>
        <div className="wf-stage">
          <div className="wf-meta-row">
            <span className="wf-chip is-accent">wf_beichen_bills · v{demo.workflowVersion}</span>
            <span className={`wf-chip${isHeal ? ' is-warn' : ' is-success'}`}>
              {isHeal ? 'SELECTOR DRIFT · 自动自愈' : 'CACHE HIT · 0 LLM Token · 1.2s'}
            </span>
            <span className="wf-chip">Site Playbook 命中</span>
          </div>

          {isHeal ? (
            <div className="wf-heal-panel">
              <div className="wf-err-banner">
                <CircleAlert size={14} aria-hidden="true" />
                <span>[VALIDATION_FAILED] 列表选择器 <code>.bill-row</code> 返回 0 项（网页 DOM 已改版）</span>
              </div>
              <div className="wf-diff-box">
                <div className="wf-diff-line is-del">- const rows = await browser.queryDom('.bill-row', fields);</div>
                <div className="wf-diff-line is-add">+ const rows = await browser.queryDom('[data-testid="billing-item"]', fields);</div>
              </div>
              <div className="wf-guard-box">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>安全铁律：遇到登录墙、CAPTCHA、支付拦截或策略阻断时绝不触发自愈，直接交还用户处理。</span>
              </div>
              <button type="button" className="btn btn-primary btn-full" onClick={() => actions.completeWorkflowReplay(true)}>
                验证通过，保存 v2 并交付结果
              </button>
            </div>
          ) : (
            <div className="wf-replay-panel">
              <ol className="wf-steps">
                <li><strong>1. browser.navigate</strong><span>https://{siteHost}/billing (受控 node:vm 沙箱)</span></li>
                <li><strong>2. browser.queryDom</strong><span>读取 2026-11 / 2026-12 结构化账单行</span></li>
                <li><strong>3. validate(expectKeys)</strong><span>校验 month / total / files 非空通过</span></li>
              </ol>
              <pre className="wf-json">{`{
  "workflow": "wf_beichen_bills@v${demo.workflowVersion}",
  "llmTokensUsed": 0,
  "bills": [
    { "month": "2026-11", "total": "¥348.00" },
    { "month": "2026-12", "total": "¥420.00" }
  ]
}`}</pre>
              <div className="wf-actions">
                <button type="button" className="btn btn-primary" onClick={() => actions.completeWorkflowReplay(false)}>
                  交付结果
                </button>
                <button type="button" className="btn btn-soft" onClick={actions.triggerWorkflowHeal}>
                  模拟页面改版
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`drive${demo.zoomed ? ' is-zoomed' : ''}`}>
      <div className="drive-brand">
        <span><Folder size={15} aria-hidden="true" /></span>
        <strong>{siteName}</strong>
        <small>企业财务空间</small>
      </div>

      {showForm ? (
        <div className="login-area">
          {loginStage === 'totp' && (editable || phase === 'chat_vault_otp') ? (
            <form
              className="login-form"
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                if (otpCode.trim()) actions.prepareSite('二次验证已通过，可交给助手继续');
              }}
            >
              <div className="login-head">
                <span className="login-icon"><ShieldCheck size={18} aria-hidden="true" /></span>
                <div>
                  <h3>输入 2FA 动态验证码</h3>
                  <p>已验证账号 {note || 'finance@beichen.cn'}，请输入 6 位动态码。</p>
                </div>
              </div>

              {firstAccount?.hasTotp ? (
                <div className="vault-bar">
                  <div className="vault-bar-info">
                    <KeyRound size={14} aria-hidden="true" />
                    <span>{otpExpiresAt ? <OtpCountdown until={otpExpiresAt} /> : '密码本可一键填入 2FA 动态码'}</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-soft btn-xs"
                    onClick={() => actions.requestVaultFill(firstAccount, true)}
                  >
                    填入动态码
                  </button>
                </div>
              ) : null}

              <label>
                <span>6 位动态验证码</span>
                <input
                  value={otpCode}
                  onChange={e => actions.setOtpCode(e.target.value)}
                  placeholder="例如：482 916"
                  required
                />
              </label>

              <button type="submit" className="btn btn-primary btn-full">
                确认验证并登录
              </button>
            </form>
          ) : (
            <form
              className="login-form"
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                if (!editable) return;
                if (vaultFocus && !fillForm) {
                  actions.enterTotpStage();
                } else {
                  actions.prepareSite(fillForm ? '导出用途已提交，可交给助手继续' : '已登录北辰云盘，可交给助手继续');
                }
              }}
            >
              <div className="login-head">
                <span className="login-icon">
                  {fillForm ? <FilePenLine size={18} aria-hidden="true" /> : <LockKeyhole size={18} aria-hidden="true" />}
                </span>
                <div>
                  <h3>{fillForm ? '填写导出用途' : `登录${siteName}`}</h3>
                  <p>{fillForm ? '补充本次账单导出说明后提交。' : '请登录账号以查看企业财务账单。'}</p>
                </div>
              </div>

              {vaultFocus && editable && firstAccount && !isMobileView ? (
                <div className="vault-bar">
                  <div className="vault-bar-info">
                    <KeyRound size={14} aria-hidden="true" />
                    <span>{demo.accountFilled ? '已从密码本填入账号和密码' : '发现 2 个已保存的北辰云盘账号'}</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-soft btn-xs"
                    onClick={() => actions.toggleVault(!demo.vaultOpen, 'list')}
                  >
                    {demo.vaultOpen ? '收起' : '打开密码本'}
                  </button>
                </div>
              ) : null}

              <label>
                <span>{fillForm ? '导出用途' : '工作邮箱'}</span>
                <input
                  value={note}
                  onChange={event => actions.setNote(event.target.value)}
                  disabled={!editable}
                  required={fillForm}
                  placeholder={fillForm ? '例如：12 月财务对账' : 'name@company.cn'}
                />
              </label>

              {!fillForm && (vaultFocus || editable) ? (
                <label>
                  <span>密码</span>
                  <input
                    type="password"
                    value={password}
                    onChange={event => actions.setPassword(event.target.value)}
                    disabled={!editable}
                    placeholder="输入登录密码"
                  />
                </label>
              ) : null}

              {editable ? (
                <button type="submit" className="btn btn-primary btn-full">
                  {fillForm ? '提交并进入账单' : vaultFocus ? '下一步（二次验证）' : '登录'}
                </button>
              ) : (
                <div className="waiting-actions">
                  <button type="button" className="btn btn-soft btn-full" onClick={actions.take}>
                    {fillForm ? '点击这里开始填写' : '点击这里开始登录'}
                  </button>
                  {supportsQr ? (
                    <button
                      type="button"
                      className="btn btn-soft btn-full"
                      onClick={() => actions.prepareSite('手机扫码已完成，点击「已扫码，继续」即可续跑')}
                    >
                      <QrCode size={14} aria-hidden="true" />
                      用手机扫码登录
                    </button>
                  ) : null}
                </div>
              )}
            </form>
          )}
        </div>
      ) : (
        <DriveFiles
          activeRow={phase === 'running' || phase === 'snapshot' || phase === 'resuming' ? frame % 3 : -1}
          compact={isMobileView}
        />
      )}

      {phase === 'grant' ? (
        <div className="grant-bar">
          <div className="grant-bar-left">
            <span className="grant-label">允许助手</span>
            <div className="segmented" role="group" aria-label="协助权限">
              <button
                type="button"
                className="segment"
                aria-pressed={access === 'read'}
                onClick={() => setAccess('read')}
              >
                仅查看
              </button>
              <button
                type="button"
                className="segment"
                aria-pressed={access === 'act'}
                onClick={() => setAccess('act')}
              >
                允许操作
              </button>
            </div>
          </div>
          <button
            className="btn btn-primary"
            type="button"
            onClick={() => actions.start(access === 'read' ? '已允许助手查看当前网页' : '已允许助手操作当前网页')}
          >
            开始协助
          </button>
        </div>
      ) : null}
    </div>
  );
}

function AnchoredApprovalPill({
  operation,
  destination,
  question,
  impact,
  targetRect,
  viewportHeight,
  onApprove,
  onDeny,
}: {
  operation: string;
  destination: string;
  question: string;
  impact?: string;
  targetRect?: TargetRect | null;
  viewportHeight?: number;
  onApprove: () => void;
  onDeny: () => void;
}) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    setArmed(false);
    const timer = window.setTimeout(() => setArmed(true), 350);
    return () => window.clearTimeout(timer);
  }, [operation, destination]);

  // Anchor card cleanly ABOVE targetRect when target sits in the lower viewport so the target button stays 100% visible.
  const pillStyle = targetRect && viewportHeight && targetRect.top > 180
    ? { bottom: `${Math.max(14, viewportHeight - targetRect.top + 10)}px` }
    : undefined;

  return (
    <div
      className="ag-approval-wrap"
      onPointerDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
    >
      {targetRect ? (
        <div
          className="ag-approval-rect"
          aria-hidden="true"
          style={{
            left: `${targetRect.left}px`,
            top: `${targetRect.top}px`,
            width: `${targetRect.width}px`,
            height: `${targetRect.height}px`,
          }}
        />
      ) : null}
      <div className="ag-approval-pill" style={pillStyle} role="dialog" aria-label="浏览器操作审批">
        <div className="ag-approval-head">
          <ShieldAlert size={14} className="ag-approval-ic" aria-hidden="true" />
          <strong>{operation}</strong>
          <span className="ag-approval-host">{destination}</span>
        </div>
        <p className="ag-approval-question">{question}</p>
        {impact ? <pre className="ag-approval-impact">{impact}</pre> : null}
        <div className="ag-approval-actions">
          <span className="ag-approval-arm">{armed ? '单次授权 · 核验目标未变更' : '防误触武装中…'}</span>
          <div className="ag-approval-btns">
            <button type="button" className="btn btn-soft btn-xs" disabled={!armed} onClick={onDeny}>
              拒绝
            </button>
            <button type="button" className="btn btn-primary btn-xs" disabled={!armed} onClick={onApprove}>
              允许一次
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function BrowserPane({
  scenario,
  demo,
  privacy,
  frame,
  accounts,
  audit,
  isMobileView,
  actions,
}: {
  scenario: Scenario;
  demo: Demo;
  privacy: boolean;
  frame: number;
  accounts: VaultAccount[];
  audit: VaultAuditItem[];
  isMobileView: boolean;
  actions: Actions;
}) {
  const { phase } = demo;
  const viewportRef = useRef<HTMLDivElement>(null);
  const isChrome = scenario.source === 'Chrome' || demo.sourceOverride === 'Chrome';
  const isMotionShowcase = scenario.id === '23' || scenario.id === '24';
  const sourceLabel = isChrome ? `电脑 Chrome · ${siteName}` : siteName;
  const managed = activePhases.includes(phase);
  const showAddress = !privacy && phase !== 'setup' && phase !== 'vault_manage' && phase !== 'mobile_bg' && phase !== 'profile_manage';
  const showVaultTrigger = !privacy && phase === 'human' && !demo.siteReady && scenario.id !== '03' && !isMotionShowcase;
  const siteAccounts = accounts.filter(acc => acc.host === siteHost);
  const firstAccount = siteAccounts[0];

  // Antigravity overlay & motion showcase state
  const [motionPaused, setMotionPaused] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [viewportTick, setViewportTick] = useState(0);
  const [escArmed, setEscArmed] = useState(false);
  const lastEscAtRef = useRef(0);
  const escTimerRef = useRef<number | undefined>(undefined);
  const directTakeDownRef = useRef<{ x: number; y: number } | null>(null);
  const [motionStep, setMotionStep] = useState(0);
  const [showcase, setShowcase] = useState<ShowcaseState>({
    filterText: '2026',
    typing: false,
    checked: [false, false],
    exported: false,
    pressedTarget: null,
  });
  const [targetRect, setTargetRect] = useState<TargetRect | null>(null);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null);
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number } | null>(null);
  const [clicking, setClicking] = useState(false);

  const overlayMode: OverlayMode = privacy
    || phase === 'human'
    || phase === 'setup'
    || phase === 'vault_manage'
    || phase === 'profile_manage'
    || phase === 'mobile_bg'
    || phase === 'login_error'
    || phase === 'grant'
    || phase === 'wf_replay'
    || phase === 'wf_heal'
    || terminalPhases.includes(phase)
    ? 'off'
    : phase === 'ag_thinking'
      ? 'thinking'
      : phase === 'ag_acting' || phase === 'running' || phase === 'resuming' || phase === 'secret_filling'
        ? 'acting'
        : phase === 'ag_waiting'
          || phase === 'waiting'
          || phase === 'approval'
          || phase === 'vault_ask'
          || phase === 'payment_wait'
          || phase === 'mobile_slider'
          || phase === 'upload_confirm'
          || phase === 'schedule_expired'
          || phase === 'chat_vault_login'
          || phase === 'chat_vault_otp'
          || phase === 'secret_collect'
          ? 'waiting'
          : 'off';

  const measureTarget = useCallback((key: string): { rect: TargetRect; cursor: { x: number; y: number } } | null => {
    const root = viewportRef.current;
    if (!root) return null;
    const el = root.querySelector<HTMLElement>(`[data-ag-target="${key}"]`);
    if (!el) return null;
    const rootRect = root.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    if (elRect.width === 0 || elRect.height === 0) return null;
    const rect: TargetRect = {
      left: Math.round(elRect.left - rootRect.left),
      top: Math.round(elRect.top - rootRect.top),
      width: Math.round(elRect.width),
      height: Math.round(elRect.height),
    };
    const cursor = {
      x: Math.round(rect.left + Math.min(rect.width * 0.62, rect.width - 18)),
      y: Math.round(rect.top + rect.height * 0.54),
    };
    return { rect, cursor };
  }, []);

  useEffect(() => {
    const root = viewportRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setViewportTick(t => t + 1));
    ro.observe(root);
    return () => ro.disconnect();
  }, [fullscreen, isMobileView, phase]);

  // Reset showcase state whenever scenario or phase changes
  useEffect(() => {
    setMotionPaused(false);
    setMotionStep(0);
    setClicking(false);
    setRipple(null);
    if (isMotionShowcase) {
      if (phase === 'ag_acting') {
        setShowcase({ filterText: '', typing: false, checked: [false, false], exported: false, pressedTarget: null });
      } else if (phase === 'approval') {
        setShowcase({ filterText: '2026', typing: false, checked: [true, true], exported: false, pressedTarget: null });
      } else if (phase === 'ag_waiting' || phase === 'human') {
        setShowcase({ filterText: '2026', typing: false, checked: [true, false], exported: false, pressedTarget: null });
      } else {
        setShowcase({ filterText: '2026', typing: false, checked: [false, false], exported: false, pressedTarget: null });
      }
    }
  }, [scenario.id, phase, isMotionShowcase]);

  // Thinking phase stays calm: steady blue edge border only, no fake wandering cursor.
  useLayoutEffect(() => {
    if (overlayMode !== 'thinking') return;
    setTargetRect(null);
    setCursorPos(null);
  }, [overlayMode]);

  // Acting phase choreography for Scenario 23
  const showcaseTargets: { key: ShowcaseTarget; badge: string; pill: string }[] = [
    { key: 'search', badge: '输入', pill: '输入筛选条件 2026' },
    { key: 'row-1', badge: '勾选', pill: '勾选 11 月账单.csv' },
    { key: 'row-2', badge: '勾选', pill: '勾选 12 月账单.csv' },
    { key: 'export', badge: '点击', pill: '点击导出所选账单' },
  ];

  useEffect(() => {
    if (!isMotionShowcase || phase !== 'ag_acting' || motionPaused) return;
    const stepMs = motionStep === 0 ? 2250 : motionStep === 3 ? 2350 : 1750;
    const timer = window.setTimeout(() => {
      setMotionStep(curr => (curr + 1) % 4);
    }, stepMs);
    return () => window.clearTimeout(timer);
  }, [isMotionShowcase, phase, motionPaused, motionStep]);

  useEffect(() => {
    if (!isMotionShowcase || phase !== 'ag_acting') return;
    const current = showcaseTargets[motionStep % 4];
    const timers: number[] = [];

    // Move cursor + highlight bounding box immediately
    const syncRect = () => {
      const m = measureTarget(current.key);
      if (m) {
        setTargetRect(m.rect);
        setCursorPos(m.cursor);
      }
      return m;
    };
    const initial = syncRect();
    if (!initial) {
      timers.push(window.setTimeout(syncRect, 60));
    }

    // Fire restrained click ripple + page effect right after the 180ms pointer glides in (~220ms)
    timers.push(window.setTimeout(() => {
      const latest = syncRect();
      if (latest) {
        setRipple({ x: latest.cursor.x, y: latest.cursor.y, id: Date.now() });
      }
      setClicking(true);
      setShowcase(prev => ({ ...prev, pressedTarget: current.key }));

      timers.push(window.setTimeout(() => {
        setClicking(false);
        setShowcase(prev => ({ ...prev, pressedTarget: null }));
      }, 180));

      if (current.key === 'search') {
        setShowcase({ filterText: '', typing: true, checked: [false, false], exported: false, pressedTarget: 'search' });
        const chars = '2026';
        for (let i = 1; i <= chars.length; i += 1) {
          timers.push(window.setTimeout(() => {
            setShowcase(prev => ({
              ...prev,
              filterText: chars.slice(0, i),
              typing: i < chars.length,
            }));
          }, i * 170));
        }
      } else if (current.key === 'row-1') {
        setShowcase(prev => ({ ...prev, filterText: '2026', typing: false, checked: [true, false], exported: false }));
      } else if (current.key === 'row-2') {
        setShowcase(prev => ({ ...prev, filterText: '2026', typing: false, checked: [true, true], exported: false }));
      } else if (current.key === 'export') {
        setShowcase(prev => ({ ...prev, filterText: '2026', typing: false, checked: [true, true], exported: true }));
      }
    }, 220));

    return () => {
      timers.forEach(t => window.clearTimeout(t));
    };
  }, [isMotionShowcase, phase, motionStep, isMobileView, measureTarget]);

  // Keep target box & cursor aligned when viewport resizes (e.g. toggling fullscreen) without replaying click animations.
  useLayoutEffect(() => {
    if (!isMotionShowcase || phase !== 'ag_acting') return;
    const current = showcaseTargets[motionStep % 4];
    const m = measureTarget(current.key);
    if (m) {
      setTargetRect(m.rect);
      setCursorPos(m.cursor);
    }
  }, [fullscreen, isMotionShowcase, measureTarget, motionStep, phase, viewportTick]);

  // Standard running / resuming scenarios: measure active DriveFiles row synced with `frame`
  useEffect(() => {
    if (isMotionShowcase || overlayMode !== 'acting') return;
    const key = `row-${frame % 3}`;
    const timers: number[] = [];
    const sync = () => {
      const m = measureTarget(key);
      if (m) {
        setTargetRect(m.rect);
        setCursorPos(m.cursor);
      }
      return m;
    };
    const measured = sync();
    if (!measured) {
      timers.push(window.setTimeout(sync, 60));
    }
    timers.push(window.setTimeout(() => {
      const latest = sync();
      if (latest) {
        setRipple({ x: latest.cursor.x, y: latest.cursor.y, id: Date.now() });
        setClicking(true);
        timers.push(window.setTimeout(() => setClicking(false), 240));
      }
    }, 480));
    return () => {
      timers.forEach(t => window.clearTimeout(t));
    };
  }, [isMotionShowcase, overlayMode, frame, isMobileView, phase, measureTarget, fullscreen, viewportTick]);

  // Clear target box when not acting (except approval on motion showcase, which anchors onto the real Export button)
  useEffect(() => {
    if (phase === 'approval') {
      const targetKey = scenario.id === '26' ? 'secret-submit' : isMotionShowcase ? 'export' : 'row-2';
      const sync = () => {
        const m = measureTarget(targetKey);
        if (m) setTargetRect(m.rect);
      };
      sync();
      const timer = window.setTimeout(sync, 60);
      setClicking(false);
      setRipple(null);
      return () => window.clearTimeout(timer);
    }
    if (overlayMode !== 'acting') {
      setTargetRect(null);
      setClicking(false);
    }
    if (overlayMode === 'off' || overlayMode === 'waiting') {
      setRipple(null);
    }
  }, [isMotionShowcase, measureTarget, overlayMode, phase, fullscreen, viewportTick, scenario.id]);

  const activeTargetMeta = isMotionShowcase
    ? showcaseTargets[motionStep % 4]
    : [
      { key: 'row-0', badge: '查看', pill: '查看 2026 年账单' },
      { key: 'row-1', badge: '读取', pill: '读取 11 月账单.csv' },
      { key: 'row-2', badge: '读取', pill: '读取 12 月账单.csv' },
    ][frame % 3];

  const overlayPillText = overlayMode === 'waiting'
    ? (isMotionShowcase ? '等待你核对筛选条件' : '等待你完成操作')
    : overlayMode === 'acting'
      ? activeTargetMeta.pill
      : '';

  const handleJumpTarget = (target: ShowcaseTarget) => {
    const idx = showcaseTargets.findIndex(item => item.key === target);
    if (idx >= 0) setMotionStep(idx);
  };

  const headingLabel = privacy
    ? '画面已保护'
    : phase === 'running'
      ? '助手正在浏览'
      : phase === 'waiting'
        ? '等待你操作'
        : phase === 'human'
          ? '由你操作中'
          : phase === 'approval'
            ? '等待你确认'
            : phase === 'snapshot'
              ? '网络较慢 · 低频截图'
              : phaseLabels[phase];

  const canDirectTakeover = Boolean(
    !privacy
    && !isChrome
    && !isMobileView
    && (phase === 'running' || phase === 'ag_thinking' || phase === 'ag_acting' || phase === 'ag_waiting'),
  );

  useEffect(() => {
    if (phase === 'stopped' || phase === 'completed' || phase === 'denied' || privacy) {
      setFullscreen(false);
    }
  }, [phase, privacy]);

  useEffect(() => {
    const clearArm = () => {
      lastEscAtRef.current = 0;
      setEscArmed(false);
      if (escTimerRef.current !== undefined) {
        window.clearTimeout(escTimerRef.current);
        escTimerRef.current = undefined;
      }
    };
    const eligible = Boolean(
      !privacy
      && !isMobileView
      && (phase === 'running' || phase === 'resuming' || phase === 'ag_thinking' || phase === 'ag_acting' || phase === 'ag_waiting' || phase === 'waiting'),
    );
    if (!eligible) {
      clearArm();
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        if (lastEscAtRef.current) clearArm();
        return;
      }
      if (event.key !== 'Escape') {
        if (lastEscAtRef.current) clearArm();
        return;
      }
      if (fullscreen) {
        event.preventDefault();
        clearArm();
        setFullscreen(false);
        return;
      }
      const now = Date.now();
      const elapsed = now - lastEscAtRef.current;
      if (lastEscAtRef.current > 0 && elapsed < 80) return;
      if (lastEscAtRef.current > 0 && elapsed <= 1000) {
        event.preventDefault();
        clearArm();
        actions.stop();
        return;
      }
      lastEscAtRef.current = now;
      setEscArmed(true);
      if (escTimerRef.current !== undefined) window.clearTimeout(escTimerRef.current);
      escTimerRef.current = window.setTimeout(clearArm, 1000);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      clearArm();
    };
  }, [actions, fullscreen, isMobileView, phase, privacy]);

  return (
    <section className={`browser-pane${fullscreen ? ' is-fullscreen' : ''}`} aria-label="网页画面">
      <div className="pane-heading browser-heading">
        <div className="browser-status-wrap">
          <div className="browser-status-line">
            <StatusDot phase={phase} muted={privacy} />
            <strong>{headingLabel}</strong>
          </div>
          <span className="browser-status-sub">
            {privacy
              ? '另一台设备正在操作'
              : phase === 'human'
                ? (isMobileView ? '已开启防截屏保护' : '助手已暂停')
                : sourceLabel}
          </span>
        </div>

        <div className="browser-actions">
          {isMotionShowcase && phase === 'ag_acting' && !privacy ? (
            <button
              type="button"
              className="btn btn-soft btn-xs"
              aria-label={motionPaused ? '继续演示动效' : '暂停演示动效'}
              onClick={() => setMotionPaused(p => !p)}
            >
              {motionPaused ? <Play size={11} aria-hidden="true" /> : <Pause size={11} aria-hidden="true" />}
              <span>{motionPaused ? '继续' : '暂停'}</span>
            </button>
          ) : null}

          {showVaultTrigger ? (
            <button
              type="button"
              className={`btn btn-xs ${demo.loginStage === 'totp' ? 'btn-primary' : 'btn-soft'}`}
              onClick={() => actions.toggleVault(!demo.vaultOpen, 'list')}
            >
              <KeyRound size={13} aria-hidden="true" />
              <span>{demo.loginStage === 'totp' ? '填入 2FA' : `密码本 · ${siteAccounts.length}`}</span>
            </button>
          ) : null}

          {!privacy && phase === 'human' ? (
            <button className="btn btn-primary btn-xs" type="button" onClick={actions.handBack}>
              {isMobileView ? '交给助手' : '交给助手继续'}
            </button>
          ) : null}

          {!privacy && (phase === 'running' || phase === 'waiting' || phase === 'ag_thinking' || phase === 'ag_acting' || phase === 'ag_waiting') && !isChrome ? (
            <button className="btn btn-soft btn-xs" type="button" onClick={actions.take}>
              我来操作
            </button>
          ) : null}

          {managed && !privacy && !isMobileView ? (
            <button
              className="btn btn-ghost-danger btn-xs"
              aria-label="停止任务"
              title="停止任务"
              type="button"
              onClick={actions.stop}
            >
              <Square size={9} fill="currentColor" aria-hidden="true" />
              <span>停止</span>
            </button>
          ) : null}

          {!isMobileView ? (
            <button
              className="icon-btn"
              aria-label="收起网页画面"
              title="收起画面（不会中断任务）"
              type="button"
              onClick={actions.close}
            >
              <X size={16} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {privacy ? (
        <div className="privacy-view">
          <span className="privacy-icon"><ShieldCheck size={24} aria-hidden="true" /></span>
          <h3>画面已自动隐藏</h3>
          <p>另一台设备正在输入或操作。为保护账号与隐私，完成后这里会自动恢复显示。</p>
        </div>
      ) : phase === 'mobile_bg' ? (
        <div className="privacy-view">
          <span className="privacy-icon"><EyeOff size={24} aria-hidden="true" /></span>
          <h3>应用已切到后台</h3>
          <p>系统已自动模糊画面、开启防截屏保护并暂停输入控制，防止切换应用时泄露密码。</p>
          <button type="button" className="btn btn-primary" onClick={actions.returnFromBackground}>
            回到前台继续操作
          </button>
        </div>
      ) : phase === 'vault_manage' ? (
        <div className="browser-viewport">
          <VaultManageView demo={demo} accounts={accounts} audit={audit} actions={actions} />
        </div>
      ) : (
        <>
          {showAddress ? (
            <div className="address">
              <ArrowLeft size={13} aria-hidden="true" />
              <RotateCcw size={12} aria-hidden="true" />
              <span>
                <LockKeyhole size={12} aria-hidden="true" />
                {siteHost}{phase === 'login_error' ? '/login/callback' : scenario.id === '26' ? '/spaces/new' : '/billing'}
              </span>
              {!isMobileView ? (
                <button
                  type="button"
                  className="address-fullscreen-btn"
                  aria-label={fullscreen ? '退出全屏' : '全屏查看'}
                  title={fullscreen ? '退出全屏' : '全屏查看'}
                  onClick={() => setFullscreen(current => !current)}
                >
                  {fullscreen ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
                </button>
              ) : null}
              {isMobileView && (phase === 'mobile_slider' || phase === 'human') ? (
                <div className="mobile-view-tools">
                  <button
                    type="button"
                    className={`mini-tool-btn${demo.mobileViewport === 'desktop' ? ' is-active' : ''}`}
                    title="切换手机/桌面网页视图"
                    onClick={() => actions.setMobileViewport(demo.mobileViewport === 'mobile' ? 'desktop' : 'mobile')}
                  >
                    {demo.mobileViewport === 'mobile' ? <Monitor size={12} /> : <Smartphone size={12} />}
                    <span>{demo.mobileViewport === 'mobile' ? '桌面版' : '手机版'}</span>
                  </button>
                  <button
                    type="button"
                    className={`mini-tool-btn${demo.zoomed ? ' is-active' : ''}`}
                    title="放大网页便于点击"
                    onClick={actions.toggleZoom}
                  >
                    <ZoomIn size={12} />
                    <span>{demo.zoomed ? '1.5×' : '1×'}</span>
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {phase === 'snapshot' ? (
            <div className="media-notice">
              <WifiOff size={14} aria-hidden="true" />
              <span>当前网络较慢，已切换为低频截图，任务仍在继续</span>
              <button type="button" className="btn-link" onClick={actions.resumeVideo}>
                切回流畅画面
              </button>
            </div>
          ) : null}

          {phase === 'resuming' ? (
            <div className="media-notice media-notice-info" role="status">
              正在查看页面变化并继续导出…
            </div>
          ) : null}

          <div
            className={`browser-viewport${canDirectTakeover ? ' can-direct-takeover' : ''}`}
            ref={viewportRef}
            onPointerDown={(event) => {
              if (!canDirectTakeover || event.button !== 0) return;
              const target = event.target as HTMLElement | null;
              if (target?.closest('button, a, input, textarea, select, [role="dialog"]')) return;
              directTakeDownRef.current = { x: event.clientX, y: event.clientY };
            }}
            onPointerUp={(event) => {
              const down = directTakeDownRef.current;
              directTakeDownRef.current = null;
              if (!down || !canDirectTakeover || event.button !== 0) return;
              if (Math.hypot(event.clientX - down.x, event.clientY - down.y) <= 12) {
                actions.take();
              }
            }}
            onPointerCancel={() => { directTakeDownRef.current = null; }}
          >
            {isMotionShowcase && (phase === 'ag_thinking' || phase === 'ag_acting' || phase === 'ag_waiting' || phase === 'approval' || phase === 'human') ? (
              <AntigravityBillingPage
                phase={phase}
                compact={isMobileView}
                showcase={showcase}
                onManualSearch={filterText => setShowcase(prev => ({ ...prev, filterText }))}
                onManualToggle={index => setShowcase(prev => {
                  const next: [boolean, boolean] = [...prev.checked] as [boolean, boolean];
                  next[index] = !next[index];
                  return { ...prev, checked: next, exported: false };
                })}
                onManualExport={() => setShowcase(prev => ({ ...prev, exported: true }))}
                onJumpTarget={handleJumpTarget}
              />
            ) : (
              <SiteContent
                key={scenario.id + ':' + phase}
                scenario={scenario}
                demo={demo}
                frame={frame}
                accounts={accounts}
                isMobileView={isMobileView}
                actions={actions}
              />
            )}

            <AgentPageOverlay
              mode={overlayMode}
              targetRect={targetRect}
              cursorPos={cursorPos}
              flipPillLeft={Boolean(cursorPos && viewportRef.current && cursorPos.x > viewportRef.current.clientWidth * 0.56)}
              pillText={overlayPillText}
              ripple={ripple}
              clicking={clicking}
              showWaitingChip={isMotionShowcase && phase !== 'approval'}
              compact={isMobileView}
            />

            {phase === 'approval' || phase === 'upload_confirm' ? (
              <AnchoredApprovalPill
                operation={phase === 'upload_confirm' ? '上传文件' : scenario.id === '26' ? '创建协作空间' : '提交表单'}
                destination={`${siteHost}/${phase === 'upload_confirm' ? 'archive/upload' : scenario.id === '26' ? 'spaces/new' : 'billing/export'}`}
                question={phase === 'upload_confirm'
                  ? '允许将《2026年Q4财务对账单.pdf》上传到北辰云盘吗？'
                  : scenario.id === '26'
                    ? `允许提交创建「${demo.secretSpaceName}」吗？（初始密码已通过一次性句柄填入）`
                    : '允许在北辰云盘提交批量导出请求吗？'}
                impact={phase === 'upload_confirm'
                  ? '2026年Q4财务对账单.pdf (1.4 MB)'
                  : scenario.id === '26'
                    ? `space: ${demo.secretSpaceName}\nadmin: ${demo.secretAdminEmail}\npassword: [secret-ref 已隐藏]`
                    : 'months: 2026-11, 2026-12\nformat: csv'}
                targetRect={targetRect}
                viewportHeight={viewportRef.current?.clientHeight}
                onApprove={() => (phase === 'upload_confirm' ? actions.approveUpload(true) : actions.approve(true))}
                onDeny={() => (phase === 'upload_confirm' ? actions.approveUpload(false) : actions.approve(false))}
              />
            ) : null}

            {escArmed ? (
              <div className="ag-esc-pill" role="status">
                再按一次 Esc 立即停止任务
              </div>
            ) : null}

            {canDirectTakeover && !fullscreen && !escArmed && !(isMotionShowcase && phase === 'ag_waiting') ? (
              <div className="ag-takeover-hint" aria-hidden="true">
                点击画面直接接管 · 双击 Esc 急停
              </div>
            ) : null}

            {fullscreen ? (
              <div
                className="ag-fullscreen-dock"
                onPointerDown={event => event.stopPropagation()}
                onClick={event => event.stopPropagation()}
              >
                <button type="button" className="ag-dock-btn ag-dock-btn-stop" onClick={actions.stop}>
                  <Square size={9} fill="currentColor" />
                  <span>停止</span>
                </button>
                {phase === 'human' ? (
                  <button type="button" className="ag-dock-btn ag-dock-btn-primary" onClick={actions.handBack}>
                    交给助手继续
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ag-dock-btn"
                    disabled={phase === 'approval' || phase === 'upload_confirm'}
                    onClick={actions.take}
                  >
                    我来操作
                  </button>
                )}
                <button
                  type="button"
                  className="ag-dock-btn"
                  aria-label="退出全屏"
                  onClick={() => setFullscreen(false)}
                >
                  <Minimize2 size={11} />
                  <span>退出全屏</span>
                </button>
              </div>
            ) : null}

            {demo.vaultOpen && showVaultTrigger ? (
              <VaultOverlay
                demo={demo}
                accounts={accounts}
                audit={audit}
                isMobileView={isMobileView}
                actions={actions}
              />
            ) : null}

            {demo.biometric ? (
              <div className="biometric-scrim" role="dialog" aria-label="生物识别验证">
                <div className="biometric-card">
                  <span className="biometric-icon"><ScanFace size={26} aria-hidden="true" /></span>
                  <strong>{demo.biometric.otp ? '面容验证以填入 2FA' : '面容验证以填入账号密码'}</strong>
                  <p>{demo.biometric.account.label} · {siteName}</p>
                  <div className="biometric-actions">
                    <button type="button" className="btn btn-primary" onClick={() => actions.confirmBiometric(true)}>
                      验证通过
                    </button>
                    <button type="button" className="btn btn-soft" onClick={() => actions.confirmBiometric(false)}>
                      取消
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {isMobileView && showVaultTrigger && firstAccount && !demo.vaultOpen && !demo.biometric ? (
            <div className="mobile-kbd-bar">
              <button
                type="button"
                className="kbd-quick-pill"
                onClick={() => actions.requestVaultFill(firstAccount, demo.loginStage === 'totp')}
              >
                <KeyRound size={12} aria-hidden="true" />
                <span>
                  {demo.loginStage === 'totp'
                    ? '快捷填入 2FA 动态码'
                    : `快捷填入 ${firstAccount.username}`}
                </span>
              </button>
              <button
                type="button"
                className="btn btn-soft btn-xs"
                onClick={() => actions.toggleVault(true, 'list')}
              >
                更多账号
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function App() {
  const [scenario, setScenario] = useState(() => scenarios.find(item => item.id === '04')!);
  const [demo, setDemo] = useState(() => createDemo(scenario));
  const [accounts, setAccounts] = useState<VaultAccount[]>(initialVaultAccounts);
  const [audit, setAudit] = useState<VaultAuditItem[]>(initialVaultAudit);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [frame, setFrame] = useState(0);

  const isMobileView = device === 'mobile';
  const privacy = demo.phase === 'human' && demo.viewer === 'other';
  const showDeviceSwitch = Boolean(scenario.showDeviceSwitch || (demo.phase === 'human' && !isMobileView));

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  useEffect(() => {
    if (
      demo.phase !== 'running'
      && demo.phase !== 'snapshot'
      && demo.phase !== 'resuming'
      && demo.phase !== 'ag_thinking'
      && demo.phase !== 'ag_acting'
    ) return;
    const intervalMs = demo.phase === 'snapshot' ? 2800 : 1800;
    const id = window.setInterval(() => setFrame(current => (current + 1) % 3), intervalMs);
    return () => window.clearInterval(id);
  }, [demo.phase]);

  useEffect(() => {
    if (demo.phase !== 'resuming') return;
    const timer = window.setTimeout(() => {
      setDemo(current => {
        if (current.phase !== 'resuming') return current;
        if (!current.siteReady) return withPhase(current, 'waiting', '页面尚未完成登录，请完成后再继续');
        if (scenario.id === '21') {
          return { ...withPhase(current, 'upload_done', '文件已上传到北辰云盘财务归档'), surface: 'chat' };
        }
        const nextPhase: Phase = scenario.result === 'partial' ? 'partial' : 'completed';
        const delivered = scenario.result === 'read' ? 0 : nextPhase === 'partial' ? 1 : 2;
        return {
          ...withPhase(current, nextPhase, nextPhase === 'completed' ? '任务已完成，结果已整理在聊天中' : '已导出 1 份，1 份下载中断'),
          delivered,
          surface: 'chat',
        };
      });
    }, 850);
    return () => window.clearTimeout(timer);
  }, [demo.phase, scenario]);

  function addAudit(action: string, site: string, detail: string) {
    setAudit(current => [{ id: `au-${Date.now()}`, time: '刚刚', action, site, detail }, ...current]);
  }

  function applyVaultFill(account: VaultAccount, otp: boolean) {
    if (otp) {
      const expires = Date.now() + 30_000;
      addAudit('填入 2FA 动态码', account.site, `${account.label} · 6 位验证码（未进入聊天记录）`);
      setDemo(current => ({
        ...current,
        loginStage: 'totp',
        otpCode: '482 916',
        otpExpiresAt: expires,
        vaultOpen: false,
        biometric: null,
        vaultNotice: '已填入 2FA 动态码',
        feedback: '已填入 6 位动态码，约 30 秒内有效',
      }));
    } else {
      addAudit('填入账号密码', account.site, `${account.label} (${account.username})`);
      setDemo(current => ({
        ...current,
        note: account.username,
        password: '••••••••••••',
        accountFilled: true,
        vaultOpen: false,
        biometric: null,
        vaultNotice: `已填入 ${account.label}`,
        feedback: `已从密码本填入「${account.label}」，请在网页确认登录`,
      }));
    }
  }

  function selectScenario(next: Scenario) {
    setScenario(next);
    setDemo(createDemo(next));
    setDevice(next.mobile ? 'mobile' : 'desktop');
  }

  function jumpToStep(step: JourneyStep) {
    setDemo(createDemo(scenario, step.phase, {
      viewer: step.viewer,
      vaultView: step.vaultView,
      surface: step.surface,
      mobileViewport: step.mobileViewport,
      sourceOverride: step.sourceOverride,
    }));
  }

  const actions: Actions = {
    show: () => setDemo(current => ({ ...current, paneOpen: true, surface: 'browser', feedback: '' })),
    close: () => setDemo(current => ({
      ...(current.phase === 'human' && current.viewer === 'owner'
        ? withPhase(current, 'waiting', '已收起画面，随时可以回来继续操作')
        : { ...current, feedback: '已收起网页画面，任务在后台照常运行' }),
      paneOpen: false,
      vaultOpen: false,
      surface: 'chat',
    })),
    take: () => setDemo(current => ({
      ...withPhase(current, 'human', '现在由你直接操作网页，助手已暂停'),
      paneOpen: true,
      surface: 'browser',
      viewer: 'owner',
    })),
    handBack: () => setDemo(current => ({
      ...withPhase(current, 'resuming', '已交还给助手，正在继续处理'),
      viewer: 'owner',
      vaultOpen: false,
      siteReady: current.sliderPassed ? true : current.siteReady,
    })),
    stop: () => setDemo(current => ({
      ...withPhase(current, 'stopped', current.delivered > 0 ? '已停止任务，已下载的文件已保留' : '已停止本次网页任务'),
      vaultOpen: false,
      surface: 'chat',
    })),
    approve: allow => setDemo(current => (allow
      ? { ...withPhase(current, 'resuming', '已允许本次操作，助手正在继续'), siteReady: true }
      : withPhase(current, 'denied', '已取消操作，未改动页面内容'))),
    approveVaultFill: allow => {
      if (allow) {
        addAudit('确认后自动填入', siteName, '财务主账号 · 策略：每次询问');
        setDemo(current => ({
          ...withPhase(current, 'resuming', '已确认填入财务主账号，助手正在继续导出'),
          siteReady: true,
        }));
      } else {
        setDemo(current => ({
          ...withPhase(current, 'human', '已切换为由你亲自操作登录'),
          paneOpen: true,
          surface: 'browser',
        }));
      }
    },
    setNote: note => setDemo(current => ({ ...current, note })),
    setPassword: password => setDemo(current => ({ ...current, password })),
    setOtpCode: otpCode => setDemo(current => ({ ...current, otpCode })),
    enterTotpStage: () => setDemo(current => ({
      ...current,
      loginStage: 'totp',
      feedback: '账号验证通过，请用密码本一键填入 2FA 动态码',
    })),
    toggleVault: (open, view) => setDemo(current => ({
      ...current,
      vaultOpen: open ?? !current.vaultOpen,
      vaultView: view ?? current.vaultView,
      vaultNotice: '',
    })),
    requestVaultFill: (account, otp = false) => {
      if (isMobileView) {
        setDemo(current => ({ ...current, biometric: { account, otp }, vaultOpen: false }));
      } else {
        applyVaultFill(account, otp);
      }
    },
    confirmBiometric: ok => {
      if (!demo.biometric) return;
      if (ok) {
        applyVaultFill(demo.biometric.account, demo.biometric.otp);
      } else {
        setDemo(current => ({ ...current, biometric: null, feedback: '已取消面容验证，未填入任何账号信息' }));
      }
    },
    saveVaultAccount: data => {
      const created: VaultAccount = {
        id: `acc-${Date.now()}`,
        site: siteName,
        host: siteHost,
        label: data.label,
        username: data.username,
        hasTotp: data.hasTotp,
        policy: data.policy,
      };
      setAccounts(current => [created, ...current]);
      addAudit('保存新账号', siteName, `${created.label} · 策略：${vaultPolicyLabels[created.policy]}`);
      if (data.fillAfter) {
        applyVaultFill(created, false);
      } else {
        setDemo(current => ({
          ...current,
          vaultView: 'list',
          vaultNotice: `已保存「${created.label}」到密码本`,
          feedback: `已保存新账号「${created.label}」`,
        }));
      }
    },
    updateAccountPolicy: (id, policy) => {
      setAccounts(current => current.map(acc => (acc.id === id ? { ...acc, policy } : acc)));
      const target = accounts.find(acc => acc.id === id);
      if (target) {
        addAudit('更新填充策略', target.site, `${target.label} → ${vaultPolicyLabels[policy]}`);
        setDemo(current => ({ ...current, feedback: `已将「${target.label}」策略设为「${vaultPolicyLabels[policy]}」` }));
      }
    },
    prepareSite: feedback => setDemo(current => ({ ...withPhase(current, current.phase, feedback), siteReady: true })),
    restartLogin: () => setDemo(current => ({
      ...withPhase(current, 'waiting', '已返回北辰云盘，可重新登录'),
      siteReady: false,
      paneOpen: true,
      surface: 'browser',
    })),
    resumeVideo: () => setDemo(current => withPhase(current, 'running', '已切回流畅实时画面')),
    start: feedback => setDemo(current => ({ ...withPhase(current, 'running', feedback), siteReady: true })),
    openFromPush: () => setDemo(current => ({
      ...withPhase(current, 'waiting', '已从提醒直达当前任务'),
      surface: 'chat',
    })),
    setMobileViewport: mode => setDemo(current => ({
      ...current,
      mobileViewport: mode,
      zoomed: false,
      feedback: mode === 'desktop' ? '已无刷新切换为桌面视图，状态已保留' : '已切换为手机触屏视图',
    })),
    toggleZoom: () => setDemo(current => ({
      ...current,
      zoomed: !current.zoomed,
      feedback: !current.zoomed ? '已放大至 1.5×，方便精确点按' : '已恢复 1× 原始比例',
    })),
    setSliderValue: val => {
      const passed = val >= 92;
      setDemo(current => ({
        ...current,
        sliderValue: passed ? 100 : val,
        sliderPassed: passed,
        siteReady: passed ? true : current.siteReady,
        feedback: passed ? '滑块验证已通过，可交给助手继续' : current.feedback,
      }));
    },
    returnFromBackground: () => setDemo(current => ({
      ...withPhase(current, 'human', '已回到前台，你可以继续完成登录'),
      surface: 'browser',
    })),
    confirmPayment: () => setDemo(current => ({
      ...current,
      paymentDone: true,
      siteReady: true,
      feedback: '支付已完成，点击交还让助手核实页面回执',
    })),
    approveUpload: allow => setDemo(current => (allow
      ? { ...withPhase(current, 'resuming', '已确认上传，正在发送文件到北辰云盘'), siteReady: true }
      : withPhase(current, 'denied', '已取消上传，未发送任何本地文件'))),
    setProfileMode: mode => setDemo(current => ({
      ...current,
      profileMode: mode,
      feedback: mode === 'persist' ? '已切换为「记住登录态」' : '已切换为「临时无痕浏览」',
    })),
    clearSiteLogin: () => setDemo(current => ({
      ...current,
      siteCleared: true,
      feedback: '已清除北辰云盘的登录态，不影响其他网站',
    })),
    setDraftText: draftText => setDemo(current => ({ ...current, draftText })),
    chatVaultLoginSaved: account => {
      addAudit('聊天内一键登录', account.site, `${account.label} (${maskDemoUsername(account.username)}) · 隔离世界直填`);
      if (account.hasTotp) {
        setDemo(current => ({
          ...withPhase(current, 'chat_vault_otp', `已为「${account.label}」安全填入账号密码，请继续一键填入 2FA 动态码`),
          note: account.username,
          password: '••••••••••••',
          accountFilled: true,
          loginStage: 'totp',
        }));
      } else {
        setDemo(current => ({
          ...withPhase(current, 'resuming', `已为「${account.label}」安全登录，自动续跑导出账单`),
          note: account.username,
          password: '••••••••••••',
          accountFilled: true,
          siteReady: true,
        }));
      }
    },
    chatVaultLoginDirect: data => {
      if (data.saveToVault) {
        const created: VaultAccount = {
          id: `acc-${Date.now()}`,
          site: siteName,
          host: siteHost,
          label: `${siteName}（${maskDemoUsername(data.username)}）`,
          username: data.username,
          hasTotp: false,
          policy: data.policy,
        };
        setAccounts(current => [created, ...current]);
        addAudit('聊天内登录并保存', siteName, `${maskDemoUsername(data.username)} · 策略：${vaultPolicyLabels[data.policy]}`);
      } else {
        addAudit('聊天内直填登录', siteName, `${maskDemoUsername(data.username)} · 仅本次使用未保存`);
      }
      setDemo(current => ({
        ...withPhase(current, 'resuming', data.saveToVault ? '已安全填入并保存到密码本，自动续跑原任务' : '已安全填入登录并自动续跑原任务'),
        note: data.username,
        password: '••••••••••••',
        accountFilled: true,
        chatVaultDirectOpen: false,
        siteReady: true,
      }));
    },
    chatVaultToggleDirect: () => setDemo(current => ({ ...current, chatVaultDirectOpen: !current.chatVaultDirectOpen })),
    chatVaultSubmitTotp: account => {
      addAudit('聊天内填入 2FA', account.site, `${account.label} · 6 位 TOTP 已注入隔离世界并自动续跑`);
      setDemo(current => ({
        ...withPhase(current, 'resuming', `已一键填入「${account.label}」6 位动态码，正在自动续跑`),
        otpCode: '482 916',
        siteReady: true,
      }));
    },
    chatVaultSubmitOtpCode: () => {
      addAudit('聊天内填入一次性验证码', siteName, '短信/邮箱验证码直填网页，未进入聊天记录');
      setDemo(current => ({
        ...withPhase(current, 'resuming', '验证码已安全填入网页（不进聊天记录），正在自动续跑'),
        otpCode: '••••••',
        siteReady: true,
      }));
    },
    submitSecretCollect: data => {
      setDemo(current => ({
        ...withPhase(current, 'secret_filling', '已生成一次性 secret-ref 句柄，正在浏览器同源边界自动填表'),
        secretSpaceName: data.spaceName,
        secretAdminEmail: data.adminEmail,
        secretPassword: '',
        secretConfirm: '',
        secretRefHandle: 'secret-ref:8f3a9d1c…c91e',
        siteReady: true,
        surface: 'browser',
      }));
    },
    advanceSecretApproval: () => setDemo(current => ({
      ...withPhase(current, 'approval', '表单已预填完成（密码句柄已消费），请在目标按钮旁核对最终提交'),
      siteReady: true,
      surface: 'browser',
    })),
    triggerWorkflowHeal: () => setDemo(current => ({
      ...withPhase(current, 'wf_heal', '页面选择器漂移（非安全拦截），已自动唤醒 LLM 修复工作流脚本'),
      workflowVersion: 1,
      workflowHealed: false,
      surface: 'browser',
    })),
    completeWorkflowReplay: (healed = false) => setDemo(current => ({
      ...withPhase(
        current,
        'completed',
        healed
          ? '自愈完成并已保存工作流 v2，下次执行将恢复 0-Token 秒级回放'
          : '工作流 v1 已完成 0-Token 确定性回放并交付账单',
      ),
      workflowVersion: healed ? 2 : current.workflowVersion,
      workflowHealed: healed,
      delivered: 2,
      siteReady: true,
      surface: 'chat',
    })),
    importVaultCsv: () => {
      const hasImported = accounts.some(acc => acc.id === 'acc-csv-crm');
      if (hasImported) {
        setDemo(current => ({
          ...current,
          csvImportBanner: '去重检查完成：本次 CSV 中 3 条均已存在，跳过重复 3 条。',
          feedback: 'CSV 重复条目已自动去重跳过',
        }));
        return;
      }
      const imported: VaultAccount[] = [
        {
          id: 'acc-csv-crm',
          site: '云帆报销系统',
          host: 'expense.yunfan.cn',
          label: '财务审核账号',
          username: 'reviewer@beichen.cn',
          hasTotp: true,
          policy: 'ask',
        },
        {
          id: 'acc-csv-pay',
          site: '招财通收银台',
          host: 'pay.zhaocaitong.cn',
          label: '对公结算口令',
          username: 'settlement@beichen.cn',
          hasTotp: true,
          policy: 'manual_only',
          financial: true,
        },
      ];
      setAccounts(current => [...imported, ...current]);
      addAudit('批量导入 CSV', '多站点', '成功导入 2 条（1 条金融站点自动降级仅手动），去重跳过 1 条');
      setDemo(current => ({
        ...current,
        csvImportBanner: 'CSV 导入完成：新增 2 条（pay.zhaocaitong.cn 触发金融保护自动设为「仅手动」），去重跳过 1 条。',
        feedback: '已从 CSV 批量导入 2 条账号并写入审计日志',
      }));
    },
  };

  return (
    <>
      <header className="topbar">
        <a className="wordmark" href={docsUrl} aria-label="xopc 体验指南">xopc</a>
        <nav className="playbook-nav" aria-label="体验指南切换">
          <a className="playbook-tab is-active" href="./browser-use-react-playbook.html">浏览器</a>
          <a className="playbook-tab" href="./chat-cards-playbook.html">对话与交付卡</a>
          <a className="playbook-tab" href="./rich-ui-playbook.html">动态界面</a>
          <a className="playbook-tab" href="./delegation-proactive-playbook.html">过夜委托与提醒</a>
          <a className="playbook-tab" href="./connect-capabilities-playbook.html">连接与能力</a>
          <a className="playbook-tab" href="./voice-meeting-playbook.html">语音与会议</a>
          <a className="playbook-tab" href="./apps-spaces-playbook.html">应用与空间</a>
        </nav>
        <div className="topbar-tools">
          <div className="segmented" role="group" aria-label="预览设备">
            <button type="button" aria-pressed={device === 'desktop'} className="segment" onClick={() => setDevice('desktop')}>
              <Monitor size={14} aria-hidden="true" />
              <span>桌面</span>
            </button>
            <button type="button" aria-pressed={device === 'mobile'} className="segment" onClick={() => setDevice('mobile')}>
              <Smartphone size={14} aria-hidden="true" />
              <span>手机</span>
            </button>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={dark ? '切换浅色外观' : '切换深色外观'}
            title={dark ? '切换浅色' : '切换深色'}
            onClick={() => setDark(!dark)}
          >
            {dark ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
          </button>
          <a className="reference-link" href={docsUrl}>
            规格文档 <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        </div>
      </header>

      <main className="layout">
        <aside className="case-nav" aria-label="使用场景">
          <div className="case-nav-title">
            <h2>使用场景</h2>
            <span>{scenarios.length}</span>
          </div>
          {scenarioGroups.map(group => (
            <section className="case-group" key={group.title}>
              <h3>{group.title}</h3>
              {group.scenarios.map(item => (
                <button
                  type="button"
                  key={item.id}
                  className="case-button"
                  aria-current={item.id === scenario.id ? 'true' : undefined}
                  onClick={() => selectScenario(item)}
                >
                  <span className="case-number">{item.id}</span>
                  <span className="case-label">{item.title}</span>
                </button>
              ))}
            </section>
          ))}
        </aside>

        <div className="workspace">
          <div className="workspace-header">
            <div>
              <p className="overline">{scenario.group} · 场景 {scenario.id}</p>
              <h1>{scenario.title}</h1>
              <p className="scenario-note">{scenario.note}</p>
            </div>
            <button className="btn btn-soft reset" type="button" onClick={() => setDemo(createDemo(scenario))}>
              <RotateCcw size={13} aria-hidden="true" />
              重新体验
            </button>
          </div>

          <div className="step-rail" role="group" aria-label="体验步骤">
            {scenario.steps.map((step, index) => {
              const matchesPhase = demo.phase === step.phase;
              const matchesViewer = step.viewer ? demo.viewer === step.viewer : demo.viewer === 'owner';
              const matchesVault = step.vaultView
                ? (step.vaultView === 'totp'
                  ? demo.loginStage === 'totp'
                  : demo.loginStage !== 'totp' && demo.vaultView === step.vaultView)
                : true;
              const matchesViewport = step.mobileViewport ? demo.mobileViewport === step.mobileViewport : true;
              const matchesSource = step.sourceOverride ? demo.sourceOverride === step.sourceOverride : !demo.sourceOverride;
              const isCurrent = matchesPhase && matchesViewer && matchesVault && matchesViewport && matchesSource;
              return (
                <div className="step-item" key={`${step.phase}-${step.label}-${index}`}>
                  {index > 0 ? <ChevronRight size={14} className="step-sep" aria-hidden="true" /> : null}
                  <button
                    type="button"
                    className="step-pill"
                    aria-pressed={isCurrent}
                    onClick={() => jumpToStep(step)}
                  >
                    <span className="step-index">{index + 1}</span>
                    <span>{step.label}</span>
                  </button>
                </div>
              );
            })}
          </div>

          <div className={`preview${isMobileView ? ' phone' : ''}`} data-surface={demo.surface}>
            {isMobileView ? (
              <div className="phone-statusbar" aria-hidden="true">
                <span>19:02</span>
                <span className="phone-notch" />
                <span>5G · 92%</span>
              </div>
            ) : (
              <div className="preview-top">
                <div className="preview-label">
                  <span className="preview-dot" aria-hidden="true" />
                  <strong>xopc</strong>
                  <span className="preview-sep">/</span>
                  <span>{siteName}账单</span>
                </div>
                {showDeviceSwitch ? (
                  <div className="segmented" role="group" aria-label="切换设备视角">
                    <button
                      className="segment"
                      type="button"
                      aria-pressed={demo.viewer === 'owner'}
                      onClick={() => setDemo(current => ({ ...current, viewer: 'owner' }))}
                    >
                      当前设备
                    </button>
                    <button
                      className="segment"
                      type="button"
                      aria-pressed={demo.viewer === 'other'}
                      onClick={() => setDemo(current => ({ ...current, viewer: 'other' }))}
                    >
                      其他设备
                    </button>
                  </div>
                ) : null}
              </div>
            )}

            {demo.phase !== 'mobile_push' ? (
              <div className="surface-tabs" role="group" aria-label="切换视图">
                <button
                  type="button"
                  className="segment"
                  aria-pressed={demo.surface === 'chat'}
                  onClick={() => setDemo(current => ({ ...current, surface: 'chat' }))}
                >
                  对话
                </button>
                <button
                  type="button"
                  className="segment"
                  aria-pressed={demo.surface === 'browser'}
                  onClick={actions.show}
                >
                  网页
                </button>
              </div>
            ) : null}

            <div className="preview-body" data-pane-open={demo.paneOpen}>
              <Chat
                scenario={scenario}
                demo={demo}
                accounts={accounts}
                privacy={privacy}
                frame={frame}
                isMobileView={isMobileView}
                actions={actions}
              />
              {demo.paneOpen ? (
                <BrowserPane
                  scenario={scenario}
                  demo={demo}
                  privacy={privacy}
                  frame={frame}
                  accounts={accounts}
                  audit={audit}
                  isMobileView={isMobileView}
                  actions={actions}
                />
              ) : null}
            </div>
          </div>

          <section className="capability-bar" aria-label="体验要点">
            <div className="capability-list">
              {scenario.highlights.map(item => (
                <span className="capability-chip" key={item}>
                  <Check size={13} aria-hidden="true" />
                  {item}
                </span>
              ))}
            </div>
            {demo.feedback ? (
              <div className="live-feedback" role="status">{demo.feedback}</div>
            ) : null}
          </section>
        </div>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
