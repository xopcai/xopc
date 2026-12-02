# 钉钉（DingTalk）通道

xopc 通过钉钉 Stream 长连接与开放平台 v1.0 / OAPI 接口接入钉钉，支持扫码一键配置、多账号、全类型富媒体收发、AI 卡片流式输出、群环境事件推送与 Agent 工具集。

## 快速配置

可在控制台点击「扫码连接」，或在 `~/.xopc/xopc.json` 中手动配置 `clientId` 与 `clientSecret`（也支持 `DINGTALK_CLIENT_ID` / `DINGTALK_CLIENT_SECRET`）：

```json
{
  "channels": {
    "dingtalk": {
      "enabled": true,
      "clientId": "<APP_KEY>",
      "clientSecret": "<APP_SECRET>",
      "dmPolicy": "pairing",
      "groupPolicy": "allowlist",
      "groupAllowFrom": ["<STAFF_USER_ID>"],
      "streaming": {
        "enabled": true,
        "cardTemplateId": "<可选：AI 卡片模板 ID>",
        "contentKey": "content",
        "throttleMs": 700
      }
    }
  }
}
```

## 核心能力

- **全类型入站**：解析 `text`、`richText`（图文混排）、`picture`、`file`、`audio`（语音转写 + 音频下载）与 `video` 消息，自动通过 `/v1.0/robot/messageFiles/download` 下载附件。
- **AI 卡片流式与出站**：支持 Markdown 自动分片、图片/文件上传发送、ActionCard 交互卡片、消息撤回；配置 `cardTemplateId` 后自动启用 AI 卡片流式更新（`createAndDeliver` + `PUT /v1.0/card/streaming`）。
- **Realtime 与细粒度策略**：推送 `dingtalk.event` 至 Gateway Realtime，支持按群配置 `groups.<conversationId>`、多账号 `accounts.<id>` 及配置热重载。

## Agent 工具集

插件自动注册 6 个原生工具（受 `channels.dingtalk.actions.*` 控制）：

- `dingtalk_send_message`（支持 Markdown / ActionCard / 媒体附件）
- `dingtalk_recall_message`（撤回机器人消息）
- `dingtalk_read_observed_messages`（查询最近观测/环境群消息）
- `dingtalk_download_file`（按 `downloadCode` 下载文件）
- `dingtalk_get_user` / `dingtalk_list_departments`（通讯录查询）
