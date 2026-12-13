import { defineConfig } from 'vitepress'

/** GitHub Pages project site: static assets must include this prefix in raw `head` tags. */
const base = '/xopc/'

export default defineConfig({
  title: 'xopc',
  description: 'Open-source, local-first personal AI agent for work and life. Governed memory, verifiable task delivery, and live browser & Computer Use with one-click takeover.',
  base,
  // Product documentation is published here. Engineering plans and ADRs stay
  // in the repository, but are deliberately excluded from the user site.
  srcExclude: ['design/**', 'adr/**', 'mobile-reference/**', 'articles/**'],
  // esbuild 0.28+ errors when downleveling destructuring for Vite's legacy
  // default dev target. Apply the feature override to both Vite transforms and
  // dependency pre-bundling, because docs:dev fails during optimizeDeps.
  vite: {
    esbuild: {
      supported: {
        destructuring: true,
      },
    },
    optimizeDeps: {
      esbuildOptions: {
        supported: {
          destructuring: true,
        },
      },
    },
  },
  cleanUrls: true,
  ignoreDeadLinks: false,
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}favicon.svg` }],
    ['link', { rel: 'apple-touch-icon', sizes: '180x180', href: `${base}apple-touch-icon.png` }],
    ['meta', { property: 'og:title', content: 'xopc · Keep what matters moving' }],
    ['meta', { property: 'og:description', content: 'Open-source, local-first personal AI agent for work and life. Governed memory, verifiable task delivery, and live browser & Computer Use with one-click takeover.' }],
    ['meta', { property: 'og:image', content: `https://xopcai.github.io${base}social-preview.png` }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:title', content: 'xopc · Keep what matters moving' }],
    ['meta', { name: 'twitter:description', content: 'Open-source, local-first personal AI agent for work and life. Governed memory, verifiable task delivery, and live browser & Computer Use with one-click takeover.' }],
    ['meta', { name: 'twitter:image', content: `https://xopcai.github.io${base}social-preview.png` }],
  ],
  locales: {
    root: {
      label: 'English',
      lang: 'en',
      themeConfig: {
        siteTitle: 'xopc',
        logo: {
          light: '/logo.svg',
          dark: '/logo-dark.svg',
          alt: 'xopc'
        },
        nav: [
          { text: 'Download', link: 'https://xopc.ai/en#download' },
          { text: 'Get started', link: '/getting-started' },
          { text: 'Product', link: '/product' },
          { text: 'Guides', link: '/workspace-guide' },
          { text: 'Community', link: '/community' },
          { text: 'Configuration', link: '/configuration' }
        ],
        sidebar: [
          {
            text: 'Start',
            items: [
              { text: 'Overview', link: '/getting-started' },
              { text: 'Product philosophy', link: '/product' },
              { text: 'Where xopc fits', link: '/comparison' },
              { text: 'Desktop app', link: '/desktop-app' },
              { text: 'Terminal quick start', link: '/first-5-minutes' },
              { text: 'Docker', link: '/docker' },
              { text: 'Configure a model', link: '/how-to/configure-first-model' },
              { text: 'Troubleshooting', link: '/how-to/diagnose-broken-setup' }
            ]
          },
          {
            text: 'Daily use',
            items: [
              { text: 'Meet Ada', link: '/personal-ai' },
              { text: 'Delegate and receive results', link: '/task-delegation' },
              { text: 'Work with files and projects', link: '/workspace-guide' },
              { text: 'Review and accept a Task', link: '/task-review' },
              { text: 'User understanding', link: '/user-understanding' },
              { text: 'Personal AI follow-ups', link: '/personal-agent-proactivity' },
              { text: 'Chat and sessions', link: '/session' },
              { text: 'Share a conversation', link: '/session-sharing' },
              { text: 'Agents', link: '/routing-system' },
              { text: 'External coding agents', link: '/external-agents' },
              { text: 'Projects, Tasks & Notes', link: '/projects-tasks-notes' },
              { text: 'Automations', link: '/automations' },
              { text: 'Computer Use preview', link: '/computer-use' },
              { text: 'Voice (STT/TTS)', link: '/voice' },
              { text: 'Images and vision', link: '/image-multimodal' }
            ]
          },
          {
            text: 'Channels',
            collapsed: true,
            items: [
              { text: 'Overview', link: '/channels' },
              { text: 'Telegram', link: '/channels/telegram' },
              { text: 'Weixin (WeChat)', link: '/channels/weixin' },
              { text: 'Feishu (Lark)', link: '/channels/feishu' },
              { text: 'DingTalk', link: '/channels/dingtalk' },
              { text: 'WeCom', link: '/channels/wecom' },
              { text: 'Slack', link: '/channels/slack' },
              { text: 'Discord', link: '/channels/discord' },
              { text: 'Web console', link: '/channels/webui' }
            ]
          },
          {
            text: 'Configure and extend',
            items: [
              { text: 'Configuration', link: '/configuration' },
              { text: 'XOPC Platform', link: '/platform' },
              { text: 'Models and providers', link: '/models' },
              { text: 'Tools', link: '/tools' },
              { text: 'Skills', link: '/skills' },
              { text: 'MCP', link: '/mcp' },
              { text: 'Extensions', link: '/extensions' },
              { text: 'Connectors', link: '/connectors/' }
            ]
          },
          {
            text: 'Access and maintenance',
            items: [
              { text: 'Gateway console', link: '/gateway' },
              { text: 'Terminal UI', link: '/tui' },
              { text: 'Mobile app', link: '/mobile-app' },
              { text: 'Chrome extension', link: '/browser-extension' },
              { text: 'Remote access', link: '/remote-access' },
              { text: 'Desktop pets', link: '/desktop-pets' },
              { text: 'Back up and restore', link: '/backup' },
              { text: 'Updates', link: '/update' }
            ]
          },
          {
            text: 'Reference',
            items: [
              { text: 'CLI commands', link: '/cli' },
              { text: 'Export history to ctx', link: '/ctx-history' },
              { text: 'Configuration reference', link: '/reference/configuration' },
              { text: 'Data and file locations', link: '/workspace' },
              { text: 'Tool runtimes', link: '/runtime-tools' },
              { text: 'Voice runtime', link: '/reference/voice-runtime' },
              { text: 'Templates', link: '/reference/templates' },
              { text: 'What’s new', link: '/whats-new' }
            ]
          },
          {
            text: 'Community',
            items: [
              { text: 'Join the community', link: '/community' },
              { text: 'Code signing policy', link: '/code-signing' },
              { text: 'Code of Conduct', link: 'https://github.com/xopcai/xopc/blob/main/CODE_OF_CONDUCT.md' },
              { text: 'Contributing', link: 'https://github.com/xopcai/xopc/blob/main/CONTRIBUTING.md' }
            ]
          }
        ],
        footer: {
          message: 'Released under the MIT License.',
          copyright: 'Copyright © 2026-present xopc'
        }
      }
    },
    zh: {
      label: '简体中文',
      lang: 'zh-CN',
      description: '开源、本地优先的个人 AI 助理。透明可治理的长期记忆、可验收的任务交付，以及实时可见、一键接管的浏览器与电脑控制，全端无缝接续。',
      link: '/zh/',
      themeConfig: {
        siteTitle: 'xopc',
        logo: {
          light: '/logo.svg',
          dark: '/logo-dark.svg',
          alt: 'xopc'
        },
        nav: [
          { text: '下载', link: 'https://xopc.ai/zh#download' },
          { text: '快速开始', link: '/zh/getting-started' },
          { text: '产品理念', link: '/zh/product' },
          { text: '使用指南', link: '/zh/workspace-guide' },
          { text: '社区', link: '/zh/community' },
          { text: '配置', link: '/zh/configuration' }
        ],
        sidebar: [
          {
            text: '快速开始',
            items: [
              { text: '产品与入口', link: '/zh/getting-started' },
              { text: '产品理念', link: '/zh/product' },
              { text: '产品边界', link: '/zh/comparison' },
              { text: '桌面应用', link: '/zh/desktop-app' },
              { text: '终端快速开始', link: '/zh/first-5-minutes' },
              { text: 'Docker', link: '/zh/docker' },
              { text: '配置模型', link: '/zh/how-to/configure-first-model' },
              { text: '故障排查', link: '/zh/how-to/diagnose-broken-setup' }
            ]
          },
          {
            text: '日常使用',
            items: [
              { text: '认识 Ada', link: '/zh/personal-ai' },
              { text: '交办与接收结果', link: '/zh/task-delegation' },
              { text: '处理文件与项目', link: '/zh/workspace-guide' },
              { text: '检查与验收任务', link: '/zh/task-review' },
              { text: '用户理解', link: '/zh/user-understanding' },
              { text: 'Personal AI 持续跟进', link: '/zh/personal-agent-proactivity' },
              { text: '聊天与会话', link: '/zh/session' },
              { text: '分享会话', link: '/zh/session-sharing' },
              { text: 'Agent', link: '/zh/routing-system' },
              { text: '外部编程智能体', link: '/zh/external-agents' },
              { text: 'Project、Task 与笔记', link: '/zh/projects-tasks-notes' },
              { text: '自动化', link: '/zh/automations' },
              { text: '电脑控制预览', link: '/zh/computer-use' },
              { text: '语音（STT/TTS）', link: '/zh/voice' },
              { text: '图像与视觉', link: '/zh/image-multimodal' }
            ]
          },
          {
            text: '消息通道',
            collapsed: true,
            items: [
              { text: '概览', link: '/zh/channels' },
              { text: 'Telegram', link: '/zh/channels/telegram' },
              { text: '微信（Weixin）', link: '/zh/channels/weixin' },
              { text: '飞书（Feishu / Lark）', link: '/zh/channels/feishu' },
              { text: '钉钉（DingTalk）', link: '/zh/channels/dingtalk' },
              { text: '企业微信（WeCom）', link: '/zh/channels/wecom' },
              { text: 'Slack', link: '/zh/channels/slack' },
              { text: 'Discord', link: '/zh/channels/discord' },
              { text: '网页控制台', link: '/zh/channels/webui' }
            ]
          },
          {
            text: '配置与扩展',
            items: [
              { text: '配置', link: '/zh/configuration' },
              { text: 'XOPC Platform', link: '/zh/platform' },
              { text: '模型与服务商', link: '/zh/models' },
              { text: '内置工具', link: '/zh/tools' },
              { text: '技能', link: '/zh/skills' },
              { text: 'MCP', link: '/zh/mcp' },
              { text: '扩展', link: '/zh/extensions' },
              { text: '连接器', link: '/zh/connectors/' }
            ]
          },
          {
            text: '访问与维护',
            items: [
              { text: '网关控制台', link: '/zh/gateway' },
              { text: '终端界面', link: '/zh/tui' },
              { text: '手机端', link: '/zh/mobile-app' },
              { text: 'Chrome 浏览器扩展', link: '/zh/browser-extension' },
              { text: '远程访问', link: '/zh/remote-access' },
              { text: '桌面宠物', link: '/zh/desktop-pets' },
              { text: '备份与恢复', link: '/zh/backup' },
              { text: '更新', link: '/zh/update' }
            ]
          },
          {
            text: '参考',
            items: [
              { text: 'CLI 命令', link: '/zh/cli' },
              { text: '导出历史到 ctx', link: '/zh/ctx-history' },
              { text: '配置参考', link: '/zh/reference/configuration' },
              { text: '数据与文件位置', link: '/zh/workspace' },
              { text: '工具运行环境', link: '/zh/runtime-tools' },
              { text: '语音技术参考', link: '/zh/reference/voice-runtime' },
              { text: '模板文件', link: '/zh/reference/templates' },
              { text: '近期变化', link: '/zh/whats-new' }
            ]
          },
          {
            text: '社区',
            items: [
              { text: '加入社区', link: '/zh/community' },
              { text: '代码签名政策', link: '/zh/code-signing' },
              { text: '行为准则', link: 'https://github.com/xopcai/xopc/blob/main/CODE_OF_CONDUCT.md' },
              { text: '参与贡献', link: 'https://github.com/xopcai/xopc/blob/main/CONTRIBUTING.md' }
            ]
          }
        ],
        footer: {
          message: '基于 MIT 许可证发布',
          copyright: '版权所有 © 2026-present xopc'
        }
      }
    }
  },
  themeConfig: {
    socialLinks: [
      { icon: 'github', link: 'https://github.com/xopcai/xopc' }
    ],
    search: {
      provider: 'local'
    }
  },
  markdown: {
    lineNumbers: true
  }
})
