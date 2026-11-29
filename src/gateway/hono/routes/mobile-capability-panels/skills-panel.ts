import type { Context } from 'hono';

import { McpDraftError } from '../../../../agent/mcp/connection-drafts.js';
import type { GatewayService } from '../../../service.js';
import {
  skillChatPrompt,
  text,
  toggle,
  type Command,
  type Panel,
  type SkillMarket,
  type Translator,
} from './types.js';

export function createSkillsPanelHandler(service: GatewayService, skillMarket: SkillMarket) {
  return async function skill(c: Context, id: string, t: Translator, command?: Command): Promise<Panel> {
    if (id === 'marketplace:search') {
      const installing = command?.action.startsWith('install:');
      const installed = installing ? await skillMarket.install(c, command!.action.slice('install:'.length)) : undefined;
      const query = command?.values.query?.trim() ?? '';
      const panel: Panel = {
        fields: [{
          ...text('query', t('技能名称或关键词', 'Skill name or keyword'), query),
          hint: t('例如：会议纪要、PDF', 'For example: meeting notes or PDF'),
        }],
        actions: [{ id: 'search', label: t('搜索', 'Search') }],
      };
      if (installed) {
        const entry = service.marketplace.getSkillsApi().catalog.find(row => row.directoryId === installed.name);
        panel.message = t('技能已安装', 'Skill installed');
        if (entry) panel.chatPrompt = skillChatPrompt(entry, t);
      } else if (query) {
        if (query.length < 2) return { ...panel, message: t('请输入至少两个字符。', 'Enter at least two characters.') };
        const found = await skillMarket.search(c, query);
        panel.results = found.items.flatMap(row => row.selection || row.installed ? [{
          id: row.provider + ':' + row.id,
          name: row.name,
          summary: row.description,
          iconUrl: row.iconUrl,
          source: row.provider === 'store' ? t('技能市场', 'Skill store') : row.provider,
          ...(row.selection ? {
            action: {
              id: 'install:' + row.selection,
              label: t('安装', 'Install'),
              confirmation: [row.name, row.provider, row.description].filter(Boolean).join('\n'),
            },
          } : {}),
        }] : []);
        if (found.incomplete) {
          panel.message = panel.results.length
            ? t('部分技能市场暂时不可用，以下是已返回的结果。', 'Some marketplaces are unavailable. These results are available.')
            : t('有技能市场暂时不可用，请稍后重试。', 'Some marketplaces are unavailable. Try again shortly.');
        } else if (!panel.results.length) {
          panel.message = t('没有找到匹配的技能，试试其他关键词。', 'No matching skills. Try a different keyword.');
        }
      }
      return panel;
    }
    const read = () => service.marketplace.getSkillsApi().catalog.find(row => row.directoryId === id);
    let item = read();
    if (!item) throw new McpDraftError(404, 'Skill not found.');
    if (command?.action === 'save') {
      service.marketplace.patchSkillEnabled(id, command.values.enabled === 'true');
      item = read() ?? item;
    }
    return {
      fields: [toggle('enabled', t('启用技能', 'Enable skill'), item.enabled !== false)],
      message: command?.action === 'save' ? t('已保存', 'Saved') : undefined,
      chatPrompt: skillChatPrompt(item, t),
      actions: [{ id: 'save', label: t('保存', 'Save') }],
    };
  };
}
