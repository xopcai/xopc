export type Phase =
  | 'setup'
  | 'grant'
  | 'running'
  | 'approval'
  | 'waiting'
  | 'human'
  | 'resuming'
  | 'completed'
  | 'partial'
  | 'stopped'
  | 'login_error'
  | 'snapshot'
  | 'denied'
  | 'vault_ask'
  | 'vault_manage'
  | 'mobile_push'
  | 'mobile_slider'
  | 'mobile_bg'
  | 'payment_wait'
  | 'floating_bar'
  | 'upload_confirm'
  | 'upload_done'
  | 'profile_manage'
  | 'schedule_expired'
  | 'ag_thinking'
  | 'ag_acting'
  | 'ag_waiting'
  | 'chat_vault_login'
  | 'chat_vault_otp'
  | 'secret_collect'
  | 'secret_filling'
  | 'wf_replay'
  | 'wf_heal';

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
  source?: 'Chrome' | 'Desktop';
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
    title: '日常使用',
    scenarios: [
      {
        id: '01',
        group: '日常使用',
        title: '首次环境准备',
        phase: 'setup',
        note: '内置浏览器默认直接可用；仅在首次缺少浏览器组件时提示一键安装，就绪后自动继续原任务。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['日常直接可用，无需额外授权确认', '仅首次缺失组件时一键准备', '准备完成后自动继续原任务'],
        steps: [
          { phase: 'setup', label: '准备组件' },
          { phase: 'running', label: '自动处理' },
          { phase: 'completed', label: '拿到账单' },
        ],
      },
      {
        id: '02',
        group: '日常使用',
        title: '帮你查信息',
        phase: 'running',
        note: '助手在后台打开网页查好结果后直接回复，收起画面也不会打断任务。',
        prompt: '帮我看看北辰云盘里最近两份账单分别是多少钱。',
        highlights: ['小卡片实时低帧率同步画面', '收起大窗口任务照常运行', '查完直接给出清晰结论'],
        steps: [
          { phase: 'running', label: '查看账单' },
          { phase: 'completed', label: '直接回复' },
        ],
        result: 'read',
      },
      {
        id: '03',
        group: '日常使用',
        title: '配合填表单',
        phase: 'waiting',
        note: '遇到需要你亲自补充的信息时自动停下，填完后由助手接着收尾。',
        prompt: '帮我申请导出北辰云盘最近两月的财务账单。',
        highlights: ['需要你填的内容绝不代填', '你填完后助手自动接着办', '已填写的内容完整保留'],
        steps: [
          { phase: 'waiting', label: '请你补充' },
          { phase: 'human', label: '我来填写' },
          { phase: 'resuming', label: '助手继续' },
          { phase: 'completed', label: '导出完成' },
        ],
      },
    ],
  },
  {
    title: '需要你时',
    scenarios: [
      {
        id: '04',
        group: '需要你时',
        title: '登录与扫码',
        phase: 'waiting',
        note: '遇到登录或扫码时请你亲自完成，登录成功后无缝继续原任务。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['密码与扫码由你亲自完成', '扫码后可直接一键继续', '无需重新下达指令'],
        steps: [
          { phase: 'waiting', label: '需要登录' },
          { phase: 'human', label: '我来登录' },
          { phase: 'resuming', label: '助手继续' },
          { phase: 'completed', label: '拿到账单' },
        ],
      },
      {
        id: '05',
        group: '需要你时',
        title: '敏感操作确认',
        phase: 'approval',
        note: '涉及关键跳转、提交或高危落点前，直接在网页目标控件旁弹出锚定审批胶囊（350ms 武装防误触），视线无需离开画面即可决定。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['目标旁锚定审批胶囊 + 350ms 防误触', '真实落点风险接地，拒绝绕过', '审批期间禁止误点画面接管'],
        steps: [
          { phase: 'approval', label: '目标旁审批' },
          { phase: 'resuming', label: '已允许' },
          { phase: 'completed', label: '导出完成' },
          { phase: 'denied', label: '已取消' },
        ],
      },
      {
        id: '06',
        group: '需要你时',
        title: '多设备隐私保护',
        phase: 'human',
        note: '当你输入账号或亲自操作时，其他登录设备自动隐藏画面保护隐私。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['你操作时其他设备自动隐屏', '同时仅允许一台设备输入', '交还后自动恢复同步查看'],
        steps: [
          { phase: 'human', label: '当前设备操作', viewer: 'owner' },
          { phase: 'human', label: '其他设备已隐屏', viewer: 'other' },
          { phase: 'resuming', label: '交还恢复', viewer: 'owner' },
          { phase: 'completed', label: '导出完成', viewer: 'owner' },
        ],
        showDeviceSwitch: true,
      },
      {
        id: '07',
        group: '需要你时',
        title: '密码本 · 填入与 2FA',
        phase: 'human',
        note: '接管登录时可直接打开密码本一键填入账号密码、2FA 动态验证码或现场保存新账号，明文不进入聊天。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['仅匹配当前网站一键填入', '支持 2FA 动态码与实时过期倒计时', '可现场保存新账号并设置填充策略'],
        steps: [
          { phase: 'human', label: '选账号填入', vaultView: 'list' },
          { phase: 'human', label: '填入 2FA 动态码', vaultView: 'totp' },
          { phase: 'human', label: '保存新账号', vaultView: 'add' },
          { phase: 'completed', label: '交还并完成' },
        ],
        showDeviceSwitch: true,
        initialVaultView: 'list',
      },
      {
        id: '08',
        group: '需要你时',
        title: '密码本 · 策略与管理',
        phase: 'vault_manage',
        note: '系统钥匙串（OS Keychain）托管 AES-256-GCM 加密密钥；按网站设「自动填 / 每次询问 / 仅手动」（金融网站禁自动填），支持 CSV 批量导入与全量审计记录。',
        prompt: '帮我登录北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['OS Keychain 托管密钥 · Origin 绑定防篡改', '金融/支付站点禁自动填，支持 CSV 批量导入', '按策略/2FA 筛选，每次使用与导入留痕可查'],
        steps: [
          { phase: 'vault_ask', label: '填入前询问' },
          { phase: 'vault_manage', label: '策略与 CSV 导入', vaultView: 'list' },
          { phase: 'vault_manage', label: '查看使用记录', vaultView: 'audit' },
          { phase: 'completed', label: '导出完成' },
        ],
      },
      {
        id: '09',
        group: '需要你时',
        title: '接着看当前网页',
        phase: 'grant',
        note: '把你正在浏览的网页直接交给助手，由你决定仅查看还是允许操作。',
        prompt: '帮我把现在打开的账单页面导出成文件。',
        highlights: ['直接接着当前页面处理', '可选「仅查看」或「允许操作」', '随时可收回控制权'],
        steps: [
          { phase: 'grant', label: '选择协助范围' },
          { phase: 'running', label: '助手处理中' },
          { phase: 'completed', label: '导出完成' },
        ],
        source: 'Desktop',
      },
      {
        id: '10',
        group: '需要你时',
        title: '使用你的 Chrome',
        phase: 'waiting',
        note: '直接在你常用的 Chrome 浏览器里协助处理，复用已有登录环境。',
        prompt: '帮我用 Chrome 里的北辰云盘导出 11 月和 12 月的账单。',
        highlights: ['复用你 Chrome 里的登录态', '遇到验证直接回到原窗口', '完成后一键通知助手继续'],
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
    title: '随时掌控',
    scenarios: [
      {
        id: '11',
        group: '随时掌控',
        title: '网络波动不中断',
        phase: 'snapshot',
        note: '网速变慢时画面自动切换为清晰截图，任务在后台照常完成。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['弱网自动降级为低频截图', '画面变化不影响任务进度', '网络恢复后平滑切回实时画面'],
        steps: [
          { phase: 'snapshot', label: '弱网低频截图' },
          { phase: 'running', label: '恢复实时画面' },
          { phase: 'completed', label: '拿到账单' },
        ],
      },
      {
        id: '12',
        group: '随时掌控',
        title: '随时可以叫停',
        phase: 'running',
        note: '随时一键停止或 1 秒内双击 Esc 急停（全屏也有悬浮停止条），已下载的文件妥善保留；关闭窗口只是先收起画面。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['顶栏停止 + 双击 Esc 急停', '全屏查看保留悬浮控制条', '已拿到的文件不会丢失'],
        steps: [
          { phase: 'running', label: '正在导出' },
          { phase: 'stopped', label: '已停止并保留成果' },
        ],
        delivered: 1,
      },
      {
        id: '13',
        group: '随时掌控',
        title: '成果清晰可查',
        phase: 'partial',
        note: '成功下载的文件随时可取，没成功的项目也会明确告知原因。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['成功文件立即可下载', '未成功项清晰标出原因', '结果永久留在聊天记录里'],
        steps: [
          { phase: 'partial', label: '部分完成' },
          { phase: 'completed', label: '全部完成' },
        ],
        result: 'partial',
      },
      {
        id: '14',
        group: '随时掌控',
        title: '遇到网站出错',
        phase: 'login_error',
        note: '网站登录跳转出错时，用直观的话说明情况并提供重新登录入口。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['用人话解释出了什么问题', '隐藏敏感登录参数不留痕迹', '一键回到原网站重新登录'],
        steps: [
          { phase: 'login_error', label: '登录跳转失败' },
          { phase: 'waiting', label: '重新登录' },
          { phase: 'completed', label: '拿到账单' },
        ],
      },
    ],
  },
  {
    title: '移动端体验',
    scenarios: [
      {
        id: '15',
        group: '移动端体验',
        title: '推送提醒与一键接手',
        phase: 'mobile_push',
        note: '离开电脑时手机立即收到提醒，点开通知直达当前对话，在手机上完成登录即可让助手继续。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['需要你时推送直达对应任务', '小卡片可直接预览当前画面', '手机登录完自动续跑原任务'],
        steps: [
          { phase: 'mobile_push', label: '收到通知', surface: 'chat' },
          { phase: 'waiting', label: '查看卡片', surface: 'chat' },
          { phase: 'human', label: '手机接手', surface: 'browser' },
          { phase: 'completed', label: '拿到账单', surface: 'chat' },
        ],
        mobile: true,
        initialSurface: 'chat',
      },
      {
        id: '16',
        group: '移动端体验',
        title: '视口切换与滑块验证',
        phase: 'mobile_slider',
        note: '手机接管默认采用适配触屏的竖屏视口，支持一键切换桌面视图、画面缩放和流畅拖拽滑块验证。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['默认手机竖屏，点击更顺手', '一键无刷新切换桌面视图', '支持画面放大与滑块拖拽验证'],
        steps: [
          { phase: 'mobile_slider', label: '滑块验证', surface: 'browser', mobileViewport: 'mobile' },
          { phase: 'mobile_slider', label: '切换桌面视图', surface: 'browser', mobileViewport: 'desktop' },
          { phase: 'resuming', label: '验证后继续', surface: 'browser' },
          { phase: 'completed', label: '导出完成', surface: 'chat' },
        ],
        mobile: true,
        initialSurface: 'browser',
      },
      {
        id: '17',
        group: '移动端体验',
        title: '手机密码本与面容验证',
        phase: 'human',
        note: '手机填入密码或 2FA 验证码前自动唤起面容/指纹确认，底部抽屉选账号更顺手，键盘栏也能快捷填入。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['填入前经面容 / 指纹验证', '底部抽屉一键填账号与 2FA', '键盘快捷栏自动联想当前网站'],
        steps: [
          { phase: 'human', label: '底部密码本', surface: 'browser', vaultView: 'list' },
          { phase: 'human', label: '填入 2FA 验证码', surface: 'browser', vaultView: 'totp' },
          { phase: 'human', label: '手机保存账号', surface: 'browser', vaultView: 'add' },
          { phase: 'completed', label: '导出完成', surface: 'chat' },
        ],
        mobile: true,
        initialVaultView: 'list',
        initialSurface: 'browser',
      },
      {
        id: '18',
        group: '移动端体验',
        title: '切后台保护与跨端接力',
        phase: 'mobile_bg',
        note: '手机接管时自动防截屏，切到后台立即模糊遮罩并安全释放控制权；电脑 Chrome 任务也会清晰提示回源设备处理。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['切后台自动遮罩并释放输入权', '回到前台可一键重新接手', '电脑 Chrome 任务清晰给出跨端指引'],
        steps: [
          { phase: 'mobile_bg', label: '切后台已保护', surface: 'browser' },
          { phase: 'waiting', label: '电脑 Chrome 提示', surface: 'chat', sourceOverride: 'Chrome' },
          { phase: 'human', label: '回到前台继续', surface: 'browser' },
        ],
        mobile: true,
        initialSurface: 'browser',
      },
    ],
  },
  {
    title: '进阶能力',
    scenarios: [
      {
        id: '19',
        group: '进阶能力',
        title: '支付与下单保护',
        phase: 'payment_wait',
        note: '到达付款、下单或转账页面时强制停下，由你亲自核对金额并完成支付，助手绝不代付。',
        prompt: '帮我续费北辰云盘企业版 1 年，到结算页停下来让我核对。',
        highlights: ['付款与下单强制人工接手', '助手绝不触碰支付密码与扣款', '支付后依据页面回执核实结果'],
        steps: [
          { phase: 'payment_wait', label: '到达结算页' },
          { phase: 'human', label: '亲自核对支付' },
          { phase: 'resuming', label: '核实回执' },
          { phase: 'completed', label: '续费已确认' },
        ],
        result: 'read',
      },
      {
        id: '20',
        group: '进阶能力',
        title: '边聊边看顶部浮条',
        phase: 'floating_bar',
        note: '向上翻看历史消息或继续输入草稿时，顶部自动浮出轻量状态条，随时回看画面或叫停。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['卡片滚出视口自动出现顶栏浮条', '继续写新消息不丢草稿和焦点', '点击浮条随时回到网页画面'],
        steps: [
          { phase: 'floating_bar', label: '翻看历史 + 浮条' },
          { phase: 'running', label: '回到任务卡片' },
          { phase: 'completed', label: '拿到账单' },
        ],
      },
      {
        id: '21',
        group: '进阶能力',
        title: '上传文件到网页',
        phase: 'upload_confirm',
        note: '把聊天里的文件提交到目标网站前，先展示文件名与去向征得同意，再安全上传。',
        prompt: '把这份《2026年Q4财务对账单.pdf》上传到北辰云盘的财务归档目录。',
        highlights: ['上传前明确展示文件名与目标网站', '确认后才发送本地文件', '上传完成留存清晰记录'],
        steps: [
          { phase: 'upload_confirm', label: '确认上传文件' },
          { phase: 'resuming', label: '正在上传' },
          { phase: 'upload_done', label: '上传完成' },
        ],
      },
      {
        id: '22',
        group: '进阶能力',
        title: '登录态与定时复用',
        phase: 'profile_manage',
        note: '支持按需选择「记住登录态」或「临时无痕」，可单独清除某个网站登录；定时任务遇登录过期会自动唤醒续签。',
        prompt: '每周五下午自动帮我去北辰云盘拉一次最新账单。',
        highlights: ['记住登录态与临时无痕灵活切换', '支持按单个网站一键清除登录', '定时任务遇过期自动发提醒续签'],
        steps: [
          { phase: 'profile_manage', label: '登录态管理' },
          { phase: 'schedule_expired', label: '定时遇登录过期' },
          { phase: 'human', label: '续登一次' },
          { phase: 'completed', label: '恢复定时拉取' },
        ],
      },
      {
        id: '23',
        group: '进阶能力',
        title: '网页内操作动效',
        phase: 'ag_acting',
        note: '克制极简的客户端矢量叠层（经 WebRTC DataChannel 驱动、零截屏污染）：观察思考期仅保留静谧蓝边（无假光标游走、无顶部扫光）；实际操作时才以目标蓝框为主，配合 180ms 极简指针与单环微涟漪；状态与控制统一收口至顶栏（无重复页内 Dock），人工接管时彻底无遮挡。',
        prompt: '帮我筛选北辰云盘 2026 年的 11 月和 12 月账单并批量导出。',
        highlights: ['思考期仅静谧蓝边，无假光标与扫光噪音', '操作期目标蓝框为主 + 180ms 指针与单环微涟漪', '控制收口顶栏无重复页内 Dock，接管零遮挡'],
        steps: [
          { phase: 'ag_thinking', label: '静谧观察（无假光标）' },
          { phase: 'ag_acting', label: '目标蓝框与微涟漪' },
          { phase: 'ag_waiting', label: '等待接手琥珀边' },
          { phase: 'human', label: '由你操作无遮挡' },
        ],
        initialSurface: 'browser',
      },
      {
        id: '24',
        group: '进阶能力',
        title: '锚定审批与极速接管',
        phase: 'approval',
        note: '高危落点经真实 DOM 风险接地与 Checked Click 复核后，在目标按钮旁弹出 350ms 武装审批胶囊（不遮挡原按钮）；运行中单击画面无感接管、1 秒双击 Esc 急停，全屏保留底部悬浮控制条。',
        prompt: '帮我批量导出北辰云盘 11 月和 12 月账单，提交前让我确认。',
        highlights: ['目标按钮旁锚定审批（350ms 防误触 · 零遮挡）', '单击画面无感接管 · 双击 Esc 急停', '全屏查看保留悬浮控制条 · 落点真实风控'],
        steps: [
          { phase: 'approval', label: '目标旁锚定审批' },
          { phase: 'ag_acting', label: '单击接管 / 双击Esc' },
          { phase: 'human', label: '接管无遮挡' },
          { phase: 'stopped', label: '急停保留成果' },
        ],
        delivered: 1,
        initialSurface: 'browser',
      },
      {
        id: '25',
        group: '进阶能力',
        title: '聊天内安全卡片免接管登录',
        phase: 'chat_vault_login',
        note: '遇到登录或 2FA 验证时无需切去手动接管网页：直接在聊天卡片中一键选用密码本登录、输入其他账号并顺手保存，或直填 2FA/短信验证码，密码在浏览器隔离世界边界注入后自动续跑。',
        prompt: '帮我打开北辰云盘，导出 11 月和 12 月的账单。',
        highlights: ['免接管聊天内一键安全登录与 2FA 续跑', '明文不进对话与 LLM 上下文（隔离世界直填）', '支持直填新账号顺手保存到密码本'],
        steps: [
          { phase: 'chat_vault_login', label: '聊天内安全登录', surface: 'chat' },
          { phase: 'chat_vault_otp', label: '聊天内 2FA / OTP', surface: 'chat' },
          { phase: 'resuming', label: '自动续跑', surface: 'chat' },
          { phase: 'completed', label: '拿到账单', surface: 'chat' },
        ],
        initialSurface: 'chat',
      },
      {
        id: '26',
        group: '进阶能力',
        title: '新表单安全采集（secret-ref）',
        phase: 'secret_collect',
        note: '面对注册、新建空间或配置新密码等多字段表单（无匹配密码本账号）时，助手不把空白网页甩给你，而是先在聊天内一次性安全采集，转为仅单次有效、严格同源的 secret-ref 句柄自动填表，提交前再由你核对。',
        prompt: '帮我在北辰云盘新建一个「2026 审计协作空间」，设置初始访问密码并开通。',
        highlights: ['多字段混采（普通项 + 敏感密码项）不甩空白表单', '一次性 secret-ref 句柄按精确域名边界解引用注入', '填表与最终提交分离，明文绝不落盘聊天记录'],
        steps: [
          { phase: 'secret_collect', label: '聊天内安全采集', surface: 'chat' },
          { phase: 'secret_filling', label: '句柄边界填表', surface: 'browser' },
          { phase: 'approval', label: '提交前核对', surface: 'browser' },
          { phase: 'completed', label: '空间已创建', surface: 'chat' },
        ],
        result: 'read',
        initialSurface: 'chat',
      },
      {
        id: '27',
        group: '进阶能力',
        title: '工作流 0-Token 回放与自愈',
        phase: 'wf_replay',
        note: '高频网页流程沉淀为受控沙箱脚本后，日常以 0 LLM Token 确定性秒级回放；若因网站改版导致选择器失效（绝不含登录/支付拦截），自动触发 LLM 观察活页、修复脚本并升级版本。',
        prompt: '按保存的「北辰月度账单汇总」工作流，直接帮我拉取本月账单。',
        highlights: ['沙箱 JS REPL 0-Token 确定性回放 + Playbook 加速', '网站改版自动触发 LLM 自愈并升级版本 (v1 → v2)', '安全铁律：登录墙 / 支付 / CAPTCHA 绝不自愈'],
        steps: [
          { phase: 'wf_replay', label: '0-Token 回放', surface: 'browser' },
          { phase: 'wf_heal', label: '改版自动自愈', surface: 'browser' },
          { phase: 'completed', label: '新版回放交付', surface: 'chat' },
        ],
        initialSurface: 'browser',
      },
    ],
  },
];

export const scenarios = scenarioGroups.flatMap(group => group.scenarios);

export const phaseLabels: Record<Phase, string> = {
  setup: '准备浏览器环境',
  grant: '选择协助范围',
  running: '助手正在处理',
  approval: '等待你确认',
  waiting: '需要你操作',
  human: '由你操作中',
  resuming: '正在继续处理',
  completed: '已完成',
  partial: '部分完成',
  stopped: '已停止',
  login_error: '登录跳转失败',
  snapshot: '弱网 · 低频截图',
  denied: '已取消',
  vault_ask: '密码本填入确认',
  vault_manage: '密码本管理',
  mobile_push: '收到手机提醒',
  mobile_slider: '完成滑块验证',
  mobile_bg: '后台隐私保护',
  payment_wait: '请你亲自核对支付',
  floating_bar: '后台处理中',
  upload_confirm: '确认上传文件',
  upload_done: '文件已上传',
  profile_manage: '登录态设置',
  schedule_expired: '定时任务需续登',
  ag_thinking: '助手正在观察页面',
  ag_acting: '助手正在操作页面',
  ag_waiting: '等待你接手',
  chat_vault_login: '聊天内安全登录',
  chat_vault_otp: '聊天内 2FA 验证',
  secret_collect: '安全采集表单信息',
  secret_filling: '句柄边界填表中',
  wf_replay: '0-Token 工作流回放',
  wf_heal: '工作流改版自愈中',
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
