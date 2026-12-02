# Slack

xopc 内置独立模块化全功能 Slack 渠道插件（`extensions/slack`，基于官方 `@slack/web-api`），全面打通 **监听消息、接收消息、查询消息、发送消息** 四大闭环，支持 Socket Mode（默认）与 HTTP Request URLs、多账号、Enterprise Grid 组织级安装、原生流式任务卡、入站附件与语音转写、线程历史回溯、Block Kit 原生图表/表格、交互式审批与问答按钮以及 Agent 主动检索/操作工具。

## 快速接入（Socket Mode）

1. 在 **设置 → 渠道 → Slack** 中点击 **配置 Slack** 并复制全功能 **App Manifest**。
2. 打开 [Slack 应用后台](https://api.slack.com/apps) → **Create New App → From an app manifest**，选择工作区、粘贴 Manifest JSON 并安装应用。
3. 在 **OAuth & Permissions** 复制 **Bot User OAuth Token**（`xoxb-`）。
4. 在 **Basic Information → App-Level Tokens** 创建带 `connections:write` 权限的 **App Token**（`xapp-`）。
5. 填入凭据并保存（可选填写带 `search:read` 的 `User Token (xoxp-)` 解锁全工作区消息搜索）。

默认账号同时支持环境变量回退：`SLACK_BOT_TOKEN`、`SLACK_APP_TOKEN`、`SLACK_SIGNING_SECRET`、`SLACK_USER_TOKEN`。

## HTTP Request URLs 模式

适用于多副本负载均衡部署或限制出站 WSS 的网络环境：

```json
{
  "channels": {
    "slack": {
      "enabled": true,
      "mode": "http",
      "botToken": "xoxb-...",
      "signingSecret": "...",
      "webhookPath": "/slack/events"
    }
  }
}
```

将 Slack 应用中的 Event Subscriptions、Interactivity 与 Slash Commands URL 统一指向 `https://<你的网关域名>/slack/events`，网关自动完成 `X-Slack-Signature`（HMAC-SHA256 + 5 分钟防重放）验签与路由。

## 核心能力一览

- **监听消息**：支持 Socket Mode（2 秒安全 ACK 解耦、15 秒心跳保活、2–30 秒退避重连、HTTP 代理）与 HTTP Webhook；全量监听私聊、公有/私有频道、群私聊（MPIM）、文件分享、编辑/删除、Reaction、Pin、进退群、频道改名、Agent/Assistant View 生命周期（含原生 **Stop** 按钮中止）、环境监听频道（`events.ambientChannels`）及可选 Presence 轮询，并通过 Gateway Realtime（`slack.event`）广播标准化事件。
- **接收消息与上下文**：自动鉴权下载单条最多 8 个 Slack 私有附件（默认 20MB）接入视觉与语音 STT 管线；支持线程根附件继承、线程/房间最近历史回溯、`<@U...>` 人名缓存解析、粘贴表格转 TSV、机器人已参与线程免重复 `@` 自然续聊，以及按 Channel ID 细粒度策略配置（策略变更无断连热生效）。
- **流式输出与富文本发送**：线程内默认启用 Slack 原生流式（`chat.startStream`/`appendStream`/`stopStream` + Plan 任务卡 + 推理流 + 8 分钟自动续传），支持 `chat.update` 草稿回退、`agents.sessions.setStatus`、Ack/Typing Reaction、原生 Block Kit `data_visualization` 图表与 `data_table` 表格（超限或 `invalid_blocks` 自动无损降级纯文本）、现代 3 步文件上传（长说明自动分段续发）、单目标串行发送队列与 HTTP 429 `Retry-After` 自动重试。
- **交互、斜杠命令与原生审批**：支持 `/xopc` 与原生斜杠命令、Block Kit Exec 审批按钮、Clarify 问答按钮、Modal/Shortcut 回调及 App Home 视图。
- **Agent 主动查询与发送工具**（受 `channels.slack.actions.*` 门控）：`slack_list_channels`、`slack_read_messages`、`slack_search_messages`、`slack_download_file`、`slack_member_info`、`slack_emoji_list`、`slack_list_pins`、`slack_send_message`、`slack_manage_message`、`slack_manage_conversation`。
