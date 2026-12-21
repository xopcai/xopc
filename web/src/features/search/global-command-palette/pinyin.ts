/**
 * Zero-dependency lightweight Chinese Pinyin (full + initials) matcher for Cmd+K.
 * Maps high-frequency UI, navigation, settings, productivity, and engineering Han characters.
 */

const PINYIN_TO_CHARS: Record<string, string> = {
  ai: '碍爱',
  an: '安暗按案',
  ban: '办版板',
  bang: '绑帮',
  bao: '报包保',
  bei: '备北',
  ben: '本',
  bi: '笔闭比避',
  bian: '编变边便',
  biao: '表标',
  bie: '别',
  bing: '并',
  bo: '播',
  bu: '布部步补',
  can: '参',
  cang: '仓藏',
  cao: '操草',
  ce: '策测侧',
  cha: '查插差',
  chan: '产',
  chang: '长常场',
  che: '撤',
  chen: '辰',
  cheng: '程成',
  chi: '迟池持',
  chong: '重冲',
  chu: '除触出初',
  chuang: '创窗',
  ci: '词磁次',
  cuo: '错',
  cun: '存',
  dai: '代待带',
  dan: '单',
  dang: '档当',
  dao: '道导到',
  deng: '登等',
  di: '地底低第',
  dian: '点电',
  ding: '定顶钉订',
  dong: '动',
  du: '度读独',
  duan: '端短断',
  dui: '对队',
  fa: '发法',
  fan: '返翻范',
  fang: '坊放访方',
  fei: '费废飞非',
  fen: '分份',
  fu: '复服浮负',
  gai: '概改',
  gan: '感',
  gao: '高稿告',
  ge: '个格各',
  geng: '更',
  gong: '工公功',
  gou: '构购',
  guan: '关管',
  gui: '归规',
  gun: '滚',
  guo: '果过',
  hang: '航',
  hao: '好号耗',
  he: '合盒核和',
  hei: '黑',
  heng: '衡',
  hong: '红',
  hu: '户护互',
  hua: '化话画划',
  huan: '换缓环',
  hui: '会回恢灰',
  ji: '记技辑计级集机即激基',
  jia: '架加家',
  jian: '间建检简监件键兼',
  jiang: '降',
  jiao: '交脚较',
  jie: '接结解捷截节界',
  jin: '进近仅',
  jing: '警境镜精',
  jiu: '久旧就',
  ju: '具局拒',
  jue: '绝决',
  kai: '开',
  kan: '看',
  kang: '康',
  ke: '客可',
  kong: '空控',
  kou: '口',
  ku: '库',
  kuai: '快',
  kuang: '框',
  kuo: '扩',
  lai: '赖来',
  lan: '览栏蓝',
  lang: '朗',
  le: '乐',
  lei: '类',
  li: '历理立力',
  lian: '连联链',
  liang: '量亮两',
  liao: '聊',
  lie: '列',
  lin: '临',
  ling: '令灵',
  liu: '浏流留',
  lou: '篓',
  lu: '录路',
  lue: '略',
  luo: '络落',
  lv: '率绿滤',
  ma: '码',
  mei: '美每',
  mi: '密',
  mian: '面免',
  min: '敏',
  ming: '命明名',
  mo: '模默',
  mu: '目幕',
  nao: '脑',
  nei: '内',
  neng: '能',
  pai: '牌排',
  pan: '盘判',
  pei: '配',
  pi: '批',
  pian: '偏片',
  pin: '频品',
  ping: '评审屏平',
  pu: '谱普',
  qi: '器期企启起',
  qian: '浅签嵌前',
  qie: '切',
  qing: '情清请轻',
  qu: '区取去',
  quan: '全权',
  que: '缺确',
  qun: '群',
  ren: '任认人',
  ri: '日',
  rong: '容',
  ru: '入如',
  se: '色',
  sha: '沙',
  shai: '筛',
  shan: '删善',
  shang: '商上',
  she: '设涉',
  shen: '深审',
  sheng: '声升生',
  shi: '试时史识示事式实',
  shou: '收手授首',
  shu: '输署书数属',
  shua: '刷',
  si: '私思',
  sou: '搜',
  su: '速',
  sui: '隧随',
  suo: '索锁缩所',
  tai: '台态',
  ti: '体题提',
  tian: '天添',
  tiao: '调条跳',
  tie: '贴',
  ting: '听停',
  tong: '统同通',
  tou: '头',
  tu: '图吐',
  tuan: '团',
  tui: '退推',
  tuo: '拖脱',
  tun: '吞',
  wai: '外',
  wan: '完万',
  wang: '网',
  wei: '围维微未位为',
  wen: '文问稳',
  wu: '务无物误',
  xi: '系析息细喜',
  xia: '下',
  xian: '限线险陷显先',
  xiang: '项像详享响向相',
  xiao: '销消小效',
  xie: '写协',
  xin: '新信',
  xing: '型行性星醒兴',
  xiu: '修',
  xu: '序续需',
  xuan: '选',
  xun: '巡询',
  ya: '压',
  yan: '言验延掩演',
  yao: '钥要邀',
  ye: '业页',
  yi: '忆议译易移异已意一依',
  yin: '音隐引',
  ying: '应英',
  yong: '用永',
  you: '优邮有友',
  yu: '语预与',
  yuan: '远源原元',
  yun: '运云允',
  zai: '载在再',
  zan: '暂',
  ze: '则责',
  zhan: '展站粘占',
  zhang: '账障',
  zhao: '照找',
  zhe: '者',
  zheng: '证整正',
  zhi: '置智志纸知支制止值指直',
  zhong: '中终种',
  zhou: '周',
  zhu: '主助注',
  zhua: '抓',
  zhuai: '拽',
  zhuan: '专转',
  zhuang: '状装',
  zhui: '追',
  zhun: '准',
  zi: '自字资',
  zong: '总踪',
  zu: '组',
  zui: '最',
  zuo: '作左',
};

const HAN_PINYIN = new Map<string, string>();
for (const [py, chars] of Object.entries(PINYIN_TO_CHARS)) {
  for (const ch of chars) {
    if (!HAN_PINYIN.has(ch)) HAN_PINYIN.set(ch, py);
  }
}

const HAN_RE = /\p{Script=Han}/u;
const ASCII_ALPHA_RE = /^[a-z]+$/;

export interface PinyinMatchResult {
  rank: number;
  indices: number[];
}

/**
 * Match an ASCII lowercase pinyin query (initials like `sz` or full pinyin like `shezhi`)
 * against a text containing Han characters. Returns matched character indices in `text`.
 */
export function matchPinyin(text: string, rawQuery: string): PinyinMatchResult | null {
  const q = rawQuery.trim().toLowerCase();
  if (q.length < 2 || q.length > 24 || !ASCII_ALPHA_RE.test(q) || !HAN_RE.test(text)) {
    return null;
  }

  const syllables: Array<{ py: string; initial: string; origIndex: number }> = [];
  for (let i = 0; i < text.length; i += 1) {
    const py = HAN_PINYIN.get(text[i]);
    if (py) {
      syllables.push({ py, initial: py[0], origIndex: i });
    }
  }
  if (syllables.length === 0) return null;

  // 1. Contiguous initials match (e.g. "sz" -> "设置", "zdh" -> "自动化", "llq" -> "浏览器")
  const initialsStr = syllables.map((s) => s.initial).join('');
  const initIdx = initialsStr.indexOf(q);
  if (initIdx >= 0) {
    const indices: number[] = [];
    for (let k = initIdx; k < initIdx + q.length; k += 1) {
      indices.push(syllables[k].origIndex);
    }
    const rank = initIdx === 0 && q.length === syllables.length
      ? 1.15
      : initIdx === 0
        ? 1.5
        : 2.3 + Math.min(initIdx, 30) / 100;
    return { rank, indices };
  }

  // 2. Full-pinyin / prefix-syllable match (e.g. "shezhi" -> "设置", "biji" -> "笔记", "shez" -> "设置")
  for (let start = 0; start < syllables.length; start += 1) {
    let qi = 0;
    const matchedIndices: number[] = [];
    let si = start;
    while (si < syllables.length && qi < q.length) {
      const syl = syllables[si];
      const rem = q.slice(qi);
      if (rem.startsWith(syl.py)) {
        qi += syl.py.length;
        matchedIndices.push(syl.origIndex);
        si += 1;
      } else if (syl.py.startsWith(rem)) {
        qi = q.length;
        matchedIndices.push(syl.origIndex);
        si += 1;
      } else if (rem[0] === syl.initial) {
        qi += 1;
        matchedIndices.push(syl.origIndex);
        si += 1;
      } else {
        break;
      }
    }
    if (qi === q.length && matchedIndices.length > 0) {
      const rank = start === 0 ? 1.35 : 2.15 + Math.min(start, 30) / 100;
      return { rank, indices: matchedIndices };
    }
  }

  return null;
}
