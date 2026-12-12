import type { SetupSceneId } from './types.js';

export interface SetupRecoveryHint {
  kind: 'setup_required';
  scene: SetupSceneId;
  reason: string;
  capability?: string;
  settingsSection: string;
  settingsPath: string;
  nextAction: string;
}

const SCENE_TO_SETTINGS_SECTION: Record<SetupSceneId, string> = {
  models: 'capabilities/models',
  web_search: 'capabilities/search',
  voice: 'capabilities/models',
  channels: 'capabilities/channels',
  computer: 'computer-use',
  browser: 'agent-browser',
  mcp: 'capabilities/connectors',
};

const SCENE_TO_SETTINGS_PATH: Record<SetupSceneId, string> = {
  models: '/settings/capabilities/models',
  web_search: '/settings/capabilities/search',
  voice: '/settings/capabilities/models?configure=speech',
  channels: '/capabilities/channels',
  computer: '/settings/computer-use',
  browser: '/settings/agent-browser',
  mcp: '/capabilities/connectors',
};

function resolveRecoverySettingsPath(scene: SetupSceneId, capability?: string): string {
  const normalized = capability?.trim().toLowerCase();
  if (scene === 'models') {
    if (normalized === 'image-generation' || normalized === 'image') {
      return '/settings/capabilities/models?configure=image';
    }
    if (normalized === 'vision') {
      return '/settings/capabilities/models?configure=vision';
    }
    if (normalized === 'chat') {
      return '/settings/capabilities/models?configure=chat';
    }
  }
  if (scene === 'voice') {
    if (normalized === 'stt' || normalized === 'transcription') {
      return '/settings/capabilities/models?configure=transcription';
    }
    if (normalized === 'conversation' || normalized === 'realtime') {
      return '/settings/capabilities/models?configure=conversation';
    }
  }
  return SCENE_TO_SETTINGS_PATH[scene];
}

export function buildSetupRecoveryHint(input: {
  scene: SetupSceneId;
  reason: string;
  capability?: string;
  resumeObjective?: string;
}): SetupRecoveryHint {
  const settingsPath = resolveRecoverySettingsPath(input.scene, input.capability);
  return {
    kind: 'setup_required',
    scene: input.scene,
    reason: input.reason,
    ...(input.capability ? { capability: input.capability } : {}),
    settingsSection: SCENE_TO_SETTINGS_SECTION[input.scene],
    settingsPath,
    nextAction: `Direct the user to ${settingsPath} using a clickable Markdown link so they can complete configuration directly on the dedicated settings page.`,
  };
}
