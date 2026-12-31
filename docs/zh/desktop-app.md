# 桌面应用

桌面应用是 xopc 最主要的本地入口。它包含 Gateway 控制台，会在需要时启动本地服务，并把对话、用户理解、Project、Task、模型、权限和运行记录放在同一个地方，无需常驻终端。

<LaunchFilm />

## 安装

桌面应用内置本地 Gateway 与运行时，**无需**预先安装 Node.js。

### macOS（Homebrew）

```bash
brew install --cask xopcai/tap/xopc
```

后续通过 Homebrew 更新：

```bash
brew upgrade --cask xopc
```

### 直接下载安装包（macOS、Windows、Linux）

1. 打开 [xopc.ai 下载页面](https://xopc.ai/zh#download)。
2. 选择当前平台并下载最新安装包。
3. 安装并启动 **xopc**。

| 平台 | 安装包 |
| --- | --- |
| macOS | Homebrew（`brew install --cask xopcai/tap/xopc`）或 `.dmg` |
| Windows | 与 x64 或 ARM64 系统匹配的 `.exe` |
| Linux | `.AppImage` 或 `.deb` |

macOS 用户将 xopc 拖入“应用程序”（Homebrew 会自动完成）；Windows 用户运行安装器；Linux 用户安装 `.deb`，或为 `.AppImage` 添加执行权限。

发布说明和历史安装包仍可在 [GitHub Releases](https://github.com/xopcai/xopc/releases) 查看。

## 第一次运行

<!-- 截图占位：/screenshots/desktop-first-run.png -->

1. 等待本地 Gateway 就绪。
2. 按模型设置页面连接一个服务商。
3. 打开 **聊天**，保留默认 Agent。
4. 发送：`请回复“xopc 已就绪”，并告诉我你正在使用哪个模型。`

<!-- 截图占位：/screenshots/first-chat.png -->

正常收到回复后，基础配置就完成了。消息通道、远程访问、浏览器自动化和更多 Agent 建议一次只添加一项。

服务商选择和凭据方式见[配置模型](./how-to/configure-first-model.md)。

### 开始彼此了解

模型连接成功后，先告诉 xopc 一个真实方向：

```text
这周我最想推进的一件事是 ____。
请帮我澄清结果，并找到最小但可信的下一步。
```

部分版本还会显示实验性的 **接入最近的工作** 首次体验。它只分析你选择的文件夹，读取范围有明确上限且只读，并展示下一步建议的证据。在 macOS 上，它还可能分别请求 Apple Notes、Calendar 和 Reminders 权限。所有权限都是可选的；也可以跳过并直接从对话开始。

在 **你** 或 **用户上下文** 中检查建议长期保留的理解。准确且有用的内容可以确认，其它内容可以纠正、拒绝或删除。详见[用户理解](./user-understanding.md)。

## 常用功能入口

| 你想做什么 | 打开 |
| --- | --- |
| 查看或纠正 xopc 的理解 | **你** 或 **用户上下文** |
| 开始或继续对话 | **聊天** |
| 创建和编辑智能体 | **Agent** |
| 组织持续工作 | **Project** 或 **Task** |
| 连接 Telegram、微信或飞书 | **消息通道** |
| 排查运行问题 | **设置 → 日志** |
| 配对其它设备 | **设置 → 远程访问** |
| 检查更新 | **设置 → Gateway** |

桌面应用和终端命令默认使用同一套 xopc 数据。你可以先在应用中开始，之后直接运行 `xopc`、`xopc agent` 或 `xopc gateway`，无需重新配置。

## 查看已连接设备

在 **能力中心 → 设备连接** 查看已连接到 Gateway 的电脑和手机，以及各自报告的能力。在存放文件的电脑上，可以授予或撤销指定文件夹的只读访问权限，并选择哪些已配对手机可在聊天中使用该权限。[手机配对](./mobile-app.md)

## 用快捷键截图

在 **设置 → 键盘快捷键 → 截图快捷键** 中修改组合键。按下快捷键会打开系统截图工具，框选区域后可以把剪贴板中的图片粘贴到聊天。

## 数据与隐私

xopc 默认把配置、本地数据库、Agent 和工作区保存在 `~/.xopc/`。除非使用本地模型，否则模型请求仍会发送给你选择的模型服务商。

备份和路径说明见[数据与文件位置](./workspace.md)。本地存储不代表选定上下文不会发送给已配置的云端模型；任务必须留在设备上时请使用本地模型。截图中不要出现密钥、Token、私人对话或个人路径。

## 故障排查

Windows 上关闭窗口后，xopc 会继续在后台运行。彻底退出请使用系统托盘菜单中的“退出”。安装器会先请求应用完整退出，再覆盖文件；出现任务退出确认时，需要确认后才能继续。若应用仍在运行，可从托盘退出后重试；选择强制结束会中断运行任务。旧版本或管理员权限运行的实例，可在任务管理器中手动结束。PowerShell 或进程查询被系统策略阻止时，安装器会停止安装，避免误判并结束其他进程。

升级检查会同时覆盖旧安装目录和应用自带的辅助进程，即使主窗口已经退出也会检查。安装诊断保存在 `%TEMP%\xopc-install-<安装器PID>.log`，旧版本卸载失败会单独记录阶段和退出码。Windows 上可运行 `node scripts/verify-windows-installer-upgrade.mjs` 验证回归；其他平台添加 `--compile-only` 可编译旧版及新版 NSIS 测试包。测试使用独立临时目录和注册表键。

| 现象 | 处理方式 |
| --- | --- |
| Gateway 无法启动 | 关闭其它 xopc 窗口后重试，并检查配置端口是否已被占用 |
| 模型设置失败 | 重新输入凭据、确认模型，再查看[配置模型](./how-to/configure-first-model.md) |
| 窗口打开但内容空白 | 重启应用；Windows 上请安装最新显卡驱动 |
| 消息通道或手机无法连接 | 先确认本地聊天正常，再查看[消息通道](./channels/index.md)或[远程访问](./remote-access.md) |

仍然无法解决时，在终端运行 `xopc doctor`，并查看[故障排查](./how-to/diagnose-broken-setup.md)。

## Code signing policy（代码签名政策）

签名申请状态与联网说明见[代码签名政策](./code-signing.md)。Windows v0.0.439 安装包仍未签名，尚未启用 SignPath。

## 卸载

Windows：退出 xopc，进入 **设置 → 应用 → 安装的应用 → xopc → 卸载**。macOS：退出后运行 `brew uninstall --cask xopc`（若通过 Homebrew 安装）或从 Applications 移除应用。Linux：`.deb` 使用包管理器卸载；AppImage 删除文件及自行创建的快捷方式。

卸载程序不一定删除数据。默认 `~/.xopc` 与 CLI 共享，也可能仍由其他 Gateway 使用；先备份并停止其他使用者，再决定是否移除。卸载桌面程序不会删除远端服务器数据库或撤销外部服务凭据。

安装会注册 `xopc` URL 协议、快捷方式和 Windows Open With 项；可选登录启动、后台服务与远端访问设置也可能改变系统配置，启用前应检查。Windows Open With 注册不会修改现有文件默认打开方式。
