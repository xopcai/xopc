import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowUpRight,
  Camera,
  Check,
  ChevronRight,
  CloudOff,
  Compass,
  Eraser,
  Hammer,
  Laptop,
  LayoutGrid,
  MessageSquare,
  Mic,
  Monitor,
  Moon,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Store,
  Sun,
  Undo2,
  Wand2,
} from 'lucide-react';

type ScenarioId = '01' | '02' | '03' | '04' | '05' | '06' | '07' | '08' | '09';

type SpaceScenario = {
  id: ScenarioId;
  group: string;
  title: string;
  note: string;
  prompt: string;
  highlights: string[];
  steps: { key: string; label: string }[];
  mobile?: boolean;
};

const groups: { title: string; scenarios: SpaceScenario[] }[] = [
  {
    title: '一句话创作小应用',
    scenarios: [
      {
        id: '01',
        group: '一句话创作小应用',
        title: '四路零门槛起手',
        note: '说一句话、拍一张纸质表格、点一个常用灵感标签，或把刚聊出的表格一键升级，都能直接起手做自己的小应用。',
        prompt: '帮我做个「装修比价本」，平时逛建材城随手记报价和拍照。',
        highlights: ['语音、拍照、灵感标签、对话升级四路直达', '不需要懂代码、字段或页面布局概念', '手机单手 2 秒就能发起创作'],
        steps: [
          { key: 'entry', label: '选择起手方式' },
          { key: 'started', label: '已发起创作' },
        ],
        mobile: true,
      },
      {
        id: '02',
        group: '一句话创作小应用',
        title: '命中现成商店应用',
        note: '先用不到 1 秒帮你匹配现成口碑模板：能 3 秒改版直接用的绝不让你干等，也保留「按我的想法从零定制」。',
        prompt: '想要一个记录家里装修预算和商家报价的小工具。',
        highlights: ['优先推荐现成高分模板，3 秒改版就能用', '保留「从零定制」自由度，不强买强卖', '少等待、零报错，成功率更高'],
        steps: [
          { key: 'match', label: '发现现成模板' },
          { key: 'remixed', label: '已 3 秒套用改版' },
        ],
        mobile: true,
      },
      {
        id: '03',
        group: '一句话创作小应用',
        title: '零打字蓝图确认卡',
        note: '只有需求有歧义时才弹出确认卡，全程点开关勾选、不用打字；简单需求直接开做，不连环盘问。',
        prompt: '做个装修比价本，还能提醒我有没有超预算。',
        highlights: ['纯开关勾选确认，手机上零打字', '简单小工具直接跳过提问，不啰嗦', '先确认核心功能，减少返工'],
        steps: [
          { key: 'blueprint', label: '勾选功能开关' },
          { key: 'confirmed', label: '已确认并开始建造' },
        ],
        mobile: true,
      },
      {
        id: '04',
        group: '一句话创作小应用',
        title: '后台异步建造与自动验收',
        note: '3 秒内先亮出应用名称和图标，支持切去干别的后台继续造；交付前自动按手机竖屏自检排版，确保打开就能用。',
        prompt: '开始帮我生成「装修比价本」。',
        highlights: ['3 秒内看到名称和图标，不盯着白屏干等', '支持收起后台建造，做好后轻提醒通知', '交付前自动做手机竖屏自检，不糊不裁切'],
        steps: [
          { key: 'building', label: '后台建造与自检' },
          { key: 'ready', label: '已验收可立即打开' },
        ],
        mobile: true,
      },
    ],
  },
  {
    title: '边用边调，改版零恐惧',
    scenarios: [
      {
        id: '05',
        group: '边用边调，改版零恐惧',
        title: '成品直开与示例数据',
        note: '手机端不搞让人困惑的「草稿」与「发布」概念：生成即成品，自带 2–3 条贴近生活的示例记录，一点就能清空开始记自己的。',
        prompt: '打开刚做好的「装修比价本」。',
        highlights: ['没有空白屏，打开自带真实示例立刻看懂怎么用', '一键清空示例记录，零门槛记入第一笔', '默认即成品状态，省去草稿发布心智负担'],
        steps: [
          { key: 'samples', label: '自带示例数据' },
          { key: 'cleared', label: '已清空准备记我的' },
        ],
        mobile: true,
      },
      {
        id: '06',
        group: '边用边调，改版零恐惧',
        title: '圈选画面加语音微调',
        note: '哪里不顺眼直接点选屏幕上的那块区域，开口说一句「把这个数字放大一点，再加个拍照记一笔」，精准改局部不重做整页。',
        prompt: '顶部总花销字太小了，我想再加个拍照记一笔的入口。',
        highlights: ['点一下画面就选中目标块，不用费力描述位置', '语音提修改意见，局部精调不破坏已有数据', '边用边改，像跟身边设计师聊天一样顺手'],
        steps: [
          { key: 'select', label: '点选画面区域' },
          { key: 'refined', label: '已完成局部微调' },
        ],
        mobile: true,
      },
      {
        id: '07',
        group: '边用边调，改版零恐惧',
        title: '热切换与 10 秒一键撤销',
        note: '改版完成后原地平滑生效，同时底部出现 10 秒「撤销刚才修改」提示条，不满意一秒回退，改坏零心理负担。',
        prompt: '把刚才的改版应用到我的装修比价本上。',
        highlights: ['原地热切换，已记录的数据原封不动', '10 秒显眼一键撤销条，随时无痛反悔', '放心大胆折腾，绝不会把好用的工具改废'],
        steps: [
          { key: 'swapped', label: '已热切换生效' },
          { key: 'undone', label: '已一键退回上一版' },
        ],
        mobile: true,
      },
    ],
  },
  {
    title: '固定到底栏成为你的空间',
    scenarios: [
      {
        id: '08',
        group: '固定到底栏成为你的空间',
        title: '固定到手机底栏',
        note: '高频使用的小应用一键固定到手机底部导航栏，成为专属「空间」，下次打开 App 一点直达，不用再到聊天记录里翻找。',
        prompt: '这个装修比价本这几个月天天要用，帮我放到首页底栏。',
        highlights: ['高频工具一键晋升底栏专属空间', '随时可取消固定，底栏保持清爽克制', '像原生 App 一样顺手，一点即开'],
        steps: [
          { key: 'unpinned', label: '尚未固定' },
          { key: 'pinned', label: '已固定到底栏' },
        ],
        mobile: true,
      },
      {
        id: '09',
        group: '固定到底栏成为你的空间',
        title: '离线记录与桌面接力精修',
        note: '地下建材城没信号时照常记报价、拍照片，存在本机联网自动同步；回家在电脑大屏打开同一个空间，方便批量对比和表格精修。',
        prompt: '我在建材城地下一层刚记了 2 家瓷砖报价，回家要在电脑上细算。',
        highlights: ['手机弱网/离线照常记账拍照，联网自动同步', '手机随手记 + 电脑大屏接力精修，数据实时一致', '一处记录、全端通用，不重复整理'],
        steps: [
          { key: 'offline', label: '手机离线已保存' },
          { key: 'handoff', label: '电脑大屏已接力同步' },
        ],
      },
    ],
  },
];

const allScenarios = groups.flatMap(g => g.scenarios);

function App() {
  const [scenarioId, setScenarioId] = useState<ScenarioId>('01');
  const scenario = allScenarios.find(s => s.id === scenarioId) ?? allScenarios[0];
  const [stage, setStage] = useState<string>(scenario.steps[0].key);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('mobile');
  const [dark, setDark] = useState<boolean>(() => document.documentElement.classList.contains('dark'));
  const [feedback, setFeedback] = useState<string>('');

  // Local interactive controls
  const [pickedRecipe, setPickedRecipe] = useState<string>('装修比价本');
  const [bpBudget, setBpBudget] = useState<boolean>(true);
  const [bpPhoto, setBpPhoto] = useState<boolean>(true);
  const [bpShare, setBpShare] = useState<boolean>(false);
  const [circledHeader, setCircledHeader] = useState<boolean>(true);

  function selectScenario(next: SpaceScenario) {
    setScenarioId(next.id);
    setStage(next.steps[0].key);
    setDevice(next.mobile ? 'mobile' : 'desktop');
    setFeedback('');
  }

  function toggleDark() {
    const nextDark = !dark;
    setDark(nextDark);
    document.documentElement.classList.toggle('dark', nextDark);
  }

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
          <a className="playbook-tab" href="./voice-meeting-playbook.html">语音与会议</a>
          <a className="playbook-tab is-active" href="./apps-spaces-playbook.html" aria-current="page">应用与空间</a>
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
          <a className="reference-link" href="./mobile-app-creation-ux-prd.md" target="_blank" rel="noreferrer">
            创作规格 <ArrowUpRight size={13} />
          </a>
        </div>
      </header>

      <main className="layout">
        <aside className="case-nav" aria-label="应用与空间场景">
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
              onClick={() => { setStage(scenario.steps[0].key); setFeedback(''); }}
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
                <span>19:45</span><span className="phone-notch" /><span>5G · 88%</span>
              </div>
            ) : (
              <div className="preview-top">
                <div className="preview-label">
                  <span className="preview-dot" /><strong>xopc</strong><span className="preview-sep">/</span><span>应用与空间</span>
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

                  {/* 01 Four frictionless entries */}
                  {scenario.id === '01' ? (
                    stage === 'entry' ? (
                      <div className="space-card">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Sparkles size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">一句话做个专属小应用</div>
                            <div className="bcard-sub">说出来、拍张表格，或直接选一个常见灵感</div>
                          </div>
                        </div>
                        <div className="recipe-chips">
                          {['装修比价本', '每日饮水打卡', '宝宝喂养记录', '差旅报销夹'].map(chip => (
                            <button
                              type="button"
                              key={chip}
                              className={`recipe-chip${pickedRecipe === chip ? ' is-active' : ''}`}
                              onClick={() => { setPickedRecipe(chip); setFeedback(`已选中「${chip}」，随时可点立即生成`); }}
                            >
                              {chip}
                            </button>
                          ))}
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('started'); setFeedback(`已按「${pickedRecipe}」发起创作，正在为你匹配最佳模板`); }}
                          >
                            <Wand2 size={14} />立即生成「{pickedRecipe}」
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('可拍下纸质清单或按住语音直接说想法')}>
                            <Camera size={14} />拍照起手
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已开始为你准备「{pickedRecipe}」</div>
                            <div className="bcard-sub">正在检查商店里有没有现成好用的模板，稍等 1 秒…</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 02 Store match in <=600ms */}
                  {scenario.id === '02' ? (
                    stage === 'match' ? (
                      <div className="space-card">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Store size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">找到现成好用的「家装预算与比价」</div>
                            <div className="bcard-sub">已含主材分类、商家报价对比和预算预警，3 秒改成你的版本</div>
                          </div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('remixed'); setFeedback('3 秒完成改版，已按你的偏好调整成「装修比价本」'); }}
                          >
                            3 秒直接改版用
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('好的，将完全按你的想法从零为你定制')}>
                            从零定制
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">「装修比价本」已就绪（用时 3 秒）</div>
                            <div className="bcard-sub">已保留你最常用的拍照记录与超预算提醒，现在即可直接打开使用</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 03 Zero-typing blueprint card */}
                  {scenario.id === '03' ? (
                    stage === 'blueprint' ? (
                      <div className="space-card">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><SlidersHorizontal size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">确认一下「装修比价本」要带哪些功能</div>
                            <div className="bcard-sub">点开关即可，不用打字；做完后随时还能改</div>
                          </div>
                        </div>
                        <div className="blueprint-rows">
                          <button type="button" className="blueprint-row" onClick={() => setBpBudget(v => !v)}>
                            <span className="blueprint-copy">
                              <strong>总预算红线提醒</strong>
                              <small>超过设定金额自动用柔和高亮提示</small>
                            </span>
                            <span className={`switch-pill${bpBudget ? ' is-on' : ''}`} />
                          </button>
                          <button type="button" className="blueprint-row" onClick={() => setBpPhoto(v => !v)}>
                            <span className="blueprint-copy">
                              <strong>随手拍照存报价单</strong>
                              <small>逛建材城时直接拍门店价签并自动归类</small>
                            </span>
                            <span className={`switch-pill${bpPhoto ? ' is-on' : ''}`} />
                          </button>
                          <button type="button" className="blueprint-row" onClick={() => setBpShare(v => !v)}>
                            <span className="blueprint-copy">
                              <strong>与家人共享查看</strong>
                              <small>生成只读清单发给家人一起商量</small>
                            </span>
                            <span className={`switch-pill${bpShare ? ' is-on' : ''}`} />
                          </button>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('confirmed'); setFeedback('已按你的开关配置开始后台生成'); }}
                          >
                            按这样开始生成
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('你可以直接语音补充其他想法')}>
                            <Mic size={13} />语音补充
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已确认蓝图，开始为你建造</div>
                            <div className="bcard-sub">已选功能：{[bpBudget && '预算提醒', bpPhoto && '拍照存报价', bpShare && '家人共享'].filter(Boolean).join(' · ') || '基础比价记录'}</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 04 Background async build + auto mobile self-check */}
                  {scenario.id === '04' ? (
                    stage === 'building' ? (
                      <div className="space-card">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Hammer size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">正在后台建造「装修比价本」</div>
                            <div className="bcard-sub">你可以先切去干别的，做好后会轻提醒你</div>
                          </div>
                        </div>
                        <div className="build-progress-list">
                          <div className="build-step is-done"><Check size={13} />3 秒确定名称与图标</div>
                          <div className="build-step is-done"><Check size={13} />搭建比价列表与拍照入口</div>
                          <div className="build-step is-now"><Sparkles size={13} />正在自动验收手机竖屏排版与按钮间距…</div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('ready'); setFeedback('验收全部通过，「装修比价本」已自动可用'); }}
                          >
                            查看验收结果
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已收起到后台继续建造，做好后第一时间通知你')}>
                            先去干别的
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">「装修比价本」已做好并自检通过</div>
                            <div className="bcard-sub">手机竖屏显示完整、按钮单手可点，已填入 2 条示例带你快速上手</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 05 Direct live app + sample records */}
                  {scenario.id === '05' ? (
                    <div className="miniapp-shell">
                      <div className="miniapp-header">
                        <span className="miniapp-title">
                          <span className="miniapp-icon"><LayoutGrid size={14} /></span>
                          装修比价本
                        </span>
                        <button
                          type="button"
                          className="btn btn-primary btn-xs"
                          onClick={() => setFeedback('打开新建记录面板：输入商家和价格即可')}
                        >
                          <Plus size={12} />记一笔
                        </button>
                      </div>
                      <div className="miniapp-metric">
                        <div>
                          <div style={{ fontSize: 11.5, color: 'var(--color-fg-muted)' }}>当前已选方案合计</div>
                          <div className="miniapp-metric-num">{stage === 'samples' ? '¥ 18,600' : '¥ 0'}</div>
                        </div>
                        <span style={{ fontSize: 11.5, color: 'var(--color-fg-subtle)' }}>预算 ¥ 120,000</span>
                      </div>
                      {stage === 'samples' ? (
                        <>
                          <div className="miniapp-rows">
                            <div className="miniapp-row">
                              <span>东鹏 800×800 柔光砖<span className="sample-tag">示例</span></span>
                              <strong>¥ 9,800</strong>
                            </div>
                            <div className="miniapp-row">
                              <span>圣象强化复合地板<span className="sample-tag">示例</span></span>
                              <strong>¥ 8,800</strong>
                            </div>
                          </div>
                          <div className="bcard-actions bcard-actions-flush">
                            <button
                              type="button"
                              className="btn btn-primary"
                              onClick={() => { setStage('cleared'); setFeedback('已一键清空示例数据，现在记下的全是你自己的装修报价'); }}
                            >
                              <Eraser size={13} />清空示例，开始记我的
                            </button>
                          </div>
                        </>
                      ) : (
                        <div className="bcard bcard-std">
                          <div className="bcard-row">
                            <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                            <div className="bcard-copy">
                              <div className="bcard-title">示例已清空，随时记下你的第一笔</div>
                              <div className="bcard-sub">点右上角「记一笔」或直接拍下门店报价单</div>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : null}

                  {/* 06 Circle on screen + voice refine */}
                  {scenario.id === '06' ? (
                    <div className="miniapp-shell">
                      <div className="miniapp-header">
                        <span className="miniapp-title">
                          <span className="miniapp-icon"><LayoutGrid size={14} /></span>
                          装修比价本
                        </span>
                        {stage === 'refined' ? (
                          <button type="button" className="btn btn-primary btn-xs" onClick={() => setFeedback('已调起相机准备拍报价单')}>
                            <Camera size={12} />拍照记一笔
                          </button>
                        ) : (
                          <span className="sample-tag">点画面可圈选</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className={`miniapp-metric${stage === 'select' && circledHeader ? ' is-circled' : ''}`}
                        onClick={() => { setCircledHeader(true); setFeedback('已圈选顶部「总花销汇总区」，现在直接说你想怎么改'); }}
                      >
                        <div style={{ textAlign: 'left' }}>
                          <div style={{ fontSize: 11.5, color: 'var(--color-fg-muted)' }}>当前已选方案合计</div>
                          <div className={`miniapp-metric-num${stage === 'refined' ? ' is-large' : ''}`}>¥ 18,600</div>
                        </div>
                        <span style={{ fontSize: 11.5, color: 'var(--color-accent-fg)' }}>
                          {stage === 'select' ? '已圈选此区域' : '字体已放大'}
                        </span>
                      </button>
                      {stage === 'select' ? (
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('refined'); setFeedback('已按你的语音局部调大总花销字号，并加上「拍照记一笔」按钮'); }}
                          >
                            <Mic size={13} />语音说：“字放大并加拍照按钮”
                          </button>
                        </div>
                      ) : (
                        <div style={{ fontSize: 12, color: 'var(--color-fg-muted)' }}>
                          已精准调整圈选区域，下方已记录的 2 条商家报价原封不动。
                        </div>
                      )}
                    </div>
                  ) : null}

                  {/* 07 Hot swap + 10s instant undo */}
                  {scenario.id === '07' ? (
                    <div className="space-card">
                      <div className="miniapp-shell">
                        <div className="miniapp-header">
                          <span className="miniapp-title">
                            <span className="miniapp-icon"><LayoutGrid size={14} /></span>
                            装修比价本
                          </span>
                          <span className="sample-tag">{stage === 'swapped' ? '新版已热切换' : '已回到上一版'}</span>
                        </div>
                        <div className="miniapp-metric">
                          <div>
                            <div style={{ fontSize: 11.5, color: 'var(--color-fg-muted)' }}>当前已选方案合计</div>
                            <div className={`miniapp-metric-num${stage === 'swapped' ? ' is-large' : ''}`}>¥ 18,600</div>
                          </div>
                          <span style={{ fontSize: 11.5, color: 'var(--color-fg-subtle)' }}>2 条记录完整保留</span>
                        </div>
                      </div>
                      {stage === 'swapped' ? (
                        <div className="undo-toast" role="status">
                          <span>已更新界面（10 秒内可一键反悔）</span>
                          <button
                            type="button"
                            className="undo-btn"
                            onClick={() => { setStage('undone'); setFeedback('已 1 秒回退到上一版布局，数据零损失'); }}
                          >
                            <Undo2 size={12} style={{ verticalAlign: -2, marginRight: 4 }} />撤销修改
                          </button>
                        </div>
                      ) : (
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('swapped'); setFeedback('已重新应用新版布局'); }}
                          >
                            再次应用新版
                          </button>
                        </div>
                      )}
                    </div>
                  ) : null}

                  {/* 08 Pin to mobile bottom bar */}
                  {scenario.id === '08' ? (
                    <div className="space-card">
                      <div className="bcard-row">
                        <span className="bcard-badge" data-tone={stage === 'pinned' ? 'success' : 'active'}>
                          {stage === 'pinned' ? <Check size={16} /> : <Pin size={16} />}
                        </span>
                        <div className="bcard-copy">
                          <div className="bcard-title">{stage === 'pinned' ? '已把「装修比价本」固定到底栏' : '固定到手机底栏，下次一点直达'}</div>
                          <div className="bcard-sub">{stage === 'pinned' ? '随时长按或点下方按钮即可取消固定' : '像常用 App 一样放在底栏，不用再去聊天记录里翻找'}</div>
                        </div>
                      </div>
                      <div className="mobile-tabbar" aria-label="手机底栏预览">
                        <div className="mobile-tab-item"><MessageSquare size={15} /><span>对话</span></div>
                        {stage === 'pinned' ? (
                          <div className="mobile-tab-item is-active"><LayoutGrid size={15} /><span>装修比价</span></div>
                        ) : null}
                        <div className="mobile-tab-item"><Compass size={15} /><span>空间</span></div>
                      </div>
                      <div className="bcard-actions bcard-actions-flush">
                        {stage === 'unpinned' ? (
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('pinned'); setFeedback('已固定到手机底栏，以后打开 xopc 一点即进'); }}
                          >
                            <Pin size={14} />固定到底栏
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-soft"
                            onClick={() => { setStage('unpinned'); setFeedback('已从底栏取消固定，应用仍保留在「空间」里'); }}
                          >
                            <PinOff size={14} />取消固定
                          </button>
                        )}
                      </div>
                    </div>
                  ) : null}

                  {/* 09 Offline record + desktop handoff */}
                  {scenario.id === '09' ? (
                    stage === 'offline' ? (
                      <div className="space-card">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warn"><CloudOff size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">离线已保存 2 条新报价</div>
                            <div className="bcard-sub">地下建材城无网络，报价与现场照片已安全存在手机，出商场联网自动同步到电脑</div>
                          </div>
                        </div>
                        <div className="miniapp-rows">
                          <div className="miniapp-row">
                            <span>马可波罗 750×1500 通体砖</span>
                            <strong>¥ 11,200</strong>
                          </div>
                          <div className="miniapp-row">
                            <span>诺贝尔厨房墙砖（含铺贴）</span>
                            <strong>¥ 6,400</strong>
                          </div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => { setStage('handoff'); setDevice('desktop'); setFeedback('手机记录已同步到电脑大屏，可继续多列比价或导出表格'); }}
                          >
                            <Laptop size={14} />在电脑大屏接力精修
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-wide">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Laptop size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">电脑端已同步手机刚记的 2 条报价</div>
                            <div className="bcard-sub">现在可以在大屏上横排对比 4 家瓷砖方案、增补筛选列或一键导出表格</div>
                          </div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => setFeedback('已在电脑端按每平米单价完成自动排序')}>
                            按每平米单价排序
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已导出整洁版比价表格，方便发给家人')}>
                            导出比价表
                          </button>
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
