import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowUpRight,
  Bookmark,
  Check,
  ChevronRight,
  CloudOff,
  CloudUpload,
  FileText,
  Hand,
  Headphones,
  Lock,
  MessageSquareText,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  Moon,
  Phone,
  PhoneOff,
  Radio,
  RefreshCw,
  RotateCcw,
  Share2,
  Smartphone,
  Sparkles,
  Sun,
  WifiOff,
} from 'lucide-react';

type ScenarioId = '01' | '02' | '03' | '04' | '05' | '06' | '07' | '08' | '09';

type VoiceScenario = {
  id: ScenarioId;
  group: string;
  title: string;
  note: string;
  prompt: string;
  highlights: string[];
  steps: { key: string; label: string }[];
  mobile?: boolean;
};

const groups: { title: string; scenarios: VoiceScenario[] }[] = [
  {
    title: '实时语音对话',
    scenarios: [
      {
        id: '01',
        group: '实时语音对话',
        title: '发起通话与模式选择',
        note: '在当前聊天里一键开聊，可按需选择「语音助手」（可查资料、办任务、记住聊天记录）或「自然聊天」（极速随口聊）。',
        prompt: '我现在不方便打字，直接语音跟你过一下明天的汇报重点。',
        highlights: ['同一个对话里无缝切到语音，历史完全打通', '清楚区分「语音助手」与「自然聊天」', '无需复杂音频设置，点一次立即开始'],
        steps: [
          { key: 'pick', label: '选择通话模式' },
          { key: 'calling', label: '正在通话中' },
        ],
      },
      {
        id: '02',
        group: '实时语音对话',
        title: '倾听、思考与随时插话',
        note: '清晰展示倾听、思考、回复状态，可按需开关字幕；助手说话时你可以随时打断插话，没听完的部分不会误算进记忆。',
        prompt: '帮我念一下第三季度的三个核心风险点。',
        highlights: ['三态节奏清楚克制，不花哨不闪烁', '支持随时开口打断，响应自然', '只记录真正听完的片段，避免误解上下文'],
        steps: [
          { key: 'listening', label: '正在听你说' },
          { key: 'thinking', label: '正在整理回答' },
          { key: 'speaking', label: '正在回复' },
          { key: 'interrupted', label: '已被你插话打断' },
        ],
      },
      {
        id: '03',
        group: '实时语音对话',
        title: '静音与最小化悬浮窗',
        note: '静音只停麦克风、照常听见助手回答；点收起只是缩小成顶部轻浮条，方便继续翻聊天或看文件，绝不会误挂断。',
        prompt: '我边听你讲，边打开刚才那份季度复盘文档对照着看。',
        highlights: ['静音后仍可清晰听见对方声音', '收起浮窗不挂断，边听边看文档资料', '结束通话独立摆放，杜绝误触'],
        steps: [
          { key: 'expanded', label: '展开通话视图' },
          { key: 'minimized', label: '顶部悬浮收起' },
          { key: 'ended', label: '已结束通话' },
        ],
      },
      {
        id: '04',
        group: '实时语音对话',
        title: '弱网断线与显式重连',
        note: '进电梯或弱网导致语音中断时，已聊内容原样保存在对话里；恢复网络后由你亲手点击重连，绝不背着你偷偷重新开麦。',
        prompt: '刚进地下车库信号好像断了，我们接着聊刚才的方案。',
        highlights: ['断线保留完整通话文字记录，不丢上下文', '绝不静默重开麦克风，保护隐私边界', '信号恢复后一键续上同一段对话'],
        steps: [
          { key: 'disconnected', label: '弱网中断' },
          { key: 'reconnected', label: '手动重连成功' },
        ],
        mobile: true,
      },
    ],
  },
  {
    title: '长会议录音与保活',
    scenarios: [
      {
        id: '05',
        group: '长会议录音与保活',
        title: '一键开始会议录音',
        note: '长会议中实时显示计时、柔和声纹与分发言人逐字稿，听到关键结论随时点一下「标重点」，会后一眼定位原话。',
        prompt: '帮我录下这场产品季度复盘会，顺便记下大家的结论。',
        highlights: ['柔和波形 + 实时转写，不打扰开会专注度', '一键「标重点」自动记住时间戳与原话', '支持随时暂停或继续，记录稳定连贯'],
        steps: [
          { key: 'recording', label: '正在录制会议' },
          { key: 'marked', label: '已标记 1 处重点' },
        ],
      },
      {
        id: '06',
        group: '长会议录音与保活',
        title: '锁屏与切后台保活',
        note: '手机锁屏或切去回微信时录音持续稳态保活，锁屏卡片可随时看时长和标重点；遇到来电自动暂停，挂完自动续录。',
        prompt: '把手机扣在桌上锁屏录音，开完 1 小时评审会再看。',
        highlights: ['锁屏与切后台不断录，状态一目了然', '手机来电自动暂停，挂断后无缝恢复', '低功耗稳态保活，不焦虑中途丢录音'],
        steps: [
          { key: 'locked', label: '锁屏稳态录制中' },
          { key: 'call', label: '来电已自动暂停' },
          { key: 'resumed', label: '挂断后已自动续录' },
        ],
        mobile: true,
      },
      {
        id: '07',
        group: '长会议录音与保活',
        title: '弱网离线缓存与续传',
        note: '地下会议室、高铁或飞行模式下照常录音，音频加密存在本机并提示「联网后自动整理」，一有网自动续传出纪要。',
        prompt: '客户地下会议室没信号，先照常录下来。',
        highlights: ['无网环境不中断、不丢一段音频', '明确告知「已安全存在本机」消除焦虑', '恢复联网后自动续传并整理纪要'],
        steps: [
          { key: 'offline', label: '离线录制并本地暂存' },
          { key: 'synced', label: '联网已自动上传整理' },
        ],
        mobile: true,
      },
    ],
  },
  {
    title: '会后纪要与跨端衔接',
    scenarios: [
      {
        id: '08',
        group: '会后纪要与跨端衔接',
        title: '自动整理纪要与行动项',
        note: '结束会议后直接交付结构化结论、重点原话跳转和可勾选行动项，勾选后一键加入我的待办或分享给参会人。',
        prompt: '会议结束了，把今天的结论和每个人要做的事整理出来。',
        highlights: ['先给结论和行动项，完整逐字稿按需展开', '重点条目支持点时间戳回听原声', '勾选行动项一键转入我的待办'],
        steps: [
          { key: 'summary', label: '已生成会议纪要' },
          { key: 'todos', label: '已加入我的待办' },
        ],
      },
      {
        id: '09',
        group: '会后纪要与跨端衔接',
        title: '文字与语音无缝续聊',
        note: '挂断语音或结束会议后，记录以轻卡片沉淀在同一个对话里，随时直接打字接着追问、改稿或发邮件，不用重讲一遍背景。',
        prompt: '把刚才语音里聊到的三点风险整理成发给客户的邮件草稿。',
        highlights: ['语音、会议、文字共享同一段记忆', '挂断后自动沉淀摘要条，不刷屏', '电脑与手机随时接力继续打字深挖'],
        steps: [
          { key: 'continued', label: '回到文字对话' },
          { key: 'drafted', label: '已基于通话生成草稿' },
        ],
      },
    ],
  },
];

const allScenarios = groups.flatMap(g => g.scenarios);

const BARS_IDLE = [8, 12, 10, 14, 10, 12, 8];
const BARS_ACTIVE = [10, 22, 16, 28, 18, 24, 12];
const BARS_MUTED = [6, 6, 6, 6, 6, 6, 6];

function App() {
  const [scenarioId, setScenarioId] = useState<ScenarioId>('01');
  const scenario = allScenarios.find(s => s.id === scenarioId) ?? allScenarios[0];
  const [stage, setStage] = useState<string>(scenario.steps[0].key);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [dark, setDark] = useState<boolean>(() => document.documentElement.classList.contains('dark'));
  const [feedback, setFeedback] = useState<string>('');

  // Interactive local states
  const [voiceMode, setVoiceMode] = useState<'assistant' | 'natural'>('assistant');
  const [showCaptions, setShowCaptions] = useState<boolean>(true);
  const [muted, setMuted] = useState<boolean>(false);
  const [checkedTodos, setCheckedTodos] = useState<Record<string, boolean>>({ t1: true, t2: true, t3: false });

  function selectScenario(next: VoiceScenario) {
    setScenarioId(next.id);
    setStage(next.steps[0].key);
    setDevice(next.mobile ? 'mobile' : 'desktop');
    setMuted(false);
    setFeedback('');
  }

  function toggleDark() {
    const nextDark = !dark;
    setDark(nextDark);
    document.documentElement.classList.toggle('dark', nextDark);
  }

  function toggleTodo(id: string) {
    setCheckedTodos(prev => ({ ...prev, [id]: !prev[id] }));
  }

  const selectedCount = Object.values(checkedTodos).filter(Boolean).length;

  return (
    <>
      <header className="topbar">
        <a className="wordmark" href="./browser-use-react-playbook.html" aria-label="xopc 体验指南">xopc</a>
        <nav className="playbook-nav" aria-label="体验指南切换">
          <a className="playbook-tab" href="./browser-use-react-playbook.html">浏览器</a>
          <a className="playbook-tab" href="./chat-cards-playbook.html">对话与交付卡</a>
          <a className="playbook-tab" href="./rich-ui-playbook.html">动态界面</a>
          <a className="playbook-tab" href="./delegation-proactive-playbook.html">过夜委托与提醒</a>
          <a className="playbook-tab" href="./connect-capabilities-playbook.html">连接与能力</a>
          <a className="playbook-tab is-active" href="./voice-meeting-playbook.html" aria-current="page">语音与会议</a>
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
          <a className="reference-link" href="./realtime-voice-prd.md" target="_blank" rel="noreferrer">
            语音规格 <ArrowUpRight size={13} />
          </a>
        </div>
      </header>

      <main className="layout">
        <aside className="case-nav" aria-label="语音与会议场景">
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
              onClick={() => { setStage(scenario.steps[0].key); setMuted(false); setFeedback(''); }}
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
                <span>15:42</span><span className="phone-notch" /><span>5G · 92%</span>
              </div>
            ) : (
              <div className="preview-top">
                <div className="preview-label">
                  <span className="preview-dot" /><strong>xopc</strong><span className="preview-sep">/</span><span>语音与会议</span>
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
                {/* Floating voice pill in Scenario 03 minimized state */}
                {scenario.id === '03' && stage === 'minimized' ? (
                  <div className="voice-float-bar">
                    <span className="voice-float-left">
                      <span className="voice-state-pill is-live"><span className="voice-dot" />通话中 03:42</span>
                      <span>{muted ? '已静音 · 正在听 Ada 讲' : 'Ada 正在回答'}</span>
                    </span>
                    <span className="voice-float-actions">
                      <button
                        type="button"
                        className="btn btn-soft btn-xs"
                        onClick={() => { setStage('expanded'); setFeedback('已重新展开通话面板'); }}
                      >
                        展开
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost-danger btn-xs"
                        onClick={() => { setStage('ended'); setFeedback('已结束语音通话，记录已保存在当前对话'); }}
                      >
                        <PhoneOff size={12} />挂断
                      </button>
                    </span>
                  </div>
                ) : null}

                <div className="user-message">{scenario.prompt}</div>

                <div className="agent-turn">
                  <div className="agent-name">Ada</div>

                  {/* 01 Start call & mode selection */}
                  {scenario.id === '01' ? (
                    stage === 'pick' ? (
                      <div className="bcard bcard-wide">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Headphones size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">选择本次语音模式</div>
                            <div className="bcard-sub">通话内容会自动并入当前对话，结束后可继续文字追问</div>
                          </div>
                        </div>
                        <div className="option-stack">
                          <button type="button" className={`choice-row${voiceMode === 'assistant' ? ' is-selected' : ''}`} onClick={() => setVoiceMode('assistant')}>
                            <span className="choice-radio" />
                            <span className="choice-copy">
                              <strong>语音助手（推荐）</strong>
                              <small>可查你的资料、调用工具并衔接这段聊天的上下文</small>
                            </span>
                          </button>
                          <button type="button" className={`choice-row${voiceMode === 'natural' ? ' is-selected' : ''}`} onClick={() => setVoiceMode('natural')}>
                            <span className="choice-radio" />
                            <span className="choice-copy">
                              <strong>自然聊天</strong>
                              <small>更轻快低延迟，适合随口头脑风暴或轻松闲聊</small>
                            </span>
                          </button>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('calling'); setFeedback(`已开启「${voiceMode === 'assistant' ? '语音助手' : '自然聊天'}」通话`); }}
                          >
                            <Phone size={14} />开始语音通话
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('保持文字对话，不开启麦克风')}>
                            继续打字
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="voice-call-card">
                        <div className="voice-call-head">
                          <span className="voice-state-pill is-live"><span className="voice-dot" />{voiceMode === 'assistant' ? '语音助手 · 正在倾听' : '自然聊天 · 正在倾听'}</span>
                          <span className="voice-time">00:14</span>
                        </div>
                        <div className="voice-stage-box">
                          <div className="voice-wave" aria-hidden="true">
                            {BARS_ACTIVE.map((h, i) => <span key={i} className="voice-bar" style={{ height: h }} />)}
                          </div>
                          <div className="voice-caption">“明天的汇报主要想先讲第三季度增长，再补一下客户续费风险……”</div>
                          <div className="voice-caption-muted">直接说即可，无需按住说话</div>
                        </div>
                        <div className="voice-controls">
                          <button type="button" className="btn btn-soft" onClick={() => { setMuted(m => !m); setFeedback(!muted ? '已静音麦克风，仍可听见 Ada 回复' : '已取消静音'); }}>
                            {muted ? <MicOff size={14} /> : <Mic size={14} />}{muted ? '已静音' : '静音'}
                          </button>
                          <button type="button" className="btn btn-ghost-danger" onClick={() => { setStage('pick'); setFeedback('已结束语音通话，刚刚说的内容已记入对话'); }}>
                            <PhoneOff size={14} />结束通话
                          </button>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 02 Listening / Thinking / Speaking / Interrupt */}
                  {scenario.id === '02' ? (
                    <div className="voice-call-card">
                      <div className="voice-call-head">
                        <span className={`voice-state-pill ${stage === 'interrupted' ? 'is-warn' : 'is-live'}`}>
                          <span className="voice-dot" />
                          {stage === 'listening' ? '正在听你说' : stage === 'thinking' ? '正在整理回答' : stage === 'speaking' ? 'Ada 正在回复' : '已被你插话打断'}
                        </span>
                        <button
                          type="button"
                          className="btn btn-soft btn-xs"
                          onClick={() => setShowCaptions(v => !v)}
                        >
                          {showCaptions ? '隐藏字幕' : '显示字幕'}
                        </button>
                      </div>
                      <div className="voice-stage-box">
                        <div className={`voice-wave${stage === 'thinking' ? ' is-muted' : ''}`} aria-hidden="true">
                          {(stage === 'thinking' ? BARS_IDLE : BARS_ACTIVE).map((h, i) => <span key={i} className="voice-bar" style={{ height: h }} />)}
                        </div>
                        {showCaptions ? (
                          stage === 'listening' ? (
                            <div className="voice-caption">“帮我念一下第三季度的三个核心风险点。”</div>
                          ) : stage === 'thinking' ? (
                            <div className="voice-caption-muted">正在查阅「Q3 经营复盘笔记」里的风险清单…</div>
                          ) : stage === 'speaking' ? (
                            <div className="voice-caption">“第一是华东大客户续约推迟；第二是新版本上线延期两周，第三是……”</div>
                          ) : (
                            <div className="voice-caption">
                              “第一是华东大客户续约推迟；第二是新版本上线——”
                              <span className="voice-cut-mark">已在此处打断</span>
                            </div>
                          )
                        ) : (
                          <div className="voice-caption-muted">字幕已隐藏，专注语音交流</div>
                        )}
                      </div>
                      <div className="voice-controls">
                        {stage === 'speaking' ? (
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('interrupted'); setFeedback('已立即停播并切回倾听，未说出的后半句不会算作你已听完'); }}
                          >
                            <Hand size={14} />插话打断
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => {
                              const next = stage === 'listening' ? 'thinking' : stage === 'thinking' ? 'speaking' : 'listening';
                              setStage(next);
                              setFeedback(next === 'speaking' ? 'Ada 正在回复，现在可以随时点「插话打断」' : '');
                            }}
                          >
                            {stage === 'interrupted' ? '继续说下一句' : '推进到下一状态'}
                          </button>
                        )}
                        <button type="button" className="btn btn-soft" onClick={() => setShowCaptions(v => !v)}>
                          {showCaptions ? '关闭字幕' : '开启字幕'}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {/* 03 Mute & Minimize floating bar */}
                  {scenario.id === '03' ? (
                    stage === 'expanded' ? (
                      <div className="voice-call-card">
                        <div className="voice-call-head">
                          <span className="voice-state-pill is-live"><span className="voice-dot" />通话中 · 03:42</span>
                          <span className="voice-caption-muted">{muted ? '麦克风已静音（仍可听见回复）' : '双工清晰通话中'}</span>
                        </div>
                        <div className="voice-stage-box">
                          <div className={`voice-wave${muted ? ' is-muted' : ''}`} aria-hidden="true">
                            {(muted ? BARS_MUTED : BARS_ACTIVE).map((h, i) => <span key={i} className="voice-bar" style={{ height: h }} />)}
                          </div>
                          <div className="voice-caption">“第 4 页的客户留存曲线我帮你读一下，7 月到 9 月回升了 6 个百分点……”</div>
                        </div>
                        <div className="voice-controls">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('minimized'); setFeedback('已收起到顶部浮窗，通话保持不断，可自由浏览聊天与文件'); }}
                          >
                            <Minimize2 size={14} />收起浮窗
                          </button>
                          <button
                            type="button"
                            className="btn btn-soft"
                            onClick={() => { setMuted(m => !m); setFeedback(!muted ? '已静音，不会收录你这边的环境音，但照常听见 Ada' : '已恢复麦克风收音'); }}
                          >
                            {muted ? <MicOff size={14} /> : <Mic size={14} />}{muted ? '取消静音' : '静音'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost-danger"
                            onClick={() => { setStage('ended'); setFeedback('已结束通话'); }}
                          >
                            <PhoneOff size={14} />结束
                          </button>
                        </div>
                      </div>
                    ) : stage === 'minimized' ? (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="neutral"><FileText size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">季度复盘文档.pdf</div>
                            <div className="bcard-sub">边看文档边听 Ada 讲解，顶部轻浮条随时可展开或挂断</div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">语音通话已结束 · 时长 03:45</div>
                            <div className="bcard-sub">本次讨论要点已留在当前对话，随时可继续打字或再次开聊</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 04 Weak network disconnect & explicit reconnect */}
                  {scenario.id === '04' ? (
                    stage === 'disconnected' ? (
                      <div className="bcard bcard-std" data-tone="warn">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warn"><WifiOff size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">网络波动，语音已暂停</div>
                            <div className="bcard-sub">刚才聊过的内容已完整保存；为保护隐私不会自动开麦，信号恢复后点下方即可续聊</div>
                          </div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('reconnected'); setFeedback('已由你手动重连语音，并衔接刚才的对话进度'); }}
                          >
                            <RefreshCw size={14} />重新连上语音
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已切回文字模式，可直接打字接着聊')}>
                            改用打字
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已重新连上语音</div>
                            <div className="bcard-sub">接着刚才的「方案二报价对比」继续聊，无需重复背景</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 05 One-tap meeting recording */}
                  {scenario.id === '05' ? (
                    <div className="voice-call-card">
                      <div className="voice-call-head">
                        <span className="voice-state-pill is-rec"><span className="voice-dot" />正在录音 · 00:24:18</span>
                        <span className="voice-caption-muted">自动区分发言人</span>
                      </div>
                      <div className="voice-wave is-rec" aria-hidden="true">
                        {BARS_ACTIVE.map((h, i) => <span key={i} className="voice-bar" style={{ height: Math.max(8, h - 4) }} />)}
                      </div>
                      <div className="voice-transcript">
                        <div className="voice-line">
                          <span className="voice-speaker">林经理</span>
                          <span>下周三前把华东客户的新版报价单发出去，别等月底。</span>
                          <span className="voice-time">23:54</span>
                        </div>
                        <div className="voice-line">
                          <span className="voice-speaker">周工</span>
                          <span>移动端安装包今晚完成回归测试，明天上午给测试组。</span>
                          <span className="voice-time">24:12</span>
                        </div>
                        {stage === 'marked' ? (
                          <div className="voice-line">
                            <span className="voice-speaker">★ 重点</span>
                            <span>已标记 24:18「华东客户报价单截止下周三」，会后置顶展示。</span>
                            <span className="voice-time">24:18</span>
                          </div>
                        ) : null}
                      </div>
                      <div className="voice-controls">
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => { setStage('marked'); setFeedback('已在 24:18 标记重点，会后可直接跳转回听原话'); }}
                        >
                          <Bookmark size={14} />{stage === 'marked' ? '再标一处重点' : '标重点'}
                        </button>
                        <button type="button" className="btn btn-soft" onClick={() => setFeedback('结束录音后将自动整理纪要与待办')}>
                          结束并整理纪要
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {/* 06 Lock-screen & background survival */}
                  {scenario.id === '06' ? (
                    <div className="lock-shield-card">
                      <div className="lock-clock">15:42</div>
                      <div className="lock-date">周四 · 锁屏状态下录音持续保活</div>
                      <div className="lock-live-pill">
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 600 }}>
                            {stage === 'locked' ? '● 正在录制：季度评审会' : stage === 'call' ? '⏸ 来电中 · 录音已自动暂停' : '● 已自动恢复录制：季度评审会'}
                          </div>
                          <div style={{ fontSize: 11.5, opacity: 0.78, marginTop: 2 }}>
                            {stage === 'locked' ? '已录制 42:16 · 锁屏与切后台不断录' : stage === 'call' ? '前 42:16 已完整保存，挂断来电后自动续录' : '42:16 处已无缝衔接，无丢失片段'}
                          </div>
                        </div>
                        <Lock size={15} style={{ opacity: 0.85 }} />
                      </div>
                      <div className="voice-controls">
                        {stage === 'locked' ? (
                          <button type="button" className="btn btn-primary btn-xs" onClick={() => { setStage('call'); setFeedback('模拟接入电话：录音已安全暂停并落盘'); }}>
                            模拟有来电
                          </button>
                        ) : stage === 'call' ? (
                          <button type="button" className="btn btn-primary btn-xs" onClick={() => { setStage('resumed'); setFeedback('电话挂断后自动续录，整场会议完整连贯'); }}>
                            挂断来电并续录
                          </button>
                        ) : (
                          <button type="button" className="btn btn-primary btn-xs" onClick={() => { setStage('locked'); setFeedback('回到锁屏持续保活状态'); }}>
                            返回保活态
                          </button>
                        )}
                      </div>
                    </div>
                  ) : null}

                  {/* 07 Offline local buffer & auto-sync */}
                  {scenario.id === '07' ? (
                    stage === 'offline' ? (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warn"><CloudOff size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">当前无网络 · 录音已安全存在本机</div>
                            <div className="bcard-sub">已连续录制 38:10，不影响继续录音；恢复网络后会自动上传并整理纪要</div>
                          </div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('synced'); setFeedback('网络已恢复，38 分钟本机录音已自动续传并开始整理纪要'); }}
                          >
                            <CloudUpload size={14} />模拟恢复网络并续传
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">离线录音已全部同步并整理完成</div>
                            <div className="bcard-sub">38:10 录音零丢失，已提炼 4 条结论和 3 项待办</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 08 Meeting summary & action items */}
                  {scenario.id === '08' ? (
                    stage === 'summary' ? (
                      <div className="bcard bcard-wide">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Sparkles size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">产品季度复盘会 · 会议纪要</div>
                            <div className="bcard-sub">时长 46 分钟 · 提炼 2 条核心结论 · 3 项行动计划</div>
                          </div>
                        </div>
                        <div className="voice-transcript">
                          <div className="voice-line">
                            <span className="voice-speaker">结论 1</span>
                            <span>新版定价方案按阶梯折扣推进，下周三前发出客户报价单。</span>
                            <span className="voice-time">24:18</span>
                          </div>
                          <div className="voice-line">
                            <span className="voice-speaker">结论 2</span>
                            <span>移动端离线录音与语音打断体验纳入本月优先发版。</span>
                            <span className="voice-time">39:05</span>
                          </div>
                        </div>
                        <div className="meeting-action-list">
                          {[
                            { id: 't1', label: '整理华东客户新版报价单（下周三前）' },
                            { id: 't2', label: '确认移动端安装包回归测试结果（明天上午）' },
                            { id: 't3', label: '同步会议纪要给参会成员' },
                          ].map(todo => {
                            const checked = Boolean(checkedTodos[todo.id]);
                            return (
                              <button
                                type="button"
                                key={todo.id}
                                className={`meeting-action-item${checked ? ' is-checked' : ''}`}
                                onClick={() => toggleTodo(todo.id)}
                              >
                                <span className="meeting-check">{checked ? <Check size={11} /> : null}</span>
                                <span>{todo.label}</span>
                              </button>
                            );
                          })}
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={selectedCount === 0}
                            onClick={() => { setStage('todos'); setFeedback(`已将 ${selectedCount} 项行动加入「我的待办」并设置到期提醒`); }}
                          >
                            加入我的待办（{selectedCount}）
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已复制整洁版会议纪要，可直接粘贴分享')}>
                            <Share2 size={13} />分享纪要
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已把 {selectedCount} 项行动加入我的待办</div>
                            <div className="bcard-sub">到期前会自动提醒你，完整会议纪要和原声已归档至本对话</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 09 Seamless voice-to-text continuation */}
                  {scenario.id === '09' ? (
                    <>
                      <div className="voice-summary-pill">
                        <span><Radio size={13} style={{ verticalAlign: -2, marginRight: 6 }} />刚刚的语音通话（08:12）· 已聊完 Q3 三点风险</span>
                        <span>上下文已承接</span>
                      </div>
                      {stage === 'continued' ? (
                        <div className="bcard bcard-wide">
                          <div className="bcard-row">
                            <span className="bcard-badge" data-tone="active"><MessageSquareText size={16} /></span>
                            <div className="bcard-copy">
                              <div className="bcard-title">已记住刚刚语音里的全部细节</div>
                              <div className="bcard-sub">直接按你刚说的语气，起草一封发给华东客户负责人的沟通邮件？</div>
                            </div>
                          </div>
                          <div className="bcard-actions bcard-actions-flush">
                            <button
                              type="button"
                              className="btn btn-primary"
                              onClick={() => { setStage('drafted'); setFeedback('已基于语音内容生成邮件草稿，发送前仍由你确认'); }}
                            >
                              生成邮件草稿
                            </button>
                            <button type="button" className="btn btn-soft" onClick={() => setFeedback('你也可以直接点麦克风继续语音补充')}>
                              再语音补充两句
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="bcard bcard-wide">
                          <div className="bcard-row">
                            <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                            <div className="bcard-copy">
                              <div className="bcard-title">邮件草稿已准备好（未发送）</div>
                              <div className="bcard-sub">已纳入语音里确认的 3 点风险应对方案与下周三交付承诺，随时可编辑后发送</div>
                            </div>
                          </div>
                        </div>
                      )}
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <section className="capability-bar" aria-label="体验要点">
            <div className="capability-list">
              {scenario.highlights.map(item => (
                <span className="capability-chip" key={item}><Check size={13} />{item}</span>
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
