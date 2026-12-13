import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import { computerUseManualTopics, type ComputerUseManualTopic } from '../tool-manuals/computer.js';
import { xopcConfigurationTopics, type XopcConfigurationTopic } from '../tool-manuals/xopc-configuration.js';
import { getToolManual, listToolManuals } from '../tool-manuals/index.js';

const ALL_TOPICS = [
  'mcp', 'skills', 'agent', 'settings', 'automation', 'connections', 'browser_setup',
  'basic', 'exec', 'flows', 'diagnostics',
] as const;

const ToolManualSchema = Type.Object({
  tool: Type.String({ description: 'Built-in tool name, e.g. browser_use, computer_use, xopc_use, mcp_setup, skill_manage' }),
  topic: Type.Optional(Type.Union(ALL_TOPICS.map(t => Type.Literal(t)), {
    description: 'Focused workflow slice: xopc_use (agent|settings|automation|connections|mcp|skills|browser_setup), computer_use (basic|exec|flows|diagnostics), or browser_use (browser_setup). Omit for the full manual.',
  })),
});

const TOOL_DEFAULT_TOPIC: Readonly<Record<string, XopcConfigurationTopic>> = {
  mcp_setup: 'mcp',
  skill_manage: 'skills',
  skill_install: 'skills',
  xopc_require_connection: 'connections',
  xopc_settings: 'settings',
  xopc_agent: 'agent',
};

function isXopcTopic(topic: string): topic is XopcConfigurationTopic {
  return Object.hasOwn(xopcConfigurationTopics, topic);
}

function isComputerTopic(topic: string): topic is ComputerUseManualTopic {
  return Object.hasOwn(computerUseManualTopics, topic);
}

export function createToolManualTool(): AgentTool<typeof ToolManualSchema, {}> {
  return {
    name: 'tool_manual',
    label: '📘 Tool Manual',
    description:
      'Load focused usage manuals for complex tools. Supports topics on xopc_use (agent, settings, automation, connections, mcp, skills, browser_setup), computer_use (basic, exec, flows, diagnostics), browser_use (browser_setup), and direct topic lookup for mcp_setup, skill_manage, xopc_settings, and xopc_agent.',
    parameters: ToolManualSchema,
    async execute(_toolCallId, rawParams): Promise<AgentToolResult<{}>> {
      const params = rawParams as Static<typeof ToolManualSchema>;
      const toolName = params.tool.trim().toLowerCase();
      if (params.topic) {
        if (toolName === 'computer_use' && isComputerTopic(params.topic)) {
          return { content: [{ type: 'text', text: computerUseManualTopics[params.topic] }], details: {} };
        }
        if (toolName === 'browser_use' && params.topic === 'browser_setup') {
          return { content: [{ type: 'text', text: xopcConfigurationTopics.browser_setup }], details: {} };
        }
        if ((toolName === 'xopc_use' || TOOL_DEFAULT_TOPIC[toolName] === params.topic) && isXopcTopic(params.topic)) {
          return { content: [{ type: 'text', text: xopcConfigurationTopics[params.topic] }], details: {} };
        }
        return {
          content: [{
            type: 'text',
            text: `Topic "${params.topic}" is not supported for "${params.tool.trim()}". Use xopc_use (agent|settings|automation|connections|mcp|skills|browser_setup), computer_use (basic|exec|flows|diagnostics), or omit topic.`,
          }],
          details: {},
        };
      }
      const mappedTopic = TOOL_DEFAULT_TOPIC[toolName];
      if (mappedTopic) {
        return { content: [{ type: 'text', text: xopcConfigurationTopics[mappedTopic] }], details: {} };
      }
      const manual = getToolManual(toolName);
      if (!manual) {
        const available = [...listToolManuals().map((m) => m.toolName), ...Object.keys(TOOL_DEFAULT_TOPIC)];
        return {
          content: [
            {
              type: 'text',
              text: `No built-in manual found for tool: ${params.tool.trim()}. Available manuals: ${available.join(', ') || 'none'}.`,
            },
          ],
          details: {},
        };
      }

      return {
        content: [{ type: 'text', text: manual.content }],
        details: {},
      };
    },
  };
}
