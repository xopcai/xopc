export interface AppStarterTemplate {
  id: string;
  category: 'daily' | 'productivity' | 'finance' | 'life';
  titleZh: string;
  titleEn: string;
  subtitleZh: string;
  subtitleEn: string;
  ideaZh: string;
  ideaEn: string;
  badgeZh: string;
  badgeEn: string;
  recommendedFeeds?: string[];
  recommendedRecipes?: string[];
  previewHtml: string;
}

function buildInteractivePreviewHtml(title: string, bodyHtml: string, scriptJs: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${title}</title>
<style>
  :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 16px; background: #f8fafc; color: #0f172a; }
  @media (prefers-color-scheme: dark) {
    body { background: #0f172a; color: #f1f5f9; }
    .card { background: #1e293b !important; border-color: #334155 !important; }
    .muted { color: #94a3b8 !important; }
    .chip { background: #334155 !important; color: #e2e8f0 !important; }
  }
  .card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 14px; margin-bottom: 12px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .muted { color: #64748b; font-size: 12px; }
  .title { font-size: 16px; font-weight: 600; margin: 0 0 4px; }
  .btn { border: none; border-radius: 10px; padding: 8px 12px; font-size: 13px; font-weight: 500; cursor: pointer; background: #2563eb; color: #fff; }
  .btn-soft { background: rgba(37, 99, 235, 0.12); color: #2563eb; }
  .chip { display: inline-flex; padding: 3px 8px; border-radius: 999px; font-size: 11px; background: #f1f5f9; color: #475569; }
  .bar { height: 8px; border-radius: 999px; background: #e2e8f0; overflow: hidden; margin-top: 8px; }
  .bar > span { display: block; height: 100%; background: #2563eb; transition: width 0.2s ease; }
  .item { display: flex; align-items: center; justify-content: space-between; padding: 9px 0; border-bottom: 1px solid rgba(148,163,184,0.2); }
  .item:last-child { border-bottom: none; }
</style>
</head>
<body>
${bodyHtml}
<script>${scriptJs}</script>
</body>
</html>`;
}

export const APP_STARTER_TEMPLATES: AppStarterTemplate[] = [
  {
    id: 'morning-brief',
    category: 'daily',
    titleZh: '晨间简报',
    titleEn: 'Morning Brief',
    subtitleZh: '今日重点任务、日程摘要与一键打卡',
    subtitleEn: 'Top priorities, schedule glance, and quick check-ins',
    ideaZh: '做一个清爽的晨间简报个人应用：顶部显示今日问候和完成进度，中间列出今日 3 件最重要的待办（可一键勾选并同步到 records 集合），底部提供快速新增待办输入框，适配桌面和 390px 手机端离线使用。',
    ideaEn: 'Build a calm Morning Brief app showing daily greeting, completion ring, top 3 priorities stored in records with one-tap check-offs, and a quick-add bar responsive for desktop and 390px mobile.',
    badgeZh: '每日高频',
    badgeEn: 'Daily',
    previewHtml: buildInteractivePreviewHtml(
      '晨间简报',
      `<div class="card"><div class="row"><div><p class="title">早安 · 今日聚焦</p><p class="muted" id="sub">已完成 1 / 3 项关键任务</p></div><span class="chip">试玩模式</span></div><div class="bar"><span id="prog" style="width:33%"></span></div></div>
       <div class="card" id="list"></div>`,
      `const items=[{t:'复核本周产品评审文档',d:true},{t:'完成移动端视觉细节走查',d:false},{t:'给团队同步下周里程碑',d:false}];
       function render(){const done=items.filter(i=>i.d).length;document.getElementById('sub').textContent='已完成 '+done+' / '+items.length+' 项关键任务';document.getElementById('prog').style.width=Math.round(done/items.length*100)+'%';
       document.getElementById('list').innerHTML=items.map((it,idx)=>'<div class="item"><label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:14px"><input type="checkbox" '+(it.d?'checked':'')+' onchange="toggle('+idx+')" /><span style="'+(it.d?'text-decoration:line-through;opacity:.6':'')+'">'+it.t+'</span></label></div>').join('');}
       window.toggle=i=>{items[i].d=!items[i].d;render();};render();`,
    ),
  },
  {
    id: 'hydration-fitness',
    category: 'life',
    titleZh: '饮水与运动打卡',
    titleEn: 'Hydration & Fitness',
    subtitleZh: '一键记录饮水量与运动时长，实时看目标进度',
    subtitleEn: 'One-tap water & workout logging with live daily progress',
    ideaZh: '做一个简洁的每日饮水与运动打卡应用：顶部显示今日饮水目标（2000ml）进度条和运动分钟数，提供 +250ml / +500ml 和 +15分钟运动 快捷按钮，每次记录存入 records 集合并展示今日明细与最近 7 天统计，支持手机离线打卡。',
    ideaEn: 'Build a daily hydration & workout tracker with 2000ml progress bar, quick +250ml / +500ml / +15m workout buttons, records persistence, and 7-day trend cards.',
    badgeZh: '手机离线',
    badgeEn: 'Offline-first',
    previewHtml: buildInteractivePreviewHtml(
      '饮水与运动打卡',
      `<div class="card"><div class="row"><div><p class="title" id="ml">1,250 / 2,000 ml</p><p class="muted" id="ex">今日运动 20 分钟</p></div><span class="chip">试玩模式</span></div><div class="bar"><span id="bar" style="width:62%"></span></div>
       <div class="row" style="margin-top:12px"><button class="btn" onclick="addWater(250)">+250ml</button><button class="btn btn-soft" onclick="addWater(500)">+500ml</button><button class="btn btn-soft" onclick="addEx(15)">+15分钟运动</button></div></div>`,
      `let w=1250,e=20;function sync(){document.getElementById('ml').textContent=w.toLocaleString()+' / 2,000 ml';document.getElementById('ex').textContent='今日运动 '+e+' 分钟';document.getElementById('bar').style.width=Math.min(100,Math.round(w/2000*100))+'%';}
       window.addWater=v=>{w+=v;sync();};window.addEx=v=>{e+=v;sync();};`,
    ),
  },
  {
    id: 'reading-list',
    category: 'productivity',
    titleZh: '阅读清单与摘录',
    titleEn: 'Reading List',
    subtitleZh: '收藏文章链接、标记进度并按标签筛选',
    subtitleEn: 'Save articles, track reading status, and filter by topic',
    ideaZh: '做一个阅读清单与灵感摘录应用：支持添加文章标题、来源链接、主题标签和简短笔记；顶部可按「待读 / 在读 / 已读」和标签筛选；数据保存在 records 集合，适配桌面与手机端。',
    ideaEn: 'Build a Reading List & Highlights app with article title, link, tags, short notes, status filters (To Read / Reading / Done), and records storage.',
    badgeZh: '知识整理',
    badgeEn: 'Reading',
    previewHtml: buildInteractivePreviewHtml(
      '阅读清单',
      `<div class="card"><div class="row"><p class="title">我的阅读清单</p><div style="display:flex;gap:6px"><button class="btn btn-soft" onclick="setF('all')">全部</button><button class="btn btn-soft" onclick="setF('todo')">待读</button></div></div></div>
       <div class="card" id="box"></div>`,
      `const docs=[{t:'Local-first Software 设计原则',s:'todo',tag:'架构'},{t:'移动端拇指热区导航指南',s:'done',tag:'设计'},{t:'AI Agent 记忆系统实战',s:'todo',tag:'AI'}];let f='all';
       function render(){const arr=f==='all'?docs:docs.filter(d=>d.s===f);document.getElementById('box').innerHTML=arr.map(d=>'<div class="item"><div><div style="font-size:14px;font-weight:500">'+d.t+'</div><div class="muted">'+d.tag+'</div></div><span class="chip">'+(d.s==='done'?'已读':'待读')+'</span></div>').join('');}
       window.setF=v=>{f=v;render();};render();`,
    ),
  },
  {
    id: 'subscription-tracker',
    category: 'finance',
    titleZh: '订阅与账单管家',
    titleEn: 'Subscriptions & Bills',
    subtitleZh: '汇总月度固定支出，高亮即将续费项目',
    subtitleEn: 'Track recurring bills and highlight upcoming renewals',
    ideaZh: '做一个个人订阅与月度账单管家应用：顶部统计本月总支出与年化金额，列表展示每个服务的金额、周期、下次续费日与分类，对 7 天内即将续费的项目高亮提醒，支持新增/停用订阅并存入 records 集合。',
    ideaEn: 'Build a Subscriptions & Bills tracker showing monthly/annual total, renewal dates, categories, 7-day renewal highlights, and add/toggle actions backed by records.',
    badgeZh: '财务提醒',
    badgeEn: 'Finance',
    recommendedFeeds: ['gmail-receipts'],
    recommendedRecipes: ['analyze-spend', 'draft-renewal-reminder'],
    previewHtml: buildInteractivePreviewHtml(
      '订阅与账单管家',
      `<div class="card"><div class="row"><div><p class="muted">本月固定订阅</p><p class="title" id="sum">¥166 / 月</p></div><span class="chip">1 项即将续费</span></div></div>
       <div class="card" id="subs"></div>`,
      `const subs=[{n:'iCloud+ 2TB',p:68,due:'3 天后续费',on:true},{n:'Cursor Pro',p:98,due:'18 天后续费',on:true},{n:'音乐会员',p:18,due:'已暂停',on:false}];
       function render(){const total=subs.filter(s=>s.on).reduce((a,b)=>a+b.p,0);document.getElementById('sum').textContent='¥'+total+' / 月';
       document.getElementById('subs').innerHTML=subs.map((s,i)=>'<div class="item"><div><div style="font-size:14px;font-weight:500">'+s.n+'</div><div class="muted">'+s.due+'</div></div><div style="display:flex;align-items:center;gap:8px"><strong>¥'+s.p+'</strong><button class="btn btn-soft" onclick="flip('+i+')">'+(s.on?'启用中':'已暂停')+'</button></div></div>').join('');}
       window.flip=i=>{subs[i].on=!subs[i].on;render();};render();`,
    ),
  },
  {
    id: 'habit-streak',
    category: 'daily',
    titleZh: '微习惯连续打卡',
    titleEn: 'Habit Streaks',
    subtitleZh: '专注 3–5 个核心习惯，记录连续坚持天数',
    subtitleEn: 'Focus on 3–5 daily habits with streak counters',
    ideaZh: '做一个极简微习惯打卡应用：展示每日核心习惯列表、当前连续天数（Streak）和本周完成热力点，点击习惯卡片即可离线完成今日打卡，支持新建与编辑习惯，数据持久化到 records 集合。',
    ideaEn: 'Build a minimalist Habit Streak tracker with daily check-in cards, streak counts, weekly dots, and offline-capable records storage.',
    badgeZh: '习惯养成',
    badgeEn: 'Habits',
    previewHtml: buildInteractivePreviewHtml(
      '微习惯打卡',
      `<div class="card" id="habits"></div>`,
      `const hs=[{n:'阅读 20 分钟',s:12,d:false},{n:'拉伸 10 分钟',s:7,d:true},{n:'睡前复盘',s:4,d:false}];
       function render(){document.getElementById('habits').innerHTML=hs.map((h,i)=>'<div class="item"><div><div style="font-size:14px;font-weight:500">'+h.n+'</div><div class="muted">连续 '+h.s+' 天</div></div><button class="btn '+(h.d?'':'btn-soft')+'" onclick="hit('+i+')">'+(h.d?'已打卡':'打卡')+'</button></div>').join('');}
       window.hit=i=>{hs[i].d=!hs[i].d;hs[i].s+=hs[i].d?1:-1;render();};render();`,
    ),
  },
  {
    id: 'trip-planner',
    category: 'life',
    titleZh: '旅行行程与预算',
    titleEn: 'Trip Planner',
    subtitleZh: '按天编排行程节点、预订状态与花销汇总',
    subtitleEn: 'Day-by-day itinerary, booking status, and budget tally',
    ideaZh: '做一个旅行规划看板应用：按 Day 1 / Day 2 / Day 3 分组展示行程、时间、地点、是否已预订开关及单笔预算，顶部汇总总花费与待预订数量，支持手机端随时查阅与勾选，数据存入 records 集合。',
    ideaEn: 'Build a Trip Planner app grouped by Day 1 / Day 2 / Day 3 with booking toggles, item costs, total budget summary, and records storage.',
    badgeZh: '出行规划',
    badgeEn: 'Travel',
    recommendedFeeds: ['flight-price-watch', 'gmail-itinerary'],
    recommendedRecipes: ['check-price', 'draft-trip-checklist'],
    previewHtml: buildInteractivePreviewHtml(
      '旅行行程与预算',
      `<div class="card"><div class="row"><div><p class="title">京都 3 日自由行</p><p class="muted" id="budget">预算汇总 ¥4,280</p></div><span class="chip">试玩模式</span></div></div>
       <div class="card" id="plan"></div>`,
      `const ps=[{d:'Day 1',t:'伏见稻荷大社 + 锦市场',c:680,b:true},{d:'Day 2',t:'岚山小火车（需提前订票）',c:1200,b:false},{d:'Day 3',t:'清水寺周边 + 伴手礼',c:2400,b:false}];
       function render(){document.getElementById('plan').innerHTML=ps.map((p,i)=>'<div class="item"><div><div style="font-size:14px;font-weight:500">'+p.d+' · '+p.t+'</div><div class="muted">预计 ¥'+p.c+'</div></div><button class="btn '+(p.b?'':'btn-soft')+'" onclick="bk('+i+')">'+(p.b?'已预订':'待预订')+'</button></div>').join('');}
       window.bk=i=>{ps[i].b=!ps[i].b;render();};render();`,
    ),
  },
];

export function deriveAppName(idea: string, zh: boolean): string {
  const cleaned = idea
    .replace(/^(?:(?:请|帮我|帮忙|我想|我要|想要|做一个|做个|创建一个|新建一个|设计一个|build me a|create a|make a|build a|i want a|i need a)\s*)+/i, '')
    .replace(/[\r\n]+/g, ' ')
    .split(/[，。,.；;！？!?\n]/)[0]
    ?.trim() ?? '';
  if (!cleaned) return zh ? '我的应用' : 'My App';
  return cleaned.length > 20 ? cleaned.slice(0, 20).trim() : cleaned;
}

export function formatPermissionLabel(permission: string, zh: boolean): { label: string; raw: string } {
  const map: Record<string, [string, string]> = {
    theme: ['界面外观与暗色模式', 'Theme & dark mode'],
    storage: ['本地轻量配置存储', 'Local key-value storage'],
    'records.read': ['读取应用数据表', 'Read app records'],
    'records.write': ['写入应用数据表', 'Write app records'],
    'capability:xopc.records.read': ['读取应用数据表', 'Read app records'],
    'capability:xopc.records.write': ['写入应用数据表', 'Write app records'],
    'capability:xopc.notes.list': ['查看你的笔记列表', 'List your notes'],
    'capability:xopc.notes.get': ['读取指定笔记内容', 'Read selected notes'],
    'capability:xopc.tasks.list': ['查看你的任务列表', 'List your tasks'],
    'capability:xopc.tasks.get': ['读取指定任务详情', 'Read selected tasks'],
    'capability:xopc.projects.list': ['查看项目列表', 'List your projects'],
    'capability:xopc.projects.get': ['读取项目详情', 'Read project details'],
    'device.haptics': ['触觉反馈', 'Haptic feedback'],
    'ui.share': ['调用系统分享', 'System share sheet'],
    'media.pickImage': ['选择本地图片', 'Pick local images'],
  };
  const hit = map[permission];
  if (hit) return { label: zh ? hit[0] : hit[1], raw: permission };
  if (permission.startsWith('capability:xopc.')) {
    const short = permission.replace('capability:xopc.', '');
    return { label: zh ? `访问能力（${short}）` : `Capability (${short})`, raw: permission };
  }
  return { label: permission, raw: permission };
}
