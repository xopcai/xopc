# 企业微信（WeCom）通道

xopc 通过企业微信 AI 机器人 WebSocket 长连接（`wss://openws.work.weixin.qq.com`）接入企业微信，支持扫码一键配置、原生流式回复（`msgtype: "stream"`）、图文混排与引用解析、分片媒体上传、多账号及 Agent 工具集。

## 快速配置

可在控制台点击「扫码连接」，或在 `~/.xopc/xopc.json` 中手动配置 `botId` 与 `secret`（也支持 `WECOM_BOT_ID` / `WECOM_SECRET`）：

```json
{
  "channels": {
    "wecom": {
      "enabled": true,
      "botId": "<BOT_ID>",
      "secret": "<BOT_SECRET>",
      "dmPolicy": "pairing",
      "groupPolicy": "allowlist",
      "groupAllowFrom": ["<USER_ID>"],
      "streaming": {
        "enabled": true,
        "throttleMs": 500
      }
    }
  }
}
```

## 核心能力

- **富媒体入站**：解析 `text`、`image`、`file`、`voice`（语音转写 + 音频下载）、`mixed`（图文混排）及 `quote` 引用上下文，自动拉取附件至 xopc 媒体存储。
- **原生流式输出**：自动使用 `aibot_respond_msg` + `msgtype: "stream"` 分段推送回复并在结束时提交 `finish: true`。
- **分片媒体上传**：完整支持 `aibot_upload_media_init` / `chunk` / `finish` 三段式图片、视频、语音与文件上传。
- **多账号与 Realtime**：支持 `accounts.<id>`、按群规则 `groups.<chatid>`、`wecom.event` Realtime 事件推送与热重载。

## Agent 工具集

插件自动注册 3 个原生工具（受 `channels.wecom.actions.*` 控制）：

- `wecom_send_message`（发送 Markdown 或媒体附件）
- `wecom_read_observed_messages`（查询最近观测到的会话消息）
- `wecom_connection_status`（检查机器人连接状态与流式开关）
