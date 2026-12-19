import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  KeyRound,
  Laptop,
  Link2,
  Mail,
  Monitor,
  Moon,
  PlugZap,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';

type ScenarioId = '01' | '02' | '03' | '04' | '05' | '06' | '07' | '08' | '09';

type ConnectScenario = {
  id: ScenarioId;
  group: string;
  title: string;
  note: string;
  prompt: string;
  highlights: string[];
  steps: { key: string; label: string }[];
  mobile?: boolean;
};

const groups: { title: string; scenarios: ConnectScenario[] }[] = [
  {
    title: '手机与电脑互联',
    scenarios: [
      {
        id: '01',
        group: '手机与电脑互联',
        title: '扫码配对你的电脑',
        note: '手机扫描电脑二维码，核对 6 位确认码并在电脑点同意即可完成配对，全程无需填写 IP 或端口。',
        prompt: '把我的手机连到办公电脑上的 xopc。',
        highlights: ['扫码 + 6 位确认码防误连', '电脑端本人批准后才生效', '无需配置局域网地址或端口'],
        steps: [
          { key: 'scan', label: '手机扫码' },
          { key: 'verify', label: '核对确认码' },
          { key: 'paired', label: '已配对连接' },
        ],
        mobile: true,
      },
      {
        id: '02',
        group: '手机与电脑互联',
        title: '离家远程自动直连',
        note: '离开公司 Wi-Fi 切到 5G 后自动无缝切到加密远程直连，顶部仅轻提示，聊天、文件和浏览器接管照常使用。',
        prompt: '我在地铁上，帮我查一下办公电脑桌面上的报价单。',
        highlights: ['Wi-Fi 切 5G 自动无感切远程通道', '端到端加密直连你的电脑', '不暴露公网地址或隧道术语'],
        steps: [
          { key: 'local', label: '局域网直连' },
          { key: 'remote', label: '外出远程已连上' },
        ],
        mobile: true,
      },
      {
        id: '03',
        group: '手机与电脑互联',
        title: '电脑离线时的清晰提示',
        note: '电脑合盖关机时明确告知「办公电脑暂时离线」，手机端历史记录与草稿照常可看，待电脑开机自动恢复。',
        prompt: '帮我跑一下电脑里的月度财务汇总脚本。',
        highlights: ['区分“手机断网”与“电脑关机离线”', '本地聊天记录和草稿不受影响', '支持一键切换云端轻聊或等开机续跑'],
        steps: [
          { key: 'offline', label: '电脑暂时离线' },
          { key: 'online', label: '电脑已上线恢复' },
        ],
        mobile: true,
      },
    ],
  },
  {
    title: '对话里接入服务',
    scenarios: [
      {
        id: '04',
        group: '对话里接入服务',
        title: '聊到就接：原地连接邮箱',
        note: '在聊天里直接提到要查工作邮箱或飞书，原地弹出轻量化连接卡，完成授权后直接继续处理刚才的提问。',
        prompt: '帮我查一下今天工作邮箱里客户发来的报价邮件。',
        highlights: ['不用跳去设置页翻找复杂配置', '授权完成后自动回到原对话续跑', '全程不出现 MCP / Token / Endpoint 黑话'],
        steps: [
          { key: 'connect', label: '原地邀请连接' },
          { key: 'done', label: '已连接并查出邮件' },
        ],
      },
      {
        id: '05',
        group: '对话里接入服务',
        title: '授权范围透明可查',
        note: '连接外部服务前用大白话讲清“能看什么、不能做什么、如何随时断开”，主操作在左、取消在右。',
        prompt: '连接我的企业飞书知识库，方便以后查项目文档。',
        highlights: ['明确列出只读/写入边界', '说明是否会发给他人或改动原件', '随时可在能力页一键撤销授权'],
        steps: [
          { key: 'scope', label: '确认授权范围' },
          { key: 'granted', label: '已安全连接' },
        ],
      },
      {
        id: '06',
        group: '对话里接入服务',
        title: '授权过期原地续签',
        note: '第三方账号授权过期时不丢技术报错码，原地提示一键重新登录续签，完成后自动衔接原任务。',
        prompt: '同步一下我这周的日历安排。',
        highlights: ['把 401/Token 过期翻译成自然语言', '点一次按钮原地重新授权', '续签后保留原问题自动继续'],
        steps: [
          { key: 'expired', label: '登录已过期' },
          { key: 'renewed', label: '已续签并同步' },
        ],
      },
    ],
  },
  {
    title: '能力状态与管理',
    scenarios: [
      {
        id: '07',
        group: '能力状态与管理',
        title: '五段状态一眼看懂',
        note: '把所有服务与工具统一为「未安装 / 未连账号 / 需授权 / 电脑离线 / 已就绪」五种清晰状态，每项只给唯一明确下一步。',
        prompt: '查看我当前已接入的能力状态。',
        highlights: ['同一套状态语言覆盖全部插件与连接', '不把“已保存配置”误报为“已可用”', '每条异常直接对应一个修复动作'],
        steps: [
          { key: 'overview', label: '全部状态对比' },
          { key: 'fixed', label: '一键修复就绪' },
        ],
      },
      {
        id: '08',
        group: '能力状态与管理',
        title: '单次允许 vs 长期开启',
        note: '涉及外发或本机高敏工具，可灵活选择“仅本次允许”或“长期开启”，并可随时一键关闭。',
        prompt: '以后帮我整理完资料，可以直接写进我的本地笔记目录吗？',
        highlights: ['默认最小权限，按需放开', '单次授权用完自动失效', '随时可收回权限不影响历史记录'],
        steps: [
          { key: 'choose', label: '选择授权时长' },
          { key: 'saved', label: '规则已生效' },
        ],
      },
      {
        id: '09',
        group: '能力状态与管理',
        title: '已配对设备与安全断开',
        note: '清楚列出当前连接到你电脑的手机和平板，换手机或丢设备时可一键断开，立即吊销该设备访问权限。',
        prompt: '管理已连接到这台电脑的移动设备。',
        highlights: ['显示每台设备的在线状态与最近活跃', '一键断开立即失效，不留隐患', '支持为新设备发起扫码配对'],
        steps: [
          { key: 'list', label: '设备列表' },
          { key: 'revoked', label: '已安全移除旧设备' },
        ],
      },
    ],
  },
];

const allScenarios = groups.flatMap(g => g.scenarios);

function App() {
  const [scenario, setScenario] = useState<ConnectScenario>(allScenarios[0]);
  const [stage, setStage] = useState(allScenarios[0].steps[0].key);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('mobile');
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [permMode, setPermMode] = useState<'once' | 'always'>('once');
  const [feedback, setFeedback] = useState('');

  const selectScenario = (next: ConnectScenario) => {
    setScenario(next);
    setStage(next.steps[0].key);
    setDevice(next.mobile ? 'mobile' : 'desktop');
    setFeedback('');
  };

  const toggleDark = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle('dark', next);
  };

  return (
    <>
      <header className="topbar">
        <a className="wordmark" href="./browser-use-react-playbook.html" aria-label="xopc 体验指南">xopc</a>
        <nav className="playbook-nav" aria-label="体验指南切换">
          <a className="playbook-tab" href="./browser-use-react-playbook.html">浏览器</a>
          <a className="playbook-tab" href="./chat-cards-playbook.html">对话与交付卡</a>
          <a className="playbook-tab" href="./rich-ui-playbook.html">动态界面</a>
          <a className="playbook-tab" href="./delegation-proactive-playbook.html">过夜委托与提醒</a>
          <a className="playbook-tab is-active" href="./connect-capabilities-playbook.html">连接与能力</a>
          <a className="playbook-tab" href="./voice-meeting-playbook.html">语音与会议</a>
          <a className="playbook-tab" href="./apps-spaces-playbook.html">应用与空间</a>
        </nav>
        <div className="topbar-tools">
          <div className="segmented" role="group" aria-label="预览设备">
            <button type="button" aria-pressed={device === 'desktop'} className="segment" onClick={() => setDevice('desktop')}>
              <Monitor size={14} /><span>桌面</span>
            </button>
            <button type="button" aria-pressed={device === 'mobile'} className="segment" onClick={() => setDevice('mobile')}>
              <Smartphone size={14} /><span>手机</span>
            </button>
          </div>
          <button type="button" className="icon-btn" aria-label="切换外观" onClick={toggleDark}>
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <a className="reference-link" href="./README.md">
            设计索引 <ArrowUpRight size={13} />
          </a>
        </div>
      </header>

      <main className="layout">
        <aside className="case-nav" aria-label="连接与能力场景">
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
            <button type="button" className="btn btn-soft reset" onClick={() => { setStage(scenario.steps[0].key); setFeedback(''); }}>
              <RotateCcw size={13} />重新体验
            </button>
          </div>

          <div className="step-rail" role="group" aria-label="体验步骤">
            {scenario.steps.map((step, index) => (
              <div className="step-item" key={step.key}>
                {index > 0 ? <ChevronRight size={14} className="step-sep" /> : null}
                <button type="button" className="step-pill" aria-pressed={stage === step.key} onClick={() => { setStage(step.key); setFeedback(''); }}>
                  <span className="step-index">{index + 1}</span>
                  <span>{step.label}</span>
                </button>
              </div>
            ))}
          </div>

          <div className={`preview${device === 'mobile' ? ' phone' : ''}`}>
            {device === 'mobile' ? (
              <div className="phone-statusbar" aria-hidden="true">
                <span>20:30</span><span className="phone-notch" /><span>5G · 91%</span>
              </div>
            ) : (
              <div className="preview-top">
                <div className="preview-label">
                  <span className="preview-dot" /><strong>xopc</strong><span className="preview-sep">/</span><span>连接与能力</span>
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

                  {/* 01 QR Pair */}
                  {scenario.id === '01' ? (
                    stage === 'scan' ? (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><QrCode size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">扫描电脑上的配对二维码</div>
                            <div className="bcard-sub">在电脑端打开「设置 → 连接手机」即可看到二维码</div>
                          </div>
                        </div>
                        <div className="qr-demo-box">
                          <QrCode size={52} />
                          <span>对准电脑屏幕二维码</span>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('verify'); setFeedback('已识别电脑配对请求，请核对 6 位确认码'); }}>
                            模拟扫码成功
                          </button>
                        </div>
                      </div>
                    ) : stage === 'verify' ? (
                      <div className="bcard bcard-std" data-tone="warning">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warning"><ShieldCheck size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">请核对 6 位安全确认码</div>
                            <div className="bcard-sub">确认电脑「MacBook Pro」上显示的数字与下方一致</div>
                          </div>
                        </div>
                        <div className="pair-code">482 · 916</div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('paired'); setFeedback('电脑端已批准，手机与办公电脑配对完成'); }}>
                            数字一致，确认连接
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setStage('scan')}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已连接到「办公电脑 MacBook Pro」</div>
                            <div className="bcard-sub">外出时也会自动加密直连，可随时在设置中解除</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 02 Seamless Remote */}
                  {scenario.id === '02' ? (
                    <div className="bcard bcard-std">
                      <div className="bcard-row">
                        <span className="bcard-badge" data-tone="success"><Wifi size={16} /></span>
                        <div className="bcard-copy">
                          <div className="bcard-title">{stage === 'local' ? '已局域网直连办公电脑' : '已通过远程加密连接办公电脑'}</div>
                          <div className="bcard-sub">{stage === 'local' ? '同 Wi-Fi 下高速直连' : '已从 Wi-Fi 自动切换 5G 远程连接，任务未中断'}</div>
                        </div>
                      </div>
                      <div className="detail-box">
                        <div><span>当前连接电脑</span><strong>MacBook Pro（在线）</strong></div>
                        <div><span>已找到文件</span><strong>桌面 / 2026华东报价单.pdf</strong></div>
                      </div>
                      <div className="bcard-actions bcard-actions-flush">
                        <button type="button" className="btn btn-primary" onClick={() => { setStage(stage === 'local' ? 'remote' : 'local'); setFeedback(stage === 'local' ? '已模拟切到 5G，远程加密通道自动接管' : '已回到局域网直连'); }}>
                          {stage === 'local' ? '模拟切到 5G 外出' : '切回局域网'}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {/* 03 Computer Offline */}
                  {scenario.id === '03' ? (
                    stage === 'offline' ? (
                      <div className="bcard bcard-std" data-tone="warning">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warning"><WifiOff size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">你的办公电脑暂时离线</div>
                            <div className="bcard-sub">运行本机脚本需要电脑在线；历史记录与草稿仍可正常查看</div>
                          </div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('online'); setFeedback('办公电脑已上线，正在自动继续执行'); }}>
                            开机后自动执行
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已切换为纯对话模式，不依赖本机文件')}>
                            先直接聊其他事
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">办公电脑已上线，脚本正在运行</div>
                            <div className="bcard-sub">已自动接续刚才的月度财务汇总请求</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 04 In-chat Service Connect */}
                  {scenario.id === '04' ? (
                    stage === 'connect' ? (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Mail size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">连接工作邮箱后即可帮你查邮件</div>
                            <div className="bcard-sub">只需登录一次，授权后会自动继续查今天的报价邮件</div>
                          </div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('done'); setFeedback('邮箱已连接，已自动查出 2 封今日报价邮件'); }}>
                            去登录连接邮箱
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已取消连接，你也可以直接粘贴邮件内容给我')}>
                            暂不连接
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="bcard bcard-std">
                          <div className="bcard-row">
                            <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                            <div className="bcard-copy">
                              <div className="bcard-title">工作邮箱已连接 · 查到 2 封报价邮件</div>
                              <div className="bcard-sub">仅读取今日收件箱，未做任何改动</div>
                            </div>
                          </div>
                        </div>
                        <p className="agent-followup">今天收到两封报价邮件：星河科技报价 ¥48,000（含实施），北辰云报价 ¥42,500（不含定制）。需要我整理成对比表吗？</p>
                      </>
                    )
                  ) : null}

                  {/* 05 Transparent Scope */}
                  {scenario.id === '05' ? (
                    stage === 'scope' ? (
                      <div className="bcard bcard-std" data-tone="warning">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warning"><ShieldCheck size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">确认飞书知识库授权范围</div>
                            <div className="bcard-sub">连接后随时可在「能力」中一键断开</div>
                          </div>
                        </div>
                        <div className="detail-box">
                          <div><span>允许读取</span><strong>你选中的「2026 项目空间」文档</strong></div>
                          <div><span>不会执行</span><strong>不修改原文档、不对外发飞书消息</strong></div>
                          <div><span>撤回方式</span><strong>设置 → 能力 → 飞书 → 断开连接</strong></div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('granted'); setFeedback('飞书知识库已按只读范围连接成功'); }}>
                            同意并连接
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已取消授权，未连接飞书')}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已连接飞书知识库（只读）</div>
                            <div className="bcard-sub">现在可以直接问我「2026 项目空间」里的任意资料</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 06 Expired Re-auth */}
                  {scenario.id === '06' ? (
                    stage === 'expired' ? (
                      <div className="bcard bcard-std" data-tone="warning">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="warning"><KeyRound size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">日历授权已过期，需要重新登录</div>
                            <div className="bcard-sub">续签后会自动帮你同步本周日程，无需重发问题</div>
                          </div>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('renewed'); setFeedback('日历授权已续签，已同步本周 8 场会议'); }}>
                            <RefreshCw size={12} />重新登录续签
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已暂缓同步日历')}>
                            稍后再说
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">已续签并同步本周 8 场日程</div>
                            <div className="bcard-sub">明天上午 10:00 有季度复盘会，已为你预留提醒</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 07 Unified 5-State Capability List */}
                  {scenario.id === '07' ? (
                    <div className="bcard bcard-wide">
                      <div className="bcard-row">
                        <span className="bcard-badge" data-tone="active"><PlugZap size={16} /></span>
                        <div className="bcard-copy">
                          <div className="bcard-title">能力状态总览</div>
                          <div className="bcard-sub">统一 5 种人话状态，每项只给一个清晰修复动作</div>
                        </div>
                      </div>
                      <div className="cap-state-list">
                        {[
                          { name: '工作邮箱', status: '已就绪', tone: 'success', action: null },
                          { name: '飞书知识库', status: stage === 'fixed' ? '已就绪' : '授权已过期', tone: stage === 'fixed' ? 'success' : 'warning', action: stage === 'fixed' ? null : '去续签' },
                          { name: 'GitHub 仓库', status: '未连账号', tone: 'neutral', action: '去连接' },
                          { name: '本机终端工具', status: '电脑离线', tone: 'warning', action: '查看设备' },
                          { name: '设计稿导出插件', status: '未安装', tone: 'neutral', action: '一键安装' },
                        ].map(row => (
                          <div key={row.name} className="cap-state-row">
                            <div className="cap-state-info">
                              <strong>{row.name}</strong>
                              <span className={`cap-pill is-${row.tone}`}>{row.status}</span>
                            </div>
                            {row.action ? (
                              <button
                                type="button"
                                className="btn btn-soft btn-xs"
                                onClick={() => {
                                  if (row.name === '飞书知识库') setStage('fixed');
                                  setFeedback(`已触发「${row.name}」的${row.action}流程`);
                                }}
                              >
                                {row.action}
                              </button>
                            ) : <Check size={14} className="upload-check" />}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/* 08 Once vs Always */}
                  {scenario.id === '08' ? (
                    stage === 'choose' ? (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="active"><Link2 size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">允许写入「我的本地笔记」目录？</div>
                            <div className="bcard-sub">可按需选择仅本次允许，或以后都免打扰直接保存</div>
                          </div>
                        </div>
                        <div className="option-stack">
                          <button type="button" className={`choice-row${permMode === 'once' ? ' is-selected' : ''}`} onClick={() => setPermMode('once')}>
                            <span className="choice-radio" />
                            <span className="choice-copy">
                              <strong>仅本次允许（推荐）</strong>
                              <small>本次写完自动失效，下次写文件还会先问你</small>
                            </span>
                          </button>
                          <button type="button" className={`choice-row${permMode === 'always' ? ' is-selected' : ''}`} onClick={() => setPermMode('always')}>
                            <span className="choice-radio" />
                            <span className="choice-copy">
                              <strong>长期允许此目录</strong>
                              <small>仅限「我的本地笔记」目录，随时可在设置关闭</small>
                            </span>
                          </button>
                        </div>
                        <div className="bcard-actions bcard-actions-flush">
                          <button type="button" className="btn btn-primary" onClick={() => { setStage('saved'); setFeedback(permMode === 'once' ? '已仅本次允许写入' : '已开启该目录长期写入权限'); }}>
                            确认
                          </button>
                          <button type="button" className="btn btn-soft" onClick={() => setFeedback('已取消写入授权')}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bcard bcard-std">
                        <div className="bcard-row">
                          <span className="bcard-badge" data-tone="success"><Check size={16} /></span>
                          <div className="bcard-copy">
                            <div className="bcard-title">权限已生效：{permMode === 'once' ? '仅本次允许' : '长期允许此目录'}</div>
                            <div className="bcard-sub">已将整理好的资料保存到「我的本地笔记」</div>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* 09 Paired Devices & Revoke */}
                  {scenario.id === '09' ? (
                    <div className="bcard bcard-wide">
                      <div className="bcard-row">
                        <span className="bcard-badge" data-tone="active"><Laptop size={16} /></span>
                        <div className="bcard-copy">
                          <div className="bcard-title">已连接到这台电脑的设备</div>
                          <div className="bcard-sub">移除旧设备后会立即断开连接并吊销访问权限</div>
                        </div>
                      </div>
                      <div className="cap-state-list">
                        <div className="cap-state-row">
                          <div className="cap-state-info">
                            <strong>我的 iPhone 16 Pro</strong>
                            <span className="cap-pill is-success">当前在线</span>
                          </div>
                          <span className="vault-manage-sub">刚刚活跃</span>
                        </div>
                        {stage === 'list' ? (
                          <div className="cap-state-row">
                            <div className="cap-state-info">
                              <strong>旧款 iPad Air</strong>
                              <span className="cap-pill is-neutral">18 天前活跃</span>
                            </div>
                            <button
                              type="button"
                              className="btn btn-ghost-danger btn-xs"
                              onClick={() => { setStage('revoked'); setFeedback('已安全移除「旧款 iPad Air」，访问权限立即失效'); }}
                            >
                              <Trash2 size={12} />移除
                            </button>
                          </div>
                        ) : (
                          <div className="cap-state-row">
                            <div className="cap-state-info">
                              <CircleAlert size={14} className="warn-ic" />
                              <span className="vault-manage-sub">已移除「旧款 iPad Air」，该设备无法再访问此电脑</span>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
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
