import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowDownToLine,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  FolderSearch,
  GitCompare,
  Link2,
  ListChecks,
  Mail,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Square,
  Sun,
  Terminal,
  Trash2,
} from 'lucide-react';

type ScenarioId = '01' | '02' | '03' | '04' | '05' | '06' | '07' | '08' | '09' | '10' | '11' | '12';

type CardScenario = {
  id: ScenarioId;
  group: string;
  title: string;
  note: string;
  prompt: string;
  highlights: string[];
  steps: { key: string; label: string }[];
};

const groups: { title: string; scenarios: CardScenario[] }[] = [
  {
    title: '澄清与确认',
    scenarios: [
      {
        id: '01',
        group: '澄清与确认',
        title: '单选澄清',
        note: '用户意图存在多个合理方向时，用 2–3 个清晰选项先对齐（标注推荐项），不靠猜测盲目开工。',
        prompt: '帮我把 Q4 的客户反馈整理成一份材料，明天开会用。',
        highlights: ['最多 3 个明确选项，推荐项置顶', '点选即确认，无需重复打字', '绝不堆出同权重按钮让人犹豫'],
        steps: [
          { key: 'ask', label: '等待选择' },
          { key: 'done', label: '已选定并开始' },
        ],
      },
      {
        id: '02',
        group: '澄清与确认',
        title: '多选与补充说明',
        note: '需要同时确认多个内容模块时，用轻量化多选卡一次收齐，并允许顺手补充一句要求。',
        prompt: '帮我准备一份年度产品复盘报告。',
        highlights: ['一次收齐多项偏好，减少来回追问', '支持勾选 + 一句话补充', '提供「按默认继续」零负担路径'],
        steps: [
          { key: 'ask', label: '勾选模块' },
          { key: 'done', label: '按要求生成中' },
        ],
      },
      {
        id: '03',
        group: '澄清与确认',
        title: '高风险操作确认',
        note: '发邮件、群发消息或删除文件前，清楚写出影响对象、核心内容与后果；统一主操作在左、取消在右。',
        prompt: '帮我把 Q4 结论发邮件同步给陈总监和华东区负责人。',
        highlights: ['明确展示收件人、主题与摘要', '取消不是失败，不改动任何内容', '主按钮在左、取消在右，全站统一'],
        steps: [
          { key: 'ask', label: '待你确认发送' },
          { key: 'sent', label: '已发出' },
          { key: 'cancelled', label: '已取消' },
        ],
      },
      {
        id: '04',
        group: '澄清与确认',
        title: '范围与权限说明',
        note: '读取本地资料或连接外部服务前，用人话讲清“读哪些、发给谁、不改原文件”，不堆技术参数。',
        prompt: '帮我总结桌面「Q4 经营资料」文件夹里的关键变化。',
        highlights: ['提前说明读取范围与排除项', '区分“只读”与“发送给模型处理”', '允许随时缩小范围或取消'],
        steps: [
          { key: 'ask', label: '确认读取范围' },
          { key: 'allowed', label: '读取并总结中' },
        ],
      },
      {
        id: '05',
        group: '澄清与确认',
        title: '本地命令审批（分层披露）',
        note: '终端命令不再直接把长脚本甩给用户：第一层用人话讲清目的、动作性质与真实跨目录范围；第二层默认折叠完整原始命令与内部参数，兼顾 3 秒决策与可验证审计。',
        prompt: '帮我找一下我刚刚导出的那份报表，汇总一下核心数据。',
        highlights: ['第一层只给决策信息：语义标题 + 人话意图 + 动作性质 + 跨目录高亮', '隐藏默认工作区路径与 timeoutMs 等调度噪音，全部收进第二层', '完整原始命令按需展开不截断，支持「拒绝并缩小范围」直接纠偏'],
        steps: [
          { key: 'ask', label: '默认人话视图' },
          { key: 'audit', label: '展开技术详情' },
          { key: 'guide', label: '拒绝并缩小范围' },
          { key: 'allowed', label: '已允许执行' },
        ],
      },
      {
        id: '06',
        group: '澄清与确认',
        title: '高危命令确认（默认展开审计）',
        note: '遇到永久删除、覆盖或系统级变更（Tier 3）时升级为警示红，明确列出目标文件清单与不可恢复后果，原始命令强制默认展开且锁定“仅本次生效”。',
        prompt: '帮我把上周导出的旧日志和临时缓存彻底删掉，释放空间。',
        highlights: ['高危操作使用警示红与精确动词（确认永久删除）', '明确列出受影响目标清单与体积，禁止折叠隐藏原始命令', '强制仅本次生效，不提供本会话自动允许'],
        steps: [
          { key: 'ask', label: '高危待确认' },
          { key: 'denied', label: '拒绝并改方案' },
          { key: 'deleted', label: '已确认删除' },
        ],
      },
    ],
  },
  {
    title: '过程与进度',
    scenarios: [
      {
        id: '07',
        group: '过程与进度',
        title: '轻量过程折叠',
        note: '多步检索、读文件与归纳默认安静折叠成一行摘要，需要核对过程时点开即可查看，不刷屏。',
        prompt: '对比一下今年 Q3 和 Q4 华东区的续约率变化原因。',
        highlights: ['多步工具调用收敛为一行自然语言', '默认安静折叠，点开可看具体来源', '把视觉焦点留给最终结论'],
        steps: [
          { key: 'collapsed', label: '默认折叠' },
          { key: 'expanded', label: '展开核对过程' },
        ],
      },
      {
        id: '08',
        group: '过程与进度',
        title: '后台执行与随时叫停',
        note: '耗时步骤展示真实阶段与柔和停止按钮；执行期间不抢占输入框焦点，可随时继续写下一句。',
        prompt: '把这 12 份客户访谈纪要汇总成痛点优先级表。',
        highlights: ['只展示当前真实阶段，不瞎报倒计时', '停止后妥善保留已有阶段成果', '聊天草稿与焦点全程不受打断'],
        steps: [
          { key: 'running', label: '处理中' },
          { key: 'stopped', label: '已叫停并留存草稿' },
        ],
      },
      {
        id: '09',
        group: '过程与进度',
        title: '等待外部服务与重试',
        note: '外部系统响应慢或限流时，诚实告知正在等待谁、随时可取消，失败后给出清晰的下一步。',
        prompt: '拉取飞书项目里的本周风险单并汇总。',
        highlights: ['区分“外部响应慢”与“助手出错”', '卡顿时支持取消、重试或跳过此源', '不把底层错误码直接抛给用户'],
        steps: [
          { key: 'waiting', label: '等待外部响应' },
          { key: 'timeout', label: '响应超时可重试' },
          { key: 'retried', label: '重试成功' },
        ],
      },
    ],
  },
  {
    title: '交付与修订',
    scenarios: [
      {
        id: '10',
        group: '交付与修订',
        title: '多文件与摘要交付',
        note: '明确区分“已生成待检查”与“已对外送达”，在一张简洁卡片里给出关键结论和可直接下载的文件。',
        prompt: '把 11 月和 12 月经营数据整理成复盘简报和明细表。',
        highlights: ['一张卡片汇总结论与全部产物', '标注「已生成，等待检查」而非盲目标完成', '文件一键下载，永久留在对话记录'],
        steps: [
          { key: 'delivered', label: '成果待检查' },
          { key: 'accepted', label: '已确认验收' },
        ],
      },
      {
        id: '11',
        group: '交付与修订',
        title: '部分完成与失败项',
        note: '多份成果里部分成功、部分受阻时，成功文件立即能取，失败项单列原因与单独重试入口。',
        prompt: '导出 3 份月度报表并汇总同比趋势。',
        highlights: ['标题如实标出完成与未完成数量', '已生成文件立即可下载，不被整单失败抹掉', '失败项支持单独重试，无需整轮重跑'],
        steps: [
          { key: 'partial', label: '部分完成' },
          { key: 'fixed', label: '补齐全部成果' },
        ],
      },
      {
        id: '12',
        group: '交付与修订',
        title: '同任务修订与受控分享',
        note: '在原任务里继续提出修改意见，自动沉淀 v1 / v2 版本并标出改动；对外分享可设有效期并随时撤销。',
        prompt: '把第一页结论压缩到 3 条以内，然后生成一个 7 天有效的分享链接。',
        highlights: ['同任务修订保留 v1 / v2 版本对照', '分享前明确有效期与访问范围', '链接随时可一键撤销失效'],
        steps: [
          { key: 'revised', label: 'v2 修订完成' },
          { key: 'shared', label: '已生成受控分享' },
          { key: 'revoked', label: '已撤销链接' },
        ],
      },
    ],
  },
];

const allScenarios = groups.flatMap(g => g.scenarios);

const POWERSHELL_SEARCH_CMD = `powershell -NoProfile -Command "$dirs=@('C:\\Users\\Administrator\\Downloads','C:\\Users\\Administrator\\Desktop','C:\\Users\\Administrator\\Documents','C:\\Users\\Public\\Downloads','C:\\Users\\Public\\Desktop'); foreach($d in $dirs){ if(Test-Path $d){ Get-ChildItem -Path $d -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -in '.csv','.xlsx','.xls','.txt' -and $_.LastWriteTime -gt (Get-Date).AddHours(-3) } | ForEach-Object { $_.FullName + ' | ' + $_.Length + ' | ' + $_.LastWriteTime } } }"`;

const POWERSHELL_DELETE_CMD = `powershell -NoProfile -Command "Remove-Item -LiteralPath 'C:\\Users\\Administrator\\Downloads\\export-logs-2026-12','C:\\Users\\Administrator\\Desktop\\tmp-cache','C:\\Users\\Administrator\\Documents\\backup.log' -Recurse -Force"`;

function resolveInitialScenario(): CardScenario {
  const hashId = window.location.hash.replace(/^#/, '').trim();
  return allScenarios.find(item => item.id === hashId) ?? allScenarios[0];
}

function App() {
  const [scenario, setScenario] = useState<CardScenario>(resolveInitialScenario);
  const [stage, setStage] = useState(() => resolveInitialScenario().steps[0].key);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);

  // Interactive states
  const [singleChoice, setSingleChoice] = useState('brief');
  const [multiChoices, setMultiChoices] = useState<string[]>(['summary', 'table']);
  const [extraNote, setExtraNote] = useState('');
  const [denyGuideOpen, setDenyGuideOpen] = useState(false);
  const [denyGuideText, setDenyGuideText] = useState('只查桌面目录，不要扫描下载和文档');
  const [dangerGuideOpen, setDangerGuideOpen] = useState(false);
  const [dangerGuideText, setDangerGuideText] = useState('保留 backup.log，只删除前两个缓存目录');
  const [draft, setDraft] = useState('完成后顺便标出排名前 3 的高频问题');
  const [version, setVersion] = useState<'v1' | 'v2'>('v2');
  const [feedback, setFeedback] = useState('');

  const selectScenario = (next: CardScenario) => {
    setScenario(next);
    setStage(next.steps[0].key);
    setDenyGuideOpen(false);
    setDangerGuideOpen(false);
    setFeedback('');
    window.history.replaceState(null, '', `#${next.id}`);
  };

  const toggleDark = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle('dark', next);
  };

  const toggleMulti = (id: string) => {
    setMultiChoices(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  return (
    <>
      <header className="topbar">
        <a className="wordmark" href="./browser-use-react-playbook.html" aria-label="xopc 体验指南">xopc</a>
        <nav className="playbook-nav" aria-label="体验指南切换">
          <a className="playbook-tab" href="./browser-use-react-playbook.html">浏览器</a>
          <a className="playbook-tab is-active" href="./chat-cards-playbook.html">对话与交付卡</a>
          <a className="playbook-tab" href="./rich-ui-playbook.html">动态界面</a>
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
          <button type="button" className="icon-btn" aria-label="切换外观" onClick={toggleDark}>
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <a className="reference-link" href="./interaction-language.md">
            表达规范 <ArrowUpRight size={13} />
          </a>
        </div>
      </header>

      <main className="layout">
        <aside className="case-nav" aria-label="卡片场景">
          <div className="case-nav-title">
            <h2>卡片场景</h2>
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
                setDenyGuideOpen(false);
                setDangerGuideOpen(false);
                setFeedback('');
              }}
            >
              <RotateCcw size={13} />
              重新体验
            </button>
          </div>

          <div className="step-rail" role="group" aria-label="状态切换">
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
                <span>19:30</span>
                <span className="phone-notch" />
                <span>5G · 94%</span>
              </div>
            ) : (
              <div className="preview-top">
                <div className="preview-label">
                  <span className="preview-dot" />
                  <strong>xopc</strong>
                  <span className="preview-sep">/</span>
                  <span>对话与交付卡规范</span>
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

                  {/* 01 Single-choice Clarify */}
                  {scenario.id === '01' ? (
                    stage === 'ask' ? (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Sparkles size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">希望整理成哪种篇幅？</div>
                            <div className="bcard-sub">选好后我立刻开始整理 Q4 客户反馈</div>
                          </div>
                        </div>
                        <div className="option-stack">
                          {[
                            { id: 'brief', title: '1 页核心结论（推荐）', desc: '适合明早 10 分钟快速过会' },
                            { id: 'full', title: '完整深度复盘报告', desc: '包含分行业明细与客户原话摘录' },
                            { id: 'data', title: '只输出问题清单与占比表', desc: '方便直接贴进你现有的 PPT' },
                          ].map(opt => (
                            <button
                              key={opt.id}
                              type="button"
                              className={`choice-row${singleChoice === opt.id ? ' is-selected' : ''}`}
                              onClick={() => setSingleChoice(opt.id)}
                            >
                              <span className="choice-radio" />
                              <span className="choice-copy">
                                <strong>{opt.title}</strong>
                                <small>{opt.desc}</small>
                              </span>
                            </button>
                          ))}
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('done'); setFeedback('已按你的选择开始整理 Q4 反馈'); }}
                          >
                            确认并开始
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="bcard bcard-std">
                          <div className="bcard-row">
                            <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                            <div className="bcard-copy">
                              <div className="bcard-title">已按「{singleChoice === 'brief' ? '1 页核心结论' : singleChoice === 'full' ? '完整深度复盘报告' : '问题清单与占比表'}」开始整理</div>
                              <div className="bcard-sub">正在归纳 26 条 Q4 客户反馈</div>
                            </div>
                          </div>
                        </div>
                        <p className="agent-followup">好的，我会优先提炼最影响续约的 3 个主题，整理好直接发给你。</p>
                      </>
                    )
                  ) : null}

                  {/* 02 Multi-choice + Note */}
                  {scenario.id === '02' ? (
                    stage === 'ask' ? (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><ListChecks size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">这份复盘需要包含哪些部分？</div>
                            <div className="bcard-sub">可多选，也可以补充一句特殊要求</div>
                          </div>
                        </div>
                        <div className="check-grid">
                          {[
                            { id: 'summary', label: '年度核心指标摘要' },
                            { id: 'table', label: '主要竞品对比表' },
                            { id: 'risk', label: '明年风险与建议' },
                            { id: 'quote', label: '典型客户案例' },
                          ].map(item => (
                            <label key={item.id} className={`check-pill${multiChoices.includes(item.id) ? ' is-selected' : ''}`}>
                              <input
                                type="checkbox"
                                checked={multiChoices.includes(item.id)}
                                onChange={() => toggleMulti(item.id)}
                              />
                              <span>{item.label}</span>
                            </label>
                          ))}
                        </div>
                        <div className="inline-note-wrap">
                          <input
                            className="inline-note-input"
                            value={extraNote}
                            onChange={e => setExtraNote(e.target.value)}
                            placeholder="补充说明（选填，例如：重点讲移动端增长）"
                          />
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('done'); setFeedback(`已确认包含 ${multiChoices.length} 个模块`); }}
                          >
                            按此生成
                          </button>
                          <button
                            type="button"
                            className="btn btn-soft"
                            onClick={() => { setStage('done'); setFeedback('已按默认标准结构开始生成'); }}
                          >
                            按默认继续
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">正在生成年度产品复盘</div>
                            <div className="bcard-sub">
                              已包含 {multiChoices.length} 个模块{extraNote ? ` · ${extraNote}` : ''}
                            </div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 03 High-Risk Approval */}
                  {scenario.id === '03' ? (
                    stage === 'ask' ? (
                      <div className="bcard bcard-std" data-tone="warning">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warning"><Mail size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">确认发送邮件</div>
                            <div className="bcard-sub">将通过你的工作邮箱直接发出，发出后无法撤回</div>
                          </div>
                        </div>
                        <div className="detail-box">
                          <div><span>收件人</span><strong>陈总监、林经理（2 人）</strong></div>
                          <div><span>主题</span><strong>Q4 客户反馈与续约结论同步</strong></div>
                          <div><span>附件</span><strong>Q4客户反馈摘要.pdf</strong></div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('sent'); setFeedback('邮件已通过工作邮箱发出'); }}>
                            确认发送
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => { setStage('cancelled'); setFeedback('已取消发送，邮件保留为草稿'); }}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : stage === 'sent' ? (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">邮件已发送给 2 位收件人</div>
                            <div className="bcard-sub">主题：Q4 客户反馈与续约结论同步</div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="neutral"><ShieldAlert size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已取消发送</div>
                            <div className="bcard-sub">未发出邮件，内容已保存在你的草稿箱中</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 04 Scope & Privacy */}
                  {scenario.id === '04' ? (
                    stage === 'ask' ? (
                      <div className="bcard bcard-std" data-tone="warning">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warning"><FolderOpen size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">确认读取本地资料范围</div>
                            <div className="bcard-sub">仅读取以下文件用于总结，不会修改或删除原文件</div>
                          </div>
                        </div>
                        <div className="detail-box">
                          <div><span>读取目录</span><strong>桌面 / Q4 经营资料（8 个文件）</strong></div>
                          <div><span>已自动排除</span><strong>薪资明细.xlsx、身份证扫描件</strong></div>
                          <div><span>处理方式</span><strong>发送摘要片段给当前模型分析</strong></div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('allowed'); setFeedback('已授权本次读取，正在整理关键变化'); }}>
                            允许本次读取
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('可在这里手动勾选排除更多文件')}>
                            调整范围
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><FolderOpen size={16} /><span className="bcard-live-dot" /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">正在读取 8 份 Q4 经营资料</div>
                            <div className="bcard-sub">已排除敏感文件 · 只读模式</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 05 Layered Command Approval (Tier 2 Read / Outside Workspace) */}
                  {scenario.id === '05' ? (
                    stage === 'ask' || stage === 'audit' ? (
                      <div className="bcard bcard-approval" data-tone="warning">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warning"><FolderSearch size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">查找本地最近修改的报表</div>
                            <div className="bcard-sub">确认操作 · 需要访问工作区以外的个人目录</div>
                          </div>
                          <span className="approval-timer">6:26</span>
                        </div>

                        <p className="approval-intent">
                          将在桌面、下载和文档目录中，查找最近 3 小时修改过的 <strong>.csv / .xlsx / .xls / .txt</strong> 文件，用于定位你刚导出的报表。
                        </p>

                        <div className="approval-tags">
                          <span className="approval-tag" data-tone="read"><Eye size={11} />仅读取 · 不修改文件</span>
                          <span className="approval-tag" data-tone="warning"><FolderOpen size={11} />工作区外目录</span>
                          <span className="approval-tag">不访问网络</span>
                        </div>

                        <div className="detail-box">
                          <div><span>涉及目录</span><strong>下载、桌面、文档（含公共目录）</strong></div>
                          <div><span>读取内容</span><strong>仅文件名、大小与修改时间</strong></div>
                        </div>

                        <div className="approval-audit">
                          <button
                            type="button"
                            className="approval-audit-toggle"
                            aria-expanded={stage === 'audit'}
                            onClick={() => setStage(stage === 'audit' ? 'ask' : 'audit')}
                          >
                            <span className="approval-audit-toggle-left">
                              <Terminal size={13} />
                              <span>查看原始命令与技术详情</span>
                            </span>
                            <span className="approval-audit-toggle-left">
                              <span className="approval-audit-badge">PowerShell · 完整可审</span>
                              <ChevronDown size={14} className={`collapse-chevron${stage === 'audit' ? ' is-open' : ''}`} />
                            </span>
                          </button>
                          {stage === 'audit' ? (
                            <div className="approval-audit-body">
                              <pre className="approval-code">{POWERSHELL_SEARCH_CMD}</pre>
                              <div className="approval-meta-grid">
                                <div><span>执行方式</span><code>exec_command (PowerShell)</code></div>
                                <div><span>运行目录</span><code>C:\Users\Administrator\.xopc\workspace\main</code></div>
                                <div><span>审校依据</span><code>独立审校识别为只读目录检索，因触达工作区外个人目录需你确认</code></div>
                                <div><span>其他参数</span><code>timeoutMs: 30000</code></div>
                              </div>
                            </div>
                          ) : null}
                        </div>

                        {denyGuideOpen ? (
                          <div className="approval-guidance">
                            <input
                              className="inline-note-input"
                              value={denyGuideText}
                              onChange={e => setDenyGuideText(e.target.value)}
                              placeholder="告诉助手如何调整范围（例如：只查桌面）"
                            />
                            <button
                              type="button"
                              className="btn btn-soft btn-xs"
                              onClick={() => {
                                setStage('guide');
                                setDenyGuideOpen(false);
                                setFeedback('已拒绝本次扫描，并将缩小后的范围发给助手');
                              }}
                            >
                              发送并拒绝
                            </button>
                          </div>
                        ) : null}

                        <div className="approval-footer">
                          <div className="approval-footer-meta">
                            <span>仅本次生效 · 也可在本会话允许同类只读查找</span>
                            {!denyGuideOpen ? (
                              <button
                                type="button"
                                className="approval-footer-link"
                                onClick={() => setDenyGuideOpen(true)}
                              >
                                拒绝并说明
                              </button>
                            ) : null}
                          </div>
                          <div className="approval-footer-actions">
                            <button
                              type="button"
                              className="btn btn-primary"
                              onClick={() => { setStage('allowed'); setFeedback('已允许本次查找，正在定位最近导出的报表'); }}
                            >
                              仅允许本次
                            </button>
                            <button
                              type="button"
                              className="btn btn-soft"
                              onClick={() => { setStage('guide'); setFeedback('已拒绝执行，未扫描任何本地目录'); }}
                            >
                              拒绝
                            </button>
                            <button
                              type="button"
                              className="btn btn-tonal"
                              onClick={() => { setStage('allowed'); setFeedback('本会话内允许同类只读查找，已开始定位报表'); }}
                            >
                              本会话同类允许
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : stage === 'guide' ? (
                      <>
                        <div className="bcard bcard-approval">
                          <div className="bcard-row">
                            <span className="bcard-badge" data-tone="neutral"><ShieldAlert size={16} /></span>
                            <div className="bcard-copy">
                              <div className="bcard-title">已拒绝全目录扫描</div>
                              <div className="bcard-sub">你的说明：{denyGuideText || '缩小查找范围'}</div>
                            </div>
                          </div>
                        </div>
                        <p className="agent-followup">收到，我改为仅在「桌面」查找最近 3 小时修改过的表格文件，不碰下载和文档目录。</p>
                      </>
                    ) : (
                      <div className="bcard bcard-approval">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已找到 2 份最近修改的报表</div>
                            <div className="bcard-sub">下载 / 12月渠道经营报表.xlsx（18 分钟前）· 正在读取并汇总</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 06 High-Risk Command Approval (Tier 3 Destructive, Always Expanded Audit) */}
                  {scenario.id === '06' ? (
                    stage === 'ask' ? (
                      <div className="bcard bcard-approval" data-tone="danger">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="danger"><Trash2 size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">确认永久删除 3 个本地项目</div>
                            <div className="bcard-sub">高危不可逆操作 · 删除后无法从回收站恢复</div>
                          </div>
                          <span className="approval-timer" data-urgent="true">0:54</span>
                        </div>

                        <p className="approval-intent">
                          将强制递归删除以下工作区外的目录与日志文件，共计释放约 <strong>1.4 GB</strong> 空间。
                        </p>

                        <div className="approval-tags">
                          <span className="approval-tag" data-tone="danger"><Trash2 size={11} />永久删除 · 不可恢复</span>
                          <span className="approval-tag" data-tone="warning"><FolderOpen size={11} />工作区外目录</span>
                        </div>

                        <div className="approval-targets">
                          <div className="approval-targets-head">
                            <span>待删除目标（3 项）</span>
                            <span>1.4 GB</span>
                          </div>
                          <div className="approval-target-item">
                            <code>下载 / export-logs-2026-12/</code>
                            <span>980 MB</span>
                          </div>
                          <div className="approval-target-item">
                            <code>桌面 / tmp-cache/</code>
                            <span>390 MB</span>
                          </div>
                          <div className="approval-target-item">
                            <code>文档 / backup.log</code>
                            <span>34 MB</span>
                          </div>
                        </div>

                        <div className="approval-audit">
                          <div className="approval-audit-toggle" style={{ cursor: 'default' }}>
                            <span className="approval-audit-toggle-left">
                              <Terminal size={13} />
                              <span>原始命令（高危操作默认展开，完整可审）</span>
                            </span>
                            <span className="approval-audit-badge">PowerShell</span>
                          </div>
                          <div className="approval-audit-body">
                            <pre className="approval-code">{POWERSHELL_DELETE_CMD}</pre>
                          </div>
                        </div>

                        {dangerGuideOpen ? (
                          <div className="approval-guidance">
                            <input
                              className="inline-note-input"
                              value={dangerGuideText}
                              onChange={e => setDangerGuideText(e.target.value)}
                              placeholder="告诉助手保留哪些文件或改用移至回收站"
                            />
                            <button
                              type="button"
                              className="btn btn-soft btn-xs"
                              onClick={() => {
                                setStage('denied');
                                setDangerGuideOpen(false);
                                setFeedback('已取消删除，并把保留要求发给助手');
                              }}
                            >
                              发送并取消
                            </button>
                          </div>
                        ) : null}

                        <div className="approval-footer">
                          <div className="approval-footer-meta">
                            <span>仅本次生效 · 高危操作不支持本会话自动通过</span>
                            {!dangerGuideOpen ? (
                              <button
                                type="button"
                                className="approval-footer-link"
                                onClick={() => setDangerGuideOpen(true)}
                              >
                                拒绝并说明
                              </button>
                            ) : null}
                          </div>
                          <div className="approval-footer-actions">
                            <button
                              type="button"
                              className="btn btn-danger"
                              onClick={() => { setStage('deleted'); setFeedback('已按你的确认删除 3 个目标项目'); }}
                            >
                              确认永久删除
                            </button>
                            <button
                              type="button"
                              className="btn btn-soft"
                              onClick={() => { setStage('denied'); setFeedback('已取消删除，所有本地文件完好未动'); }}
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : stage === 'denied' ? (
                      <>
                        <div className="bcard bcard-approval">
                          <div className="bcard-row">
                            <span className="bcard-badge" data-tone="neutral"><ShieldCheck size={16} /></span>
                            <div className="bcard-copy">
                              <div className="bcard-title">已取消删除，未改动任何文件</div>
                              <div className="bcard-sub">按你的说明：{dangerGuideText}</div>
                            </div>
                          </div>
                        </div>
                        <p className="agent-followup">好的，我会保留 <code>backup.log</code>，仅清理前两个缓存目录，并重新发起确认。</p>
                      </>
                    ) : (
                      <div className="bcard bcard-approval">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已删除 3 个目标项目</div>
                            <div className="bcard-sub">已释放约 1.4 GB 磁盘空间</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 07 Collapsed Process */}
                  {scenario.id === '07' ? (
                    <>
                      <div className="bcard bcard-std">
                        <button
                          type="button"
                          className="collapse-row"
                          onClick={() => setStage(stage === 'collapsed' ? 'expanded' : 'collapsed')}
                        >
                          <span className="bcard-badge" data-tone="success"><Check size={15} /></span>
                          <span className="bcard-copy">
                            <span className="bcard-title">已查阅 3 份资料并完成对比</span>
                            <span className="bcard-sub">华东区 Q3/Q4 续约台账、客户回访表</span>
                          </span>
                          <ChevronDown size={15} className={`collapse-chevron${stage === 'expanded' ? ' is-open' : ''}`} />
                        </button>
                        {stage === 'expanded' ? (
                          <div className="step-trace">
                            <div><Check size={12} /> 读取《华东区 Q3 续约台账.xlsx》</div>
                            <div><Check size={12} /> 读取《华东区 Q4 续约台账.xlsx》</div>
                            <div><Check size={12} /> 比对流失客户回访原因并归纳 Top 3</div>
                          </div>
                        ) : null}
                      </div>
                      <p className="agent-followup">
                        华东区 Q4 续约率从 <strong>84.2%</strong> 提升到 <strong>89.6%</strong>（+5.4%），主要拉动来自大客户提前 30 天回访机制与自动化对账工具上线。
                      </p>
                    </>
                  ) : null}

                  {/* 08 Running + Stop */}
                  {scenario.id === '08' ? (
                    stage === 'running' ? (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Sparkles size={15} /><span className="bcard-live-dot" /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">正在归纳第 7 / 12 份访谈纪要</div>
                            <div className="bcard-sub">已完成初稿结构，可随时停止并保留现有进度</div>
                          </div>
                          <button type="button" className="btn btn-ghost-danger btn-xs" onClick={() => { setStage('stopped'); setFeedback('已停止生成，前 7 份访谈摘要已为你保留'); }}>
                            <Square size={9} fill="currentColor" />
                            <span>停止</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="neutral"><Square size={14} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已停止生成</div>
                            <div className="bcard-sub">已整理好的前 7 份访谈要点已保留在下方草稿</div>
                          </div>
                        </div>
                        <div className="bcard-files">
                          <div className="file-row">
                            <span className="file-row-icon"><FileText size={15} /></span>
                            <span className="file-row-main">
                              <span className="file-row-name">访谈痛点初稿（前7份）.md</span>
                              <span className="file-row-meta">已保留阶段成果</span>
                            </span>
                            <ArrowDownToLine size={14} className="file-row-action" />
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 09 Waiting External Service */}
                  {scenario.id === '09' ? (
                    stage === 'waiting' ? (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Clock size={16} /><span className="bcard-live-dot" /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">正在等待飞书项目响应…</div>
                            <div className="bcard-sub">外部服务返回较慢，你可以继续等待或先取消</div>
                          </div>
                          <button type="button" className="btn btn-ghost-danger btn-xs" onClick={() => setStage('timeout')}>
                            模拟超时
                          </button>
                        </div>
                      </div>
                    ) : stage === 'timeout' ? (
                      <div className="bcard bcard-std" data-tone="warning">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warning"><CircleAlert size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">飞书项目暂时没有响应</div>
                            <div className="bcard-sub">可能是对方接口繁忙，你的问题已保留，可重试或跳过</div>
                          </div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('retried'); setFeedback('重试成功，已拉取 6 条本周风险单'); }}>
                            <RefreshCw size={12} />重新获取
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已跳过飞书来源，先基于本地记录汇总')}>
                            先跳过此来源
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已获取 6 条本周风险单</div>
                            <div className="bcard-sub">来源：飞书项目 · 其中 2 条需今天跟进</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 10 Multi-file Deliverable */}
                  {scenario.id === '10' ? (
                    <>
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone={stage === 'accepted' ? 'success' : 'active'}>
                            <Check size={16} />
                          </span>
                          <div className="bcard-copy">
                            <div className="bcard-title">{stage === 'accepted' ? '任务已完成验收' : '已生成 2 份成果，等待检查'}</div>
                            <div className="bcard-sub">11–12 月经营复盘 · 仅保存在本地，尚未对外发送</div>
                          </div>
                          {stage === 'delivered' ? (
                            <button type="button" className="btn btn-primary btn-xs" onClick={() => { setStage('accepted'); setFeedback('已标记验收通过'); }}>
                              确认无误
                            </button>
                          ) : null}
                        </div>
                        <div className="bcard-files">
                          <div className="file-row">
                            <span className="file-row-icon"><FileText size={15} /></span>
                            <span className="file-row-main">
                              <span className="file-row-name">11–12 月经营复盘简报.pdf</span>
                              <span className="file-row-meta">6 页 · 含 3 张趋势图</span>
                            </span>
                            <ArrowDownToLine size={14} className="file-row-action" />
                          </div>
                          <div className="file-row">
                            <span className="file-row-icon"><FileSpreadsheet size={15} /></span>
                            <span className="file-row-main">
                              <span className="file-row-name">分区域收入与成本明细.xlsx</span>
                              <span className="file-row-meta">42 KB · 已核对合计口径</span>
                            </span>
                            <ArrowDownToLine size={14} className="file-row-action" />
                          </div>
                        </div>
                      </div>
                      <p className="agent-followup">两份文件已整理完毕：12 月营收环比增长 14.8%，毛利率稳定在 62.3%。如果需要调整口径直接告诉我。</p>
                    </>
                  ) : null}

                  {/* 11 Partial Delivery */}
                  {scenario.id === '11' ? (
                    <div className="bcard bcard-std" data-tone={stage === 'partial' ? 'warning' : 'default'}>
                      <div className="bcard-row">
                        <span className="bcard-badge" data-tone={stage === 'partial' ? 'warning' : 'success'}>
                          {stage === 'partial' ? <CircleAlert size={16} /> : <Check size={16} />}
                        </span>
                        <div className="bcard-copy">
                          <div className="bcard-title">{stage === 'partial' ? '已完成 2 份，1 份未成功' : '全部 3 份报表已补齐'}</div>
                          <div className="bcard-sub">{stage === 'partial' ? '已成功的文件可以直接下载' : '已完成同比趋势汇总'}</div>
                        </div>
                      </div>
                      <div className="bcard-files">
                        <div className="file-row">
                          <span className="file-row-icon"><FileSpreadsheet size={15} /></span>
                          <span className="file-row-main">
                            <span className="file-row-name">10 月经营报表.csv</span>
                            <span className="file-row-meta">22 KB · 可下载</span>
                          </span>
                          <ArrowDownToLine size={14} className="file-row-action" />
                        </div>
                        <div className="file-row">
                          <span className="file-row-icon"><FileSpreadsheet size={15} /></span>
                          <span className="file-row-main">
                            <span className="file-row-name">11 月经营报表.csv</span>
                            <span className="file-row-meta">24 KB · 可下载</span>
                          </span>
                          <ArrowDownToLine size={14} className="file-row-action" />
                        </div>
                        {stage === 'partial' ? (
                          <div className="file-row file-row-error">
                            <span className="file-row-icon"><CircleAlert size={15} /></span>
                            <span className="file-row-main">
                              <span className="file-row-name">12 月经营报表.csv</span>
                              <span className="file-row-meta">目标系统临时超时，未拉取到</span>
                            </span>
                            <button type="button" className="btn btn-soft btn-xs" onClick={() => { setStage('fixed'); setFeedback('已单独重试并补齐 12 月经营报表'); }}>
                              单独重试
                            </button>
                          </div>
                        ) : (
                          <div className="file-row">
                            <span className="file-row-icon"><FileSpreadsheet size={15} /></span>
                            <span className="file-row-main">
                              <span className="file-row-name">12 月经营报表.csv</span>
                              <span className="file-row-meta">26 KB · 重试已补齐</span>
                            </span>
                            <ArrowDownToLine size={14} className="file-row-action" />
                          </div>
                        )}
                      </div>
                    </div>
                  ) : null}

                  {/* 12 Revision & Controlled Share */}
                  {scenario.id === '12' ? (
                    <div className="bcard bcard-std">
                      <div className="bcard-row">
                        <span className="bcard-badge" data-tone="active"><GitCompare size={16} /></span>
                        <div className="bcard-copy">
                          <div className="bcard-title">Q4 经营复盘简报 · {version === 'v2' ? 'v2 修订版' : 'v1 初稿'}</div>
                          <div className="bcard-sub">{version === 'v2' ? '已将首页结论精简为 3 条重点' : '原始版本（含 6 条展开说明）'}</div>
                        </div>
                        <div className="segmented">
                          <button type="button" className="segment" aria-pressed={version === 'v1'} onClick={() => setVersion('v1')}>v1</button>
                          <button type="button" className="segment" aria-pressed={version === 'v2'} onClick={() => setVersion('v2')}>v2</button>
                        </div>
                      </div>
                      {stage === 'shared' ? (
                        <div className="share-box">
                          <div className="share-box-top">
                            <Link2 size={14} />
                            <strong>分享链接已生效（7 天后自动失效）</strong>
                          </div>
                          <span className="share-url">https://share.xopc.app/s/q4-review-8a2f</span>
                          <div className="bcard-actions bcard-actions-flush" style={{ padding: '6px 0 0' }}>
                            <button type="button" className="btn btn-primary btn-xs" onClick={() => setFeedback('分享链接已复制到剪贴板')}>
                              复制链接
                            </button>
                            <button type="button" className="btn btn-ghost-danger btn-xs" onClick={() => { setStage('revoked'); setFeedback('链接已立即撤销，外部无法再打开'); }}>
                              撤销分享
                            </button>
                          </div>
                        </div>
                      ) : stage === 'revoked' ? (
                        <div className="share-box share-revoked">
                          <ShieldCheck size={14} />
                          <span>分享链接已撤销，外部已无法访问此文档</span>
                        </div>
                      ) : (
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('shared'); setFeedback('已生成 7 天有效期的只读分享链接'); }}>
                            <Share2 size={13} />生成 7 天分享链接
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setVersion(version === 'v2' ? 'v1' : 'v2')}>
                            对比 {version === 'v2' ? 'v1 初稿' : 'v2 修订版'}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>

              {scenario.id === '08' ? (
                <div className="floating-composer">
                  <input value={draft} onChange={e => setDraft(e.target.value)} aria-label="草稿输入框" />
                  <span className="composer-hint">输入不中断</span>
                </div>
              ) : null}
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
