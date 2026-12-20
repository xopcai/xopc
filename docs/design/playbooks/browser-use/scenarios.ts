export type Phase =
  | 'running'
  | 'approval'
  | 'waiting'
  | 'human'
  | 'resuming'
  | 'completed'
  | 'partial'
  | 'stopped'
  | 'snapshot'
  | 'denied'
  | 'vault_ask'
  | 'vault_manage'
  | 'mobile_push'
  | 'mobile_slider'
  | 'mobile_bg'
  | 'payment_wait'
  | 'upload_confirm'
  | 'upload_done'
  | 'profile_manage'
  | 'schedule_expired'
  | 'ag_thinking'
  | 'ag_acting'
  | 'ag_waiting'
  | 'chat_vault_login'
  | 'chat_vault_otp';

export type VaultSubView = 'list' | 'add' | 'audit' | 'totp';
export type VaultPolicy = 'ask' | 'manual_only' | 'auto';

export type VaultAccount = {
  id: string;
  site: string;
  host: string;
  label: string;
  username: string;
  hasTotp: boolean;
  policy: VaultPolicy;
  financial?: boolean;
};

export type VaultAuditItem = {
  id: string;
  time: string;
  action: string;
  site: string;
  detail: string;
};

export type JourneyStep = {
  phase: Phase;
  label: string;
  viewer?: 'owner' | 'other';
  vaultView?: VaultSubView;
  surface?: 'chat' | 'browser';
  mobileViewport?: 'mobile' | 'desktop';
  sourceOverride?: 'Chrome';
};

export type Scenario = {
  id: string;
  group: string;
  title: string;
  phase: Phase;
  note: string;
  prompt: string;
  highlights: string[];
  steps: JourneyStep[];
  source?: 'Chrome';
  result?: 'read' | 'partial';
  delivered?: number;
  showDeviceSwitch?: boolean;
  mobile?: boolean;
  initialVaultView?: VaultSubView;
  initialSurface?: 'chat' | 'browser';
};

export const initialVaultAccounts: VaultAccount[] = [
  {
    id: 'acc-finance',
    site: '北辰云盘',
    host: 'drive.beichen.cn',
    label: '财务主账号',
    username: 'finance@beichen.cn',
    hasTotp: true,
    policy: 'ask',
  },
  {
    id: 'acc-audit',
    site: '北辰云盘',
    host: 'drive.beichen.cn',
    label: '只读审计账号',
    username: 'audit@beichen.cn',
    hasTotp: false,
    policy: 'auto',
  },
  {
    id: 'acc-bank',
    site: '星河企业网银',
    host: 'ebank.xinghe.cn',
    label: '企业对公账户',
    username: 'treasury@beichen.cn',
    hasTotp: true,
    policy: 'manual_only',
    financial: true,
  },
];

export const initialVaultAudit: VaultAuditItem[] = [
  { id: 'au-1', time: '刚刚', action: '填入账号密码', site: '北辰云盘', detail: '财务主账号 · 由你确认填入' },
  { id: 'au-2', time: '2 分钟前', action: '填入动态码', site: '北辰云盘', detail: '6 位一次性验证码 · 未进入聊天记录' },
  { id: 'au-3', time: '昨天 16:40', action: '保存新账号', site: '北辰云盘', detail: '只读审计账号 · 策略：自动填入' },
];

export const scenarioGroups: { title: string; scenarios: Scenario[] }[] = [
  {
    title: '核心浏览与编排',
    scenarios: [
      {
        id: '01',
        group: '核心浏览与编排',
        title: '内置浏览器 · 单工具 CodeAct 查账',
        phase: 'running',
        note: '对外仅保留单个 `browser({ code })` 工具：模型在 QuickJS-WASM 沙箱中直接编写标准 Playwright 异步脚本（通过 JSON-RPC 调宿主受保护 Playwright），内置 Electron 与本地 Chromium 统一走同一引擎，收起画面也不中断。',
        prompt: '帮我看看北辰云盘里最近两份账单分别是多少钱。',
        highlights: ['单工具 `browser({ code })` + QuickJS-WASM 物理防逃逸沙箱', '一次脚本完成翻页、筛选、结构化提取与条件循环，大幅降低往返轮次', '原生 Playwright 语义定位器 + `ariaSnapshot()` + 宿主防泄密护栏'],
        steps: [
          { phase: 'running', label: '自动处理' },
          { phase: 'completed', label: '直接回复' },
        ],
        result: 'read',
      },
      {
        id: '02',
        group: '核心浏览与编排',
        title: '极简页内动效与原位审批',
        phase: 'ag_acting',
        note: '经 WebRTC DataChannel 驱动的克制矢量叠层（零截屏污染）：观察思考期仅保留静谧蓝边（无假光标与扫光）；操作期以目标蓝框为主配 180ms 极简指针与单环微涟漪；高危操作经落点风险接地后，在目标旁弹出 350ms 防误触锚定审批胶囊。',
        prompt: '帮我筛选北辰云盘 2026 年的 11 月和 12 月账单并批量导出，提交前让我确认。',
        highlights: ['思考期仅静谧蓝边；操作期目标框 + 180ms 指针 + 单环涟漪', '控制收口顶栏无重复页内 Dock，单击无感接管 / 双击 Esc 急停', '目标旁 350ms 锚定审批胶囊 + 落点真实风控，接管零遮挡'],
        steps: [
          { phase: 'ag_thinking', label: '静谧观察' },
          { phase: 'ag_acting', label: '目标框与微涟漪' },
          { phase: 'approval', label: '目标旁锚定审批' },
          { phase: 'ag_waiting', label: '等待接手琥珀边' },
          { phase: 'human', label: '人工操作无遮挡' },
        ],
        initialSurface: 'browser',
      },
      {
        id: '03',
        group: '核心浏览与编排',
        title: '使用你的 Chrome（薄 CDP Relay）',
        phase: 'waiting',
        note: 'Chrome 扩展后端同样通过本地鉴权 Virtual CDP Relay 100% 接入同一套 Playwright 引擎：直接复用你日常 Chrome 登录态与附着标签页，零重复 DOM 适配代码，遇人工验证一键切回 Chrome 完成后交还续跑。',
        prompt: '帮我用 Chrome 里的北辰云盘导出 11 月和 12 月的账单。',
        highlights: ['内置托管 + Chrome 扩展经薄 CDP Relay 100% 统一到 Playwright', '直接复用 Chrome 登录态与附着标签页（支持同源 / 只读约束）', '遇到敏感页自动隐私暂停，完成后一键通知助手继续'],
        steps: [
          { phase: 'waiting', label: '前往 Chrome' },
          { phase: 'human', label: '在 Chrome 操作' },
          { phase: 'resuming', label: '助手继续' },
          { phase: 'completed', label: '拿到账单' },
        ],
        source: 'Chrome',
      },
    ],
  },
  {
    title: '密码本与安全认证',
    scenarios: [
      {
        id: '04',
        group: '密码本与安全认证',
        title: '聊天内安全卡片免接管登录',
        phase: 'chat_vault_login',
        note: '浏览器侧仅保留「Vault 密码本 + 人工接管」两条认证路径。遇登录或 2FA 验证时无需切去操作网页：在聊天卡片一键选用密码本或输入验证码，凭据在浏览器隔离世界 1001 边界注入后自动续跑。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['聊天内一键选用密码本登录或直填 2FA / 短信验证码', '明文绝不进 LLM 上下文或聊天记录（隔离世界边界注入）', '支持直填新账号并顺手保存到本地密码本'],
        steps: [
          { phase: 'chat_vault_login', label: '聊天内安全登录', surface: 'chat' },
          { phase: 'chat_vault_otp', label: '聊天内 2FA / OTP', surface: 'chat' },
          { phase: 'resuming', label: '自动续跑', surface: 'chat' },
          { phase: 'completed', label: '拿到账单', surface: 'chat' },
        ],
        initialSurface: 'chat',
      },
      {
        id: '05',
        group: '密码本与安全认证',
        title: '接管登录 · 密码本、2FA 与隐屏',
        phase: 'human',
        note: '接管网页时直接打开顶栏密码本一键填入账号密码、2FA 动态码或现场保存新账号；当你输入敏感信息时，其他在线设备自动隐藏画面保护隐私。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['仅匹配当前域名一键填入 + HKDF 密封隔离世界注入', '支持 2FA 动态码与实时过期倒计时', '当前设备接管输入时，其他设备自动隐屏防窥'],
        steps: [
          { phase: 'human', label: '选账号填入', viewer: 'owner', vaultView: 'list' },
          { phase: 'human', label: '填入 2FA 动态码', viewer: 'owner', vaultView: 'totp' },
          { phase: 'human', label: '其他设备已隐屏', viewer: 'other' },
          { phase: 'human', label: '保存新账号', viewer: 'owner', vaultView: 'add' },
          { phase: 'completed', label: '交还并完成', viewer: 'owner' },
        ],
        showDeviceSwitch: true,
        initialVaultView: 'list',
      },
      {
        id: '06',
        group: '密码本与安全认证',
        title: '密码本 · 策略、金融保护与审计',
        phase: 'vault_manage',
        note: 'OS Keychain 托管 AES-256-GCM 密钥并按 origin:id 绑定防篡改；按站点设置「自动填 / 每次询问 / 仅手动」（金融与支付站点硬锁禁止自动填），支持 CSV 批量导入与全量审计。',
        prompt: '帮我登录北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['OS Keychain 托管密钥 · origin:id AAD 绑定防篡改', '金融 / 支付站点硬锁仅手动，支持 CSV 批量导入与去重', '每次填入、新增与导入均留存可查审计记录'],
        steps: [
          { phase: 'vault_ask', label: '填入前询问' },
          { phase: 'vault_manage', label: '策略与 CSV 导入', vaultView: 'list' },
          { phase: 'vault_manage', label: '查看使用记录', vaultView: 'audit' },
          { phase: 'completed', label: '导出完成' },
        ],
      },
    ],
  },
  {
    title: '人工接管与安全护栏',
    scenarios: [
      {
        id: '07',
        group: '人工接管与安全护栏',
        title: '登录 / 扫码与主动接管',
        phase: 'waiting',
        note: '遇到扫码登录、验证码或未知敏感表单时，脚本调用 `await user.takeover()` 不可捕获地中断 QuickJS Worker（即使在 `try/catch` 中也立即终止），保留实时页面交由你亲自完成，控制纪元（controlEpoch）确保交接期间绝无残留动作。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['`user.takeover()` 不可捕获中断沙箱并保活实时页面，绝不丢进度', 'controlEpoch 防竞态 + 人工操作期间隐私暂停', '完成后一键交还，新脚本基于最新页面状态续跑'],
        steps: [
          { phase: 'waiting', label: '需要登录 / 扫码' },
          { phase: 'human', label: '我来操作' },
          { phase: 'resuming', label: '助手续跑' },
          { phase: 'completed', label: '拿到账单' },
        ],
      },
      {
        id: '08',
        group: '人工接管与安全护栏',
        title: '支付与下单强制拦截',
        phase: 'payment_wait',
        note: '到达付款、结算或转账域名时由硬策略强制阻断并拉起人工接手，由你亲自核对金额与收款方并完成支付，助手绝不触碰支付密码或代付。',
        prompt: '帮我续费北辰云盘企业版 1 年，到结算页停下来让我核对。',
        highlights: ['URL 与支付域硬策略拦截，强制交由本人核对', '助手绝不代填支付凭据或点击扣款按钮', '支付完成后基于真实页面回执核实结果'],
        steps: [
          { phase: 'payment_wait', label: '到达结算页' },
          { phase: 'human', label: '亲自核对支付' },
          { phase: 'resuming', label: '核实回执' },
          { phase: 'completed', label: '续费已确认' },
        ],
        result: 'read',
      },
      {
        id: '09',
        group: '人工接管与安全护栏',
        title: '本地文件上传确认',
        phase: 'upload_confirm',
        note: '上传本地文件前先经过敏感路径硬阻断（拦截 .ssh / .env / 密钥等），再在目标控件旁展示文件名与去向域名征得你确认后才执行上传。',
        prompt: '把这份《2026年Q4财务对账单.pdf》上传到北辰云盘的财务归档目录。',
        highlights: ['敏感系统与密钥文件路径硬阻断，无法绕过', '上传前锚定展示文件名、大小与目标域名', '确认后执行上传并在聊天内留存记录'],
        steps: [
          { phase: 'upload_confirm', label: '确认上传文件' },
          { phase: 'resuming', label: '正在上传' },
          { phase: 'upload_done', label: '上传完成' },
        ],
      },
      {
        id: '10',
        group: '人工接管与安全护栏',
        title: '急停、弱网降级与登录态管理',
        phase: 'running',
        note: '运行中随时可顶栏停止或双击 Esc 急停并保留已交付文件；弱网自动平滑降级为低频截图；支持记住登录态或临时无痕，定时任务遇过期会自动唤醒续签。',
        prompt: '每周五下午自动帮我去北辰云盘拉一次最新账单。',
        highlights: ['顶栏停止 + 双击 Esc 急停，已下载文件妥善保留', '弱网自动降级低频截图，恢复后平滑切回实时画面', '按站清除登录态与定时任务过期续登提醒'],
        steps: [
          { phase: 'running', label: '运行中' },
          { phase: 'snapshot', label: '弱网低频截图' },
          { phase: 'stopped', label: '急停保留成果' },
          { phase: 'profile_manage', label: '登录态设置' },
          { phase: 'schedule_expired', label: '定时需续登' },
        ],
        delivered: 1,
      },
    ],
  },
  {
    title: '移动端跨端接力',
    scenarios: [
      {
        id: '11',
        group: '移动端跨端接力',
        title: '手机推送接管与视口切换',
        phase: 'mobile_push',
        note: '离开电脑时手机即时收到接管推送，直达当前任务；默认适配触屏竖屏视口，支持无刷新切换桌面版、画面缩放与滑块拖拽验证。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['需要你时推送直达当前任务卡片', '一键切换手机 / 桌面视口，流畅拖拽滑块验证', '验证或扫码完成后自动续跑原任务'],
        steps: [
          { phase: 'mobile_push', label: '收到通知', surface: 'chat' },
          { phase: 'mobile_slider', label: '手机滑块验证', surface: 'browser', mobileViewport: 'mobile' },
          { phase: 'mobile_slider', label: '切换桌面视图', surface: 'browser', mobileViewport: 'desktop' },
          { phase: 'human', label: '手机接手', surface: 'browser' },
          { phase: 'completed', label: '拿到账单', surface: 'chat' },
        ],
        mobile: true,
        initialSurface: 'chat',
      },
      {
        id: '12',
        group: '移动端跨端接力',
        title: '手机密码本面容验证与后台保护',
        phase: 'human',
        note: '手机端填入密码或 2FA 动态码前自动经面容 / 指纹确认；切到后台立即模糊遮罩并安全释放控制权；电脑 Chrome 任务也会清晰提示跨端处理方式。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['填入前经面容 / 指纹校验，底部抽屉一键选账号与 2FA', '切后台自动遮罩并释放输入权，回前台一键接回', '电脑 Chrome 任务清晰给出回源设备指引'],
        steps: [
          { phase: 'human', label: '底部密码本', surface: 'browser', vaultView: 'list' },
          { phase: 'human', label: '填入 2FA 验证码', surface: 'browser', vaultView: 'totp' },
          { phase: 'mobile_bg', label: '切后台已保护', surface: 'browser' },
          { phase: 'waiting', label: '电脑 Chrome 指引', surface: 'chat', sourceOverride: 'Chrome' },
        ],
        mobile: true,
        initialVaultView: 'list',
        initialSurface: 'browser',
      },
    ],
  },
];

export const scenarios = scenarioGroups.flatMap(group => group.scenarios);

export const phaseLabels: Record<Phase, string> = {
  running: '助手正在处理',
  approval: '等待你确认',
  waiting: '需要你操作',
  human: '由你操作中',
  resuming: '正在继续处理',
  completed: '已完成',
  partial: '部分完成',
  stopped: '已停止',
  snapshot: '弱网 · 低频截图',
  denied: '已取消',
  vault_ask: '密码本填入确认',
  vault_manage: '密码本管理',
  mobile_push: '收到手机提醒',
  mobile_slider: '完成滑块验证',
  mobile_bg: '后台隐私保护',
  payment_wait: '请你亲自核对支付',
  upload_confirm: '确认上传文件',
  upload_done: '文件已上传',
  profile_manage: '登录态设置',
  schedule_expired: '定时任务需续登',
  ag_thinking: '助手正在观察页面',
  ag_acting: '助手正在操作页面',
  ag_waiting: '等待你接手',
  chat_vault_login: '聊天内安全登录',
  chat_vault_otp: '聊天内 2FA 验证',
};

export const vaultPolicyLabels: Record<VaultPolicy, string> = {
  ask: '每次询问',
  manual_only: '仅手动',
  auto: '自动填',
};

export const vaultPolicyHints: Record<VaultPolicy, string> = {
  ask: '以后助手填入前会先征求你的同意。',
  manual_only: '仅在你亲自接管网页时由你点选填入。',
  auto: '助手可在此网站自动填入此账号，无需每次打扰。',
};

export const sampleFiles = [
  { name: '11 月账单.csv', date: '2026-11', size: '18 KB', content: 'month,total\n2026-11,348\n' },
  { name: '12 月账单.csv', date: '2026-12', size: '21 KB', content: 'month,total\n2026-12,420\n' },
];
