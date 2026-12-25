# Discord 通道

xopc 通过 Discord Gateway（WebSocket）与 Discord REST API v10 接入 Discord，完整支持私聊、服务器频道、话题线程（Thread）、附件下载、转发消息、交互组件、流式编辑回复、Realtime 事件推送、多账号以及内置 Agent 工具集。

## 快速配置

1. 在 [Discord Developer Portal](https://discord.com/developers/applications) 创建应用并启用 **Bot**。
2. 复制 **Bot Token**，在控制台填写或写入 `~/.xopc/xopc.json`（也支持环境变量 `DISCORD_BOT_TOKEN`）：

```json
{
  "channels": {
    "discord": {
      "enabled": true,
      "botToken": "<YOUR_BOT_TOKEN>",
      "dmPolicy": "pairing",
      "groupPolicy": "allowlist",
      "groupAllowFrom": ["<YOUR_DISCORD_USER_ID>"],
      "streaming": {
        "mode": "chat",
        "throttleMs": 700
      }
    }
  }
}
```

3. 若需监听非 @ 的环境频道消息（`events.ambientChannels`），请在开发者后台开启 **Message Content Intent**。

## 核心能力

- **全量入站**：私聊、服务器频道、线程、附件自动下载、转发消息（`message_snapshots`）、引用上下文（`referenced_message`）、线程隐式跟进，以及按钮/选择框/斜杠命令与审批交互。
- **流式与出站**：支持 Markdown 分片、回复、媒体上传、输入状态提示，以及草稿流式编辑（`streaming.mode: "chat"`）。
- **Realtime 事件流**：向 Gateway Realtime 推送 `discord.event`（消息编辑/删除、表情反应、线程创建与环境频道消息）。
- **多账号与细粒度策略**：支持 `accounts.<id>`、按服务器/频道配置 `guilds.<guildId>.channels.<channelId>` 规则并支持配置热重载。

## Agent 工具集

插件自动注册 9 个原生工具（受 `channels.discord.actions.*` 控制）：

- 查询：`discord_list_guilds`、`discord_list_channels`、`discord_read_messages`、`discord_list_threads`、`discord_list_pins`、`discord_member_info`
- 发送与管理：`discord_send_message`、`discord_manage_message`（编辑/删除/表情/置顶）、`discord_manage_thread`（创建/归档/解档）
