# 移动端连接应用设计取舍

[简洁版原型](prototypes/mobile-connectors-simple.html) · [原有流程演示](prototypes/mobile-connectors.html)

本次对照了四款产品的官方帮助文档和 XOPC 三端代码。外部产品的功能按文档描述整理，未登录各产品做实机计时。以下设计效果仍需用户测试。

## 用户在哪一步犹豫

首次使用的人通常已经知道要找 Gmail 或 GitHub。原型第一版同时展示分类、已连接计数、列表状态和场景面板，用户需要先理解分类。还有一个容易误读的地方，[iOS 汇总逻辑](../../apps/mobile-ios/XopcMobile/Features/Capabilities/SidebarConnectSummaryStore.swift)会把需处理的连接和已允许的设备权限计入总数。因此「已连接 5 项」无法直接回答「哪些应用现在能用」。

简洁版将应用入口分成「我的应用」和「添加应用」。只给异常项加角标。授权过期显示感叹号，停用显示暂停标志。连接成功后把应用放到第一位，超过四个提供完整列表。设备权限独立放在「此设备」，右上角用于管理我的应用。

## 按用途浏览应用

顶部固定「全部」「此设备」的顺序，后面横向滚动展示有内容的分类。原型用 productivity → 办公、commerce → 购物、docs → 文档、projects → 项目、code → 开发、design → 设计、finance → 财务。自定义 MCP 独立归类。示例名称与应用归属均供评审，不代表实时市场数据。

「全部」默认列出应用，搜索时也会匹配设备能力。「此设备」直接展示本机开关。其他分类同时保留已添加和可添加应用。搜索按当前分类过滤，无结果可保留关键词切换到全部。新建成功时，若新应用不属于当前分类，自动回到全部。

[Store 客户端](../../src/agent/skills/marketplace/adapters/store/store-api-client.ts)支持 category，但[安装逻辑](../../src/capabilities/store-connector.ts)会把 commerce 和 finance 都归为 data。[移动目录](../../src/capabilities/capability-catalog.ts)现已返回可选的 `storeCategory` 和 `storeCategoryLabel`，合并已安装条目时保留市场原始值。Gateway 并行读取应用列表和 `/api/v1/packages/categories?type=connector&locale=…`，按 Store 地址和语言缓存分类两分钟。分类名称查询失败时回退到分类 ID。内置文件能力归 docs，自定义 MCP 归 custom。无分类的应用仍在全部显示。

原生界面直接显示 Store 返回的分类名称，例如「效率工具」「电商零售」「知识文档」。分类按目录中首次出现的顺序排列。旧 Gateway 未返回分类时仍可使用「全部」「此设备」、搜索与新建。

## 搜索和新建始终在底部

沿用 [iOS 自动化](../../apps/mobile-ios/XopcMobile/Features/Progress/AutomationsView.swift) 和 [Android 自动化](../../apps/mobile-android/app/src/main/java/ai/xopc/mobile/ui/main/AutomationScreens.kt) 的 BottomActionSearchBar。收起时显示圆形搜索按钮和「＋ 新建连接器」。点新建直接填写 MCP 服务地址，不经过类型选择。搜索时输入框自动聚焦，回车折叠并保留筛选，关闭搜索清空条件。无匹配时也能直接新建。新建成功清空筛选并将新项排在首位。

## 产品对照与取舍

| 用户要做的事 | 官方资料说明的做法 | 在 XOPC 的取舍 |
|---|---|---|
| 判断应用是否值得连接 | Claude 在目录详情中先说明用途和能力，再开始连接或安装，手机安装仍标为测试阶段。[Claude 连接指南](https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities) | 列表用一句动词短语说明用途。点开后用底部面板显示访问范围与一个主按钮。保留安装审阅。 |
| 处理自定义服务 | Claude 要求提供完整的远程 MCP 地址，允许用户调整探测到的登录方式。[Claude 自定义连接指南](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) | 默认只有地址框，也接受 JSON。名称、认证、传输和网络范围按需展开。保留 XOPC 的内网与命令审阅。 |
| 区分安装与后续操作 | ChatGPT 通过插件目录发现能力，关联应用仍需认证。应用权限还决定哪些后续操作需要询问。[ChatGPT 应用指南](https://help.openai.com/en/articles/11487775-connectors-in-chatgpt) | 安装与验证可连续执行。只有 Gateway 确认就绪才显示成功。连接时说明用途，后续有影响的操作仍遵守原有授权策略。 |
| 直接完成手头任务 | Gemini 的工作或学校账号支持在提示中点名应用，管理员仍可限制其可用性。[Gemini Android 指南](https://support.google.com/gemini/answer/14959807?co=GENIE.Platform%3DAndroid&hl=en) | 从聊天发起时保留任务上下文。连接后回到原对话，示例中的任务结果仅为演示。真实恢复取决于会话状态。 |
| 修改和撤销 | Notion 支持搜索连接、选择可访问的页面，并在更多菜单中提供断开操作。[Notion 连接管理](https://www.notion.com/help/add-and-manage-connections-with-the-api) | 常用入口为「在对话中使用」。断开账号、停用实例或移除自定义服务进入管理页。仅展示后端实际支持的操作。 |
| 暂停使用与撤销授权 | Gemini 将关闭自定义应用和撤销 Google 账号关联分开说明。[Gemini 自定义应用管理](https://support.google.com/gemini/answer/17209137?co=GENIE.Platform%3DAndroid&hl=en) | 停用保留配置，断开针对账号，移除针对自定义 MCP。避免统一成一个含义模糊的开关。 |

## 简化到什么程度

| 场景 | 首次可见 | 什么时候再问 |
|---|---|---|
| Gmail 示例 | 用途、前往授权 | 服务商确认账号和实际权限。电脑未配置时先给出路径。 |
| GitHub 示例 | 一个密钥框 | 需要时展开包和 JSON 详情。失败不要求用户重新找应用。 |
| 本地笔记 | 一个电脑目录 | 同步设置默认折叠，用户可修改默认 15 分钟间隔。 |
| 自定义 MCP | 一个地址框 | 多服务才选择，内网或命令才审阅，认证可展开修改。 |
| 已经连接 | 在对话中使用 | 只有进入管理页才展示修改与撤销。 |

**不能省略的环节**包括第三方授权、敏感权限、实际安装来源与能力审阅、命令和内网确认，以及破坏性操作的二次确认。原型展示示例文案。正式实现应使用服务端返回的声明，无法确定权限时提示在服务商页面查看，不能把用途描述当作真实权限清单。

## 对接现有代码

- [目录](../../src/capabilities/capability-catalog.ts)按 group 与 status 分类。ready 进入使用页，授权失效进入重连，disabled 提供启用，configured 和 attention 需再读面板确定具体原因。最近连接排序可先维护在当前页面状态中。
- [连接面板](../../src/gateway/hono/routes/mobile-capability-panels/connections-panel.ts)根据 actions、confirmation、fields、steps、chatPrompt 决定界面。账号授权、内置保存和市场安装各有独立动作，不能仅按品牌推断。原型里的品牌与认证方式只是样本。
- [MCP 草稿](../../src/gateway/hono/routes/mobile-capability-panels/mcp-setup/index.ts)保留 flow、revision 及冲突处理。授权页打开后按 pollAction 检查，重新进入前台主动刷新。若返回需重启、待验证或已停用，应显示对应结果。
- 三端落点为 [iOS](../../apps/mobile-ios/XopcMobile/Features/Capabilities/CapabilitiesView.swift)、[Android](../../apps/mobile-android/app/src/main/java/ai/xopc/mobile/ui/main/CapabilitiesScreen.kt)、[HarmonyOS](../../apps/mobile-harmony/entry/src/main/ets/view/CapabilityPanelView.ets)。三端连接应用页复用自动化页面的搜索栏、已生效筛选标签和新建按钮。授权、验证和配置保存继续使用原来的面板。

## 建议用两版原型做的可用性测试

让用户依次完成首次连接邮箱、修复 Drive 授权、连接只有 URL 的 MCP、暂停笔记同步、撤销一个 Slack 账号。交替安排两版的体验顺序。记录首次点错位置、返回次数、能否说清授予的权限，以及是否分得清停用与撤销。尤其关注用户能否发现「此设备」中的权限开关和底部的新建入口。尚无实测转化率或耗时数据。
