import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowDownToLine,
  ArrowUpRight,
  Bell,
  Calendar,
  Check,
  ChevronRight,
  CircleAlert,
  Clock,
  FileText,
  Inbox,
  Mail,
  MessageSquare,
  Monitor,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Sun,
  Sunrise,
  Trash2,
} from 'lucide-react';

type ScenarioId = '01' | '02' | '03' | '04' | '05' | '06' | '07' | '08' | '09';

type DelegationScenario = {
  id: ScenarioId;
  group: string;
  title: string;
  note: string;
  prompt: string;
  highlights: string[];
  steps: { key: string; label: string }[];
};

const groups: { title: string; scenarios: DelegationScenario[] }[] = [
  {
    title: '过夜委托闭环',
    scenarios: [
      {
        id: '01',
        group: '过夜委托闭环',
        title: '傍晚 30 秒交代过夜任务',
        note: '下班前一句话交代需求，Ada 自动起草过夜委托单（交付时间、费用上限、禁止外发与验收标准），确认即可安心下班。',
        prompt: '明早 8:30 前帮我调研 3 家竞品最新的定价变化，整理成一份对比简报，别给任何人发消息。',
        highlights: ['默认预填合理边界，只改关键项', '明确写出交付时间与费用上限', '明确保证不擅自对外发消息或邮件'],
        steps: [
          { key: 'draft', label: '确认委托单' },
          { key: 'started', label: '夜间已启动' },
        ],
      },
      {
        id: '02',
        group: '过夜委托闭环',
        title: '夜间推进与自动存草稿',
        note: '夜间本机防睡眠保活运行；途中遇到需要发邮件或改外部文档时，自动先存为待发草稿，不卡死整晚进度。',
        prompt: '查看「竞品定价调研」昨晚的执行进度。',
        highlights: ['需要外发时自动先存草稿继续干活', '单个阻塞不会拖垮整晚报告', '本机防睡眠保活，重启也能自动续跑'],
        steps: [
          { key: 'running', label: '夜间推进中' },
          { key: 'staged', label: '已暂存草稿并继续' },
        ],
      },
      {
        id: '03',
        group: '过夜委托闭环',
        title: '费用接近上限自动收口',
        note: '费用或时长接近预设上限（80%）时，自动收口交出完整阶段报告与未完成清单，等你明早决定是否继续，绝不超支。',
        prompt: '昨晚预算快用完时任务怎么处理的？',
        highlights: ['达到 80% 预警线先交付阶段成果', '明确展示已花费与剩余未查项', '由你决定是否追加预算继续，绝不超支'],
        steps: [
          { key: 'warned', label: '阶段收口待确认' },
          { key: 'continued', label: '追加继续' },
        ],
      },
      {
        id: '04',
        group: '过夜委托闭环',
        title: '晨间一页交付包验收',
        note: '次日早上打开晨间简报，一页看完核心结论、逐条自检结果、实际费用与证据文件，3 分钟完成验收或打回修改。',
        prompt: '看看昨晚「竞品定价调研」的晨间交付包。',
        highlights: ['结论、自检清单、花费和文件一页看全', '明确标出已验证项与尚缺信息', '一键验收通过或指出问题继续改'],
        steps: [
          { key: 'review', label: '晨间验收' },
          { key: 'accepted', label: '验收通过' },
          { key: 'revise', label: '指出问题再改' },
        ],
      },
      {
        id: '05',
        group: '过夜委托闭环',
        title: '待发草稿统一放行',
        note: '昨晚执行期间自动拦下的邮件和群通知集中在「待你确认发送」清单里，可逐条查看、批量发送或直接丢弃。',
        prompt: '把昨晚暂存的待发邮件和通知给我确认一下。',
        highlights: ['外部发送全部先入待确认清单', '支持逐条放行、批量发送或丢弃', '发出前随时可修改措辞与收件人'],
        steps: [
          { key: 'queue', label: '待确认清单 (2)' },
          { key: 'done', label: '已处理完毕' },
        ],
      },
    ],
  },
  {
    title: '定时例行任务',
    scenarios: [
      {
        id: '06',
        group: '定时例行任务',
        title: '对话创建定时任务',
        note: '用自然语言设定周期任务，生效前清楚展示首次执行时间、时区、执行设备和电脑离线时的处理方式。',
        prompt: '每周五下午 5 点自动汇总本周项目进展，发到我的晨晚简报里。',
        highlights: ['一句自然语言即可建定时任务', '确认前透明展示首次时间与执行设备', '诚实说明电脑关机离线时的顺延规则'],
        steps: [
          { key: 'confirm', label: '确认定时规则' },
          { key: 'active', label: '已开启生效' },
        ],
      },
      {
        id: '07',
        group: '定时例行任务',
        title: '例行任务管理与试跑',
        note: '清晰区分「已开启」「上次成功」和「电脑离线顺延」，随时可一键立即试跑、临时暂停或调整频率。',
        prompt: '看看我现在的定时任务运行情况。',
        highlights: ['区分“已开启”与“正在运行”状态', '一键立即试跑验证效果', '随时暂停或恢复，不丢失历史记录'],
        steps: [
          { key: 'list', label: '运行总览' },
          { key: 'testrun', label: '手动试跑完成' },
        ],
      },
    ],
  },
  {
    title: '主动感知与提醒',
    scenarios: [
      {
        id: '08',
        group: '主动感知与提醒',
        title: '分层触达：简报与脉冲提醒',
        note: '日常低优先信息静默汇总到早晚简报绝不轰炸；只有临近截止或阻塞必须你处理时，才发一条直达提醒。',
        prompt: '今天有哪些需要我留意的变化？',
        highlights: ['低优先变化静默进简报，零打扰', '高紧急阻塞才弹窗或手机推送', '同一件事不重复推送两次'],
        steps: [
          { key: 'briefing', label: '静默晨间简报' },
          { key: 'urgent', label: '紧急直达提醒' },
        ],
      },
      {
        id: '09',
        group: '主动感知与提醒',
        title: '跨源预准备与一键跟进',
        note: '感知到重要邮件或日程冲突时，先做好只读资料准备并拟好回复草稿，由你一键决定发送、改期或忽略。',
        prompt: '有需要我优先回复的客户消息吗？',
        highlights: ['提前查好上下文并备好草稿', '只读准备不擅自对外回复', '提供发送、改期或忽略清晰出口'],
        steps: [
          { key: 'ready', label: '已备好建议方案' },
          { key: 'acted', label: '已一键跟进' },
        ],
      },
    ],
  },
];

const allScenarios = groups.flatMap(g => g.scenarios);

type DraftItem = {
  id: string;
  channel: 'email' | 'chat';
  target: string;
  title: string;
  preview: string;
  status: 'pending' | 'sent' | 'discarded';
};

const initialDrafts: DraftItem[] = [
  {
    id: 'd1',
    channel: 'email',
    target: '市场部周经理',
    title: '竞品 Q4 定价变动简报（附对比表）',
    preview: '已整理 A/B/C 三家 12 月最新套餐调整，重点变化见附件第 1 页…',
    status: 'pending',
  },
  {
    id: 'd2',
    channel: 'chat',
    target: '产品评审群',
    title: '早会材料已备好',
    preview: '昨晚已完成 3 家竞品定价核对，简报已放进共享目录，9:30 会上直接看。',
    status: 'pending',
  },
];

function App() {
  const [scenario, setScenario] = useState<DelegationScenario>(allScenarios[0]);
  const [stage, setStage] = useState(allScenarios[0].steps[0].key);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);

  const [budgetCap, setBudgetCap] = useState<'$2' | '$5'>('$2');
  const [drafts, setDrafts] = useState<DraftItem[]>(initialDrafts);
  const [schedulePaused, setSchedulePaused] = useState(false);
  const [feedback, setFeedback] = useState('');

  const selectScenario = (next: DelegationScenario) => {
    setScenario(next);
    setStage(next.steps[0].key);
    setDrafts(initialDrafts);
    setFeedback('');
  };

  const toggleDark = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle('dark', next);
  };

  const handleDraft = (id: string, status: 'sent' | 'discarded') => {
    setDrafts(prev => {
      const next = prev.map(item => (item.id === id ? { ...item, status } : item));
      if (next.every(i => i.status !== 'pending')) setStage('done');
      return next;
    });
    setFeedback(status === 'sent' ? '已确认发送该条内容' : '已丢弃该条草稿');
  };

  const sendAllDrafts = () => {
    setDrafts(prev => prev.map(item => (item.status === 'pending' ? { ...item, status: 'sent' } : item)));
    setStage('done');
    setFeedback('已确认发出全部 2 条待发内容');
  };

  return (
    <>
      <header className="topbar">
        <a className="wordmark" href="./browser-use-react-playbook.html" aria-label="xopc 体验指南">xopc</a>
        <nav className="playbook-nav" aria-label="体验指南切换">
          <a className="playbook-tab" href="./browser-use-react-playbook.html">浏览器</a>
          <a className="playbook-tab" href="./chat-cards-playbook.html">对话与交付卡</a>
          <a className="playbook-tab" href="./rich-ui-playbook.html">动态界面</a>
          <a className="playbook-tab is-active" href="./delegation-proactive-playbook.html">过夜委托与提醒</a>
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
          <button type="button" className="icon-btn" aria-label="切换外观" onClick={toggleDark}>
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <a className="reference-link" href="./overnight-delegation-dogfood-design-2026-12-15.md">
            设计方案 <ArrowUpRight size={13} />
          </a>
        </div>
      </header>

      <main className="layout">
        <aside className="case-nav" aria-label="委托与提醒场景">
          <div className="case-nav-title">
            <h2>场景列表</h2>
            <span>{allScenarios.length}</span>
          </div>
          {groups.map(group => (
            <section className="case-group" key={group.title}>
              <h3>{group.title}</h3>
              {group.scenarios.map(item => (
                <button
                  key={item.id}
                  type="button"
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
                setDrafts(initialDrafts);
                setFeedback('');
              }}
            >
              <RotateCcw size={13} />
              重新体验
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
                  onClick={() => { setStage(step.key); setFeedback(''); }}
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
                <span>08:30</span>
                <span className="phone-notch" />
                <span>5G · 96%</span>
              </div>
            ) : (
              <div className="preview-top">
                <div className="preview-label">
                  <span className="preview-dot" />
                  <strong>xopc</strong>
                  <span className="preview-sep">/</span>
                  <span>过夜委托与主动提醒</span>
                </div>
              </div>
            )}

            <div className="single-chat-stage">
              <div className="pane-heading">
                <span className="ada-mark" aria-hidden="true">✳</span>
                <div className="pane-heading-text">
                  <strong>Ada</strong>
                  <span>{scenario.title}</span>
                </div>
              </div>

              <div className="chat-thread chat-thread-wide">
                <div className="user-message">{scenario.prompt}</div>

                <div className="agent-turn">
                  <div className="agent-name">Ada</div>

                  {/* 01 Overnight Delegation Contract */}
                  {scenario.id === '01' ? (
                    stage === 'draft' ? (
                      <div className="bcard bcard-wide">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Moon size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">过夜委托单 · 竞品定价调研简报</div>
                            <div className="bcard-sub">确认以下边界后，今晚本机自动防睡眠推进</div>
                          </div>
                        </div>
                        <div className="detail-box">
                          <div><span>交付时间</span><strong>明早 08:30（放进晨间简报）</strong></div>
                          <div>
                            <span>费用上限</span>
                            <div className="inline-pills">
                              {(['$2', '$5'] as const).map(v => (
                                <button
                                  key={v}
                                  type="button"
                                  className={`policy-chip${budgetCap === v ? ' is-selected' : ''}`}
                                  onClick={() => setBudgetCap(v)}
                                >
                                  {v}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div><span>安全红线</span><strong>不发邮件、不发群消息，需要时先存草稿</strong></div>
                          <div><span>验收标准</span><strong>3 家官网原价链接 + 对比表 + 变动结论</strong></div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('started'); setFeedback(`过夜任务已启动，费用上限 ${budgetCap}`); }}>
                            确认并今晚执行
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('可直接发一句话补充或修改验收标准')}>
                            再改一下
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="bcard bcard-wide">
                          <div className="bcard-row">
                            <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                            <div className="bcard-copy">
                              <div className="bcard-title">过夜任务已启动</div>
                              <div className="bcard-sub">明早 08:30 前交付 · 上限 {budgetCap} · 已开启本机防睡眠</div>
                            </div>
                          </div>
                        </div>
                        <p className="agent-followup">放心休息，明早 8:30 打开晨间简报就能直接验收成果。</p>
                      </>
                    )
                  ) : null}

                  {/* 02 Running + Auto-stage Draft */}
                  {scenario.id === '02' ? (
                    <div className="bcard bcard-wide">
                      <div className="bcard-row">
                        <span className="bcard-badge" data-tone="active"><Sparkles size={16} /><span className="bcard-live-dot" /></span>
                        <div className="bcard-copy">
                          <div className="bcard-title">{stage === 'running' ? '夜间正在推进 · 第 2 / 3 步' : '已暂存 1 封邮件草稿，报告继续生成中'}</div>
                          <div className="bcard-sub">已完成 3 家官网定价抓取 · 实际已花 $0.48 / $2.00</div>
                        </div>
                      </div>
                      <div className="step-trace">
                        <div><Check size={12} /> 已抓取 A/B/C 三家官网定价与套餐说明</div>
                        <div><Check size={12} /> 发现需同步给市场部 → <strong>已自动存为待发草稿（未发出）</strong></div>
                        <div><Clock size={12} className="trace-pending" /> 正在整理对比表与核心结论简报…</div>
                      </div>
                    </div>
                  ) : null}

                  {/* 03 Budget 80% Soft Handoff */}
                  {scenario.id === '03' ? (
                    stage === 'warned' ? (
                      <div className="bcard bcard-wide" data-tone="warning">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warning"><CircleAlert size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">费用已达上限 80%，已先交出阶段成果</div>
                            <div className="bcard-sub">已花费 $1.62 / $2.00 · 已主动暂停避免超支</div>
                          </div>
                        </div>
                        <div className="detail-box">
                          <div><span>已完成</span><strong>A、B 两家完整对比报告与价格表</strong></div>
                          <div><span>待补充</span><strong>C 家企业定制版报价（需额外深度检索）</strong></div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('continued'); setFeedback('已追加 $1.00 预算，正在补完 C 家报价'); }}>
                            追加 $1 继续补完
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已结束任务，保留现有阶段成果')}>
                            就按现状结束
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-wide">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Sparkles size={15} /><span className="bcard-live-dot" /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已追加预算，正在补完 C 家报价</div>
                            <div className="bcard-sub">新上限 $3.00 · 完成后自动更新原报告</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 04 Morning Delivery Package */}
                  {scenario.id === '04' ? (
                    <div className="bcard bcard-wide">
                      <div className="bcard-row">
                        <span className="bcard-badge" data-tone={stage === 'accepted' ? 'success' : 'active'}>
                          {stage === 'accepted' ? <Check size={16} /> : <Sunrise size={16} />}
                        </span>
                        <div className="bcard-copy">
                          <div className="bcard-title">
                            {stage === 'accepted' ? '晨间交付已验收通过' : stage === 'revise' ? '已收到修改意见，正在修订 v2' : '早安 · 竞品定价调研已备好'}
                          </div>
                          <div className="bcard-sub">耗时 38 分钟 · 实际花费 $1.14 / $2.00 · 附 2 条待发草稿</div>
                        </div>
                      </div>
                      <div className="delivery-summary">
                        <p><strong>核心发现：</strong>竞品 A 旗舰版涨价 15% 并取消年付 8 折；竞品 B 新增按席位阶梯价，对 20 人以下团队更有优势。</p>
                        <div className="checklist-mini">
                          <span><Check size={12} /> 3 家官网来源链接已核对</span>
                          <span><Check size={12} /> 结构化对比表已生成</span>
                          <span><CircleAlert size={12} className="warn-ic" /> C 家私有化报价未公开（已注明）</span>
                        </div>
                      </div>
                      <div className="bcard-files">
                        <div className="file-row">
                          <span className="file-row-icon"><FileText size={15} /></span>
                          <span className="file-row-main">
                            <span className="file-row-name">2026 Q4 竞品定价调研简报.pdf</span>
                            <span className="file-row-meta">4 页 · 含对比表与官网截图</span>
                          </span>
                          <ArrowDownToLine size={14} className="file-row-action" />
                        </div>
                      </div>
                      {stage === 'review' ? (
                        <div className="bcard-actions bcard-actions-flush" style={{ paddingTop: 10 }}>
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('accepted'); setFeedback('验收通过，任务已归档'); }}>
                            验收通过
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => { setStage('revise'); setFeedback('已转入修订模式，可补充修改要求'); }}>
                            指出问题再改
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* 05 Outbox Drafts Batch Release */}
                  {scenario.id === '05' ? (
                    <div className="bcard bcard-wide">
                      <div className="bcard-row">
                        <span className="bcard-badge" data-tone={stage === 'done' ? 'success' : 'warning'}>
                          {stage === 'done' ? <Check size={16} /> : <Send size={15} />}
                        </span>
                        <div className="bcard-copy">
                          <div className="bcard-title">
                            {stage === 'done' ? '待发草稿已全部处理' : '昨晚暂存的 2 条待发内容'}
                          </div>
                          <div className="bcard-sub">未经你点击确认，不会对外发送任何消息或邮件</div>
                        </div>
                        {stage === 'queue' ? (
                          <button type="button" className="btn btn-primary btn-xs" onClick={sendAllDrafts}>
                            全部发送
                          </button>
                        ) : null}
                      </div>
                      <div className="draft-list">
                        {drafts.map(item => (
                          <div key={item.id} className="draft-item">
                            <div className="draft-item-head">
                              {item.channel === 'email' ? <Mail size={13} /> : <MessageSquare size={13} />}
                              <strong>{item.target}</strong>
                              <span className="draft-tag">
                                {item.status === 'sent' ? '已发出' : item.status === 'discarded' ? '已丢弃' : '待确认'}
                              </span>
                            </div>
                            <p className="draft-title">{item.title}</p>
                            <p className="draft-preview">{item.preview}</p>
                            {item.status === 'pending' ? (
                              <div className="draft-actions">
                                <button type="button" className="btn btn-primary btn-xs" onClick={() => handleDraft(item.id, 'sent')}>
                                  确认发送
                                </button>
                                <button type="button" className="btn btn-soft btn-xs" onClick={() => handleDraft(item.id, 'discarded')}>
                                  <Trash2 size={11} />丢弃
                                </button>
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/* 06 Create Schedule Conversationally */}
                  {scenario.id === '06' ? (
                    stage === 'confirm' ? (
                      <div className="bcard bcard-wide">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Calendar size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">确认开启定时任务</div>
                            <div className="bcard-sub">每周自动汇总项目进展，不自动外发给他人</div>
                          </div>
                        </div>
                        <div className="detail-box">
                          <div><span>执行周期</span><strong>每周五 17:00（北京时间）</strong></div>
                          <div><span>首次运行</span><strong>本周五 12 月 25 日 17:00</strong></div>
                          <div><span>送达位置</span><strong>仅放进你的晚间简报</strong></div>
                          <div><span>离线说明</span><strong>若当时电脑关机，开机后补跑一次</strong></div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('active'); setFeedback('定时任务已开启，本周五 17:00 首次运行'); }}>
                            开启定时任务
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('可以直接回复调整时间或来源')}>
                            修改时间
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-wide">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已开启：每周五项目进展汇总</div>
                            <div className="bcard-sub">下次运行：本周五 17:00 · 随时可暂停或试跑</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 07 Schedule Management & Test Run */}
                  {scenario.id === '07' ? (
                    <div className="bcard bcard-wide">
                      <div className="bcard-row">
                        <span className="bcard-badge" data-tone={schedulePaused ? 'neutral' : 'active'}><Clock size={16} /></span>
                        <div className="bcard-copy">
                          <div className="bcard-title">每周五项目进展汇总</div>
                          <div className="bcard-sub">
                            {stage === 'testrun'
                              ? '刚刚试跑成功 · 已生成最新周报草稿'
                              : schedulePaused
                                ? '已暂停 · 历史成果均保留'
                                : '已开启 · 上次成功于上周五 17:02'}
                          </div>
                        </div>
                      </div>
                      <div className="bcard-actions bcard-actions-flush">
                        <button type="button" className="btn btn-primary" onClick={() => { setStage('testrun'); setFeedback('立即试跑完成，结果已放入对话'); }}>
                          <Play size={12} />立即试跑一次
                        </button>
                        <button
                          type="button"
                          className="btn btn-soft"
                          onClick={() => {
                            setSchedulePaused(!schedulePaused);
                            setFeedback(!schedulePaused ? '已暂停此定时任务' : '已恢复每周五定时运行');
                          }}
                        >
                          <Pause size={12} />{schedulePaused ? '恢复开启' : '暂停'}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {/* 08 Layered Proactive Delivery */}
                  {scenario.id === '08' ? (
                    stage === 'briefing' ? (
                      <div className="bcard bcard-wide">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Inbox size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">早安简报 · 3 条静默汇总</div>
                            <div className="bcard-sub">非紧急变化自动归拢到这里，不弹窗打扰</div>
                          </div>
                        </div>
                        <div className="step-trace">
                          <div><Check size={12} /> 竞品定价调研已完成，待你 3 分钟验收</div>
                          <div><Check size={12} /> 12 月云服务账单比上月少 8%（正常波动）</div>
                          <div><Check size={12} /> 下午 15:00 客户复盘会的背景资料已备好</div>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-wide" data-tone="warning">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warning"><Bell size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">临近截止提醒：北辰云盘需要重新登录</div>
                            <div className="bcard-sub">定时拉取月度账单将在 30 分钟后截止，续登一次即可自动完成</div>
                          </div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => setFeedback('已跳转北辰云盘完成续登')}>
                            立即续登
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已延后 1 小时再提醒')}>
                            稍后提醒
                          </button>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 09 Cross-source Pre-prep */}
                  {scenario.id === '09' ? (
                    stage === 'ready' ? (
                      <div className="bcard bcard-wide">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><ShieldCheck size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">华东大客户发来加急续约邮件</div>
                            <div className="bcard-sub">已帮你查好合同条款并拟好回复草稿，尚未发出</div>
                          </div>
                        </div>
                        <div className="delivery-summary">
                          <p><strong>建议回复草稿：</strong>王总您好，已核对贵司 2027 年续约折扣沿用去年的 85 折标准，合同修订版今日 16:00 前发您确认。</p>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('acted'); setFeedback('已按草稿发出回复并创建 16:00 提醒'); }}>
                            发送并设 16:00 提醒
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已打开草稿供你修改')}>
                            先修改草稿
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-wide">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已回复客户并设好 16:00 合同发送提醒</div>
                            <div className="bcard-sub">邮件已发出 · 日历提醒已同步</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <section className="capability-bar" aria-label="体验要点">
            <div className="capability-list">
              {scenario.highlights.map(item => (
                <span className="capability-chip" key={item}>
                  <Check size={13} />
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
