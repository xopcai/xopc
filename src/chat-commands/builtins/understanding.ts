import { getMemoryFileStore } from '../../memory-store/index.js';
import { inferMemorySensitivity } from '../../agent/memory/sensitivity.js';
import { getSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { commandRegistry } from '../registry.js';
import type { CommandContext, CommandDefinition } from '../types.js';

function parseRememberArgs(args: string): { content: string; target: string; pinned: boolean } {
  let rest = args.trim();
  let target = 'profile';
  let pinned = false;
  while (rest.startsWith('--')) {
    if (rest === '--pin' || rest.startsWith('--pin ')) {
      pinned = true;
      rest = rest.slice('--pin'.length).trim();
    } else if (rest.startsWith('--project ')) {
      const after = rest.slice('--project '.length).trim();
      const space = after.indexOf(' ');
      if (space > 0) {
        target = `project:${after.slice(0, space).trim()}`;
        rest = after.slice(space + 1).trim();
      } else {
        break;
      }
    } else if (rest.startsWith('--topic ')) {
      const after = rest.slice('--topic '.length).trim();
      const space = after.indexOf(' ');
      if (space > 0) {
        target = `topic:${after.slice(0, space).trim()}`;
        rest = after.slice(space + 1).trim();
      } else {
        break;
      }
    } else if (rest === '--session' || rest.startsWith('--session ')) {
      target = 'journal';
      rest = rest.slice('--session'.length).trim();
    } else {
      break;
    }
  }
  return { content: rest, target, pinned };
}

const rememberCommand: CommandDefinition = {
  id: 'understanding.remember',
  name: 'remember',
  description: 'Immediately save a durable memory into ~/.xopc/memory/ (--pin, --project <name>, --topic <name>)',
  category: 'session',
  scope: ['private'],
  acceptsArgs: true,
  examples: ['/remember 以后技术讨论先给结论再给代码', '/remember --project xopc 发布统一走 release 分支'],
  handler: async (ctx: CommandContext, args: string) => {
    const mode = (await ctx.getSessionConfigStore?.()?.get(ctx.conversationId))?.userContextMode;
    if (mode === 'temporary') {
      return { content: '当前为无痕对话，不会写入长期记忆。', success: false };
    }
    const { content, target, pinned } = parseRememberArgs(args);
    if (!content || content.length > 2_000) {
      return { content: '用法: /remember [--pin] [--project <项目名>] [--topic <主题名>] <要记住的内容>', success: false };
    }
    const sensitivity = inferMemorySensitivity(content);
    if (sensitivity === 'secret' || sensitivity === 'regulated') {
      return { content: '检测到凭证、密钥或敏感证件号码，已拒绝写入记忆。', success: false };
    }
    const store = getMemoryFileStore();
    const receipt = await store.patchTarget(
      target,
      {
        action: 'add',
        section: target === 'profile' ? '协作偏好与规则' : undefined,
        content,
        pinned,
        origin: 'explicit',
      },
      {
        actor: 'user',
        conversationId: ctx.conversationId,
        skipSuppressionCheck: true,
      },
    );
    return {
      content: receipt.status === 'saved'
        ? `✦ 已记住（${receipt.docTitle}${receipt.section ? ` · ${receipt.section}` : ''}）：${content}\n可在「记忆」页面随时编辑或撤销。`
        : receipt.summary,
      success: true,
    };
  },
};

const forgetCommand: CommandDefinition = {
  id: 'understanding.forget',
  name: 'forget',
  description: 'Search and forget a matching memory entry (blocks automatic re-learning)',
  category: 'session',
  scope: ['private'],
  acceptsArgs: true,
  examples: ['/forget release 分支'],
  handler: async (ctx: CommandContext, args: string) => {
    const query = args.trim();
    if (!query) {
      return { content: '用法: /forget <要遗忘的记忆关键词>', success: false };
    }
    const store = getMemoryFileStore();
    let agentId: string | undefined;
    let projectId: string | undefined;
    try {
      const meta = getSessionMetadata(ctx.conversationId);
      agentId = meta?.agentId;
      projectId = meta?.projectId;
    } catch {
      // Ignore metadata lookup errors; fall back to global search.
    }
    const hits = store
      .search(query, { limit: 6, ...(agentId ? { agentId } : {}), ...(projectId ? { projectId } : {}) })
      .filter((hit) => hit.entryKey !== `${hit.docId}:narrative`);
    if (hits.length === 0) {
      return { content: `未找到与「${query}」相关的记忆条目。`, success: false };
    }
    const top = hits[0];
    const receipt = await store.patchDoc(
      top.docId,
      { action: 'remove', entryKey: top.entryKey },
      { actor: 'user', conversationId: ctx.conversationId },
    );
    return {
      content: receipt.status === 'removed'
        ? `🗑️ 已遗忘（${top.docTitle} · ${top.sectionTitle}）：${top.cleanText}\n已加入防复活列表，原始对话记录保持不变。`
        : receipt.summary,
      success: receipt.status === 'removed',
    };
  },
};

const memorySummaryCommand: CommandDefinition = {
  id: 'understanding.memory',
  name: 'memory',
  description: 'Show a quick overview of your Markdown memory profile and recent changes',
  category: 'session',
  scope: ['private'],
  acceptsArgs: false,
  examples: ['/memory'],
  handler: async () => {
    const store = getMemoryFileStore();
    const tree = store.getTree();
    const profile = store.readProfile();
    const revisions = store.listRevisions({ limit: 5 });
    const lines = [
      `## AI 眼中的你`,
      profile.narrativeSummary || '（暂无摘要）',
      '',
      `目录：\`${tree.memoryDir}\` · 共 ${tree.totalEntries} 条记忆（${tree.projects.length} 个项目，${tree.topics.length} 个主题，${tree.journals.length} 份日志）`,
    ];
    if (revisions.length > 0) {
      lines.push('', '### 最近变更');
      for (const rev of revisions) {
        lines.push(`- ${rev.summary}`);
      }
    }
    return { content: lines.join('\n'), success: true };
  },
};

const learningCommand: CommandDefinition = {
  id: 'understanding.learning',
  name: 'learning',
  aliases: ['learn'],
  description: 'Control memory context and learning for this conversation (on | off | temporary | status)',
  category: 'session',
  scope: ['private'],
  acceptsArgs: true,
  examples: ['/learning temporary', '/learning off', '/learning on', '/learning status'],
  handler: async (ctx: CommandContext, args: string) => {
    const store = ctx.getSessionConfigStore?.();
    if (!store) return { content: 'Session settings are unavailable here.', success: false };
    const action = args.trim().toLowerCase() || 'status';
    if (!['on', 'off', 'temporary', 'status'].includes(action)) {
      return { content: 'Usage: /learning on | off | temporary | status', success: false };
    }
    if (action !== 'status') {
      await store.update(ctx.conversationId, {
        userContextMode: action === 'on' ? 'enabled' : action as 'off' | 'temporary',
      });
    }
    const globallyEnabled = ctx.config.userContext.enabled;
    const mode = (await store.get(ctx.conversationId))?.userContextMode ?? 'enabled';
    const enabled = globallyEnabled && mode === 'enabled';
    return {
      content: enabled
        ? '当前对话已启用长期记忆读取与学习。'
        : globallyEnabled && mode === 'temporary'
          ? '当前为无痕对话：不读取长期记忆，也不会将本对话写入记忆库。'
        : globallyEnabled
          ? '当前对话已关闭自动记忆；如需显式保存，可使用 /remember。'
          : '全局长期记忆已关闭。',
      success: true,
      ...(action !== 'status' ? { metadata: { sessionConfigChanged: true } } : {}),
    };
  },
};

export function registerUnderstandingCommands(): void {
  commandRegistry.register(rememberCommand);
  commandRegistry.register(forgetCommand);
  commandRegistry.register(memorySummaryCommand);
  commandRegistry.register(learningCommand);
}
