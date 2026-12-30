# xopc 移动端三端统一设计与交互规范（iOS · Android · 鸿蒙）

> **版本**：v1.3 · **适用范围**：
> - **iOS**：`apps/mobile-ios`（SwiftUI / iOS 17+，141 文件 / ~3.93 万行）
> - **Android**：`apps/mobile-android`（Jetpack Compose + Material 3，129 文件 / ~74 UI 文件）
> - **鸿蒙**：`apps/mobile-harmony`（ArkTS ComponentV2 / HarmonyOS API 23+，71 视图 / ~4.02 万行）
>
> **上位宪法**：继承 [ui-design-system.md](./ui-design-system.md) 的 **Calm Intelligence（沉静智能）**——“灰色是主角，强调色是信号；界面安静克制，动效服务于空间连续性”。\
> **核心目标**：建立**一套跨端一致的交互心智与设计语言**，降低用户在页面之间与设备之间切换的认知成本。

---

## 0. 三端演进状态全景

| 维度 | iOS (`mobile-ios`) | Android (`mobile-android`) | 鸿蒙 (`mobile-harmony`) |
| --- | --- | --- | --- |
| **主题色渗透率** | **已落地**：核心页面/弹窗补齐 `mobileTheme`，`ClarificationCard` 硬编码 Hex 与描边已归零；`MobileTheme` 辅助语义色三端 RGB 精确对齐 | **已落地**：全量走 `MaterialTheme` + `LocalStatusColors` / `LocalAttentionColors`；`Theme.kt` 辅助语义色三端 RGB 精确对齐；业务硬编码 `Color(0x)` 与描边已归零 | **已落地**：全量走 `appThemeColors`；补齐 `scrim / warning / dangerSoft / success / successSoft` 并三端 RGB 精确对齐；业务 Hex 与描边已归零 |
| **共享底座** | **已落地**：`MobileDesignTokens.swift`、`MobileMotion.swift`、`MobileSheet.swift`（`MobileSheetHeader` / `MobileCloseButton`）、`MobileStates.swift`、`MobileTheme.swift`、`SegmentedTabs.swift` | **已落地**：`DesignTokens.kt`、`MotionTokens.kt`、`MobileChrome.kt`（含 `XopcSheetHeader` / `XopcListSkeleton` / `XopcInlineBanner` / `XopcUndoBar` / `XopcBatchActionBar` / `XopcButton` / `XopcCard` / `XopcBadge` / `xopcShowToast`） | **已落地**：`designTokens.ets`、`motionTokens.ets`、`dialogActions.ets`、`view/ui/*`、`MobileComponents.ets` |
| **顶栏与导航** | **已落地**：`NavigationStack` + `.mobilePageTitle` 全覆盖，`SpaceLibraryView` 升级跟手 `TabView(.page)`，全站统一 `ellipsis.circle`（零裸 `ellipsis`） | **已落地**：全量收敛 `XopcPageHeader`（零散落 `PageBackButton`），`MainScreen` / `SpaceLibraryScreen` 升级 `HorizontalPager` | **已落地**：`XopcPageHeader` 全收敛（补齐 `FilesView` 返回与标题），统一 `arrow_left` / `ellipsis_circle`，`SessionsView` / `NotesTabView` 升级 `Swiper` |
| **Sheet 与 Dialog** | **已落地**：业务 `.sheet` 收口 `MobileSheetPreset` 4 档预设（`0.72 / 0.88 / 0.94` 对齐规范、消除冲突 detent），核心预览/详情/选项收敛 `MobileSheetHeader` / `MobileCloseButton` | **已落地**：100% `XopcBottomSheet`（4 档高度上限 + `Immersive` 隐藏拖拽条）、核心高频 Sheet 收敛 `XopcSheetHeader`、确认弹窗收敛 `XopcConfirmDialog` | **已落地**：27/27 `bindSheet` 全走 `xopcSheetOptions`、核心高频 Sheet 收敛 `XopcSheetHeader`、`xopcConfirmDialog` 全收敛，`showAlertDialog` / `showActionSheet` 已归零 |
| **搜索与刷新** | **已落地**：`CapabilitiesView` 搜索移至顶部 + 技能市场换 `square.grid.2x2` 图标，消除放大镜双义与残留 `Picker(.segmented)` | **已落地**：`CapabilitiesScreen` 搜索移至顶部 + 技能市场换 `action_capabilities`，6 大核心列表页接入 `XopcPageSearchField` + `xopcExpandPanelEnter/Exit`；100% `XopcPullToRefreshBox` | **已落地**：`CapabilitiesView` / `FilesView` 顶部展开搜索 + 技能市场 `square_grid_2x2`，10 页接入 `Refresh` |
| **状态、反馈与 Toast** | **已落地**：`ProgressListSkeleton` / `ProfileSkeleton` / `ConversationLoadingSkeleton` / `librarySkeleton` / `SpaceLibraryView` 全量委托 `MobileListSkeleton`，`SpaceLibraryView` 接入 `MobileUndoBar` / `MobileErrorView` / `MobileEmptyState` | **已落地**：6 大核心列表页加载态全收敛 `XopcListSkeleton`；`XopcErrorState` / `XopcEmptyState` / `XopcInlineBanner` / `XopcUndoBar` / `XopcBatchActionBar` 全线接入；0 处裸 `Toast.makeText` | **已落地**：`XopcErrorState` / `XopcEmptyHint` / `XopcInlineBanner` / `XopcUndoBar` / `XopcBatchActionBar` / 呼吸骨架屏；0 处直调 `showToast` |
| **动效、触觉与守卫** | **已落地**：`MobileMotion` + `reduceMotion` 全守卫 + 克制触觉白名单 + 核心视图 Dynamic Type 收敛 + `UIArchitectureGuardTests` | **已落地**：`rememberMotionAllowed()` / `xopcPagerAnimated` / `xopcExpandPanelEnter` + 克制触觉白名单 + `UiArchitectureGuardTest` | **已落地**：`motionTokens` 全接入、`clickEffect` + 克制触觉白名单 + `uiInteractionConsistency.test.ts` |

---

## 1. 跨端统一原则与平台原生边界

### 1.1 总原则：**交互契约 100% 统一，平台载体尊重原生**
- **三端必须一致（认知层）**：4 套主题与圆角倍率、色阶分层、空间节奏、顶栏结构与多视图切换心智、4 档 Sheet 语义、破坏性确认规范、加载/空/错/轻提示语义、动效时长阶梯（`140 / 180 / 220 / 230 / 280 / 1200ms`）与 `reduceMotion` 守卫、触觉触发时机。
- **尊重各平台原生（承载层）**：

| 能力域 | 统一契约（三端一致） | iOS 原生载体 | Android 原生载体 | 鸿蒙原生载体 |
| --- | --- | --- | --- | --- |
| 导航与返回 | 单栈推进，子页均有返回入口与侧滑返回 | `NavigationStack` + 系统侧滑返回 | 系统预测返回手势 + `XopcPageHeader` | `Navigation(Stack)` + `XopcPageHeader` |
| 列表搜索 | 顶部展开/收起，图标单一语义（不兼职开市场） | `.searchable()` | `PageSearchButton` + `XopcPageSearchField` | `XopcPageSearchButton` + `XopcPageSearchField` |
| 下拉刷新 | 所有核心异步列表页统一支持下拉刷新 | `.refreshable` | `XopcPullToRefreshBox`（Loopi 指示器） | `Refresh` |
| 行上下文操作 | 长按呼出菜单 + 触觉反馈；危险项置底标红 | `.contextMenu` + 核心列表 `.swipeActions` | `combinedClickable(onLongClick)` + `DropdownMenu` + `LongPress` 触觉 | `bindContextMenu(HapticFeedbackMode.ENABLED)` |
| 瞬时反馈 / 撤销 | 轻提示不阻断操作；破坏性可撤销操作用底部胶囊条 | `MobileToast` / `MobileUndoBar` | `Snackbar` / `XopcUndoBar` | `xopcToast()` / `XopcUndoBar` |
| 按压与触觉 | 轻克制按压态 + 分级触觉 | `MobilePressStyle` + `.sensoryFeedback` | Compose Ripple + `LocalHapticFeedback` | `.clickEffect(LIGHT, 0.98)` + `HapticFeedbackMode` |

### 1.2 统一范围 vs 领域定制边界
- **全量统一域**：工作台（进展 / 任务 / 项目 / 自动化）、会话管理、笔记列表、文件、资料库、能力中心、关于你、个人目标、分享中心、设置、网关管理、模型设置。
- **外层 Chrome 统一、核心画布定制域**：主对话流与输入区（iOS `AssistantView` / Android `MainScreen` Chat / 鸿蒙 `ChatView`）、实时语音通话、音乐播放器、原生笔记编辑器、手机投屏。保留核心领域交互，但**返回/关闭、Sheet 档位、确认弹窗、轻提示、长按菜单、动效 Token** 必须遵守本规范。

---

## 2. Design Tokens（三端映射对照表）

### 2.1 语义色板与无边框层级
三端与 Web/Electron/扩展严格共用 `packages/design-tokens` 生成的同一套 4 主题预设（`default / porcelain / emerald / clay`）× 深浅模式（通过 `pnpm run generate:tokens` 生成，CI 执行 `pnpm run check:tokens`）：
- **层级铁律**：界面靠**背景色阶差**表达层级（`canvas/background` < `panel/surface` < `input/surfaceContainer`），禁止装饰性描边与重阴影。
- **统一主色与默认画布**：默认主题浅色画布 `#F2F4F7` / 面板 `#FFFFFF` / 主色 `#2F5EF6`（文字 `#224FE0`）；深色画布 `#14171C` / 面板 `#1B1F26` / 主色 `#6F91FF`（文字 `#A8BCFF`）。三端取消 `primary` 与 `chat.action` 双轨分叉。
- **跨主题共享语义状态色（全端 WCAG AA 校验）**：

| 语义角色 | iOS (`MobileTheme`) | Android (`XopcTheme` / `Local*`) | 鸿蒙 (`XopcThemeColors`) | Light / Dark 基准（WCAG AA 校验） |
| --- | --- | --- | --- | --- |
| 模态遮罩 | `scrim` | `LocalStatusColors.scrim` | `scrim` | `#61000000` (38%) / `#7A000000` (48%) |
| 警告底色 | `warningFill` | `LocalAttentionColors.fill` | `warningFill` | `#FFF2D2` / `#352C22` |
| 警告前景 | `warningForeground` | `LocalAttentionColors.foreground` | `warningForeground` | `#734600` / `#FFBC63` |
| 危险前景 / 柔底 | `danger` / `dangerSoft` | `error` / `LocalStatusColors.dangerSoft` | `danger` / `dangerSoft` | `#A12632` (`#FDECEC`) / `#FF8383` (`#382124`) |
| 成功前景 / 柔底 | `success` / `successSoft` | `LocalStatusColors.success` / `successSoft` | `success` / `successSoft` | `#176141` (`#E6F5EC`) / `#66D89A` (`#1A2F24`) |

### 2.2 空间栅格与圆角（`pt = dp = vp`）

| Token | 数值 (`pt / dp / vp`) | 用途 |
| --- | --- | --- |
| `PagePaddingX` | **16** | 所有标准页面的左右安全边距 |
| `SheetPaddingX` | **20** | Sheet 内容区左右内边距 |
| `CardPaddingCompact` / `CardPadding` | **14** / **16** | 紧凑 / 标准卡片内边距 |
| `ItemGap` / `GroupGap` / `SectionGap` | **8** / **12** / **24** | 列表项 / 表单与组内 / 分区间距 |
| `ButtonHeightSm` / `Md` / `Lg` | **36** / **44** / **48** | 全站按钮高度收敛为 3 档（最小热区 `44`） |
| `RadiusXs / Sm / Md / Lg / Composer / Pill` | **8 / 12 / 16 / 20 / 24 / 999** | 均经主题圆角缩放（`emerald ×0.8`, `clay ×1.2`）；iOS 统一 `.continuous` 曲率；三端输入容器统一 `24` |
| `IconHeader / IconRow / IconChevron` | **20 / 18 / 14** | 顶栏图标 / 行内图标 / 箭头尺寸 |
| `DisabledAlpha` | **0.42** | 全站统一禁用透明度 |

### 2.3 字阶与高频符号唯一映射

| 操作语义 | iOS (`SF Symbols`) | Android (`R.drawable.action_*`) | 鸿蒙 (`sys.symbol.*`) |
| --- | --- | --- | --- |
| 返回 | 系统返回 / `chevron.left` | `action_back` | `arrow_left` |
| 关闭 | `xmark` | `action_close` | `xmark` |
| 更多 / 溢出 | `ellipsis.circle` | `action_more` | `ellipsis_circle` |
| 搜索 | `magnifyingglass` | `action_search` | `magnifyingglass` |
| 新建 | `plus` | `action_add` | `plus` |

---

## 3. 导航、顶栏、多视图切换与搜索契约

- **顶层模块切换**（如进展/任务/项目，插件/技能/连接）：顶栏 `PageTitleMenu` + 横向分页（iOS `TabView.page` / Android `HorizontalPager` / 鸿蒙 `Swiper`）。
- **页内维度切换**（如全部/收件箱/归档，进行中/已完成）：`SegmentedTabs` + 横向分页 + 跟手指示器。
- **搜索契约**：统一在页面顶部展开/收起；放大镜图标严格单一语义，不再复用为技能市场入口。
- **主对话顶栏与底部上下文领口（三端统一）**：
  - **顶栏**：Personal Agent 与普通 Chat 保持**透明浮动顶栏**（状态栏安全区底垫 + 浮动 `panel` 圆形图标按钮 / 胶囊身份标题 pill，无整栏实底与分割线）；普通 Chat 保持单行布局（左返回/侧栏图标、中双行身份胶囊「主行标题 / 副行模型与思考档位」、右会话级图标），不再在顶栏悬挂第二行上下文条。
  - **底部 Composer 上下文领口（Context Collar）**：项目、分支/Worktree、任务状态、任务详情入口、桌面执行设备及草稿快捷配置统一收口于输入框正上方的嵌套托盘（外层 `input` 凹槽圆角 `26` → 内部芯片 `panel` / 进行中 `accentSoft` / 待处理 `warningFill` → 下半 `panel` 输入卡圆角 `24`）；软键盘弹起时自动折叠常规领口，仅保留待验收/受阻/离线等 `needsAttention` 警示。

---

## 4. 弹窗、半屏抽屉与菜单契约

### 4.1 Sheet 四档统一预设

| 档位 Preset | 高度规范 | 拖拽条 | 默认底色 | iOS (`MobileSheetPreset`) | Android (`XopcBottomSheet`) | 鸿蒙 (`xopcSheetOptions`) |
| --- | --- | --- | --- | --- | --- | --- |
| **`compact`** | 约 `45%` / `340pt` | 显示 | `panel / surface` | `[.height(340), .medium]` | `heightIn(max = 0.50f)` | `height: '45%', dragBar: true` |
| **`medium`** | 约 `70%` | 显示 | `panel / surface` | `[.fraction(0.72), .large]` | `heightIn(max = 0.72f)` | `height: '70%', dragBar: true` |
| **`large`** | 约 `88%` / `LARGE` | 显示 | `panel`（能力面板用 `canvas`） | `[.fraction(0.88), .large]` | `heightIn(max = 0.90f)` | `height: SheetSize.LARGE, dragBar: true` |
| **`immersive`** | `94%` | 隐藏 | `chat.canvas / panel` | `[.fraction(0.94)]` + `.hidden` | `fillMaxHeight(0.94f)` + `dragHandle = null` | `height: '94%', dragBar: false` |

### 4.2 确认弹窗与上下文/浮层菜单（焦点抬升风格）
- **确认弹窗铁律**：左取消（次要色）/ 右主操作（常规强调色、破坏性 `danger` + 具体动作动词）。
- **三端统一浮层与上下文菜单风格（禁止白底叠白底、禁止零遮罩零轮廓的裸浮层）**：
  - **景深与焦点分离**：所有长按上下文菜单与自定义浮层弹出时，底层页面/抽屉内容轻度模糊（Android 12+ `3dp` / iOS `2.5pt` / 鸿蒙 `4vp`）并叠加语义遮罩 `scrim`（`0.72` 透明系数）；长按目标项原地抬升（Spotlight Lift，微放大 `1.015×`、`RadiusSm` 圆角、`panel` 底色 + `0.5` 语义细轮廓，严格遵循 `reduceMotion`），使操作对象一目了然。
  - **菜单表面与分组**：统一使用语义 `panel / surface` 表面 + 主题缩放 `RadiusMd (16)` 圆角 + `0.5` 语义 `border / outlineVariant` 细轮廓；常规操作项高 `46`、条件强调项（如「标为已读」）用主题强调色；破坏性操作（「删除」）通过 `5` 高度的语义 `background / canvas / surface` 隔离带独立置底标红；禁用项采用 `0.42` 透明度并在行尾展示简洁原因胶囊（如「运行中」）。
  - **三端唯一共享载体（零 Legacy 裸 API）**：
    - **Android**：全站下拉/溢出菜单统一走 `XopcDropdownMenu`，自定义锚定浮层统一走 `XopcFloatingMenuPopup`，破坏性分隔带走 `XopcMenuDangerSeparator`（禁止裸 `DropdownMenu` 与已废弃的 `MoreCardMenu`）。
    - **iOS**：标准长按走原生 `.contextMenu`，自定义浮层（侧栏会话菜单 / 显示选项 / 更多页卡片菜单）统一复用 `MobileFloatingMenuScrim` + `.mobileFloatingMenuSurface()` + `MobileFloatingMenuDangerDivider`。
    - **鸿蒙**：所有 `.bindContextMenu` 强制走 `xopcContextMenuOptions`（内置原生 `MenuPreviewMode.IMAGE` 焦点抬升与模糊遮罩 + `HapticFeedbackMode.ENABLED` + `panel` / `RadiusMd`），自定义浮层统一复用 `xopcFloatingMenuTransition` + `xopcScrimTransition` + `0.5vp` `border`。
  - **多选态**：三端统一“顶栏计数 + 底部悬浮胶囊 `BatchActionBar`”。

---

## 5. 动效与触控/触觉反馈契约（三端同频）

| Token | 时长 | 标准曲线 | iOS (`MobileMotion.swift`) | Android (`XopcMotionTokens`) | 鸿蒙 (`motionTokens.ets`) |
| --- | --- | --- | --- | --- | --- |
| `Micro` | **140ms** | EaseOut | `.easeOut(duration: 0.14)` | `MicroMs = 140` | `XOPC_MOTION_MICRO_MS` |
| `Exit` | **180ms** | EaseIn / Standard | `.easeIn(duration: 0.18)` | `ExitMs = 180` | `XOPC_MOTION_EXIT_MS` |
| `Standard` | **220ms** | `CubicBezier(0.32, 0.72, 0, 1)` | `.timingCurve(0.32, 0.72, 0, 1, duration: 0.22)` | `StandardMs = 220` + `StandardEasing` | `XOPC_MOTION_STANDARD_MS` |
| `Pager` | **230ms** | EaseOut / Standard | `.easeOut(duration: 0.23)` | `PagerMs = 230` | `XOPC_MOTION_PAGER_MS` |
| `Emphasis` | **280ms** | 轻阻尼弹簧 | `.spring(response: 0.28, dampingFraction: 0.86)` | `EmphasisMs = 280` | `XOPC_MOTION_EMPHASIS_MS` |
| `Skeleton` | **1200ms** | 往复呼吸 | `repeatForever(autoreverses: true)` | `SkeletonMs = 1200` | `XOPC_MOTION_SKELETON_MS` |

### 5.1 触觉反馈克制白名单（三端统一）

遵循 **Calm Intelligence（克制智能）** 原则：**全站单击按钮零震动**，仅在 **4 类「手指按住/盲滑」物理手势** 触发极轻脆触觉（以及 Space `device.haptics` 桥接与系统推送通知）：

- **仅允许触发的 4 个物理手势（统一轻脆档位）**：
  1. **长按呼出上下文菜单**：消息、会话、功能卡片、底栏 Tab 长按呼出菜单（iOS `.light` / `intensity: 0.7`，Android `GestureThresholdActivate`，鸿蒙 `HapticFeedbackMode.ENABLED` / 10ms）。
  2. **消息滑动引用过阈值（1 次）**：iOS `.light (0.7)`，Android `EFFECT_TICK` / 12ms，鸿蒙 `haptic.effect.sharp (70)` / 12ms。
  3. **未读红点拉过消除阈值（仅 1 次）**：仅在拉过阈值时轻震一次，松手消除不再二次震动。
  4. **按住说话开录 / 拖拽排序长按抓起（进入按住态 1 次）**：仅在进入按住/抓起态轻震一次；切区、换位、松手放下均不再重复震动。
- **扩展桥接与系统通知**：Space 原生桥接 `device.haptics`（由子应用按需调用）、系统推送通知震动。
- **全面禁止触发（零震动）**：所有单击按钮（含底栏切页、`SegmentedTabs`、设置项、`Switch`、发送、停止生成、复制、挂断语音通话、工具审批、浏览器接管/交还/停止、破坏性确认弹窗、下拉刷新、展开折叠、图片/语音常规操作等）。

---

## 6. 三端自动化架构守卫（CI 防回退）
- **鸿蒙**：`apps/mobile-harmony/tests/uiInteractionConsistency.test.ts`
- **Android**：`apps/mobile-android/app/src/test/java/ai/xopc/mobile/ui/main/UiArchitectureGuardTest.kt`
- **iOS**：`apps/mobile-ios/XopcMobileTests/UIArchitectureGuardTests.swift`

四条跨端共同红线：
1. **色值守卫**：禁止视图层新增业务硬编码 Hex / `Color(0x)`；
2. **动效守卫**：禁止绕过 `reduceMotion` 的裸动画与散落硬编码切页时长；
3. **弹窗/菜单守卫**：强制使用各端统一 Sheet 预设与 ConfirmDialog，禁止散落遗留弹窗 API；
4. **符号与主题守卫**：统一溢出图标（禁止 `dot_grid_1x2` / `Text("⋯")`），iOS Feature 视图强制接入 `mobileTheme`。
