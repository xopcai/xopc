# 移动端连接、网关与账号统一设计规范（iOS · Android · 鸿蒙）

> **状态**：设计待确认（交互原型已就绪） · **日期**：2026-12-27  
> **适用范围**：`apps/mobile-ios`、`apps/mobile-android`、`apps/mobile-harmony`  
> **上位规范**：[DESIGN.md](../../DESIGN.md)（Calm Intelligence）、[mobile-design-system.md](./mobile-design-system.md)、[ADR 0004: Cloud Brain & Multi-Endpoint](../adr/0004-cloud-brain-multi-endpoint.md)、[mobile-work-computer-connection.md](./mobile-work-computer-connection.md)  
> **高保真交互原型**：`output/mobile-connection-preview.html`（本地预览文件，可交互体验完整链路与浅/深色、四套配色主题）

---

## 1. 背景与要解决的问题

随着 XOPC Cloud（云端工作空间 + 桌面伴侣 Hybrid Bridge）与自托管 Gateway（扫码配对 + 多线路 P2P/Tailscale/FRP/HTTPS）并存，当前移动端在连接与账号链路上出现四类结构性问题：

1. **首屏语义自相矛盾**：Android `PairingScreen.kt` 与鸿蒙 `Index.ets` 在原“连接电脑”单路径页中直接插入“使用 XOPC Cloud 账号登录”主按钮，但标题（“连接电脑”）、说明（“生成配对二维码”）和底部前提（“电脑需保持运行并联网”）仍保留自托管语境。
2. **三端入口分裂且“首次欢迎”与“添加连接”混用**：iOS 单独演化为表单直出的 `CloudAuthEntryView.swift`，而 Android / 鸿蒙在已登录 XOPC Cloud 后点击 `+` 添加本地主机仍反复主推云端登录。
3. **账号与网关生命周期耦合混乱**：Android / 鸿蒙仅在当前激活空间为 Cloud 时才在设置页渲染账号与本机伴侣区块——一旦切换到自托管主机，账号、额度与伴侣入口整体消失；同时列表中允许像普通自托管网关一样“移除”云端条目，模糊了“退出登录”语义。
4. **网关列表平铺混排、交互过重**：连接列表把云端与本地混排，点击行原地展开一堆工程按钮，缺乏按“云端 / 自托管主机”的清晰分组与二级详情收口。

---

## 2. 四层核心心智模型（三端 100% 统一）

彻底解耦 **身份（Identity）**、**工作空间（Connection / Workspace）**、**执行节点（Companion Endpoint）** 与 **网络传输（Transport）**：

```mermaid
flowchart TB
  subgraph L1["1. 身份层 · XOPC 账号（可选，全局常驻设置顶部）"]
    Acc["账号信息（邮箱 / Apple ID）· Credits 额度 · 内测/订阅 · 退出/注销"]
  end

  subgraph L2["2. 工作空间层 · 连接管理（单选激活，强制分两组）"]
    direction LR
    CloudWS["云端分组<br/>XOPC Cloud（随账号自动挂载）"]
    LocalWS["自托管主机分组（可多个）<br/>扫码 / 粘贴配对链接接入的电脑或服务器"]
  end

  subgraph L3["3. 执行节点层 · 归属云端账号"]
    Comp["关联的电脑（桌面伴侣 · Hybrid Bridge）<br/>电脑端登录同账号自动桥接，支持远程暂停 Kill Switch"]
  end

  subgraph L4["4. 传输诊断层 · 折叠进二级主机详情页"]
    Route["P2P 直连/中继 · Tailscale · Secure Link · 自定义 HTTPS · 重探 · 线路切换"]
  end

  Acc == "登录自动挂载 / 登出自动卸载" ==> CloudWS
  CloudWS --- Comp
  LocalWS --- Route
```

### 不可违背的产品不变量

1. **每屏只做一个决定，文案 100% 语境自洽**：云端路径不出现“电脑需保持运行”“扫码”“安装电脑版”；自托管路径不出现“XOPC Cloud 登录”。
2. **XOPC 账号全局常驻设置顶部**：无论当前激活的是 `XOPC Cloud` 还是自托管电脑，设置页顶部始终展示 Apple 风格的账户入口卡（未登录态引导登录；已登录态展示账号、余额并直达伴侣与退出管理）。
3. **云端空间只受账号生命周期管理**：
   - 登录 XOPC 账号 → 自动挂载并激活 `XOPC Cloud`。
   - 退出 XOPC 账号 → 自动卸载 `XOPC Cloud`；若本机存在已保存的自托管主机，自动平滑切回最近可用主机；仅当无任何剩余连接时回到欢迎页。
   - 连接管理列表中**不为 `XOPC Cloud` 提供“移除网关”操作**，避免与退出账号混淆。
4. **明确“桌面伴侣”与“自托管配对”的边界**：当用户已登录 `XOPC Cloud` 又进入自托管扫码页或 `+` 添加 Sheet 时，以一行克制说明提示：“若只想让云端访问电脑本地文件，在电脑版登录同一账号即可自动桥接，无需扫码配对。”

---

## 3. 完整页面与交互契约

### 3.1 首次进入页（Welcome Split Screen）

**触发时机**：全新安装、或退出/移除全部连接后无任何可用工作空间时全屏展示。  
**顶栏**：左侧品牌标（Loop 图标 + `xopc`）；右侧仅轻量设置按钮（语言、外观、存储、关于——不放空壳的 Gateway 管理）。

**主体结构（遵循 Quiet Momentum / Calm Intelligence）**：
- **大标题（30pt Semibold，左对齐）**：`开始使用 xopc` / `Get started with xopc`
- **副标题（15pt Secondary）**：`选择你的运行方式，之后随时可以切换或同时连接多台设备。` / `Choose how you want to run xopc. You can switch anytime.`
- **主推荐卡（`panel` 表面，圆角 `20pt`，无描边无阴影）**：
  - 图标徽章：`cloud` 线性图标 + `accentSoft` 圆角底
  - 标题：`XOPC Cloud` + 轻量 `推荐` 胶囊
  - 简介（最多 2 行）：`云端即刻开始，随时在线与多端同步。每月赠送免费体验额度，无需本地部署。`
  - **全屏唯一主色按钮（`buttonHeightLg = 48pt`）**：`使用 XOPC Cloud`
- **次级路径卡（同为 `panel` 表面，圆角 `20pt`，单行导航语义）**：
  - 图标徽章：`laptop` 线性图标 + `input` 中性底
  - 标题：`连接我的电脑`
  - 副标题：`自托管运行 · 数据留在本机 · 扫码或配对链接`
  - 右侧：`chevron.right`
- **底部脚注（12pt Tertiary，居中）**：隐私政策与服务条款轻提示（不放“电脑需保持运行”）。

> **严禁事项**：首屏不直接铺开邮箱输入框、验证码框或 5 层堆叠按钮；不使用描边空心按钮。

---

### 3.2 二级页 A：登录 XOPC Cloud

**入口**：欢迎页主卡、`+` 添加 Sheet、设置页顶部未登录账户卡、连接管理页未登录云端行。  
**结构**：标准子页顶栏（返回 + 标题 `XOPC Cloud`）+ 单卡渐进式两步表单，严格对齐 Web 端 `GET /api/cloud/auth/providers` 的动态提供方发现能力：
1. **第一步（第三方一键登录 + 邮箱入口）**：
   - **第三方 OAuth 区（单行等宽并行，按服务端 `providers` 动态渲染，未启用时自动隐藏）**：
     - **iOS**：支持 Sign in with Apple 时，将 **Apple · Google · GitHub** 以**等宽三列单行并行**排布（同高 `48pt`、圆角 `14pt`、间距 `8pt`、统一中性 `input` 表面，保持三方视觉等权与极简秩序）。
     - **Android / 鸿蒙**：无 Apple 按钮，顶部以**等宽双列单行并行**展示 **Google · GitHub**（若仅配置单个提供方则铺满单行）。
     - **OAuth 回调通道**：iOS 使用 `ASWebAuthenticationSession`、Android 使用 Chrome Custom Tabs、鸿蒙使用系统浏览器 + App Linking 回调，授权完成后经移动令牌交换接口换取 `accessToken + refreshToken`（不暴露长效 cookie）。
   - **细分割线**：`或使用邮箱验证码`
   - **邮箱输入**（`input` 底色，48pt 高）+ 唯一主色按钮 `发送验证码`。
2. **第二步（验证码校验，`220ms` 平滑原位切换）**：
   - 标题切换为 `输入验证码`，副标题明确收件邮箱。
   - 6 位数字验证码输入 + `登录并进入` 主按钮 + 底部左右对齐 `更换邮箱` / `重新发送 (60s)`。
3. **内测邀请码态（如服务端返回 `inviteRequired`）**：原位切换为邀请码兑换 + 加入候补名单，不额外叠弹窗。

---

### 3.3 二级页 B：连接我的电脑（自托管配对）

**入口**：欢迎页次卡、`+` 添加 Sheet →「连接自托管电脑」。  
**结构**：保持极简呼吸感，文案完全属于自托管语境（**不新增裸静态 URL + Token 输入，统一走安全的设备配对协议**）：
- **标题**：`连接我的电脑` / `Connect your computer`
- **副标题**：`在电脑上打开 xopc，前往「连接手机」生成配对二维码，用手机扫码即可完成加密配对。`
- **防混淆轻提示（仅当 `hasCloudAccount == true` 时显示）**：`accentSoft` 圆角轻提示条，提醒桌面伴侣只需在电脑版登录同一账号，无需扫码。
- **底部操作区（严格收敛为 3 层）**：
  1. 主按钮（Loop Blue）：`扫描二维码`（调用相机扫码 + 相册/文件识图）
  2. 次级文字按钮（Accent）：`粘贴配对链接`（推入配对链接输入页，不自动读剪贴板）
  3. 极轻辅助入口（Secondary 13.5pt）：`还没在电脑上安装？`
  4. 脚注（Tertiary 12pt）：`电脑需保持运行并联网`

**配对确认与安装帮助**：沿用 [mobile-work-computer-connection.md](./mobile-work-computer-connection.md) 的 v3 6 位核对码等待态与 3 步安装指引。

---

### 3.4 连接管理页（重构原「Gateway 管理」）

**标题**：`连接管理` / `Connections`（副文案与详情保留 Gateway 术语）。  
**顶栏**：左侧返回 / 完成，右侧 `+` 强调色图标按钮。

**强制双分组 Inset Grouped 列表**：
1. **分组 1：`云端`（Cloud）**
   - 已登录：1 行展示 `XOPC Cloud` + 邮箱与运行态（`在线` / `待机休眠`），当前激活右侧展示蓝色 `✓`，最右侧 `ⓘ` 图标直达 `XOPC 账号` 页。
   - 未登录：1 行蓝色引导入口 `登录 XOPC Cloud` + 右箭头。
2. **分组 2：`自托管主机`（Self-Hosted）**
   - 每台主机占 1 行：图标（`laptop`）+ 名称 + 单行状态摘要（`6pt` 状态点 + `局域网直连 · 12 ms` / `自定义 HTTPS · 38 ms` / `离线`）。
   - **交互契约**：
     - **点击整行 = 立即切换激活**（Apple Wi-Fi 列表心智；切换中在 `✓` 位置显示小型加载指示器；若离线则轻提示并引导点 `ⓘ` 重新探测）。
     - **点击右侧 `ⓘ`（或长按上下文菜单）= 推入二级「主机详情页」**。
     - **支持下拉刷新**静默重新探测所有已保存主机（取消每行常驻的「探测」文字按钮与「服务端版本: —」噪音行）。

**智能 `+` 添加 Sheet（`compact` 档位，约 45% 高度）**：
- 若 **未登录 XOPC Cloud**：标题 `添加连接`，展示 2 个分组行：
  1. `登录 XOPC Cloud`（推荐标签）
  2. `连接自托管电脑`（扫码或粘贴配对链接）
- 若 **已登录 XOPC Cloud**：标题 `添加自托管电脑`，自动收起云端选项，直接提供 2 个快捷入口（`扫描电脑二维码`、`粘贴配对链接`），并在底部附一行轻脚注解释云端桌面伴侣无需扫码。

---

### 3.5 二级页 C：主机详情页（Host Detail）

收口所有专业与低频操作，保持主列表极致安静：
- **概要头卡**：主机图标、名称、当前使用标识、实时状态摘要。
- **连接与诊断分组**：服务端版本、P2P 实时路径徽章（若活跃）、`重新探测连接与网络` 按钮。
- **连接线路分组**（仅多线路主机显示）：列出 XOPC Link (P2P) / Tailscale / 公网中继（Secure Link）/ 自定义 HTTPS，点击即可切换，当前线路显示 `✓`；单线路主机仅显示服务地址。
- **管理分组**：`重命名主机`、`移除此主机`（红色破坏性确认弹窗：左取消 / 右红色「移除主机」）。

---

### 3.6 设置页顶层与「XOPC 账号」页

- **设置页顶部分组（全局常驻）**：
  - 未登录：`登录 XOPC 账号` · 「开启云端空间、多端同步与桌面伴侣桥接」→ 推入云端登录页。
  - 已登录：圆形头像/云标 + 名称 + `XOPC Cloud` 轻标签 + 副行 `邮箱 · N Credits` → 推入「XOPC 账号」页。
- **连接与能力分组**：
  - 首行 `连接管理`，副行直接展示当前激活空间与状态点（如 `当前：工作 MacBook Pro`）。
- **「XOPC 账号」页**：
  - 账户头卡（名称、邮箱、云端实例状态胶囊 `云端在线` / `待机休眠`）
  - 云端额度分组（可用余额、每月赠送 / 已购、下拉或按钮刷新）
  - **关联的电脑（桌面伴侣 · Hybrid Bridge）**：展示电脑名称、在线/锁屏/暂停态、桥接项目与编码代理，提供一键 `远程暂停（Kill Switch）` / `恢复桥接`，底部脚注说明与自托管配对的区别
  - 账号安全分组：`退出 XOPC 账号`（明确告知若存在本地主机将自动平滑切回）、`永久注销账号`（二次确认弹窗）。

---

## 4. 三端统一落地路线（iOS → Android → 鸿蒙）

| 阶段 | 平台 | 关键改造文件 | 验收重点 |
|---|---|---|---|
| **Phase 1** | **iOS** (`apps/mobile-ios`) | `CloudAuthEntryView.swift`、`GatewayProfilesView.swift`、`PlatformAccountView.swift`、`AppPreferencesView.swift`、`AppRootView.swift`、`AppState.swift`、`Localizable.strings` | 欢迎分流页（不再首屏摊表单）、Cloud 登录支持 Apple/Google/GitHub/邮箱、分组连接管理 + Compact Add Sheet、Cloud 不可孤立删除、顶部常驻账号卡；通过 `UIArchitectureGuardTests` 与全部单测 |
| **Phase 2** | **Android** (`apps/mobile-android`) | `PairingScreen.kt`、`GatewayProfilesScreen.kt`、`SettingsScreen.kt`、`CloudAuthUi.kt`、`GatewayViewModel.kt`、`strings.xml` | 彻底替换旧「连接电脑」混合首屏、Cloud 登录支持 Google/GitHub/邮箱、设置页账号卡脱离 `profile.isCloud` 常驻顶部、分组连接管理 + `XopcBottomSheet(compact)`；通过 `UiArchitectureGuardTest` 与单测 |
| **Phase 3** | **鸿蒙** (`apps/mobile-harmony`) | `pages/Index.ets`、`view/GatewayProfilesView.ets`、`view/SettingsView.ets`、`viewmodel/connectionViewModel.ets`、`service/gatewaySession.ets`、`string.json` | 同频对齐欢迎分流页、Cloud 登录支持 Google/GitHub/邮箱、设置页常驻顶部账号卡与独立账号子页、分组连接管理 + `xopcSheetOptions(compact)`；通过 `uiInteractionConsistency.test.ts` 与全部 Vitest 用例 |

---

## 5. 文案与术语对照表（核心锚点）

| 位置 | 中文（zh-CN） | English（en） |
|---|---|---|
| 欢迎页大标题 | 开始使用 xopc | Get started with xopc |
| 欢迎页主卡按钮 | 使用 XOPC Cloud | Continue with XOPC Cloud |
| 欢迎页次卡标题 | 连接我的电脑 | Connect my computer |
| 云端第三方登录 | Apple / Google / GitHub（单行等宽并行） | Apple / Google / GitHub (equal-width row) |
| 自托管扫码页标题 | 连接我的电脑 | Connect your computer |
| 自托管次级入口 | 粘贴配对链接 | Paste pairing link |
| 网关管理页新标题 | 连接管理 | Connections |
| 添加弹窗标题 | 添加连接 / 添加自托管电脑 | Add Connection / Add Computer |
| 分组 1 / 分组 2 | 云端 / 自托管主机 | Cloud / Self-Hosted |
| 账号页标题 | XOPC 账号 | XOPC Account |
| 伴侣分组标题 | 关联的电脑（桌面伴侣） | Connected Computers (Companion) |
