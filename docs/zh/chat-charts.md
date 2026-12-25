# 对话内联图表

Web 网关控制台（包括使用它的 Electron 桌面窗口）会将 `chart` Markdown 代码块渲染为交互式折线图或柱状图。其他 Markdown 阅读器可能会直接显示原始 JSON。请在正文中使用简洁的自然语言给出结论，以确保回复在任何客户端中都有用。

## Agent 使用方式

内置的 `chat-charts` 技能通过现有技能目录自动发现。只有技能名称和描述会进入可用技能提示词；Agent 会在需要时通过 `skill_view` 读取 `SKILL.md` 与协议参考文档。现有的技能白名单与禁用技能配置同样生效，不会额外新增图表工具或常驻图表提示词。

该技能在 `skills/creative/chat-charts/references/` 中包含经过测试的示例。它不会主动拉取外部数据，也不会接收客户端渲染回执。真实数据集必须标明数据来源；渲染器仅校验数据结构，不校验事实准确性。

## Markdown 格式

````markdown
以下为示例数据。

```chart
{
  "version": 1,
  "type": "line",
  "title": "Monthly spending",
  "summary": "Illustrative spending declines from January to March.",
  "dataKind": "example",
  "xAxis": { "label": "Month", "values": ["2026-01", "2026-02", "2026-03"] },
  "yAxis": { "label": "Spending", "unit": "CNY" },
  "series": [{ "name": "Spending", "values": [8000, 7200, 6500] }]
}
```
````

将 `type` 改为 `bar` 即可渲染分组柱状图。多个系列共用同一个纵轴和单位；单位不同的数据集应拆分为多个独立图表。缺失值必须填为 `null`，并保留原始类目。宿主渲染器固定使用零基线，不会对折线做平滑插值，也不会跳过缺失值强行连线。

对于真实数据，请在图表对象中设置以下字段：

```json
{
  "dataKind": "real",
  "sources": ["User-provided ledger.csv, January–March 2026, CNY"]
}
```

来源字符串仅作为纯文本展示，不会被网络请求抓取。同时请在周围正文中保留数据来源与时间范围说明。

## 校验与渲染

`packages/chart-spec` 是一个零依赖的共享解析器。它会拒绝不支持的版本或图表类型、任意对象层级上的未知字段、空白或超长文本、非法数值、重复系列名、长度不匹配以及全部数据均缺失的情况。JSON 大小上限为 100 KiB UTF-8，最多 20 个系列、10,000 个总数据点。每个标题、坐标轴标签、单位和系列名称最多 200 个字符；摘要最多 2,000 个字符。真实数据需要 1–20 条非空来源字符串，每条最多 2,000 个字符。

只有显式标记为 `chart` 语言的代码块才会被渲染为图表。普通 JSON、JavaScript 以及未标注语言的代码块保持原样显示。协议不包含 ECharts 配置项、回调函数、HTML 格式化器、外部图片或数据变换。宿主负责构建全部图表配置，统一采用富文本提示框、固定样式和有限数值数据。

无论是流式输出还是持久化/静态 Markdown，都必须包含真实的闭合围栏。流式输出尚未闭合的代码块会显示骨架屏和可选源码；中断的代码块会保留源码。非法配置会展示精确到字段的错误提示，并提供源码查看与复制功能。渲染失败时会保留 JSON 源码并允许重试。

ECharts 运行时仅在存在有效且处于活跃状态的图表时动态加载。内联图表实例与 Mermaid 共享现有的预览调度器，在租约释放或组件卸载时自动销毁，并等待容器尺寸非零后再渲染。`ResizeObserver` 负责响应容器尺寸变化；切换主题时会按当前语义色重新构建图表。原始 Markdown 始终是持久化的唯一真相来源，因此无需变更数据库或实时通信协议。

图表支持复制 JSON、切换源码视图、无障碍数据表格、固定尺寸的响应式预览弹窗以及有界限的 PNG 导出。预览弹窗持有独立的渲染实例；打开预览时会先释放内联画布。

聊天与笔记的 Markdown 渲染器均支持相同的 `chart` 代码块。笔记复用了图表校验器与交互组件，同时保留自身的文档 Markdown 解析器、附件水合、数学公式和 Mermaid 支持。其他文档 Markdown 消费方可通过 `MarkdownView.renderChart` 选择启用；原生客户端需要各自的渲染器集成。

## 验证

```bash
pnpm vitest run packages/chart-spec web/src/components/charts web/src/features/chat/rendering/__tests__/chat-charts.test.tsx src/agent/skills/__tests__/chat-charts.test.ts
pnpm --filter @xopc/web type-check
pnpm --filter @xopc/web lint
pnpm --filter @xopc/web build
```

如需在真实浏览器中验证，先启动 Vite，再在另一个终端运行验证脚本。该脚本需要本机安装 Google Chrome，并会使用隔离的无头会话：

```bash
pnpm --filter @xopc/web exec vite --host 127.0.0.1 --port 5186
node scripts/verify-chat-charts.mjs
```

该脚本会验证真实的 Canvas 渲染、复制功能、PNG 字节输出、源码切换、数据表格、预览弹窗、深色/移动端布局、流式闭合、页面刷新，以及非法或未闭合输入不会加载图表引擎。测试夹具位于 Vite 服务的 `/src/visual-tests/chat-charts/` 路径。

如需验证笔记 Markdown 集成，可在 5188 端口启动 Vite 服务并运行 `node scripts/verify-note-charts.mjs`。`/src/visual-tests/note-charts/` 夹具使用真实的 `NoteMarkdownView`，检查两种图表类型、数据编辑、源码切换、复制、预览、PNG 导出、公式/Mermaid 共存、窄屏/深色布局，以及非法或未闭合源码回退。笔记预览与详情页均使用该渲染器，持久化 Markdown 保持不变。

公开的笔记与会话分享预览页（`SharePreviewPage`）同样启用了相同的图表渲染器，并在整个公开页面中共享同一个内联预览调度器，同时继续保留远程图片拦截。回归测试位于 `web/src/features/shares/__tests__/share-preview-charts.test.tsx`。

托管在 `share.xopc.ai` 的链接使用独立部署的 `xopc-platform/apps/share/server`，而非上述 React 页面。该服务镜像了 ChartSpec v1 及其配置编译器，并内置独立的懒加载 ECharts 运行时。其 `pnpm --filter @xopc/share-server test:viewer` 命令会在公开 CSP 下校验真实的笔记/会话发布页。平台仓库中的 `docs/design/share-charts.md` 记录了其实现与验收方式。部署 Share 服务即可让已有快照支持图表，无需重新发布；仅更新本网关控制台不会更新托管预览页。

如需使用已配置的模型验证真实的技能选择与生成效果，请运行：

```bash
node --import tsx/esm scripts/verify-chat-charts-live.mjs
```

该脚本通过运行中且已认证的 Gateway 及其生产 Web UI 调用已配置的实时聊天模型。它会创建一个临时 Agent（继承技能目录，仅启用技能读取工具），在不提及技能名也不提供 JSON 模板的情况下通过输入框提交常规图表请求，校验持久化的技能工具调用与返回文件内容，验证生成的图表规范与原始数值，并检查刷新前后的两张图表。脚本会将报告、生成的 Markdown 和图表截图保存到临时输出目录，随后清理临时 Agent、会话、工作区和浏览器会话。它仅在本地读取凭据，不会写入报告。

可选环境变量覆盖：`XOPC_CONFIG_PATH`、`XOPC_STATE_DIR`、`XOPC_CHART_LIVE_MODEL`、`XOPC_CHART_LIVE_WEB` 和 `XOPC_CHART_LIVE_REPORT_DIR`。Web URL 必须符合 Gateway 的来源策略；默认同源生产页面可避免开发代理差异。该测试会发起真实模型请求，且需要本机安装 Google Chrome。

如需使用默认 Agent 的完整无限制工具策略与全部已启用技能目录进行矩阵验收，请运行：

```bash
node --import tsx/esm scripts/verify-chat-charts-matrix.mjs
```

矩阵测试会覆盖已配置的 Qwen Flash、Qwen Max、DeepSeek V4 Pro 和 MiniMax M2.7，测试折线图缺失值、带正负号的柱状图、多系列小数数据以及全缺失值回退四种场景。每个组合都使用全新会话，通过生产聊天界面提交自然语言请求（不含技能提示或协议模板），检查记录的模型与按需技能读取，逐一比对每个系列/类目/数值与输入数据，并验证真实 Canvas 渲染与页面刷新。测试不会修改默认 Agent 的配置或限制其工具/技能，仅选择每个临时会话的模型；结束后会清理会话和测试浏览器会话。

如需运行子集或收集证据，可通过环境变量设置：`XOPC_CHART_MATRIX_MODELS`（逗号分隔的已配置模型引用）、`XOPC_CHART_MATRIX_CASES`（逗号分隔的用例 ID：`line-gaps`、`bar-negative`、`bar-multi-series`、`all-missing`）以及 `XOPC_CHART_MATRIX_DIR`（输出目录）。所有选定模型必须已处于可用状态。每个选定组合都会发起真实模型请求。回归问题会直接保留为失败用例，运行器不会发送纠错提示把首次失败变成通过。
