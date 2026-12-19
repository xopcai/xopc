import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowUpRight,
  BarChart3,
  BookmarkPlus,
  Calendar,
  Check,
  ChevronRight,
  ClipboardCheck,
  Columns2,
  FileText,
  Layers,
  MessageCircle,
  Minus,
  Monitor,
  Moon,
  PanelRightOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';

type ScenarioId = '01' | '02' | '03' | '04' | '05' | '06' | '07' | '08' | '09' | '10';

type RichScenario = {
  id: ScenarioId;
  group: string;
  title: string;
  note: string;
  prompt: string;
  highlights: string[];
  steps: { key: string; label: string }[];
  mobile?: boolean;
};

const groups: { title: string; scenarios: RichScenario[] }[] = [
  {
    title: '克制出卡与交互',
    scenarios: [
      {
        id: '01',
        group: '克制出卡与交互',
        title: '克制出卡：文字与图表优先',
        note: '简单问答用文字直给，单指标趋势直接出轻图表；只有真正需要多维对比或表单填报时才亮出动态交互卡，避免满屏大卡片打断阅读。',
        prompt: '帮我看看 Q4 每月营收走势，顺便对比一下三个云服务方案。',
        highlights: ['日常问答默认纯文字，绝不硬套花哨卡片', '趋势数据直接出轻图表，一目了然', '单轮回复最多 1 张主交互卡，阅读始终清爽'],
        steps: [
          { key: 'text', label: '简单问答只回文字' },
          { key: 'chart', label: '趋势查询直接出图' },
          { key: 'card', label: '多维对比才出交互卡' },
        ],
      },
      {
        id: '02',
        group: '克制出卡与交互',
        title: '多方案结构化对比卡',
        note: '面对 2 个以上方案时，用结构化卡片承载核心参数与筛选；正文只写 1 句结论引导，绝不把卡片里的数据用文字再复述一遍。',
        prompt: '帮我对比这三套企业云盘方案，看看我们 80 人团队选哪个最合适。',
        highlights: ['正文 1 句给结论，不重复罗列卡片数据', '支持原地按偏好筛选并直接点选方案', '选定后原地锁定结论，助手无缝接着推进'],
        steps: [
          { key: 'browse', label: '浏览与筛选方案' },
          { key: 'picked', label: '选定方案并续聊' },
        ],
      },
      {
        id: '03',
        group: '克制出卡与交互',
        title: '多字段表单与原地回执',
        note: '需要一次补充多个参数时，用整洁表单一步收齐；提交后卡片原地切换为「已提交回执」，对话记录干净可读，绝不吐出原始数据代码。',
        prompt: '帮我安排下周去深圳出差的行程和酒店预算。',
        highlights: ['多字段一次收齐，无需来回追问 5 轮', '提交后原地变为已提交回执，防重复提交', '已填信息自动进入后续推理，对话不乱'],
        steps: [
          { key: 'form', label: '填写出差条件' },
          { key: 'submitted', label: '已提交原地回执' },
        ],
      },
      {
        id: '04',
        group: '克制出卡与交互',
        title: '流式增量任务看板',
        note: '耗时多步骤分析不连刷多条消息，而是在同一张看板里原地刷新进度、步骤与关键数字，随时掌握最新进展。',
        prompt: '帮我汇总今年 4 个大区的客户续约数据，整理出高风险清单。',
        highlights: ['同一张看板原地刷新，绝不刷屏发十几条消息', '阶段进度与核心指标实时联动跳动', '完成后直接沉淀为可查看的结果卡片'],
        steps: [
          { key: 'step1', label: '开始拉取数据' },
          { key: 'step2', label: '增量分析中' },
          { key: 'step3', label: '汇总完成' },
        ],
      },
    ],
  },
  {
    title: '画布协作与微应用',
    scenarios: [
      {
        id: '05',
        group: '画布协作与微应用',
        title: '一键推入右侧双栏画布',
        note: '遇到宽表、多维筛选或精细调整时，点右上角即可把卡片推入右侧画布，左侧继续自然对话、右侧实时操作，互不遮挡。',
        prompt: '把今年各产品线的季度毛利明细整理出来，我要按部门筛选看看。',
        highlights: ['对话内先给轻量预览，需要时一键推入右侧', '左侧聊思路、右侧调筛选，双栏实时联动', '收起画布后依然保留刚才的筛选状态'],
        steps: [
          { key: 'inline', label: '对话流内预览' },
          { key: 'canvas', label: '推入右侧双栏画布' },
          { key: 'synced', label: '左聊右改联动总结' },
        ],
      },
      {
        id: '06',
        group: '画布协作与微应用',
        title: '外部工具自带交互界面',
        note: '接入的日历、工单等外部工具自带专属画面时，先用骨架屏平稳加载；查看筛选直接生效，涉及改日程或批量修改前先征得你同意。',
        prompt: '打开我本周的项目日程面板，把未完成的评审项筛选出来看看。',
        highlights: ['加载过程统一使用骨架屏，不跳动不白屏', '筛选查看等只读操作直接响应零打扰', '涉及修改外部数据时先弹清晰确认再执行'],
        steps: [
          { key: 'loading', label: '骨架屏加载' },
          { key: 'ready', label: '只读筛选直通' },
          { key: 'confirm', label: '写操作先确认' },
          { key: 'done', label: '已更新日程' },
        ],
      },
      {
        id: '07',
        group: '画布协作与微应用',
        title: '临时小工具保存为我的应用',
        note: '对话里临时生成的互动测算器如果以后还会常用，点一下就能保存成常驻个人应用，保留你的参数配置，无缝衔接「应用与空间」。',
        prompt: '帮我做一个季度部门预算分摊滑块工具，方便开会时现场拉比例。',
        highlights: ['先在对话里直接拖动试用，零安装门槛', '满意后一键保存为常驻应用，保留当前配置', '自然衔接到「应用与空间」持续复用'],
        steps: [
          { key: 'try', label: '对话内拖动试用' },
          { key: 'promoted', label: '已保存为常驻应用' },
        ],
      },
    ],
  },
  {
    title: '跨端与降级兜底',
    scenarios: [
      {
        id: '08',
        group: '跨端与降级兜底',
        title: '刷新与跨端状态保留',
        note: '你已经确认或提交过的卡片，刷新页面或换台设备打开后都会完整保留已提交状态，绝不会清空回空白或诱导二次重复提交。',
        prompt: '帮我发起 12 月团队团建费用预审单。',
        highlights: ['卡片状态持久化保存，刷新页面不丢失', '已提交状态跨桌面与手机实时一致', '自动锁定提交按钮，杜绝误点重复提交'],
        steps: [
          { key: 'desktop', label: '桌面端已提交' },
          { key: 'reloading', label: '刷新恢复中' },
          { key: 'mobile_sync', label: '手机端打开同步' },
        ],
      },
      {
        id: '09',
        group: '跨端与降级兜底',
        title: '手机小屏自适应与抽屉展开',
        note: '在手机窄屏下，复杂卡片自动折叠为清爽摘要卡；点击后以底部抽屉展开完整选项，单手点选和滑动更顺手。',
        prompt: '帮我对比下三个供应商的物流报价，我路上用手机定。',
        highlights: ['手机对话流保持单列紧凑，不横向溢出', '复杂筛选与对比用底部抽屉承接，单手好按', '确认收起后结果清晰回写到对话卡片'],
        steps: [
          { key: 'compact', label: '对话内紧凑卡片' },
          { key: 'sheet', label: '底部抽屉展开操作' },
          { key: 'done', label: '已选定并收起' },
        ],
        mobile: true,
      },
      {
        id: '10',
        group: '跨端与降级兜底',
        title: '外部聊天与分享页自动降级',
        note: '在微信、Telegram 等外部消息软件或只读分享链接中，无法运行互动卡片时自动呈现排版清晰的文字摘要，核心结论与数据绝不丢失。',
        prompt: '把刚才的云盘方案对比结果分享给财务同事看看。',
        highlights: ['外部聊天自动输出结构化文字摘要，零乱码', '只读分享页保留完整结论与数据明细', '无论在哪一端打开都能看懂完整上下文'],
        steps: [
          { key: 'app', label: '应用内交互卡片' },
          { key: 'im', label: '外部聊天文字摘要' },
          { key: 'share', label: '只读分享页视图' },
        ],
      },
    ],
  },
];

const allScenarios = groups.flatMap(g => g.scenarios);

const plans = [
  { id: 'std', name: '云帆 Standard', price: '¥4,800/年', tag: '性价比优先', seats: '100 人', space: '2 TB', audit: '基础日志', rec: false },
  { id: 'pro', name: '北辰 Pro', price: '¥7,200/年', tag: '性价比优先', seats: '120 人', space: '5 TB', audit: '完整留痕 + 2FA', rec: true },
  { id: 'ent', name: '星河 Enterprise', price: '¥14,500/年', tag: '极速部署', seats: '不限人数', space: '20 TB', audit: '私有化 + SSO', rec: false },
];

const quarterRows = [
  { dept: '企业云盘', q3: 186, q4: 242, margin: '68%', group: '核心产品' },
  { dept: '智能协作', q3: 124, q4: 168, margin: '61%', group: '核心产品' },
  { dept: '政企定制', q3: 92, q4: 118, margin: '54%', group: '行业方案' },
  { dept: '开放接口', q3: 48, q4: 74, margin: '76%', group: '行业方案' },
];

const scheduleItems = [
  { id: 'ev-1', title: 'Q4 财务结账复核会', time: '周四 14:00', status: '待完成', owner: '财务组' },
  { id: 'ev-2', title: '移动端体验验收评审', time: '周四 16:30', status: '待完成', owner: '产品组' },
  { id: 'ev-3', title: '供应商续约终审', time: '周五 10:30', status: '已确认', owner: '采购组' },
];

function App() {
  const [scenario, setScenario] = useState<RichScenario>(allScenarios[1]);
  const [stage, setStage] = useState<string>(allScenarios[1].steps[0].key);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [feedback, setFeedback] = useState('');

  // Interactive states across scenarios
  const [planFilter, setPlanFilter] = useState<'全部' | '性价比优先' | '极速部署'>('全部');
  const [selectedPlan, setSelectedPlan] = useState<string>('pro');
  const [hoveredMonth, setHoveredMonth] = useState<number>(3);

  // Scenario 03 form state
  const [tripCity, setTripCity] = useState('深圳');
  const [tripDays, setTripDays] = useState(3);
  const [tripBudget, setTripBudget] = useState('¥4,500');
  const [needHotel, setNeedHotel] = useState(true);
  const [tripNote, setTripNote] = useState('优先靠近南山科技园');

  // Scenario 05 canvas filter
  const [canvasFilter, setCanvasFilter] = useState<'全部' | '核心产品' | '行业方案'>('全部');

  // Scenario 06 external tool filter
  const [issueFilter, setIssueFilter] = useState<'全部' | '待完成'>('待完成');

  // Scenario 07 budget allocator sliders
  const [rdPct, setRdPct] = useState(50);
  const [mktPct, setMktPct] = useState(30);
  const opsPct = Math.max(0, 100 - rdPct - mktPct);

  // Scenario 09 mobile sheet selection
  const [vendor, setVendor] = useState<'顺捷冷链' | '星达专线' | '安通快运'>('星达专线');

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  // Auto-advance simulated reload in Scenario 08
  useEffect(() => {
    if (scenario.id !== '08' || stage !== 'reloading') return;
    const t = window.setTimeout(() => {
      setStage('desktop');
      setFeedback('页面已重新加载，已提交的预审单状态完整保留，未重复提交');
    }, 950);
    return () => window.clearTimeout(t);
  }, [scenario.id, stage]);

  function selectScenario(next: RichScenario) {
    setScenario(next);
    setStage(next.steps[0].key);
    setDevice(next.mobile ? 'mobile' : 'desktop');
    setFeedback('');
  }

  function jumpStage(key: string) {
    setStage(key);
    setFeedback('');
    if (scenario.id === '08') {
      if (key === 'mobile_sync') setDevice('mobile');
      else if (key === 'desktop') setDevice('desktop');
    }
  }

  const isSplitCanvas = scenario.id === '05' && (stage === 'canvas' || stage === 'synced') && device === 'desktop';
  const filteredPlans = planFilter === '全部' ? plans : plans.filter(p => p.tag === planFilter);
  const pickedPlanObj = plans.find(p => p.id === selectedPlan) ?? plans[1];
  const filteredRows = canvasFilter === '全部' ? quarterRows : quarterRows.filter(r => r.group === canvasFilter);
  const filteredIssues = issueFilter === '全部' ? scheduleItems : scheduleItems.filter(i => i.status === '待完成');

  const monthlyRev = [
    { label: '9 月', value: 410, pct: 64 },
    { label: '10 月', value: 465, pct: 74 },
    { label: '11 月', value: 528, pct: 86 },
    { label: '12 月', value: 602, pct: 100 },
  ];

  function renderMainContent() {
    if (scenario.id === '01') {
      return (
        <>
          <div className="user-message">
            {stage === 'text'
              ? '我们 12 月营收比 11 月增长了多少？'
              : stage === 'chart'
                ? '帮我看看 Q4 每月营收走势。'
                : '帮我对比一下这三套企业云盘方案。'}
          </div>
          <div className="agent-turn">
            <div className="agent-name">Ada</div>
            {stage === 'text' ? (
              <>
                <p className="ru-lead">
                  12 月营收为 <strong>¥602 万</strong>，比 11 月（¥528 万）增长了 <strong>¥74 万（+14.0%）</strong>，主要来自企业版续约集中回款。
                </p>
                <div className="ru-actions">
                  <button type="button" className="btn btn-soft btn-xs" onClick={() => jumpStage('chart')}>
                    看月度走势图
                  </button>
                </div>
              </>
            ) : stage === 'chart' ? (
              <>
                <p className="ru-lead">Q4 营收连续三个月走高，12 月达到季度峰值 ¥602 万：</p>
                <div className="ru-card">
                  <div className="ru-card-head">
                    <div className="ru-card-head-left">
                      <span className="ru-icon-box"><BarChart3 size={16} /></span>
                      <div className="ru-card-title-wrap">
                        <strong>Q4 月度营收走势（万元）</strong>
                        <span>点击柱条查看当月详情</span>
                      </div>
                    </div>
                    <span className="ru-pill" data-tone="accent">轻图表</span>
                  </div>
                  <div className="ru-chart-box">
                    <div className="ru-chart-bars">
                      {monthlyRev.map((m, idx) => (
                        <button
                          key={m.label}
                          type="button"
                          className={`ru-bar-col${hoveredMonth === idx ? ' is-highlight' : ''}`}
                          onClick={() => {
                            setHoveredMonth(idx);
                            setFeedback(`${m.label} 营收 ¥${m.value} 万`);
                          }}
                        >
                          <span className="ru-bar-val">¥{m.value}</span>
                          <span className="ru-bar-fill" style={{ height: `${m.pct}%` }} />
                          <span className="ru-bar-label">{m.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <>
                <p className="ru-lead">80 人团队推荐 <strong>北辰 Pro</strong>，兼顾 5 TB 空间与 2FA 审计留痕：</p>
                <div className="ru-card">
                  <div className="ru-card-head">
                    <div className="ru-card-head-left">
                      <span className="ru-icon-box"><Layers size={16} /></span>
                      <div className="ru-card-title-wrap">
                        <strong>企业云盘方案对比</strong>
                        <span>单轮仅呈现 1 张主交互卡</span>
                      </div>
                    </div>
                    <span className="ru-pill" data-tone="accent">动态对比卡</span>
                  </div>
                  <div className="ru-compare-list">
                    {plans.slice(0, 2).map(plan => (
                      <button
                        key={plan.id}
                        type="button"
                        className={`ru-plan-item${selectedPlan === plan.id ? ' is-selected' : ''}`}
                        onClick={() => {
                          setSelectedPlan(plan.id);
                          setFeedback(`已选中「${plan.name}」`);
                        }}
                      >
                        <div className="ru-plan-top">
                          <span className="ru-plan-name">
                            {plan.name}
                            {plan.rec ? <span className="ru-pill" data-tone="accent">推荐</span> : null}
                          </span>
                          <span className="ru-plan-price">{plan.price}</span>
                        </div>
                        <span className="ru-muted-note">{plan.seats} · {plan.space} · {plan.audit}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </>
      );
    }

    if (scenario.id === '02') {
      const picked = stage === 'picked';
      return (
        <>
          <div className="user-message">{scenario.prompt}</div>
          <div className="agent-turn">
            <div className="agent-name">Ada</div>
            <p className="ru-lead">
              综合你们 80 人规模与合规要求，优先推荐 <strong>北辰 Pro</strong>，你可以直接在下方筛选并确认：
            </p>
            <div className="ru-card">
              <div className="ru-card-head">
                <div className="ru-card-head-left">
                  <span className="ru-icon-box" data-tone={picked ? 'success' : 'active'}>
                    {picked ? <Check size={16} /> : <Layers size={16} />}
                  </span>
                  <div className="ru-card-title-wrap">
                    <strong>{picked ? `已选定：${pickedPlanObj.name}` : '企业云盘方案对比'}</strong>
                    <span>{picked ? `${pickedPlanObj.price} · 已锁定本轮决策` : '3 个候选方案 · 点击切换选中'}</span>
                  </div>
                </div>
                <span className="ru-pill" data-tone={picked ? 'success' : 'accent'}>
                  {picked ? '已确认' : '可筛选'}
                </span>
              </div>

              {picked ? (
                <div className="ru-receipt-rows">
                  <div className="ru-receipt-row"><span>选定方案</span><strong>{pickedPlanObj.name}</strong></div>
                  <div className="ru-receipt-row"><span>年度费用</span><strong>{pickedPlanObj.price}</strong></div>
                  <div className="ru-receipt-row"><span>核心配置</span><strong>{pickedPlanObj.seats} · {pickedPlanObj.space} · {pickedPlanObj.audit}</strong></div>
                </div>
              ) : (
                <>
                  <div className="ru-chips" role="group" aria-label="筛选偏好">
                    {(['全部', '性价比优先', '极速部署'] as const).map(tag => (
                      <button
                        key={tag}
                        type="button"
                        className={`ru-chip${planFilter === tag ? ' is-active' : ''}`}
                        onClick={() => setPlanFilter(tag)}
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                  <div className="ru-compare-list">
                    {filteredPlans.map(plan => (
                      <button
                        key={plan.id}
                        type="button"
                        className={`ru-plan-item${selectedPlan === plan.id ? ' is-selected' : ''}`}
                        onClick={() => setSelectedPlan(plan.id)}
                      >
                        <div className="ru-plan-top">
                          <span className="ru-plan-name">
                            {plan.name}
                            {plan.rec ? <span className="ru-pill" data-tone="accent">推荐</span> : null}
                          </span>
                          <span className="ru-plan-price">{plan.price}</span>
                        </div>
                        <div className="ru-plan-metrics">
                          <div className="ru-metric-cell"><span>席位</span><strong>{plan.seats}</strong></div>
                          <div className="ru-metric-cell"><span>容量</span><strong>{plan.space}</strong></div>
                          <div className="ru-metric-cell"><span>安全</span><strong>{plan.audit}</strong></div>
                        </div>
                      </button>
                    ))}
                  </div>
                  <div className="ru-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => {
                        setStage('picked');
                        setFeedback(`已选定「${pickedPlanObj.name}」，Ada 正在整理采购清单`);
                      }}
                    >
                      选定 {pickedPlanObj.name}
                    </button>
                  </div>
                </>
              )}
            </div>
            {picked ? (
              <p className="agent-followup">
                收到，已锁定 <strong>{pickedPlanObj.name}</strong>。接下来我直接帮你起草一份给财务的采购立项说明，包含年度预算和迁移排期。
              </p>
            ) : null}
          </div>
        </>
      );
    }

    if (scenario.id === '03') {
      const done = stage === 'submitted';
      return (
        <>
          <div className="user-message">{scenario.prompt}</div>
          <div className="agent-turn">
            <div className="agent-name">Ada</div>
            <p className="ru-lead">先确认一下天数、预算和住宿偏好，填完我一次性出好完整行程：</p>
            <div className="ru-card">
              <div className="ru-card-head">
                <div className="ru-card-head-left">
                  <span className="ru-icon-box" data-tone={done ? 'success' : 'active'}>
                    {done ? <ClipboardCheck size={16} /> : <SlidersHorizontal size={16} />}
                  </span>
                  <div className="ru-card-title-wrap">
                    <strong>{done ? '出差偏好已提交' : '补充出差安排'}</strong>
                    <span>{done ? '已原地锁定回执，不会重复提交' : '4 项偏好 · 一次收齐'}</span>
                  </div>
                </div>
                <span className="ru-pill" data-tone={done ? 'success' : 'accent'}>
                  {done ? '已提交' : '待填写'}
                </span>
              </div>

              {done ? (
                <div className="ru-receipt-rows">
                  <div className="ru-receipt-row"><span>目的地与天数</span><strong>{tripCity} · {tripDays} 天</strong></div>
                  <div className="ru-receipt-row"><span>总预算上限</span><strong>{tripBudget}</strong></div>
                  <div className="ru-receipt-row"><span>酒店安排</span><strong>{needHotel ? '需要一并预订' : '暂不需要'}</strong></div>
                  <div className="ru-receipt-row"><span>补充偏好</span><strong>{tripNote || '无'}</strong></div>
                </div>
              ) : (
                <div className="ru-form-grid">
                  <div className="ru-field">
                    <span className="ru-field-label">目的地</span>
                    <div className="ru-chips">
                      {['深圳', '上海', '北京'].map(c => (
                        <button
                          key={c}
                          type="button"
                          className={`ru-chip${tripCity === c ? ' is-active' : ''}`}
                          onClick={() => setTripCity(c)}
                        >
                          {c}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="ru-stepper-row">
                    <span className="ru-field-label">出差天数</span>
                    <div className="ru-stepper">
                      <button type="button" className="icon-btn" aria-label="减少天数" onClick={() => setTripDays(d => Math.max(1, d - 1))}><Minus size={14} /></button>
                      <strong>{tripDays} 天</strong>
                      <button type="button" className="icon-btn" aria-label="增加天数" onClick={() => setTripDays(d => Math.min(10, d + 1))}><Plus size={14} /></button>
                    </div>
                  </div>
                  <div className="ru-field">
                    <span className="ru-field-label">预算上限</span>
                    <div className="ru-chips">
                      {['¥3,000', '¥4,500', '¥6,000'].map(b => (
                        <button
                          key={b}
                          type="button"
                          className={`ru-chip${tripBudget === b ? ' is-active' : ''}`}
                          onClick={() => setTripBudget(b)}
                        >
                          {b}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="blueprint-row"
                    onClick={() => setNeedHotel(v => !v)}
                  >
                    <span className="blueprint-copy">
                      <strong>同时推荐酒店</strong>
                      <small>按差旅标准筛选高评分酒店</small>
                    </span>
                    <span className={`switch-pill${needHotel ? ' is-on' : ''}`} aria-hidden="true" />
                  </button>
                  <label className="ru-field">
                    <span className="ru-field-label">补充偏好（选填）</span>
                    <input className="ru-input" value={tripNote} onChange={e => setTripNote(e.target.value)} />
                  </label>
                  <div className="ru-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => {
                        setStage('submitted');
                        setFeedback('表单已提交，卡片原地转为回执，对话中不输出原始数据');
                      }}
                    >
                      提交并生成行程
                    </button>
                  </div>
                </div>
              )}
            </div>
            {done ? (
              <p className="agent-followup">
                已收到你的 {tripCity} {tripDays} 天行程要求（预算 {tripBudget}{tripNote ? `，${tripNote}` : ''}）。我挑了 2 班早间直飞航班和 2 家符合你偏好的高评分协议酒店，总价约 ¥3,890。
              </p>
            ) : null}
          </div>
        </>
      );
    }

    if (scenario.id === '04') {
      const pct = stage === 'step1' ? 28 : stage === 'step2' ? 68 : 100;
      const done = stage === 'step3';
      const scanned = stage === 'step1' ? '32 / 140' : stage === 'step2' ? '104 / 140' : '140 / 140';
      const risks = stage === 'step1' ? '—' : stage === 'step2' ? '5 家' : '8 家';
      const amount = stage === 'step1' ? '—' : stage === 'step2' ? '¥142 万' : '¥218 万';
      return (
        <>
          <div className="user-message">{scenario.prompt}</div>
          <div className="agent-turn">
            <div className="agent-name">Ada</div>
            <div className="ru-card">
              <div className="ru-card-head">
                <div className="ru-card-head-left">
                  <span className="ru-icon-box" data-tone={done ? 'success' : 'active'}>
                    {done ? <Check size={16} /> : <Sparkles size={16} />}
                  </span>
                  <div className="ru-card-title-wrap">
                    <strong>{done ? '四大区续约风险看板已就绪' : '正在汇总四大区续约数据'}</strong>
                    <span>{done ? '同一张看板原地完成更新' : '实时增量更新，无需翻找历史气泡'}</span>
                  </div>
                </div>
                <span className="ru-pill" data-tone={done ? 'success' : 'accent'}>
                  {done ? '已完成' : `${pct}%`}
                </span>
              </div>

              <div className="ru-progress-track">
                <div className={`ru-progress-fill${done ? ' is-done' : ''}`} style={{ width: `${pct}%` }} />
              </div>

              <div className="ru-kpi-row">
                <div className="ru-kpi"><span>已核查客户</span><strong>{scanned}</strong></div>
                <div className="ru-kpi"><span>高风险客户</span><strong>{risks}</strong></div>
                <div className="ru-kpi"><span>待跟进金额</span><strong>{amount}</strong></div>
              </div>

              <div className="ru-task-steps">
                {[
                  { label: '拉取华东 / 华南 / 华北 / 西南续约表', state: stage === 'step1' ? 'active' : 'done' },
                  { label: '交叉核对近 30 天活跃度与工单记录', state: stage === 'step1' ? 'pending' : stage === 'step2' ? 'active' : 'done' },
                  { label: '生成高风险客户清单与挽留建议', state: stage === 'step3' ? 'done' : 'pending' },
                ].map(item => (
                  <div key={item.label} className={`ru-task-step${item.state === 'done' ? ' is-done' : item.state === 'active' ? ' is-active' : ''}`}>
                    <span className="ru-step-dot">
                      {item.state === 'done' ? <Check size={11} /> : item.state === 'active' ? <RefreshCw size={10} /> : null}
                    </span>
                    <span>{item.label}</span>
                  </div>
                ))}
              </div>

              {!done ? (
                <div className="ru-actions">
                  <button
                    type="button"
                    className="btn btn-soft btn-xs"
                    onClick={() => {
                      const next = stage === 'step1' ? 'step2' : 'step3';
                      setStage(next);
                      setFeedback(next === 'step2' ? '已原地刷新分析进度与风险计数' : '全部汇总完成');
                    }}
                  >
                    模拟推进下一阶段
                  </button>
                </div>
              ) : null}
            </div>
            {done ? (
              <p className="agent-followup">
                8 家高风险客户集中在华东与华南区（合计 ¥218 万），其中 3 家合同 30 天内到期，建议优先安排客户成功团队本周回访。
              </p>
            ) : null}
          </div>
        </>
      );
    }

    if (scenario.id === '05') {
      const opened = stage === 'canvas' || stage === 'synced';
      return (
        <>
          <div className="user-message">{scenario.prompt}</div>
          <div className="agent-turn">
            <div className="agent-name">Ada</div>
            <p className="ru-lead">
              今年 Q4 整体毛利率提升至 <strong>64.8%</strong>。明细列较多，{opened ? '已在右侧画布展开，筛选后随时告诉我生成结论。' : '建议推入右侧画布筛选查看：'}
            </p>
            <div className="ru-card">
              <div className="ru-card-head">
                <div className="ru-card-head-left">
                  <span className="ru-icon-box"><Columns2 size={16} /></span>
                  <div className="ru-card-title-wrap">
                    <strong>产品线季度毛利明细</strong>
                    <span>{opened ? `已在右侧展开 · 当前筛选：${canvasFilter}` : '4 条产品线 · 含 Q3/Q4 对比'}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-soft btn-xs"
                  onClick={() => {
                    const next = opened ? 'inline' : 'canvas';
                    setStage(next);
                    setFeedback(next === 'canvas' ? '已推入右侧双栏画布，左侧可继续对话' : '已收起右侧画布，筛选条件已保留');
                  }}
                >
                  <PanelRightOpen size={12} />
                  <span>{opened ? '收起画布' : '右侧展开'}</span>
                </button>
              </div>
              {!opened ? (
                <div className="ru-receipt-rows">
                  {filteredRows.slice(0, 2).map(r => (
                    <div className="ru-receipt-row" key={r.dept}>
                      <span>{r.dept}</span>
                      <strong>Q4 ¥{r.q4} 万 · 毛利 {r.margin}</strong>
                    </div>
                  ))}
                  <span className="ru-muted-note">共 {filteredRows.length} 项，点击「右侧展开」查看完整宽表与部门筛选</span>
                </div>
              ) : null}
            </div>
            {stage === 'synced' ? (
              <>
                <div className="user-message">就按右侧筛选出的「{canvasFilter}」写 3 句汇报摘要。</div>
                <p className="agent-followup">
                  已同步右侧「{canvasFilter}」视图：共 {filteredRows.length} 条业务线，Q4 合计营收 <strong>¥{filteredRows.reduce((s, r) => s + r.q4, 0)} 万</strong>，环比 Q3 增长稳健，高毛利产品占比进一步扩大。
                </p>
              </>
            ) : null}
          </div>
        </>
      );
    }

    if (scenario.id === '06') {
      const loading = stage === 'loading';
      const confirming = stage === 'confirm';
      const done = stage === 'done';
      return (
        <>
          <div className="user-message">{scenario.prompt}</div>
          <div className="agent-turn">
            <div className="agent-name">Ada</div>
            <div className="ru-card">
              <div className="ru-card-head">
                <div className="ru-card-head-left">
                  <span className="ru-icon-box" data-tone={done ? 'success' : confirming ? 'warning' : 'active'}>
                    <Calendar size={16} />
                  </span>
                  <div className="ru-card-title-wrap">
                    <strong>项目日程看板</strong>
                    <span>来自已连接的团队日历服务</span>
                  </div>
                </div>
                <span className="ru-pill" data-tone={done ? 'success' : confirming ? 'warning' : 'accent'}>
                  {loading ? '加载中' : confirming ? '等待确认' : done ? '已更新' : '交互视图'}
                </span>
              </div>

              {loading ? (
                <div className="ru-skeleton-stack" aria-label="正在加载日程视图">
                  <div className="ru-skel" style={{ height: 26, width: '58%' }} />
                  <div className="ru-skel" style={{ height: 46, width: '100%' }} />
                  <div className="ru-skel" style={{ height: 46, width: '100%' }} />
                </div>
              ) : (
                <>
                  <div className="ru-chips">
                    {(['待完成', '全部'] as const).map(f => (
                      <button
                        key={f}
                        type="button"
                        className={`ru-chip${issueFilter === f ? ' is-active' : ''}`}
                        onClick={() => {
                          setIssueFilter(f);
                          setFeedback(`只读筛选「${f}」直接生效，无需打扰确认`);
                        }}
                      >
                        {f} ({f === '全部' ? 3 : 2})
                      </button>
                    ))}
                  </div>
                  <div className="ru-issue-list">
                    {filteredIssues.map(item => (
                      <div className="ru-issue-row" key={item.id}>
                        <div>
                          <strong>{item.title}</strong>
                          <small>{done && item.status === '待完成' ? '已延至 下周一 14:00' : item.time} · {item.owner}</small>
                        </div>
                        <span className="ru-pill" data-tone={done && item.status === '待完成' ? 'success' : item.status === '待完成' ? 'warning' : 'neutral'}>
                          {done && item.status === '待完成' ? '已延期' : item.status}
                        </span>
                      </div>
                    ))}
                  </div>

                  {confirming ? (
                    <div className="ru-confirm-box">
                      <strong>确认修改 2 项外部团队日程？</strong>
                      <p>将「Q4 财务结账复核会」和「移动端体验验收评审」统一顺延至下周一，并通知参会人。</p>
                      <div className="ru-actions">
                        <button
                          type="button"
                          className="btn btn-primary btn-xs"
                          onClick={() => {
                            setStage('done');
                            setFeedback('已确认执行写操作，2 项日程已更新');
                          }}
                        >
                          允许本次修改
                        </button>
                        <button
                          type="button"
                          className="btn btn-soft btn-xs"
                          onClick={() => {
                            setStage('ready');
                            setFeedback('已取消修改，日程保持不变');
                          }}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : !done ? (
                    <div className="ru-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        onClick={() => {
                          setStage('confirm');
                          setFeedback('触发写操作前自动弹出清晰确认');
                        }}
                      >
                        把未完成项延至下周一
                      </button>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </div>
        </>
      );
    }

    if (scenario.id === '07') {
      const promoted = stage === 'promoted';
      const total = 200;
      const rdVal = Math.round((total * rdPct) / 100);
      const mktVal = Math.round((total * mktPct) / 100);
      const opsVal = total - rdVal - mktVal;
      return (
        <>
          <div className="user-message">{scenario.prompt}</div>
          <div className="agent-turn">
            <div className="agent-name">Ada</div>
            <p className="ru-lead">做好了一个 ¥200 万预算实时分摊工具，现场拖动滑块即可看各部门额度：</p>
            <div className="ru-card">
              <div className="ru-card-head">
                <div className="ru-card-head-left">
                  <span className="ru-icon-box" data-tone={promoted ? 'success' : 'active'}>
                    {promoted ? <Check size={16} /> : <SlidersHorizontal size={16} />}
                  </span>
                  <div className="ru-card-title-wrap">
                    <strong>季度部门预算分摊器</strong>
                    <span>{promoted ? '已保存为你的常驻应用，随时打开复用' : '临时互动工具 · 总盘 ¥200 万'}</span>
                  </div>
                </div>
                {promoted ? (
                  <span className="ru-pill" data-tone="success">已保存</span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-soft btn-xs"
                    onClick={() => {
                      setStage('promoted');
                      setFeedback('已保存为常驻应用，保留当前分摊比例配置');
                    }}
                  >
                    <BookmarkPlus size={12} />
                    <span>保存为应用</span>
                  </button>
                )}
              </div>

              <div className="ru-alloc-bar" aria-hidden="true">
                <div className="ru-alloc-seg" style={{ width: `${rdPct}%`, background: 'var(--color-accent)' }} />
                <div className="ru-alloc-seg" style={{ width: `${mktPct}%`, background: 'var(--color-success-solid)' }} />
                <div className="ru-alloc-seg" style={{ width: `${opsPct}%`, background: 'var(--color-warning-solid)' }} />
              </div>

              <div className="ru-slider-group">
                <label className="ru-slider-row">
                  <div className="ru-slider-head">
                    <span>研发投入</span>
                    <strong>{rdPct}% · ¥{rdVal} 万</strong>
                  </div>
                  <input
                    type="range"
                    min={20}
                    max={70}
                    value={rdPct}
                    onChange={e => {
                      const nextRd = Number(e.target.value);
                      setRdPct(nextRd);
                      if (nextRd + mktPct > 90) setMktPct(90 - nextRd);
                    }}
                  />
                </label>
                <label className="ru-slider-row">
                  <div className="ru-slider-head">
                    <span>市场增长</span>
                    <strong>{mktPct}% · ¥{mktVal} 万</strong>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={60}
                    value={mktPct}
                    onChange={e => {
                      const nextMkt = Number(e.target.value);
                      setMktPct(nextMkt);
                      if (rdPct + nextMkt > 90) setRdPct(90 - nextMkt);
                    }}
                  />
                </label>
                <div className="ru-receipt-row">
                  <span>运营与储备（自动结余）</span>
                  <strong>{opsPct}% · ¥{opsVal} 万</strong>
                </div>
              </div>

              {promoted ? (
                <div className="ru-actions">
                  <a className="btn btn-primary btn-xs" href="./apps-spaces-playbook.html">
                    前往「应用与空间」查看 <ArrowUpRight size={12} />
                  </a>
                </div>
              ) : null}
            </div>
          </div>
        </>
      );
    }

    if (scenario.id === '08') {
      const reloading = stage === 'reloading';
      const isMobileSync = stage === 'mobile_sync';
      return (
        <>
          <div className="user-message">{scenario.prompt}</div>
          <div className="agent-turn">
            <div className="agent-name">Ada</div>
            <div className="ru-card">
              <div className="ru-card-head">
                <div className="ru-card-head-left">
                  <span className="ru-icon-box" data-tone={reloading ? 'neutral' : 'success'}>
                    {reloading ? <RefreshCw size={16} /> : <ShieldCheck size={16} />}
                  </span>
                  <div className="ru-card-title-wrap">
                    <strong>12 月团建费用预审单</strong>
                    <span>{reloading ? '正在恢复历史交互状态…' : isMobileSync ? '已从桌面端同步提交记录' : '今天 14:22 由你确认提交'}</span>
                  </div>
                </div>
                <span className="ru-pill" data-tone={reloading ? 'neutral' : 'success'}>
                  {reloading ? '恢复中' : '已提交'}
                </span>
              </div>

              {reloading ? (
                <div className="ru-skeleton-stack">
                  <div className="ru-skel" style={{ height: 18, width: '75%' }} />
                  <div className="ru-skel" style={{ height: 18, width: '60%' }} />
                  <div className="ru-skel" style={{ height: 18, width: '82%' }} />
                </div>
              ) : (
                <>
                  <div className="ru-receipt-rows">
                    <div className="ru-receipt-row"><span>参与人数</span><strong>28 人</strong></div>
                    <div className="ru-receipt-row"><span>预估金额</span><strong>¥8,400（人均 ¥300）</strong></div>
                    <div className="ru-receipt-row"><span>审批流向</span><strong>直属主管 → 财务复核</strong></div>
                  </div>
                  <div className="ru-actions">
                    <button
                      type="button"
                      className="btn btn-soft btn-xs"
                      onClick={() => {
                        setStage('reloading');
                        setFeedback('模拟页面刷新，检验状态是否丢失');
                      }}
                    >
                      <RefreshCw size={12} />模拟刷新页面
                    </button>
                    <button type="button" className="btn btn-soft btn-xs" disabled>
                      已锁定，无需重复提交
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </>
      );
    }

    if (scenario.id === '09') {
      const done = stage === 'done';
      return (
        <>
          <div className="user-message">{scenario.prompt}</div>
          <div className="agent-turn">
            <div className="agent-name">Ada</div>
            <p className="ru-lead">
              三家报价已整理好，推荐 <strong>{vendor}</strong>，点卡片可在底部抽屉细看时效与条款：
            </p>
            <div className="ru-card">
              <div className="ru-card-head">
                <div className="ru-card-head-left">
                  <span className="ru-icon-box" data-tone={done ? 'success' : 'active'}>
                    {done ? <Check size={16} /> : <Layers size={16} />}
                  </span>
                  <div className="ru-card-title-wrap">
                    <strong>{done ? `已选定：${vendor}` : '3 家物流供应商报价'}</strong>
                    <span>{done ? '已回写到当前对话' : '次日达 · 含保价与签收回执'}</span>
                  </div>
                </div>
                <span className="ru-pill" data-tone={done ? 'success' : 'accent'}>
                  {done ? '已确认' : '手机适配'}
                </span>
              </div>
              <div className="ru-receipt-rows">
                <div className="ru-receipt-row"><span>当前推荐</span><strong>{vendor}</strong></div>
                <div className="ru-receipt-row"><span>预估月费</span><strong>{vendor === '星达专线' ? '¥12,600/月' : vendor === '顺捷冷链' ? '¥14,200/月' : '¥11,400/月'}</strong></div>
              </div>
              {!done ? (
                <button
                  type="button"
                  className="btn btn-primary btn-full"
                  onClick={() => setStage('sheet')}
                >
                  展开对比与选定
                </button>
              ) : null}
            </div>
          </div>
        </>
      );
    }

    // Scenario 10: Fallback in IM / Share
    return (
      <>
        <div className="user-message">{scenario.prompt}</div>
        <div className="agent-turn">
          <div className="agent-name">Ada</div>
          {stage === 'app' ? (
            <div className="ru-card">
              <div className="ru-card-head">
                <div className="ru-card-head-left">
                  <span className="ru-icon-box"><Layers size={16} /></span>
                  <div className="ru-card-title-wrap">
                    <strong>企业云盘方案对比</strong>
                    <span>应用内完整互动卡片</span>
                  </div>
                </div>
                <span className="ru-pill" data-tone="accent">互动版</span>
              </div>
              <div className="ru-receipt-rows">
                <div className="ru-receipt-row"><span>北辰 Pro（推荐）</span><strong>¥7,200/年 · 5 TB · 2FA</strong></div>
                <div className="ru-receipt-row"><span>云帆 Standard</span><strong>¥4,800/年 · 2 TB · 基础日志</strong></div>
                <div className="ru-receipt-row"><span>星河 Enterprise</span><strong>¥14,500/年 · 20 TB · 私有化</strong></div>
              </div>
              <div className="ru-actions">
                <button type="button" className="btn btn-primary btn-xs" onClick={() => setStage('im')}>
                  <MessageCircle size={12} />预览外部聊天降级
                </button>
                <button type="button" className="btn btn-soft btn-xs" onClick={() => setStage('share')}>
                  <Share2 size={12} />预览只读分享页
                </button>
              </div>
            </div>
          ) : stage === 'im' ? (
            <div className="ru-im-shell">
              <div className="ru-im-head">
                <span>微信 / Telegram 外部消息预览</span>
                <span className="ru-pill">纯文清晰降级</span>
              </div>
              <div className="ru-im-bubble">
                <strong>企业云盘方案对比（80 人团队）</strong>
                <ul>
                  <li><strong>北辰 Pro（推荐）</strong>：¥7,200/年 · 120 席位 · 5 TB · 含完整留痕与 2FA</li>
                  <li><strong>云帆 Standard</strong>：¥4,800/年 · 100 席位 · 2 TB · 基础日志</li>
                  <li><strong>星河 Enterprise</strong>：¥14,500/年 · 不限席位 · 20 TB · 私有化 + SSO</li>
                </ul>
                <span className="ru-muted-note">结论：已优先锁定「北辰 Pro」，打开 xopc 客户端可继续交互筛选。</span>
              </div>
            </div>
          ) : (
            <div className="ru-card is-wide">
              <div className="ru-share-banner">
                <span><FileText size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />只读分享页 · 财务同事无需登录即可查看</span>
                <span className="ru-pill" data-tone="accent">快照已固定</span>
              </div>
              <div className="ru-receipt-rows">
                <div className="ru-receipt-row"><span>推荐方案</span><strong>北辰 Pro（¥7,200/年）</strong></div>
                <div className="ru-receipt-row"><span>对比范围</span><strong>云帆 Standard / 北辰 Pro / 星河 Enterprise</strong></div>
                <div className="ru-receipt-row"><span>当前状态</span><strong>已选定，待发起财务采购立项</strong></div>
              </div>
              <span className="ru-muted-note">只读分享页隐藏敏感操作按钮，仅完整展示结论、数据表与决策状态。</span>
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <header className="topbar">
        <a className="wordmark" href="./browser-use-react-playbook.html" aria-label="xopc 体验指南">xopc</a>
        <nav className="playbook-nav" aria-label="体验指南切换">
          <a className="playbook-tab" href="./browser-use-react-playbook.html">浏览器</a>
          <a className="playbook-tab" href="./chat-cards-playbook.html">对话与交付卡</a>
          <a className="playbook-tab is-active" href="./rich-ui-playbook.html" aria-current="page">动态界面</a>
          <a className="playbook-tab" href="./delegation-proactive-playbook.html">过夜委托与提醒</a>
          <a className="playbook-tab" href="./connect-capabilities-playbook.html">连接与能力</a>
          <a className="playbook-tab" href="./voice-meeting-playbook.html">语音与会议</a>
          <a className="playbook-tab" href="./apps-spaces-playbook.html">应用与空间</a>
        </nav>
        <div className="topbar-tools">
          <div className="segmented" role="group" aria-label="预览设备">
            <button type="button" aria-pressed={device === 'desktop'} className="segment" onClick={() => setDevice('desktop')}>
              <Monitor size={14} aria-hidden="true" /><span>桌面</span>
            </button>
            <button type="button" aria-pressed={device === 'mobile'} className="segment" onClick={() => setDevice('mobile')}>
              <Smartphone size={14} aria-hidden="true" /><span>手机</span>
            </button>
          </div>
          <button type="button" className="icon-btn" aria-label="切换外观" onClick={() => setDark(!dark)}>
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <a className="reference-link" href="./rich-ui-a2ui-mcp-apps.md" target="_blank" rel="noreferrer">
            设计方案 <ArrowUpRight size={13} />
          </a>
        </div>
      </header>

      <main className="layout">
        <aside className="case-nav" aria-label="动态界面场景">
          <div className="case-nav-title">
            <h2>场景列表</h2>
            <span>{allScenarios.length}</span>
          </div>
          {groups.map(group => (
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
            <button
              type="button"
              className="btn btn-soft reset"
              onClick={() => {
                setStage(scenario.steps[0].key);
                setFeedback('');
              }}
            >
              <RotateCcw size={13} />重新体验
            </button>
          </div>

          <div className="step-rail" role="group" aria-label="体验步骤">
            {scenario.steps.map((step, index) => (
              <div className="step-item" key={step.key}>
                {index > 0 ? <ChevronRight size={14} className="step-sep" /> : null}
                <button
                  type="button"
                  className="step-pill"
                  aria-pressed={stage === step.key}
                  onClick={() => jumpStage(step.key)}
                >
                  <span className="step-index">{index + 1}</span>
                  <span>{step.label}</span>
                </button>
              </div>
            ))}
          </div>

          <div className={`preview${device === 'mobile' ? ' phone' : ''}`}>
            {device === 'mobile' ? (
              <div className="phone-statusbar" aria-hidden="true">
                <span>19:45</span><span className="phone-notch" /><span>5G · 92%</span>
              </div>
            ) : (
              <div className="preview-top">
                <div className="preview-label">
                  <span className="preview-dot" /><strong>xopc</strong><span className="preview-sep">/</span><span>动态界面与微应用</span>
                </div>
              </div>
            )}

            {isSplitCanvas ? (
              <div className="preview-body" data-pane-open="true">
                <section className="chat-pane" aria-label="对话">
                  <div className="pane-heading">
                    <span className="ada-mark" aria-hidden="true">✳</span>
                    <div className="pane-heading-text">
                      <strong>Ada</strong>
                      <span>{scenario.title}</span>
                    </div>
                  </div>
                  <div className="chat-thread">{renderMainContent()}</div>
                </section>

                <section className="ru-canvas-pane" aria-label="右侧协作画布">
                  <div className="pane-heading browser-heading">
                    <div className="browser-status-wrap">
                      <div className="browser-status-line">
                        <Columns2 size={14} aria-hidden="true" />
                        <strong>产品线季度毛利明细</strong>
                      </div>
                      <span className="browser-status-sub">右侧画布 · 与左侧对话实时联动</span>
                    </div>
                    <button type="button" className="icon-btn" aria-label="收起画布" onClick={() => setStage('inline')}>
                      <X size={16} />
                    </button>
                  </div>
                  <div className="ru-canvas-body">
                    <div className="ru-chips">
                      {(['全部', '核心产品', '行业方案'] as const).map(f => (
                        <button
                          key={f}
                          type="button"
                          className={`ru-chip${canvasFilter === f ? ' is-active' : ''}`}
                          onClick={() => {
                            setCanvasFilter(f);
                            setFeedback(`画布已切换筛选：「${f}」`);
                          }}
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                    <table className="ru-table">
                      <thead>
                        <tr>
                          <th>业务线</th>
                          <th className="num">Q3（万）</th>
                          <th className="num">Q4（万）</th>
                          <th className="num">毛利率</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredRows.map(row => (
                          <tr key={row.dept}>
                            <td><strong>{row.dept}</strong></td>
                            <td className="num">¥{row.q3}</td>
                            <td className="num">¥{row.q4}</td>
                            <td className="num">{row.margin}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <div className="ru-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        onClick={() => {
                          setStage('synced');
                          setFeedback(`已将「${canvasFilter}」筛选视图同步到左侧对话生成汇报`);
                        }}
                      >
                        按当前筛选生成汇报摘要
                      </button>
                    </div>
                  </div>
                </section>
              </div>
            ) : (
              <div className="ru-mobile-stage">
                <div className="pane-heading">
                  <span className="ada-mark" aria-hidden="true">✳</span>
                  <div className="pane-heading-text">
                    <strong>Ada</strong>
                    <span>{scenario.title}</span>
                  </div>
                </div>
                <div className="chat-thread">{renderMainContent()}</div>

                {scenario.id === '09' && stage === 'sheet' ? (
                  <div className="ru-sheet-scrim" role="dialog" aria-label="供应商报价对比">
                    <div className="ru-sheet">
                      <div className="ru-sheet-handle" aria-hidden="true" />
                      <div className="ru-card-head">
                        <div className="ru-card-title-wrap">
                          <strong>对比并选定物流供应商</strong>
                          <span>单手点选，确认后自动回写对话</span>
                        </div>
                        <button type="button" className="icon-btn" aria-label="收起抽屉" onClick={() => setStage('compact')}>
                          <X size={15} />
                        </button>
                      </div>
                      <div className="ru-compare-list">
                        {([
                          { name: '星达专线', price: '¥12,600/月', eta: '次日 12:00 前', score: '准点率 99.1%', rec: true },
                          { name: '顺捷冷链', price: '¥14,200/月', eta: '次日 10:00 前', score: '准点率 99.6%', rec: false },
                          { name: '安通快运', price: '¥11,400/月', eta: '隔日达', score: '准点率 96.4%', rec: false },
                        ] as const).map(item => (
                          <button
                            key={item.name}
                            type="button"
                            className={`ru-plan-item${vendor === item.name ? ' is-selected' : ''}`}
                            onClick={() => setVendor(item.name)}
                          >
                            <div className="ru-plan-top">
                              <span className="ru-plan-name">
                                {item.name}
                                {item.rec ? <span className="ru-pill" data-tone="accent">推荐</span> : null}
                              </span>
                              <span className="ru-plan-price">{item.price}</span>
                            </div>
                            <span className="ru-muted-note">{item.eta} · {item.score}</span>
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary btn-full"
                        onClick={() => {
                          setStage('done');
                          setFeedback(`已选定「${vendor}」并收起抽屉`);
                        }}
                      >
                        选定 {vendor} 并收起
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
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
            {feedback ? <div className="live-feedback" role="status">{feedback}</div> : null}
          </section>
        </div>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
