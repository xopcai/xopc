import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

interface ExternalTaskRow {
  id: string;
  web_name: string;
  web: string;
  ques: string;
  slice: 'webvoyager_clean' | 'modern_longtail' | 'chinese_live' | 'multi_step_live' | 'visual_live';
  tags?: string[];
  reference_answer?: string;
}

const STALE_WEBVOYAGER_RE = /\b(202[0-4]|iPhone 14|iPhone 15|iOS 17|MacBook Air M2)\b/i;

const MODERN_LONGTAIL_25: ExternalTaskRow[] = [
  {
    id: 'longtail--mdn-1',
    web_name: 'MDN Web Docs',
    web: 'https://developer.mozilla.org/en-US/',
    ques: 'Search MDN Web Docs for "AbortSignal.timeout", open its reference page, and report the parameter it accepts and what error name it throws when the timeout expires.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--npm-1',
    web_name: 'npm',
    web: 'https://www.npmjs.com/',
    ques: 'Search npm for the package "zod", open the official "zod" package page, and report its latest published version and license.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--pypi-1',
    web_name: 'PyPI',
    web: 'https://pypi.org/',
    ques: 'Search PyPI for "fastapi", open the official "fastapi" project page, and report its latest release version and release date.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--hn-1',
    web_name: 'Hacker News',
    web: 'https://news.ycombinator.com/',
    ques: 'On the Hacker News front page, report the title, points, and comment count of the current #1 ranked post.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--wiki-1',
    web_name: 'Wikipedia',
    web: 'https://en.wikipedia.org/wiki/Main_Page',
    ques: 'Search Wikipedia for "Playwright (software)", open the article, and report its initial release year, developer, and supported programming languages listed in the infobox or lead.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--stripe-1',
    web_name: 'Stripe',
    web: 'https://stripe.com/pricing',
    ques: 'On Stripe\'s official pricing page, find the standard Integrated pricing percentage + fixed fee for domestic card transactions (US/default region shown) and report it.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--react-1',
    web_name: 'React Docs',
    web: 'https://react.dev/reference/react',
    ques: 'On React official docs, open the reference page for "useEffect" and report its two parameters and what a cleanup function does.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--nextjs-1',
    web_name: 'Next.js Docs',
    web: 'https://nextjs.org/docs',
    ques: 'On Next.js docs, navigate to the App Router installation or getting started guide and report the recommended CLI command to create a new Next.js app and the minimum Node.js version stated.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--tailwind-1',
    web_name: 'Tailwind CSS',
    web: 'https://tailwindcss.com/docs',
    ques: 'On Tailwind CSS docs, look up the utility class for CSS "display: flex" and "justify-content: space-between" and report the exact class names shown.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--ts-1',
    web_name: 'TypeScript Docs',
    web: 'https://www.typescriptlang.org/docs/',
    ques: 'On TypeScript official docs, open the Utility Types reference page and report what "Omit<Type, Keys>" and "Pick<Type, Keys>" do according to the page.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--playwright-1',
    web_name: 'Playwright Docs',
    web: 'https://playwright.dev/docs/intro',
    ques: 'On Playwright official docs, report the npm init command shown to install Playwright and the command to run tests in UI mode or default mode.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--crates-1',
    web_name: 'crates.io',
    web: 'https://crates.io/',
    ques: 'Search crates.io for "serde", open the official "serde" crate page, and report its latest version and approximate all-time download count.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--pkg-go-1',
    web_name: 'pkg.go.dev',
    web: 'https://pkg.go.dev/',
    ques: 'Search pkg.go.dev for "net/http", open the standard library "net/http" package page, and report the Go version displayed and one example function or type listed in the overview.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--python-1',
    web_name: 'Python Docs',
    web: 'https://docs.python.org/3/',
    ques: 'On Python 3 documentation, open the "asyncio" library reference and report the high-level function used to run the top-level entry point coroutine (including its exact name and signature).',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--nodejs-1',
    web_name: 'Node.js',
    web: 'https://nodejs.org/en',
    ques: 'On the official Node.js homepage, report the exact current LTS version number offered for download.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--cloudflare-1',
    web_name: 'Cloudflare Docs',
    web: 'https://developers.cloudflare.com/workers/',
    ques: 'On Cloudflare Workers documentation, open the Limits or Pricing page and report the CPU time or memory limit shown for a Worker on the Free plan.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--caniuse-1',
    web_name: 'Can I Use',
    web: 'https://caniuse.com/',
    ques: 'On Can I Use, search for "css-nesting" (CSS Nesting) and report the global usage support percentage shown on the page.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--httpbin-1',
    web_name: 'HTTPBin',
    web: 'https://httpbin.org/forms/post',
    ques: 'Fill out the pizza order form on httpbin.org/forms/post with Customer name "Grace Hopper", size "Large", topping "Mushroom", submit the form, and report the echoed JSON fields.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--sqlite-1',
    web_name: 'SQLite Docs',
    web: 'https://www.sqlite.org/index.html',
    ques: 'On the official SQLite website, find the latest release version and date shown on the homepage or download page.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--vite-1',
    web_name: 'Vite Docs',
    web: 'https://vite.dev/guide/',
    ques: 'On the Vite Getting Started guide, report the CLI command for scaffolding a new Vite project with pnpm and the stated Node.js version requirement.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--vitest-1',
    web_name: 'Vitest Docs',
    web: 'https://vitest.dev/guide/',
    ques: 'On Vitest documentation, report the package install command for pnpm and the minimum Vite/Node requirement listed on the Getting Started page.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--hono-1',
    web_name: 'Hono Docs',
    web: 'https://hono.dev/docs/',
    ques: 'On Hono official documentation, find the Getting Started page and report the scaffolding command (`create-hono`) and at least three JavaScript runtimes Hono supports.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--postgres-1',
    web_name: 'PostgreSQL',
    web: 'https://www.postgresql.org/',
    ques: 'On the official PostgreSQL homepage, report the latest major release version shown under Latest Releases.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--rustbook-1',
    web_name: 'Rust Lang',
    web: 'https://www.rust-lang.org/',
    ques: 'On the official Rust website, navigate to Install / Tools and report the recommended `curl` rustup installation command or current stable version listed.',
    slice: 'modern_longtail',
  },
  {
    id: 'longtail--nasa-1',
    web_name: 'NASA',
    web: 'https://www.nasa.gov/',
    ques: 'On NASA\'s homepage, find one featured mission or latest news headline currently displayed and report its exact title and a one-sentence summary from its page.',
    slice: 'modern_longtail',
  },
];

const CHINESE_LIVE_25: ExternalTaskRow[] = [
  {
    id: 'cn--douban-movie-1',
    web_name: '豆瓣电影',
    web: 'https://movie.douban.com/top250',
    ques: '打开豆瓣电影 Top250 页面，列出排名前 3 的电影名称及其豆瓣评分。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--apple-cn-1',
    web_name: 'Apple 中国官网',
    web: 'https://www.apple.com.cn/mac/',
    ques: '打开 Apple 中国大陆官网 Mac 页面，查看当前 MacBook Air 的起售价（人民币）和搭载芯片型号。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--tuna-mirror-1',
    web_name: '清华大学开源软件镜像站',
    web: 'https://mirrors.tuna.tsinghua.edu.cn/',
    ques: '打开清华大学开源软件镜像站首页，搜索并进入 "pypi" 的使用帮助页面，报告临时使用清华 PyPI 镜像源的 pip 命令。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--mdn-zh-1',
    web_name: 'MDN 中文文档',
    web: 'https://developer.mozilla.org/zh-CN/',
    ques: '在 MDN 中文文档中搜索 "Promise.allSettled"，打开参考页，报告它的返回值说明以及与 Promise.all 的主要区别。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--wiki-zh-1',
    web_name: '中文维基百科',
    web: 'https://zh.wikipedia.org/wiki/Wikipedia:%E9%A6%96%E9%A1%B5',
    ques: '在中文维基百科搜索“故宫博物院”，打开词条并报告其建院年份、所在地及信息框中列出的开放时间或主管机构。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--douban-book-1',
    web_name: '豆瓣读书',
    web: 'https://book.douban.com/top250',
    ques: '打开豆瓣读书 Top250 页面，报告排名前 3 的书名、作者及评分。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--ruanyifeng-1',
    web_name: '阮一峰 ES6 入门',
    web: 'https://es6.ruanyifeng.com/',
    ques: '打开阮一峰《ECMAScript 6 入门》网站，进入“let 和 const 命令”章节，总结页面开头提到的 let 命令的两个核心特点（如块级作用域、不存在变量提升）。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--runoob-1',
    web_name: '菜鸟教程',
    web: 'https://www.runoob.com/',
    ques: '在菜鸟教程中进入 SQL 教程或搜索 "SQL JOIN"，报告页面列出的主要 JOIN 类型（如 INNER JOIN、LEFT JOIN 等）。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--bilibili-1',
    web_name: 'Bilibili',
    web: 'https://www.bilibili.com/v/popular/rank/all',
    ques: '打开 Bilibili 全站热门排行榜页面，报告当前排名第 1 的视频标题和 UP 主名称。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--vuejs-zh-1',
    web_name: 'Vue.js 中文文档',
    web: 'https://cn.vuejs.org/guide/quick-start.html',
    ques: '打开 Vue.js 中文文档快速上手页面，报告创建 Vue 项目的官方命令（如 npm create vue@latest）以及要求的 Node.js 最低版本。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--vite-zh-1',
    web_name: 'Vite 中文文档',
    web: 'https://cn.vite.dev/guide/',
    ques: '打开 Vite 中文文档开始页面，报告页面上列出的社区模板工具命令以及使用 pnpm 创建 Vite 项目的命令。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--ts-zh-1',
    web_name: 'TypeScript 中文文档',
    web: 'https://www.typescriptlang.org/zh/docs/',
    ques: '打开 TypeScript 中文文档首页，进入任意一篇入门手册（如面向 JavaScript 程序员的 TypeScript），报告该页面的主标题及前两个小节标题。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--python-zh-1',
    web_name: 'Python 中文文档',
    web: 'https://docs.python.org/zh-cn/3/',
    ques: '打开 Python 3 中文官方文档首页，查看当前页面显示的 Python 文档版本号，并点击进入“教程”报告第 1 章和第 2 章的标题。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--react-zh-1',
    web_name: 'React 中文文档',
    web: 'https://zh-hans.react.dev/learn',
    ques: '打开 React 中文文档“快速入门”页面，报告该页开头列出的你会学到的前 3 个知识点。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--github-zh-1',
    web_name: 'GitHub Trending',
    web: 'https://github.com/trending?spoken_language_code=zh',
    ques: '打开 GitHub Trending 中文项目页，报告排名第 1 的仓库名称（owner/repo）、简介和总星标数。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--deepseek-1',
    web_name: 'DeepSeek API 文档',
    web: 'https://api-docs.deepseek.com/zh-cn/',
    ques: '打开 DeepSeek 中文 API 文档，找到“模型与价格”页面，报告 deepseek-chat 模型对应的百万 tokens 输入（缓存未命中）和输出价格。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--aliyun-docs-1',
    web_name: '阿里云官方文档',
    web: 'https://help.aliyun.com/',
    ques: '打开阿里云帮助中心，进入对象存储 OSS 产品文档，报告页面介绍的 OSS 至少两种存储类型（如标准存储、低频访问存储等）。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--ustc-mirror-1',
    web_name: '中科大开源镜像站',
    web: 'https://mirrors.ustc.edu.cn/',
    ques: '打开中国科学技术大学开源软件镜像站首页，找到 Ubuntu 或 Debian 的帮助文档，报告页面给出的镜像站域名和至少一条使用说明。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--nodejs-zh-1',
    web_name: 'Node.js 中文官网',
    web: 'https://nodejs.org/zh-cn',
    ques: '打开 Node.js 中文官网首页，报告页面主按钮推荐下载的长期支持版（LTS）版本号。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--git-scm-zh-1',
    web_name: 'Pro Git 中文版',
    web: 'https://git-scm.com/book/zh/v2',
    ques: '打开 Pro Git 中文第二版目录页，报告第 2 章和第 3 章的中文标题，并进入第 3 章第 1 节报告其标题。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--tailwindcss-zh-1',
    web_name: 'Nginx 文档 / Redis 中文',
    web: 'https://redis.io/docs/latest/',
    ques: '打开 Redis 官方文档首页，查找 "Strings" 数据类型介绍，报告 Redis String 单个值的最大容量限制。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--trip-zh-1',
    web_name: 'Trip.com 中文',
    web: 'https://hk.trip.com/?locale=zh-HK',
    ques: '打开 Trip.com 中文页面，在酒店或机票搜索栏中查看当前首页支持的主要预订频道（如酒店、机票、火车票等），并列出至少 4 个主导航频道名称。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--sspai-1',
    web_name: '少数派',
    web: 'https://sspai.com/',
    ques: '打开少数派官网首页，报告当前首页推荐流中前 3 篇文章的标题。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--oschina-1',
    web_name: '开源中国',
    web: 'https://www.oschina.net/news',
    ques: '打开开源中国资讯页面，报告当前综合资讯列表排名前 3 条新闻的标题。',
    slice: 'chinese_live',
  },
  {
    id: 'cn--gov-stats-1',
    web_name: '国家统计局',
    web: 'https://www.stats.gov.cn/',
    ques: '打开中华人民共和国国家统计局官网首页，在“最新发布”或“统计数据”栏目中报告最新一条发布信息的标题和日期。',
    slice: 'chinese_live',
  },
];

const MULTI_STEP_LIVE_10: ExternalTaskRow[] = [
  {
    id: 'multistep--npm-compare-zod-valibot',
    web_name: 'npm',
    web: 'https://www.npmjs.com/package/zod',
    ques: 'Compare the npm packages "zod" (https://www.npmjs.com/package/zod) and "valibot" (https://www.npmjs.com/package/valibot) — you may use parallel tabs/mapTabs. Report the latest published version and weekly downloads shown on npm for BOTH packages.',
    slice: 'multi_step_live',
    tags: ['multi_step', 'parallel_compare'],
  },
  {
    id: 'multistep--github-compare-stars',
    web_name: 'GitHub',
    web: 'https://github.com/microsoft/playwright',
    ques: 'Compare the live GitHub star counts of microsoft/playwright (https://github.com/microsoft/playwright) and puppeteer/puppeteer (https://github.com/puppeteer/puppeteer). Report both star counts and which repository has more stars.',
    slice: 'multi_step_live',
    tags: ['multi_step', 'parallel_compare'],
  },
  {
    id: 'multistep--pypi-compare-web',
    web_name: 'PyPI',
    web: 'https://pypi.org/project/fastapi/',
    ques: 'Compare PyPI project pages for fastapi (https://pypi.org/project/fastapi/) and flask (https://pypi.org/project/flask/). Report the latest release version and release date for BOTH packages.',
    slice: 'multi_step_live',
    tags: ['multi_step', 'parallel_compare'],
  },
  {
    id: 'multistep--mdn-http-status',
    web_name: 'MDN Web Docs',
    web: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/429',
    ques: 'Inspect MDN docs for BOTH HTTP 429 (https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/429) and HTTP 503 (https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/503). Report the exact status title of each and how the Retry-After header is described on each page.',
    slice: 'multi_step_live',
    tags: ['multi_step', 'parallel_compare'],
  },
  {
    id: 'multistep--wiki-largest-cities',
    web_name: 'Wikipedia',
    web: 'https://en.wikipedia.org/wiki/List_of_largest_cities',
    ques: 'Open Wikipedia\'s "List of largest cities", inspect the main city population table, and report the top 3 cities listed along with their country and population figures from the table.',
    slice: 'multi_step_live',
    tags: ['multi_step', 'data_table'],
  },
  {
    id: 'multistep--hn-active-discussions',
    web_name: 'Hacker News',
    web: 'https://news.ycombinator.com/',
    ques: 'On the Hacker News front page, filter for posts that currently have at least 50 comments, and report the top 3 matching post titles and their exact comment counts.',
    slice: 'multi_step_live',
    tags: ['multi_step', 'repl_filter'],
  },
  {
    id: 'multistep--httpbin-order-form',
    web_name: 'HTTPBin',
    web: 'https://httpbin.org/forms/post',
    ques: 'Fill out the pizza order form on https://httpbin.org/forms/post with Customer name "Alan Turing", Telephone "555-0199", Pizza Size "Large", Toppings "Bacon" and "Onion", submit the form, and report the echoed form fields.',
    slice: 'multi_step_live',
    tags: ['multi_step', 'form_submit'],
  },
  {
    id: 'multistep--cloudflare-workers-paid',
    web_name: 'Cloudflare Docs',
    web: 'https://developers.cloudflare.com/workers/platform/pricing/',
    ques: 'On Cloudflare Workers Pricing docs, find the Workers Paid plan table and report the minimum monthly base price (USD) and included requests per month.',
    slice: 'multi_step_live',
    tags: ['multi_step', 'data_table'],
  },
  {
    id: 'multistep--arxiv-browser-agent',
    web_name: 'ArXiv',
    web: 'https://arxiv.org/search/',
    ques: 'Search arXiv for "browser agent", inspect the top 2 search results, and report their arXiv IDs and titles.',
    slice: 'multi_step_live',
    tags: ['multi_step', 'search'],
  },
  {
    id: 'multistep--cn-vue-vs-vite-node',
    web_name: 'Vue & Vite 中文文档',
    web: 'https://cn.vuejs.org/guide/quick-start.html',
    ques: '分别查看 Vue.js 中文快速上手（https://cn.vuejs.org/guide/quick-start.html）和 Vite 中文指南（https://cn.vite.dev/guide/），对比报告两份文档各自要求的 Node.js 最低版本号。',
    slice: 'multi_step_live',
    tags: ['multi_step', 'parallel_compare', 'chinese_live'],
  },
];

const VISUAL_LIVE_5: ExternalTaskRow[] = [
  {
    id: 'visual--caniuse-matrix',
    web_name: 'Can I Use',
    web: 'https://caniuse.com/css-nesting',
    ques: 'On https://caniuse.com/css-nesting, inspect the browser support table/visual matrix (use visual_read if helpful) and report the earliest Chrome, Firefox, and Safari versions with full green support.',
    slice: 'visual_live',
    tags: ['visual', 'data_table'],
  },
  {
    id: 'visual--wiki-osi-diagram',
    web_name: 'Wikipedia',
    web: 'https://en.wikipedia.org/wiki/OSI_model',
    ques: 'On https://en.wikipedia.org/wiki/OSI_model, inspect the 7-layer OSI model diagram/table and report the names of Layer 4 and Layer 7 along with one protocol example for each.',
    slice: 'visual_live',
    tags: ['visual', 'diagram'],
  },
  {
    id: 'visual--github-hono-languages',
    web_name: 'GitHub',
    web: 'https://github.com/honojs/hono',
    ques: 'On https://github.com/honojs/hono, inspect the repository Languages breakdown bar and header, and report the primary programming language percentage and approximate star count.',
    slice: 'visual_live',
    tags: ['visual', 'code_repo'],
  },
  {
    id: 'visual--owid-internet-chart',
    web_name: 'Our World in Data',
    web: 'https://ourworldindata.org/internet',
    ques: 'On https://ourworldindata.org/internet, inspect the main chart or key figures showing the share of the world population using the Internet (use visual_read if rendered as SVG/canvas) and report the latest year and global percentage shown.',
    slice: 'visual_live',
    tags: ['visual', 'chart'],
  },
  {
    id: 'visual--wolfram-derivative',
    web_name: 'Wolfram Alpha',
    web: 'https://www.wolframalpha.com/input?i=derivative+of+x%5E3+sin%28x%29',
    ques: 'Open https://www.wolframalpha.com/input?i=derivative+of+x%5E3+sin%28x%29, wait for the computed result pod (use visual_read if pods render as images/SVGs), and report the derivative of x^3 sin(x).',
    slice: 'visual_live',
    tags: ['visual', 'formula'],
  },
];

function parseArgs(argv: string[]) {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (!token.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args.set(token.slice(2), next);
      i += 1;
    }
  }
  return {
    webvoyagerPath: args.get('webvoyager'),
    fromMixed30: args.get('from-mixed30'),
    outDir: args.get('out-dir') ?? '.',
  };
}

function writeJsonl(path: string, rows: ExternalTaskRow[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

const opts = parseArgs(process.argv.slice(2));
if (opts.fromMixed30) {
  const existing = readFileSync(opts.fromMixed30, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ExternalTaskRow);
  const wv15 = existing.filter((r) => r.slice === 'webvoyager_clean').slice(0, 15);
  const longtail15 = [
    ...MODERN_LONGTAIL_25.slice(0, 10),
    ...MODERN_LONGTAIL_25.filter((r) => ['longtail--crates-1', 'longtail--nodejs-1', 'longtail--cloudflare-1', 'longtail--caniuse-1', 'longtail--httpbin-1'].includes(r.id)),
  ];
  const cn15 = CHINESE_LIVE_25.filter((r) => r.id !== 'cn--tuna-mirror-1').slice(0, 15);
  const mixed60: ExternalTaskRow[] = [
    ...wv15,
    ...longtail15,
    ...cn15,
    ...MULTI_STEP_LIVE_10,
    ...VISUAL_LIVE_5,
  ];
  const target = join(opts.outDir, 'public-mixed-60.jsonl');
  writeJsonl(target, mixed60);
  console.log(JSON.stringify({
    target,
    total: mixed60.length,
    bySlice: {
      webvoyager_clean: wv15.length,
      modern_longtail: longtail15.length,
      chinese_live: cn15.length,
      multi_step_live: MULTI_STEP_LIVE_10.length,
      visual_live: VISUAL_LIVE_5.length,
    },
    uniqueWebsites: new Set(mixed60.map((r) => r.web_name)).size,
  }, null, 2));
  process.exit(0);
}

if (!opts.webvoyagerPath) {
  throw new Error('Pass --webvoyager <path-to-WebVoyager_data.jsonl> or --from-mixed30 <path> --out-dir <dir>');
}

const rawLines = readFileSync(opts.webvoyagerPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
const allWv = rawLines.map((line) => JSON.parse(line) as { id: string; web_name: string; web: string; ques: string });

const bySite = new Map<string, Array<{ id: string; web_name: string; web: string; ques: string }>>();
for (const row of allWv) {
  if (STALE_WEBVOYAGER_RE.test(row.ques)) continue;
  const list = bySite.get(row.web_name) ?? [];
  list.push(row);
  bySite.set(row.web_name, list);
}

const sites = [...bySite.keys()].sort();
if (sites.length !== 15) {
  console.error(`Warning: expected 15 WebVoyager sites, got ${sites.length}`);
}

// Stratified 100 clean WebVoyager tasks across all 15 sites (7 each for first 10 sites, 6 each for last 5 sites).
const cleanWv100: ExternalTaskRow[] = [];
sites.forEach((site, siteIdx) => {
  const quota = siteIdx < 10 ? 7 : 6;
  const pool = bySite.get(site) ?? [];
  const picked: typeof pool = [];
  for (let i = 0; i < Math.min(quota, pool.length); i += 1) {
    // Spread evenly across the clean pool for diversity.
    const pos = Math.floor((i * pool.length) / Math.min(quota, pool.length));
    picked.push(pool[pos]!);
  }
  for (const item of picked) {
    cleanWv100.push({
      id: item.id,
      web_name: item.web_name,
      web: item.web,
      ques: item.ques,
      slice: 'webvoyager_clean',
    });
  }
});

const mixed150: ExternalTaskRow[] = [
  ...cleanWv100,
  ...MODERN_LONGTAIL_25,
  ...CHINESE_LIVE_25,
];

// Fast 30-task mixed slice: 15 clean WebVoyager (1 per site, offset #2 for freshness) + 10 modern long-tail + 5 Chinese live.
const fastWv15: ExternalTaskRow[] = sites.map((site) => {
  const pool = bySite.get(site)!;
  const item = pool[Math.min(1, pool.length - 1)]!;
  return {
    id: item.id,
    web_name: item.web_name,
    web: item.web,
    ques: item.ques,
    slice: 'webvoyager_clean',
  };
});

const fastMixed30: ExternalTaskRow[] = [
  ...fastWv15,
  ...MODERN_LONGTAIL_25.slice(0, 10),
  ...CHINESE_LIVE_25.slice(0, 5),
];

writeJsonl(join(opts.outDir, 'chinese-live-25.jsonl'), CHINESE_LIVE_25);
writeJsonl(join(opts.outDir, 'modern-longtail-25.jsonl'), MODERN_LONGTAIL_25);
writeJsonl(join(opts.outDir, 'public-mixed-150.jsonl'), mixed150);
writeJsonl(join(opts.outDir, 'public-mixed-30.jsonl'), fastMixed30);

console.log(JSON.stringify({
  outDir: opts.outDir,
  counts: {
    webvoyagerClean100: cleanWv100.length,
    modernLongtail25: MODERN_LONGTAIL_25.length,
    chineseLive25: CHINESE_LIVE_25.length,
    publicMixed150: mixed150.length,
    publicMixed30: fastMixed30.length,
    uniqueWebsitesIn150: new Set(mixed150.map((r) => r.web_name)).size,
    uniqueWebsitesIn30: new Set(fastMixed30.map((r) => r.web_name)).size,
  },
}, null, 2));
