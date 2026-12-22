# xopc 开发环境切换方案

## 目标

开发者和仓库 Agent 通过同一组命令运行 `xopc-dev`。已安装的 xopc 与开发版可以在一台电脑、一部手机上并存。环境边界覆盖数据目录、网络入口、应用安装身份、系统回调和外部凭据。功能开发继续共用 Gateway 协议和产品代码。

| 检查点 | 开发环境 | 已安装的正式环境 |
| --- | --- | --- |
| 主机状态 | `~/.xopc-dev` 下的配置、SQLite、工作区、日志、凭据、Pi 和扩展 | `~/.xopc` |
| Gateway 本地绑定 | 默认 `127.0.0.1:18791`，一个状态目录对应一个 Gateway | 默认 `127.0.0.1:18790` |
| 浏览器入口 | `http://127.0.0.1:3000`，由开发 Web 代理连接开发 Gateway | 正式应用的现有入口 |
| 真机入口 | 开发专用、设备可达的 HTTPS origin，由开发 Gateway 签发邀请 | 正式 Gateway 的路由及配对 |
| 桌面安装身份 | 本地运行使用独立 Electron `userData`。需要并装的开发安装包再使用 `ai.xopc.xopc.dev` | `ai.xopc.xopc` |
| 移动安装身份 | 三端统一显示名 `xopc Dev`，标识 `ai.xopc.xopc.dev` | `ai.xopc.xopc`。Android Beta 保有 `ai.xopc.xopc.beta` |
| 回调与外部服务 | 专用回调、推送项目和测试账号。默认关闭有外部副作用的集成 | 正式凭据、渠道和发布通道 |

## 1. 统一主机开发入口

当前 `dev:init` 和 `dev:gateway` 已设置开发状态目录，但通用 `dev` 直接进入源码 CLI，Web 和 Electron 的代理仍写死 `18790`。Electron 开发进程还会注册正式的 `xopc://` 协议。直接执行现有脚本能覆盖其中一部分路径。实现时从这些已知入口入手。 [仓库脚本](../../../package.json) · [Web 代理](../../../web/vite.config.ts) · [Electron 主进程](../../../electron/main.ts)

1. **增加一个共享的 Node 开发启动模块。** 在进程加载配置、日志和 SQLite 模块之前设置 `XOPC_STATE_DIR`、`XOPC_CONFIG_PATH`、`XOPC_CONFIG`、`XOPC_WORKSPACE`、`XOPC_LOG_DIR`、`XOPC_CREDENTIALS_DIR`、`PI_CODING_AGENT_DIR` 和 `XOPC_ELECTRON_USER_DATA_DIR`。这些值从同一个绝对状态目录派生。启动器检查实际路径及符号链接指向，拒绝把开发状态、配置或凭据指向正式目录。使用进程局部环境变量，正式 CLI 和发行包继续使用各自的既有配置。
2. **以开发配置文件为唯一的端口来源。** `dev:init` 使用现有配置读写和校验逻辑，在首次初始化时写入 `gateway.port=18791`。已经使用合法自定义端口的开发目录保留其配置。曾使用默认正式端口 `18790` 的旧开发配置，在停止旧开发 Gateway 后由 `dev:init` 更新这一项并保留备份。开发配置缺失、不可读或端口无效时，连接类入口应报错并指向 `dev:init`。开发 CLI 客户端、Web、Electron 从同一处取目标。端口冲突时提示占用，交由开发者选择一个端口写回配置。
3. **启动时清理跨环境连接变量。** 继承自 shell 的 Gateway URL、token、配置路径、工作区和代理目标需要由开发配置重新确定。开发凭据从专用配置或开发环境文件读取，覆盖现有从当前目录读取 `.env` 的流程，并清理进程继承的生产渠道、推送和发布凭据。检查日志、锁、诊断、MCP 配置、Gateway 身份和本地缓存的实际落点。当前日志已有按状态目录解析的能力，Gateway 锁仍直接使用 `~/.xopc/locks`，应让开发锁写入开发状态目录。切换锁目录前先停止占用该开发库的旧进程。 [配置读取](../../../src/config/loader.ts) · [状态路径](../../../src/config/paths-state.ts) · [日志路径](../../../src/utils/logger/config.ts) · [Gateway 锁](../../../src/gateway/lock.ts)
4. **验证连接身份。** 网关运行起来后，用开发配置的凭据发起读请求，并对照开发库生成的 Gateway ID 和公钥。可复用现有身份质询及验证流程。UI 的开发代理在首次连接、目标变更和重连时遇到身份不符应拒绝连接。正式 Gateway 仍在运行而开发 Gateway 停止时，CLI、Web 和 Electron 应显示开发 Gateway 不可用。 [Gateway 身份验证](../../../src/gateway/hono/routes/devices.ts)

### 日常命令

下表是实施完成后的命令约定。新增入口与现有脚本同样通过 `pnpm run` 或 `npm run` 运行。仓库依赖仍由 pnpm 安装。

| 命令 | 行为 |
| --- | --- |
| `pnpm run dev:init` | 初始化或检查开发目录，输出状态目录、配置路径和 Gateway 地址，凭据留在本机 |
| `pnpm run dev:gateway` | 前台运行开发 Gateway |
| `pnpm run dev -- gateway status` | 查看开发实例的运行状态 |
| `pnpm run dev:web` | 启动浏览器控制台，代理到当前开发 Gateway |
| `pnpm run electron:dev` | 启动 Electron 开发壳并连接同一个开发 Gateway |
| `pnpm run dev:start -- <命令>` | 通过同一启动模块运行已构建 CLI |
| `pnpm run dev:exec -- <脚本>` | 通过同一开发上下文运行临时 Node 或 TypeScript 诊断脚本 |

开发 CLI 的普通命令使用 `dev`。直接运行安装版 `xopc` 或仓库原有的 `start` 属于发行环境验证。使用前台脚本运行开发 Gateway，避免让安装、重启或更新服务的命令作用到系统里的正式实例。若要验收 daemon 安装，另配开发服务 ID 和日志路径，并核对服务子进程收到的开发状态环境。日常开发状态可长期保留。单元测试、集成测试和 CI 使用临时状态目录及端口。多个需要改写数据的 Agent 或 worktree 可通过 `XOPC_DEV_STATE_DIR` 选择独立开发目录，并配置独立端口。首批验收覆盖源码 CLI、构建产物、Web 和 Electron。其他会读写状态的 npm 脚本按实际运行路径迁移。

## 2. Web、Electron、浏览器扩展和容器

| 目标 | 怎么实现 | 怎么验收 |
| --- | --- | --- |
| Web | 根目录和 `web/` 的 Vite 开发入口读取同一个开发代理目标。保留 API、WebSocket 和分享路由的代理行为。浏览器开发 origin 固定为独立地址，开发 token 只用于该 origin。生产构建继续用部署时的 API 路径。 | 同一浏览器同时打开正式和开发控制台。分别创建带不同标记的会话。验证实时流、重连、分享以及持久化登录状态。 |
| Electron | 将 `userData` 指向开发目录下的 `electron/`，在申请单实例锁前设置。渲染层代理与主进程的 Gateway IPC 都使用开发目标。日常使用前台开发 Gateway。调试嵌入式 Gateway 时使用开发状态并核对端口和身份。先跳过开发进程的系统协议注册，等需要验收深链时再启用 `xopc-dev://` 并更新相应路由。 | 正式和开发窗口分别打开，停止开发 Gateway 后正式窗口仍可用。确认开发进程退出、重启及打开文件均落在各自实例。开发安装包用独立 ID、产品名、制品名和更新策略。 |
| 浏览器扩展 | 普通开发启动跳过安装正式 Native Messaging Host 的逻辑。扩展开发使用专用浏览器配置、独立扩展身份和单独的 Host 名称，例如 `ai.xopc.browser.dev`。自动发现和配对只使用开发 Gateway。 | 开发 Gateway 开停前后对照正式 Host 注册。两套扩展分别绑定，开发扩展重启后恢复开发设备身份。 |
| Docker | 若团队用容器开发，再提供 `docker:dev:up` 等专用命令、独立 Compose project `xopc-dev`，以及开发目录下的独立容器状态卷。映射到本机回环。与宿主机开发 Gateway 并行时用另一个端口，例如 `18792`，并让验收客户端显式选该实例。 | 检查 `docker compose config` 解析后的 project、卷和发布端口。执行开发容器的启动和停止后，两套宿主机 Gateway 的数据目录仍可各自使用。 |

Electron 的单实例锁作用于 `userData`。桌面系统 URL handler 和浏览器 Native Messaging 属于额外的系统注册，需要各自验证。 [Electron app API](https://www.electronjs.org/docs/latest/api/app) · [Electron 应用入口](../../../electron/main.ts) · [浏览器 Host 安装](../../../src/browser/providers/browser-ext-install.ts)

## 3. 移动端的共用接入方式

手机连接的是开发 Gateway，可通过网关看到同一套开发会话。移动端 App 仍使用自己的系统存储容器。独立安装标识、独立 Gateway 身份和独立 HTTPS 路由是三个独立验收点。

- **模拟器与 CI。** 使用可重建的模拟器或测试容器。协议集成优先复用现有测试服务或临时开发 Gateway。HarmonyOS 已有 `pnpm harmony:test:server`，它在回环 HTTPS 端口启动并使用临时数据库和测试 CA。需要三端连同一完整 Gateway 时，统一使用模拟器可达的开发 HTTPS 地址。USB 转发只负责连通性，TLS 证书须匹配客户端使用的地址，仍执行生产等价的信任校验。 [HarmonyOS 测试服务](../../../apps/mobile-harmony/README.md)
- **真机日常联调。** 保持开发 Gateway 绑定 `127.0.0.1:18791`，通过专用 HTTPS 反代或隔离的测试主机对设备提供路由。允许转发 REST 和 WebSocket，配置正确的公开 origin，由该开发 Gateway 生成配对二维码或邀请。若现有电脑已经通过 Tailscale Serve、反代或隧道服务正式实例，为开发端申请独立入口或使用独立开发主机。对 `xopc-link` 进行联调时也要核对发现、直连和中继回退最终使用同一个开发 Gateway 身份。 [远程访问](../../gateway/remote.md) · [Tailscale Serve](../../gateway/tailscale.md) · [邀请协议](../../../packages/gateway-contract/src/device-pairing.ts)
- **配对。** 第一版从已确认的开发 Web 控制台生成邀请，使用开发 App 内扫码或粘贴入口。客户端先验证开发构建配置中的精确 HTTPS origin，再执行已有 Gateway ID、公钥和配对批准流程。把开发 origin 校验用于所有候选路由和后续路由切换。缺少可配置的开发 origin 时以模拟器测试为主。真机接入需要可用路线与有效证书。
- **深链与推送。** 第一阶段启用 App 内扫码／粘贴，推送默认关闭。开发 OAuth 回调、Universal Link、Android App Link 和 HarmonyOS uri 要使用各自的开发 scheme 或关联域名，客户端与回调生成端成对更新。测试 APNs、FCM、Huawei Push 时使用开发 App 的配置、token 和 Gateway 推送渠道。先用模拟或手工触发检验路由，再接平台服务。

正式发布的存量客户端支持配对用户选择的 Gateway。上述方案可以防止日常开发和发行实例自动串用，并让开发客户端拒绝误扫正式地址。若要求正式 App 手工扫码时也强制拒绝开发 Gateway，需要另立需求，在可信配对材料中明确环境并定义旧客户端和自托管 Gateway 的兼容行为。包名与页面上的 Dev 标记只用于识别安装和调试上下文。

### Android

- 在 `apps/mobile-android/app/build.gradle.kts` 增加独立 `dev` build type，继承调试能力，设 `applicationIdSuffix = ".dev"`、`xopc Dev` 标签和 `xopc-dev` 回调。保留现有 Debug 单测任务和发布工作流的构建选择。开发包关闭正式自更新，FCM 单独接入时按开发 application ID 加对应配置。
- 新增面向开发者的 `pnpm run mobile:android:dev` 等入口，调用 `:app:assembleDev` 或 `:app:installDev`。安装前核对 APK 的实际 application ID。既有 debug 使用与正式版同一 application ID，当前最适合在可清理的模拟器中使用。
- 验收正式、Beta 与 dev APK 可分别识别。开发配对凭据、Keystore 数据和用户草稿在正式 App 中不可见。按需验收分享、深链和开发 FCM。 [Android 构建配置](../../../apps/mobile-android/app/build.gradle.kts) · [Android 构建变体](https://developer.android.com/build/build-variants)

### iOS

- 在 `apps/mobile-ios/project.yml` 定义开发构建配置和 `XopcMobileDev` scheme。主 App 用 `ai.xopc.xopc.dev`，Share Extension 用 `ai.xopc.xopc.dev.share`。App 和扩展均配置 `group.ai.xopc.xopc.dev`，从构建配置读取 App Group；同步替换共享代码中当前写死的 group ID。检查 Keychain access group、URL type、Associated Domains、APNs topic 与 entitlement。开发真机使用独立的主 App 和扩展描述文件。
- 模拟器复用现有 XcodeGen、资源和原生库生成流程，选择 Dev scheme 运行。真机先完成开发签名。片段链接或域名关联另做验证；首版可以从开发 App 内主动扫码或粘贴，覆盖配对和同步。
- 验收两个 App 并装，分别将同一文件分享到开发和正式 Share Extension。检查共享收件箱、Keychain、通知和 Gateways 连接列表。发布工作流继续通过现有主包、扩展 ID 和 entitlement 核对。 [XcodeGen 项目](../../../apps/mobile-ios/project.yml) · [共享收件箱](../../../apps/mobile-ios/Shared/ExternalIntakeStore.swift) · [Apple App Groups](https://developer.apple.com/documentation/BundleResources/Entitlements/com.apple.security.application-groups) · [Apple Associated Domains](https://developer.apple.com/documentation/xcode/supporting-associated-domains)

### HarmonyOS

- 在工程级 `build-profile.json5` 增加 `dev` product，使用 `bundleName=ai.xopc.xopc.dev`、开发标签和单独的调试签名，并把相应 module target 关联到该 product。工程级 `default` product 保持发行配置。按实际 DevEco SDK 支持的产物配置处理 uri、应用链接和推送参数。先用独立测试设备或模拟器验证 HAP 包信息及签名匹配。
- 通过 DevEco 或 Hvigor 选择 `product=dev` 生成 HAP，安装和启动命令显式使用开发 bundleName。现有 instrument harness 保留临时 TLS 数据与自动批准逻辑，配对真实开发 Gateway 时执行正常的批准流程。
- 验收 Dev HAP 与正式 HAP 并装，分别检查 Asset Store 的连接恢复与刷新、分享目标、开发 uri 和 Huawei Push。检查安装脚本选中的设备和包名，避免用正式 bundleName 执行替换或清理。 [HarmonyOS 构建配置](../../../apps/mobile-harmony/build-profile.json5) · [Huawei 多 product 指引](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-hmos-customized-multi-targets-and-products-guides/)

## 4. 首次切换和实施顺序

1. **盘点现有开发目录。** 只读检查 `~/.xopc-dev` 的库版本、配置端口和是否有进程打开它。目录为空时用 `dev:init` 初始化。若已有受支持的旧库，先停开发库的所有写入进程，再通过项目现有的 WAL 一致快照和事务迁移机制升级。若低于最低支持版本，完整归档旧开发状态，在原位置新建开发目录。既有短期测试数据可按需求保留在归档。
2. **先交付 Gateway、CLI、Web。** 实现共享入口，启动两套 Gateway，并在真实鉴权请求和 WebSocket 上验证。将命令用法和新增脚本规范写入根 `AGENTS.md`，其他 Agent 客户端规则引用该文档。优先上线这一阶段，后端和 Web 开发即可开始切换。
3. **接上 Electron，并保护系统注册。** 将开发壳、预览和所需的打包验证接到开发环境。浏览器扩展使用专用开发配置；默认开发 Gateway 避开正式系统注册。通过同机并行和重启验收后再作为日常入口。
4. **交付三端可并装开发包。** 可以并行推进签名准备，依次完成模拟器构建、真机 HTTPS 配对和安装身份验证。首批验收完成扫码或粘贴、发消息、实时流和重启恢复。App Link、OAuth、推送与独立云项目按实际功能逐项交付。
5. **完善团队交接。** 提供状态目录与 Gateway 地址的脱敏诊断输出。为开发 CI 生成临时目录、独立端口和短生命周期凭据。发布 CI 校验正式 Android、iOS、HarmonyOS 和 Electron 制品标识、签名及更新目标。回滚时停止开发服务，保留其目录和备份，恢复开发入口改动并移除开发 App 的测试配对。日常安装继续使用正式入口。

## 5. 跨环境验收

用两个环境各创建一个带唯一标记的会话或笔记，以实际的鉴权请求、Gateway ID 和数据落点确认结果。连接成功但指向错误 Gateway 算验收失败。

| 场景 | 通过标准 |
| --- | --- |
| 两套 Gateway 平行启动 | PID、监听端口、SQLite、日志、锁、设备列表和凭据独立 |
| 错误路径或终端继承变量 | 开发入口覆盖正式连接变量。显式使用正式目录、符号链接或保留端口时，启动报错 |
| Dev Gateway 停止或端口被其它实例占用 | Dev CLI、Web 和 Electron 显示开发实例不可用或身份不符，正式实例仍可用 |
| 配对和重连 | Dev App 连开发 Gateway。误扫正式地址、收到未允许的备用路由或重连到身份不同的 Gateway 时提示错误。正式安装的数据和登录会话仍可独立使用 |
| 系统功能 | 开发深链、分享和推送落在开发 App。启动开发 Gateway 后正式 URL handler 与 Native Messaging Host 仍对应正式安装 |
| 外部服务 | 先保持渠道、自动化、推送和发布集成关闭。需要联调时用独立测试账号、测试 bot、测试凭据，并检查真实收件人或目标 |
| CI 与多工作区 | 两个测试任务同时运行时各自创建临时目录和端口。发布任务产出符合发行配置的包，开发凭据与产物留在开发流程 |
