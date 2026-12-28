# xopc 的 CI 与五端发版提速方案

2026-12-28 · 以远端 main 的 [bd3e31c4](https://github.com/xopcai/xopc/tree/bd3e31c43bc5da1fbac1f926801cfc364e85dcdf) 为准。本文是复盘与实施建议，未调整线上工作流、权限或发布配置。下文时间为北京时间，时长按「时:分:秒」或「分:秒」表示。

## 决策摘要

优先做三件事。让无人接单的候选在两分钟内恢复调度，把 iOS 模拟器验证提前到开发阶段，再验证鸿蒙官方 Linux 工具链，等价性通过后迁出共享 Mac 队列。保留 GitHub 托管的正式发布、签名校验与商店回执。先用这台 Mac 做隔离预检，拿到对照数据后再决定是否需要专用 Mac。

**从最终提交首次启动候选到五端分发完成，13 批的中位数是 1 小时 25 分 19 秒。** 其中候选准备的中位数为 1:11:42，发布阶段为 14:53。按批次相加，准备占总时长的 88.3%。发布窗口 12/13 在 25 分钟内完成，唯一超出的是 0.0.597 的鸿蒙重试。把全部精力投到打标签后的流程，无法解决发版慢的主要问题。

| 指标 | P50 | P90 | 最长 |
|---|---:|---:|---:|
| 候选准备 | 1:11:42 | 5:50:05 | 9:10:01 |
| 发布窗口 | 0:14:53 | 0:24:31 | 0:25:50 |
| 最终 SHA 至五端完成 | 1:25:19 | 6:06:02 | 9:26:19 |

分位数按各列独立计算。样本只有 13 批，P90 为第二慢一批。准备时间不含此前换 SHA 的返工。最新一版从首次候选到最后发布实际经过 **3:06:30**。

- **调度和重试决定最坏体验。** 13 批中有 11 批的最终提交在准备期间遇到过 GitHub 明确标注的 macOS 无人接单。最慢一批有 7 小时 23 分 42 秒处于两次尝试之间，没有候选任务执行。解决这段空档比改打包参数更有效。
- **稳定时 iOS 决定准备时间。** 最新 iOS 用时 99 分钟，其中 Mac 真正工作 46:59。模拟器与签名归档占这 46:59 的 90%。Electron 同批 44:37，iOS 一旦加速，Electron 可能成为下一个瓶颈。
- **日常 CI 最紧迫的是恢复可信的结果。** main 的 121 次 CI 中 19 成功、66 失败、36 取消。从 12 月 26 日 08:00 起，44 次未取消的 CI 全失败且都包含架构检查失败。最近三个发布 SHA 的 CI 均失败。不能拿候选成功替代主线质量判断。
- **节省机器时间与缩短等待分开验收。** 这一周主 CI 约用 52 小时，候选约用 73 小时。取消的主 CI 和候选在取消前分别已用约 9.3 和 26.7 小时。并行时间不能直接从发版总耗时中扣除。

## 一、从改代码到用户可用

### 日常 CI 与辅助流程

仓库共有 21 份工作流。表内为此次窗口内的触发次数和最终结论，顺序为成功 / 失败 / 取消。P50 和 P90 仅含成功或失败的运行，单位为分:秒。失败早退会压低这两个数。历史样本跨多版配置，触发说明按当前代码。

| 工作流（省略 .yml） | 次数及结论 | P50 / P90 | 当前入口、依赖与输出 |
|---|---:|---:|---|
| ci | 121 · 19/66/36 | 7:30 / 9:01 | main、master 推送和 PR、手动。按 ref 取消旧运行。Lint、类型和 CLI 导入串行完成后才构建和测启动。架构、React Doctor、测试四分片与其并行，Test 汇总分片。 |
| test-suite | 被调用 | 计入调用方 | CI 与 npm 共用。每片 Ubuntu 24.04，两名 Vitest worker，安装依赖、Node 构建、PTY、FFmpeg、Chromium、全套测试和报告。 |
| mobile-ios-ci | 56 · 15/33/8 | 15:04 / 30:44 | 路径触发或手动。Linux 判定是否需原生检查，Mac 做格式、Lint、Rust、工程生成、模拟器测试，成功结果可供发版复用。 |
| mobile-android-ci | 48 · 33/7/8 | 8:36 / 10:32 | 路径触发或手动。Linux 上 JDK 17、SDK/NDK、Rust、Gradle 单测及 debug、androidTest、Beta 构建。 |
| mobile-harmony-ci，推送 | 88 · 23/47/18 | 3:29 / 19:08 | src 等路径触发 Linux 契约、类型与测试。PR 不进带凭证的原生构建。main 按原生输入决定是否跑 SDK、Rust、Hvigor 和 HAP/APP。另有手动验证和发布。 |
| skills-test | 53 · 6/47/0 | 10:45 / 18:32 | 路径、手动、每周。当前分支和 PR 跑 Linux/Windows，每周补 Mac，另做安全、格式、依赖检查与汇总。历史有 27 次由发布标签触发，当前限定 branches，勿按旧配置估计收益。 |
| coder-evals / coder-evals-live | 21 · 13/8/0，另 0 | 4:02 / 16:55 | 前者路径、每周或手动，控制面矩阵与 smoke 并行。Mac 仅每周或手动。后者手动运行真实评测。 |
| docs | 18 · 15/3/0 | 1:09 / 1:34 | main 文档变更或手动，VitePress 后部署 Pages。 |
| cloud-cell-image | 37 · 35/2/0 | 4:26 / 5:13 | main 相关路径或手动，Buildx 直接写 Cloud Cell 的 amd64 SHA 标签和 latest，独立于正式双架构镜像。 |
| windows-signpath-readiness | 7 · 0/7/0 | 15:51 / 17:47 | Windows 相关路径或手动，x64/arm64 安装、升级和卸载验收。 |
| npm-publish-extension-ui-sdk | 13 · 13/0/0 | 0:51 / 0:58 | SDK 清单变更或手动，先判断版本变化，再决定是否发布。运行成功不等于发布新版本。 |
| mobile-harmony-agc-check | 0 | — | 手动检查 AGC 元数据。 |
| issue-triage / labeler / stale-issues | 0 / 0 / 1 | — | Issue 分类、PR 标签、定时或手动处理长期无活动事项，未接入发版依赖。 |

### 正式发版与恢复路径

1. **锁定输入。** 在干净工作树准备 npm/Electron、Android/iOS、鸿蒙三组版本与构建号，提交生成的 Xcode 工程，推到 main。按远端完整 SHA 传入 expected_sha。常规推送同时可能触发上表多条工作流，版本提交也会放大负载。
2. **准备候选。** release-candidate 共 78 次，32/10/36，23 次有重试。默认 all 由 source 校验 main 和计划。npm、Android 与三个公共检查并行，iOS、鸿蒙、Electron 等公共检查完成后启动。另一路把五个平台单独派发，同一 SHA 的成功结果交给 all 组装。单平台不会跑公共检查，最终 all 仍须通过 lint、React Doctor、mobile:test:stream。不能直接拿单平台 ID 发版。
3. **固定产物。** scripts/import-release-candidates.mjs 校验仓库、分支、工作流、平台、成功状态与 SHA。按 ID 下载再上传，保留 14 天。scripts/release-candidate.mjs 要求 10 个指定名称各有唯一未过期产物。当前名称和归属校验不能替代逐文件内容验证。
4. **批准发布。** scripts/release-batch.mjs 先 dry run，再由授权执行者确认执行。三个带候选标记的附注标签一次原子推送。v* 启动 npm/GHCR 和 Electron，mobile-android-v* 与 mobile-ios-v* 分别启动 Android 和 iOS，鸿蒙以同一 SHA 单独派发 internal。推标签与鸿蒙派发之间仍可能中断。[GitHub 对批量标签事件的限制](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#push)也意味着不能直接加第四个标签。
5. **核验分发。** 下面五条同时推进。商店接收、审核通过、测试者实际可安装分别记录。独立发版或没有候选标记的标签可能走完整构建路径，耗时不能套用准备好的候选。

| 工作流 | 候选阶段 | 触发发布后 | 样本 |
|---|---|---|---|
| npm-publish | 预检后并行跑四片测试与带声明的构建、技能回归、打包、干净安装和启动 | 复核 tgz 后 OIDC 发布，等公网版本、dist-tag、完整性和字节。amd64/arm64 镜像按 digest 构建和冒烟，与 npm 并行，正式 manifest 等二者通过 | 13 次均成功，P50 14:46 |
| electron-build | Linux 共享 Gateway/Web，Mac 一机打双架构并公证，Windows、Linux 各两种架构 | 汇集五份产物，校验目标、合并 Windows 更新清单、上传 GitHub Release 并比对摘要 | 13 次全成功，P50 3:42 |
| mobile-android-release | 测试、Production APK/AAB 与 Beta APK 签名及证书检查 | 下载两个产物发 GitHub Release | 13 次全成功，历史 P50 9:21，最近两次 0:54、0:58 |
| mobile-ios-testflight | 查已有模拟器证据，缺失就测试，签名、归档、验证并加密 IPA | Linux 校验并用 Build Uploads API 上传 TestFlight，保留回执 | 标签 12 成功、1 失败，另有 4 次手动运行 |
| mobile-harmony-ci，批次 | 主机检查后默认 macos-15 构建、签名并加密 APP，可验证 Linux | Linux 解密校验，上传、解析、绑定测试组、提交并读取 AGC 结果 | 13 次均最终成功，含一次重试 |

## 二、按批次还原关键路径

| 版本及候选入口 | 最终 SHA | 准备 | 待触发 | 发布 | 合计 | 最后完成 |
|---|---|---:|---:|---:|---:|---|
| [v0.0.606](https://github.com/xopcai/xopc/actions/runs/52228041873) | bd3e31c4 | 1:41:23 | 0:01:11 | 0:14:00 | 1:56:34 | [npm/GHCR](https://github.com/xopcai/xopc/actions/runs/52228430897) |
| [v0.0.605](https://github.com/xopcai/xopc/actions/runs/52128283462) | 211d8b27 | 1:03:55 | 0:01:07 | 0:12:56 | 1:17:58 | [npm/GHCR](https://github.com/xopcai/xopc/actions/runs/52128694087) |
| [v0.0.604](https://github.com/xopcai/xopc/actions/runs/52031645045) | 65630548 | 1:11:42 | 0:00:47 | 0:12:50 | 1:25:19 | [npm/GHCR](https://github.com/xopcai/xopc/actions/runs/52039537017) |
| [v0.0.603](https://github.com/xopcai/xopc/actions/runs/51801141790) | 1ad75daf | 1:31:51 | 0:01:02 | 0:13:32 | 1:46:25 | [npm/GHCR](https://github.com/xopcai/xopc/actions/runs/51812636167) |
| [v0.0.602](https://github.com/xopcai/xopc/actions/runs/51768827769) | f6971c4f | 0:59:02 | 0:01:02 | 0:14:31 | 1:14:35 | [npm/GHCR](https://github.com/xopcai/xopc/actions/runs/51776225071) |
| [v0.0.601](https://github.com/xopcai/xopc/actions/runs/51729509115) † | 1cbe5cb6 | 1:06:47 | 0:01:11 | 0:15:41 | 1:23:39 | [npm/GHCR](https://github.com/xopcai/xopc/actions/runs/51738113093) |
| [v0.0.600](https://github.com/xopcai/xopc/actions/runs/51645301012) | 5141b661 | 5:50:05 | 0:01:11 | 0:14:46 | 6:06:02 | [npm/GHCR](https://github.com/xopcai/xopc/actions/runs/51694102573) |
| [v0.0.599](https://github.com/xopcai/xopc/actions/runs/51483742833) | 9e2acd47 | 2:35:38 | 0:00:55 | 0:24:31 | 3:01:04 | [iOS](https://github.com/xopcai/xopc/actions/runs/51506936403) |
| [v0.0.598](https://github.com/xopcai/xopc/actions/runs/51110436039) | 0720b18f | 1:42:52 | 0:01:12 | 0:14:53 | 1:58:57 | [npm/GHCR](https://github.com/xopcai/xopc/actions/runs/51133480551) |
| [v0.0.597](https://github.com/xopcai/xopc/actions/runs/51067843031) | db8bbe5b | 0:57:01 | 0:01:12 | 0:25:50 | 1:24:03 | [鸿蒙](https://github.com/xopcai/xopc/actions/runs/51080204340) |
| [v0.0.596](https://github.com/xopcai/xopc/actions/runs/50946601587) | a1eb149f | 0:24:08 | 0:00:48 | 0:18:49 | 0:43:45 | [npm/GHCR](https://github.com/xopcai/xopc/actions/runs/50950414100) |
| [v0.0.595](https://github.com/xopcai/xopc/actions/runs/50825768399) | 5bf03b78 | 9:10:01 | 0:01:23 | 0:14:55 | 9:26:19 | [npm/GHCR](https://github.com/xopcai/xopc/actions/runs/50930199195) |
| [v0.0.594](https://github.com/xopcai/xopc/actions/runs/50713928556) | bbde0c30 | 0:28:07 | 0:00:43 | 0:18:01 | 0:46:51 | [npm/GHCR](https://github.com/xopcai/xopc/actions/runs/50717210613) |

† 0.0.601 的 [iOS 标签运行失败](https://github.com/xopcai/xopc/actions/runs/51738113154)，[独立恢复作业](https://github.com/xopcai/xopc/actions/runs/51738666011/job/159944338457)复用了同一候选 51729509115、原 SHA 和 0.0.236 的 IPA，14:21:27 成功，早于该批 npm 完成。计时含该恢复。其余 12 批原始五条工作流均最终成功，含原 run 内重试。

[0.0.595 的候选](https://github.com/xopcai/xopc/actions/runs/50825768399)里 Electron Mac 连续三次无人接单。第三次结束到第四次开始相隔 7:23:42。[0.0.600 的候选](https://github.com/xopcai/xopc/actions/runs/51645301012)第一轮结束到第二轮开始相隔 4:44:01。这些时间可能含主动暂停，API 无法证明原因。相反，[0.0.598](https://github.com/xopcai/xopc/actions/runs/51110436039)的四次重试间隔都不超过 83 秒，但仍用了 1:42:52 才准备好。**快速重试与独立备用容量都需要。**

### 0.0.606 的时间线

- 10:09:31 开始准备[第一个 SHA](https://github.com/xopcai/xopc/actions/runs/52207366340)。鸿蒙来源校验失败，此后出现 [ArkTS 编译失败](https://github.com/xopcai/xopc/actions/runs/52207833075/job/161452357842)及 [iOS 两次未接单](https://github.com/xopcai/xopc/actions/runs/52211885043)。四个 SHA 共 20 次单平台派发加一次组装。前三个 SHA 的候选累计使用约 248 个执行分钟。只看最终 SHA 会少算 1:09:56。
- 11:19:27 同时发起最终五条候选。[Android](https://github.com/xopcai/xopc/actions/runs/52215989686) 3:39，[npm](https://github.com/xopcai/xopc/actions/runs/52215990417) 8:42，[鸿蒙](https://github.com/xopcai/xopc/actions/runs/52215989718) 14:56，[Electron](https://github.com/xopcai/xopc/actions/runs/52215989672) 44:37，[iOS](https://github.com/xopcai/xopc/actions/runs/52215990548) 99:00。五条耗时取最大值。
- 12:58:27 iOS 完成。25 秒后开始[组装候选](https://github.com/xopcai/xopc/actions/runs/52228041873)，1:58 完成。最迟导入的产物在 13:00:01 已就绪，lint 到 13:00:49 才结束。消除二次上传可减少带宽，但这次不会直接缩短等待。
- 13:02:01 标签触发，2 秒后鸿蒙派发。Android 与 iOS 各 58 秒，Electron 2:44，鸿蒙 2:45。[npm/GHCR](https://github.com/xopcai/xopc/actions/runs/52228430897) 最晚结束。13:03:03 发布作业成功，13:07:22 双架构构建及冒烟均完成，13:15:35 公网验证通过，13:16:01 manifest 完成。发布正好 14:00，最终 SHA 总耗时 1:56:34。

| iOS 阶段 | 用时 | 证据与决策 |
|---|---:|---|
| source 和 prepare | 0:48 | 校验输入与查证测试 |
| 首次 Mac 未接单 | 15:02 | [无 runner、无步骤，注释确认](https://github.com/xopcai/xopc/actions/runs/52215990548/job/161470914409) |
| 下一尝试创建前 | 31:06 | 11:35:17 至 12:06:23，应记录自动恢复状态和主动暂停原因 |
| 第二次排队 | 5:04 | 12:11:27 开始执行 |
| 模拟器测试步骤 | 16:38 | [作业日志](https://github.com/xopcai/xopc/actions/runs/52215990548/job/161488736747)显示 XCTest 共 36 项，跳过 3 项，套件仅 7.35 秒。其余含模拟器、解析、编译、运行器和收尾，尚无逐项独占时间 |
| 归档与导出 | 25:52 | 日志中 archive 成功至 export 成功仅约 15 秒，应先拆分测量 Release 编译、链接与脚本阶段 |
| 其他与收尾 | 4:30 | 包括工程生成、签名准备、缓存和上传等，含工作流结束约 1 秒 |
| 总计 | 99:00 | 成功 Mac 作业 46:59，前四项已占 52 分钟 |

**情景计算，非承诺。** 保持第二次排队和构建完全不变，若把 31:06 空档控制到 2:00，iOS 约 69:54。再命中合格的模拟器证据并省掉 16:38，约 53:16。如首次即可获得同等机器并排队 5:04，且已有证据，iOS 约 36:14，此时同批 Electron 的 44:37 会主导准备时间。不能将并行节省直接相加。

## 三、根因、证据与改法

### 1. 排队必须按作业与尝试统计

对所有未实际执行的 Mac 作业逐条查 Check Run 注释。只有明确标注 hosted runner 未接单才记为容量问题，主动取消、并发替换、跳过、只出现容量提醒均不计。以下排队为实际接单作业的 created_at 到 started_at，含调度开销。未接单作业单列，不能把零步骤的整个等待期当成构建。

| 池 | 实际执行数 | 接单前 P50 / P90 | 明确未接单 |
|---|---:|---:|---:|
| macos-26 | 93 | 1:14 / 10:05 | 49 |
| macos-latest | 73 | 0:34 / 10:04 | 39 |
| macos-15 | 48 | 2:52 / 10:05 | 35 |
| 候选全部 Mac，以上子集 | 116 | 2:30 / 10:05 | 69，涉及 24 次候选运行 |
| ubuntu-latest | 1,855 | 0:07 / 0:36 | 未做注释普查 |
| windows-latest | 132 | 0:03 / 0:36 | 未做注释普查 |

另有 1 个 macos-26-intel 实际执行。全部 449 条 Mac 作业记录中，215 条实际执行，123 条明确无人接单，其余 111 条未执行且未按此类归因。无人接单的等待中位数为 15:02。不同标签有共同的尾部延迟，样本用途和时段也不同，不能推断某个别名有独立容量。把 90 分钟的 build timeout 调大无法解决这类问题。

当前 scripts/release-batch-report.mjs 的 describeRun 取首次 job 开始至末次结束，首个 Linux job 一启动，后续 Mac 排队及重试间隔都会进入 execution。组装型候选还看不到前置五条单平台构建。建议保留现有字段兼容旧调用者，新增批次起点、每次尝试、实际接单、无人接单、主动暂停、分片最慢项和最长依赖路径。把独立补发的 recovery_tag、源 SHA、原候选 ID、回执纳入同一批次。当前状态查询对 iOS 优先找标签 push，单独恢复成功可能还显示旧失败。

### 2. 主线质量问题与资源重复

**应把便宜的检查放到昂贵构建之前。** 本期 78 条候选运行中有 55 条的 SHA 没有进入这 13 个发布批次，累计占用约 2,749 个执行分钟。这也含试验、验证和必要的失败反馈，不能全部计为浪费。以 606 为例，先做一次 Linux 预检，覆盖五端版本、候选输入解析、鸿蒙来源校验分支和跨工作流的调用契约。通过后按同一 SHA 发五条独立候选，公共长检查可继续并行。遇到改代码必须换 SHA 时，只复用已证实输入等价的测试或依赖缓存，签名成品仍绑定原 SHA。

- **主 CI。** 66 次失败中，57 次出现过架构失败，20 次最终仅这一项失败。44 次最终尝试有 Run tests 失败，20 次有 Type Check 失败，彼此重叠。[最新架构日志](https://github.com/xopcai/xopc/actions/runs/52215965520/job/161470517561)有 50 条违规，含 no-circular，实际规则为 error。先按依赖环分组、提取共同类型或注入依赖，修正过时注释。老问题列出负责人和截止日期，未处理前对新增违规单独阻断，保留全部报告。分支保护接口返回未保护，main 生效规则列表为空。应先恢复稳定，再将审核过的必要检查纳入候选发标门槛。
- **分片。** 85 次有结论的 CI 中 79 次最后结束的是 Test 汇总。成功作业的 checkout 通常 5 秒、安装依赖 9 秒、Run tests 4:50。四片测试 P90 依次 5:53、6:14、7:15、5:50。先从已有 JUnit/JSON 取每文件近十次耗时，按历史中位数由长到短轮流放入当前总时长最短的分片，校验文件不漏不重，再试四片与六片。保留原生 PTY、浏览器和子进程测试。[PowerShell 用例](https://github.com/xopcai/xopc/actions/runs/52211843332/job/161457335282)曾触及 5 秒限时，应分离进程启动和断言并记录资源，避免全局放宽超时。
- **重复测试。** 最新同 SHA 主 CI 的四片占 26:56 个执行分钟，npm 候选四片再占 25:42。可先让 npm 构建并行，候选只等可信 main 的四片结果。核验仓库、事件、精确 SHA、工作流版本、Node、锁文件、四片及 Test 均成功。CI 在运行时设有限等待，缺失或取消则补跑，明确失败必须处理。独立检查架构、类型、构建和安全状态。验收指标是节省约 26 个 Linux 执行分钟，不能把它算作 iOS 关键路径的缩短。
- **Skills。** 47 次失败中 45 次在安全审计步骤失败。[一份日志](https://github.com/xopcai/xopc/actions/runs/52207336544/job/161442791955)显示生产依赖审计有 4 项 high，应核对依赖路径并更新锁文件。格式、审计、依赖三项各自 build:ci，窗口内成功构建步骤累计约 267 分钟。验证哪些命令可直接运行源码，其余共用一次 Linux 构建。每周 schedule 跳过 security-audit，但 report 要求其为 success，需只在该事件允许预期的 skipped，增加独立审计覆盖，禁止把 failure 视作通过。
- **移动与桌面。** iOS CI 33 次失败包括 16 次格式、2 次 SwiftLint、1 次测试、14 次未接单。鸿蒙推送 47 次失败中 30 次 host-only 失败、15 次未接单，另两次是工具下载和原生构建。[主题色断言](https://github.com/xopcai/xopc/actions/runs/52107606277/job/161122916230)在三份抽样日志中重复。[Windows 验收](https://github.com/xopcai/xopc/actions/runs/52060012328/job/160970651002)出现卸载后快捷方式残留。先复现具体断言，禁止当成基础设施错误盲重试。
- **文档与旁路发布。** [Pages 构建](https://github.com/xopcai/xopc/actions/runs/52215965533/job/161470516474)的死链来自 docs/release-batch.md 引用文档树外的鸿蒙指南，可改为仓库绝对链接。Cloud Cell 目前每次推送直接更新 latest，建议先写不可变 SHA 标签，再串行核对 main 最新 SHA 后提升 latest，避免旧构建覆盖新构建。

### 3. iOS 证据、缓存和依赖网络

[此前的 main 验证](https://github.com/xopcai/xopc/actions/runs/52207336448)在 10:40:29 已完成模拟器测试。对 e0d35f3f 与 bd3e31c4 做 git diff，仅鸿蒙工作流、鸿蒙业务文件、TestFlight 工作流及发版说明变更。TestFlight 仅改变 runner 表达式。实际调用 canReuseIosTests，原提交对自身为 true，对其后三个候选 SHA 均为 false。原因是 scripts/apps/mobile-native/native-ci-scope.mjs 还会保守拒绝未列为无关的路径。查询器只看最近 10 次成功运行，准备时取 64 层历史，找不到合格证据则重测。这次有机会回收 16:38。

- 先为输入比较增加结构化的拒绝原因和回归用例。纯鸿蒙工作流变动可列为已验证无关。iOS 工作流、SDK、测试命令和未知输入仍需验证。建立依赖清单，包括 Swift、生成工程输入、Rust、SwiftPM 锁、共享包、测试 Action、Xcode build、SDK、模拟器运行时、架构和启动参数。切换 runner 前先验证工具链等价。保留祖先关系、可信 main 实际 quality 成功和有效期校验。按指纹定位证据后再回查原始作业，杜绝用跳过的绿色工作流替代测试。
- 保留现有 SwiftPM 和 Rust 缓存、设备专用 XCFramework 与 Linux 上传。先保存 xcresult、构建时间摘要、包解析、Swift 编译、链接、签名分段时间，再试同工具链预构建不变的原生依赖。无证据且只有一个 Mac 可用时继续串行。有独立容量才试模拟器与归档并行，二者全部通过才接收 IPA。
- 缓存快照有 90 项，约 10.65 GB（十进制）。按键名前缀统计 Rust 3.30、Gradle 2.67、BuildKit 2.24、Node 1.41、SwiftPM 1.04 GB，未见 harmony-tools 键。仓库容量上限接口返回 402，无法确认自定义配额，也没有证据证明发生了驱逐。先记录命中、恢复、保存耗时及七日增长，比较 Cloud Cell 的 GHA 缓存与独立 registry 缓存，正式双架构镜像已用 registry。避免直接清空缓存或缓存证书、钥匙串与明文签名包。[GitHub 缓存说明](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching)
- 鸿蒙已有可选加密 SDK 缓存，实际发生过 [HTTP 503](https://github.com/xopcai/xopc/actions/runs/52207815473/job/161445790887)。验证密钥是否已配置、恢复后仍校验官方摘要，许可允许时再做受控只读镜像。[Android 失败](https://github.com/xopcai/xopc/actions/runs/52207833747/job/161444649295)包含 AAR 下载失败。区分上游暂时不可用和依赖锁错误，只对前者重试。Git checkout 和 pnpm 安装中位数都很短，没有依据把换 Git 托管列为第一优先。

### 4. 发布后的外部等待

13 批中 11 批最后结束的是 npm/GHCR。13 次公开校验步骤的中位数为 11:12，最新一批为 [12:11](https://github.com/xopcai/xopc/actions/runs/52228430897/job/161510798150)。 [0.0.605 日志](https://github.com/xopcai/xopc/actions/runs/52128694087/job/161190506020)显示 npm 公开端点持续返回 404，最终可见。仅能确认公网可见性延迟，无法从此证明上游内部具体原因。Docker 并行完成后仍需等待 npm 验证，提前搬走镜像构建对这些批次帮助有限。

把「已提交」「公网可见且摘要一致」「双架构 manifest 已发布」分开展示。保留 scripts/verify-npm-publication.mjs 的校验。将 404、限流、短暂 5xx 和标签传播延迟与来源异常、摘要不符等永久错误分开，后者立即停止并调查。当前所有异常都可能轮询 25 分钟。把等待放到外部观察器只能节省 runner 占用，不能让 npm 提前可见。维持原有五端口径，不能提前标绿。

## 四、实施顺序与回退

以下为建议预算，按单个小组推进估计，耗时目标需灰度验证。所有阶段沿用版本、SHA、签名、测试和商店检查。没有把减少检查当作提速收益。

| 顺序与负责人 | 交付内容 | 验收与回退 |
|---|---|---|
| P0，1–2 天，发布维护者 | 扩展 release-batch-report，持久化五条来源 run、attempt、job、阶段时间、产物 ID 与摘要、标签、商店回执。用已有 13 批回放。并行启动只读观察器 | 还原 606 的 99 分钟和两次 Mac 未接单，能区分暂停、复用、失败、已提交、可安装。先只报告，无写权限 |
| P0，2–3 天，发布维护者 | 同 SHA 单平台并发，自动汇集到 all。只对有明确未接单注释且零步骤的候选自动恢复。增加每批暂停、撤销与重试预算 | 先模拟 595、598、600、606，再灰度 3 个非发布候选。故障结束至下一尝试 P90 ≤ 2 分钟，重复写入为零。关闭恢复开关即可回到人工同版恢复 |
| P0，并行，核心及各端维护者 | 修架构环、Swift 格式、安全审计和定时汇总、鸿蒙断言、Windows 卸载、文档死链。版本提交前在可信临时检出先跑快检 | 连续 20 个非取消主 CI ≥ 90% 通过。安全失败不豁免。按模块独立回退，不关闭检查 |
| P1，第 1 周，iOS 与平台工程 | 测试指纹及拒绝原因、主线预热、同 SHA 测试结果复用、分片均衡。生成变更清单供所有 lane 共用 | 先影子比对 20 次，任何误复用立即停用。等价 iOS 输入命中率 ≥ 80%，主 CI P90 目标从 9:01 降到 7:00。缺失证据执行全量 |
| P1，第 1–2 周，鸿蒙与桌面 | 现有 native_runner=linux、release_channel=verify 验证官方 Linux SDK 和签名链。Electron 量化两架构编译与公证耗时 | 同 SHA 冷热各跑对照，连续 5 次通过，核对 bundle、证书、版本、架构、安装与 AGC 校验再调整默认值。失败恢复 macos-15。Electron 保留双架构公证 |
| P2，第 2–4 周，基础设施 | 对照标准 Mac、可用的独立托管 Mac、本地隔离构建。保留 Linux 发布控制面。先做失败接管演练，再决定付费容量 | 每方案至少 10 次同输入样本，记录等待、执行、失败、每次成功成本。目标为候选 Mac 接单 P90 ≤ 3 分钟，未接单率低于 5%。无收益则撤回备用池 |

**批次验收**采用最近 20 个发版意图滚动统计，按起始版本与最终 SHA 同时记时，保留失败和取消分母。先争取最终 SHA 至候选就绪 P50 ≤ 45 分钟、P90 ≤ 75 分钟。触发发布至五端完成 P90 ≤ 20 分钟，25 分钟达标率 ≥ 95%。最终 SHA 到五端完成另设 P50 ≤ 65 分钟、P90 ≤ 95 分钟，直接量测，不能用分位数相加代替。没有预热的冷启动、含改代码的意图周期、商店审核单列。若每日发布一次，按实测减少的等待分钟与人员干预次数评估备用容量价值。

### 建议的执行架构

| 层次 | 主执行位置 | 备用与失效处理 |
|---|---|---|
| 版本、候选状态与恢复 | 独立 Linux 观察器加持久存储，订阅事件并周期核对 API | 观察器故障仍能用原批次脚本查状态和恢复。主动暂停优先于自动恢复 |
| 代码检查与构建 | Linux 承担 JS、Android、容器和已验证的鸿蒙，Windows 保留原生双架构 | 本机对可信提交做快检。没有兼容原生环境时仅延后受影响平台 |
| Apple 原生构建 | GitHub 托管 Mac 保留主路径，验证独立容量后设置备用 | 本机隔离预检，专用 Mac 或私有临时 VM 通过对照与来源校验后才能提供正式制品 |
| 发布与回执 | 受保护的托管发布工作流按不可变清单分发 | 每平台单独记录提交、验证和外部状态。网络恢复后只补缺失操作 |

不建议先整体搬迁至另一套 CI。可以先把构建、验证命令抽成可在本地与不同 CI 调用的仓库脚本，工作流只处理权限、调度、产物与回执。只有在备用算力已验证且 GitHub 控制面中断仍频繁阻断准备时，再试独立构建调度和制品存储。GitHub Releases、GHCR 和当前的 npm 授权仍是对外依赖。

### 恢复控制器的边界

- 每批以仓库、SHA、版本组和平台做唯一键。记录期望状态、当前 run ID 和 attempt，使用独占租约并在每次操作前重读远端。主控可放在独立小型 Linux 服务，本机仅作备用观察端，两者不能同时写。先只读，后续仅赋予受限 GitHub App 必需的 Actions 权限，签名、推标签和商店写入不交给观察器。
- 排队 3 分钟提示，5 分钟检查经验证的备用池与工具链。当前在途 job 不可改标签。只有确认任务已终止、未执行、未暂停时才在原 run 上重试一次。再次失败可在同 SHA、受信配置下重派一个备用平台候选，最多再试一次。新派发须显式核验 expected_sha，main 移动时停止，保留已成功平台。候选仍在运行时禁止并发抢发。避免把手动取消当故障复活。
- 优先用现有单平台入口，避免整轮候选等待最慢平台后才允许修复。检查被调用工作流的并发组也按 main、平台或标签串行，部分跨 SHA 共用。GitHub 默认同组新 pending 可以取代旧 pending，cancel-in-progress=false 仍需显式排队与幂等控制。[并发规则](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)
- Git/API 读操作设置独立超时与总预算。只对连接失败、429 和可恢复 5xx 做带抖动退避，遵守 Retry-After。优先浅检出精确 SHA，React Doctor 只在 PR 拉取所需基线，主线全扫描无需无限历史。准备可信 Git 镜像、锁文件依赖与按摘要保存的加密候选副本，定期验证可恢复性。认证错误、完整性不符、测试或编译失败立即停止相关环节。

| 事故 | 先核实 | 可恢复动作 |
|---|---|---|
| 原子 push 返回不明、网络中断 | 查远端三个附注标签及指向的 commit、候选标记 | 全无才允许原授权流程重试。全部一致则只补未触发项。部分存在或冲突停机，不删标签、不强推 |
| 已有标签，某条工作流未出现 | 等待事件可见后按 tag、SHA、workflow 查询。先排除处理中 | 已存在只恢复失败 job。鸿蒙可从同候选恢复。Android 正式 release 条件要求 push，先补受保护的已有标签恢复入口，不能假定手动 dispatch 就能发布 |
| npm、GHCR 或 GitHub Release 写入超时 | 查询版本、tarball 摘要、镜像 manifest、资产 digest 与签名 | 已一致则补验证，缺失只补对应项，冲突交人工。禁止重发同版、覆盖新 latest 或重建全部平台 |
| Apple / 华为响应不明 | 查原上传预约、版本、build、包 ID、测试版本 ID 和组别 | 优先复用 IPA 与现有预约、华为 packageId/versionId。保留 iOS recovery_tag 路径。审核中只观察 |
| GitHub 事件、API 或产物服务整体中断 | 区分 Git 拉取、Actions、存储、npm 和商店端点 | 可从可信副本继续本地非发布验证。持久化待办，恢复后先对账再续发。GitHub 恢复前不能保证原流程完成 |

### 这台 Mac 的角色

实测 Apple M5 Pro、15 逻辑核、24 GiB、可用约 125 GiB，接电与电池配置都允许睡眠。已装 Node 26.12.1、pnpm 11.9.0、Rust 1.98.0、JDK 17、Android Studio、DevEco Studio。Xcode 26.4.1、iOS SDK 和模拟器 26.4。线上固定 Xcode 26.5 和 iOS 26.5 的 iPhone 17 Pro 模拟器。仓库为公开仓，仓库级自托管 runner 查询为 0，未验证组织级付费池。

1. **可立即做。** 用 git archive 或独立临时检出可信 SHA，执行不带发布密钥的 Swift 格式、Lint、依赖图、版本一致性与候选计划检查。实测从 bd3e31c4 独立导出的 399 个 Swift 文件，SwiftFormat 0.64.1 禁用缓存 0.53 秒，SwiftLint 0.65.1 严格模式禁用缓存 0.90 秒，均通过。单次结果只说明预检成本。仓库的[发版记录](../../release-batch.md)另有预编译依赖下无签名归档 3:57 的历史数据，本次没有重跑归档或签名，两者不能直接换算。
2. **本地试运行。** 先核验虚拟化、磁盘与许可。以独立临时 macOS VM、无个人目录挂载、无个人钥匙串、无生产凭证运行可信 main 的无签名构建。先限制 1 个重任务、6–8 核、约 12 GiB，接电、网络正常且预留至少 60 GiB 空闲才接单。磁盘不足则使用专用外盘或取消试点。休眠、离线或繁忙直接由托管端接手，不能让笔记本成为发版依赖。
3. **满足条件后再扩大。** 工具链对齐后用同一源码做冷、热构建，核对模拟器结果、架构、权限和包内容。正式备用签名优先选择独立专用 Mac 或隔离的临时托管环境，在私有发布仓库仅接受已审核源码。用单次凭证、临时钥匙串、加密制品和可验证的构建证明，绑定 SHA、工具链、测试、版本、摘要和有效期。当前导入器只接受本仓库成功的单平台 run，外部制品必须先实现可信验证入口，不能直接替换候选。
4. **明确能力上限。** 不把日用机注册给公开仓库运行陌生 PR，不在个人桌面保存无人值守发布密钥。自托管 Actions 仍依赖 GitHub 调度。[GitHub 的安全指引](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners)说明了公开仓库自托管风险。[npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) 的 GitHub 路径要求 GitHub 托管 runner，继续保留其 OIDC 流程。

## 五、统计口径与复查

按 UTC 2026-12-21 00:00 至 12-28 05:06 的创建时间筛选，折合北京时间 12-21 08:00 至 12-28 13:06。对采集时仍在执行的 0.0.606 npm 追加查询至 13:16:01 完成。共 610 个不同 run ID，270 成功、232 失败、108 取消。无 PR 运行，不能据此推断外部贡献者体验。读取全部尝试共 4,933 条 job 记录，排除 skipped、旧尝试沿用的时间戳和缺少有效起止的记录后为 3,432 条，其中 3,018 条有 runner 和执行步骤，合计约 174.8 个执行小时。该值包含并行、失败和取消前的执行，不能用来推算账单。对 234 条未执行的 Mac 记录额外读取检查注释，错误日志采用定向抽样。

运行耗时按 updated_at 减 created_at 估算，包含重试与间隔，可能含少量状态更新时间。分位数用最近秩法，位置为样本量乘分位后向上取整。批次以 npm 标签为锚，按 SHA、平台标签和鸿蒙标题中的候选 ID 关联。准备取该 SHA 首个候选至最终完整候选成功，发布取五条中最早创建至最晚完成，含已确认的独立恢复。执行时长不代表商店已可下载。样本横跨 12 月 25、27、28 日多次 CI 改版，早期极值反映恢复风险，不代表现在每次都这么慢。

重点复查入口为仓库的 .github/workflows、scripts/release-batch.mjs、scripts/release-batch-report.mjs、scripts/release-candidate.mjs、scripts/import-release-candidates.mjs、scripts/apps/mobile-native/find-ios-test-evidence.mjs、scripts/apps/mobile-native/native-ci-scope.mjs 与 scripts/verify-npm-publication.mjs。可按下列只读命令复查，若后续发生重跑，最新状态可能变化。

~~~sh
gh api --paginate 'repos/xopcai/xopc/actions/runs?created=2026-12-21T00:00:00Z..2026-12-28T05:06:00Z&per_page=100'
gh api --paginate 'repos/xopcai/xopc/actions/runs/52215990548/jobs?filter=all&per_page=100'
gh api repos/xopcai/xopc/check-runs/161470914409/annotations
gh api repos/xopcai/xopc/actions/cache/usage
git diff --name-status e0d35f3f bd3e31c4
~~~
