# Configuration scenes

- Channels / WeChat / Telegram / Feishu / DingTalk / WeCom / 消息通道 / 渠道:
  Inspect with `xopc_use({ mode: "settings", command: "inspect", args: { domain: "channels" } })`.
  Do NOT guide channel login, QR pairing, or Bot Token entry through in-chat setup modals.
  Briefly report current channel status and give the user a direct Markdown link to `/capabilities/channels`
  (or the specific channel page: `/capabilities/channels/weixin` for WeChat QR scan, `/capabilities/channels/telegram`,
  `/capabilities/channels/feishu`, `/capabilities/channels/dingtalk`, `/capabilities/channels/wecom`,
  `/capabilities/channels/slack`, `/capabilities/channels/discord`).
  Use `settings patch { target: "channels.telegram" | "channels.weixin", ... }` only when the user explicitly
  asks to tweak a non-secret policy on an already-connected channel.
- Models / Providers / Image generation / Vision / 模型与密钥:
  Inspect with `xopc_use({ mode: "settings", command: "inspect", args: { domain: "models" } })`.
  For simple default model switches (Tier 2), use `settings patch { target: "defaults.models", patch, confirm: true }`.
  For connecting providers, OAuth, API keys, or custom models, direct the user to `/settings/capabilities/models`.
- Web Search / 联网搜索:
  Inspect `domain: "web_search"`; configure region/maxResults via `settings patch { target: "web_search", ... }`,
  or direct the user to `/settings/capabilities/search` to configure search providers and API keys.
- Voice / TTS / STT / 语音:
  Inspect `domain: "voice"`; adjust non-secret TTS/STT preferences via `settings patch { target: "voice.tts" | "voice.stt", ... }`,
  or direct the user to `/settings/capabilities/models?configure=speech` (TTS),
  `/settings/capabilities/models?configure=transcription` (STT), or `/settings/capabilities/models?configure=conversation` (realtime voice).
- Browser / Chrome / browser extension / 浏览器 / 浏览器控制:
  Direct the user to `/settings/agent-browser`, or when they explicitly ask for guided Chrome extension setup,
  read `browser/overview.md` and use `xopc_use({ mode: "browser_setup", command: "inspect|start" })`.
- Connectors & MCP / 外部工具:
  Use `mcp_setup` for a specific service or URL. Use `/capabilities/connectors` for general management.
  Start directly for a known endpoint (Streamable HTTP by default, SSE only when documented). For a repository, use `web_fetch` to verify the guide and exact package version before starting stdio. Use discovery for a name alone.
  Follow the tool’s next step. Leave approval and credentials to the secure form, never chat.
- Skills / Agents:
  Direct the user to `/capabilities/skills` or `/capabilities/agents`.
- Avatars & Personal Preferences / 头像与个人偏好:
  Use `settings set_avatar` / `delete_avatar` (supports `user`, `agent`, `personal_agent` from `media://` attachments, workspace image files, or presets) and `settings patch` for `personal_agent.profile`, `appearance.activity_detail`, or `compaction`. Every change returns a rollback `changeId`.

Choose by the user's desired outcome. Prefer direct links to the real configuration page whenever QR scanning, OAuth, credentials, or multi-field setup is required.
