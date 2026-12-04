import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  assertProviderSchemaBudget,
  canonicalJson,
  deviceStateDescriptor,
  endpointArtifactExportDescriptor,
  endpointArtifactImportDescriptor,
  locationDescriptor,
  deviceDataDescriptor,
  DEVICE_DATA_TOOL_NAMES,
  providerCatalogSchema,
  providerEndpointDescriptor,
  providerToolName,
} from '../../packages/endpoint-tools-protocol/src/index.js';

const descriptors = ['state', 'power'].map(capability => deviceStateDescriptor('mobile', capability as 'state' | 'power'));
const stateCatalog = canonicalJson(descriptors);
descriptors.push(locationDescriptor('mobile'));
const catalog = canonicalJson(descriptors);
descriptors.push(...DEVICE_DATA_TOOL_NAMES.map(deviceDataDescriptor));
descriptors.push(endpointArtifactExportDescriptor('mobile'), endpointArtifactImportDescriptor('mobile'));
const deviceDataCatalog = canonicalJson(descriptors);
const baseDeviceDataCatalog = canonicalJson(descriptors.filter(descriptor =>
  descriptor.policyId === 'public.background-read' || descriptor.policyId === 'device.foreground-mediated-read'));
const harmonyDescriptors = descriptors.filter(descriptor =>
  !['mobile.contacts.find_by_name', 'mobile.media.list_recent', 'mobile.media.read_image', 'mobile.media.add_to_album'].includes(descriptor.name));
const harmonyCatalog = canonicalJson(harmonyDescriptors);
const descriptorRevisions = (items: typeof descriptors) => items.map(descriptor => createHash('sha256').update(canonicalJson(descriptor)).digest('hex'));
const revisions = descriptorRevisions(descriptors);
const harmonyRevisions = descriptorRevisions(harmonyDescriptors);

const appTools = [
  {
    name: 'check_interactive',
    title: 'Check app interactive readiness',
    description: 'Check whether the selected xopc mobile app is currently active for interactive device work.',
    inputSchema: { type: 'object', additionalProperties: false },
    outputSchema: { type: 'object', properties: { active: { const: true } }, required: ['active'], additionalProperties: false },
    effect: 'read',
    sensitivity: 'public',
    confirmation: 'never',
    requiresForeground: true,
    requiredPermissions: [],
    timeoutMs: 5_000,
    maxConcurrency: 1,
    supportsCancellation: false,
    idempotent: true,
    resultKinds: ['json'],
  },
  {
    name: 'get_ui_state',
    title: 'Read mobile app UI state',
    description: 'Read the active bottom tab, visible bottom tabs, appearance mode, color preset, and language currently shown in the foreground xopc mobile app.',
    inputSchema: { type: 'object', additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        activeTab: { type: 'string', minLength: 1, maxLength: 128 },
        visibleTabs: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 128 }, maxItems: 8 },
        appearance: { enum: ['system', 'light', 'dark'] },
        colorPreset: { enum: ['default', 'porcelain', 'emerald', 'clay'] },
        language: { type: 'string', maxLength: 32 },
      },
      required: ['activeTab', 'visibleTabs', 'appearance', 'colorPreset', 'language'],
      additionalProperties: false,
    },
    effect: 'read',
    sensitivity: 'public',
    confirmation: 'never',
    requiresForeground: true,
    requiredPermissions: [],
    timeoutMs: 10_000,
    maxConcurrency: 1,
    supportsCancellation: false,
    idempotent: true,
    resultKinds: ['json'],
  },
  {
    name: 'open_ui',
    title: 'Open a screen or editor in the mobile app',
    description: 'Navigate the foreground xopc mobile app to a bottom tab, an installed custom Space app, the Apps hub, the bottom-tab dock editor sheet, settings, or conversation search.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { enum: ['tab', 'space', 'spaces_hub', 'bottom_tab_editor', 'settings', 'search'] },
        tab: { enum: ['ada', 'conversations', 'workbench', 'notes', 'library'] },
        spaceId: { type: 'string', minLength: 1, maxLength: 128 },
      },
      required: ['target'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        opened: { type: 'boolean' },
        target: { type: 'string', minLength: 1, maxLength: 128 },
      },
      required: ['opened', 'target'],
      additionalProperties: false,
    },
    effect: 'write',
    sensitivity: 'public',
    confirmation: 'always',
    requiresForeground: true,
    requiredPermissions: [],
    timeoutMs: 15_000,
    maxConcurrency: 1,
    supportsCancellation: false,
    idempotent: true,
    resultKinds: ['json'],
  },
  {
    name: 'set_appearance',
    title: 'Update mobile app theme and color preset',
    description: 'Change the appearance mode (system, light, dark) and/or color preset (default, porcelain, emerald, clay) on the foreground xopc mobile app.',
    inputSchema: {
      type: 'object',
      properties: {
        appearance: { enum: ['system', 'light', 'dark'] },
        colorPreset: { enum: ['default', 'porcelain', 'emerald', 'clay'] },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        appearance: { enum: ['system', 'light', 'dark'] },
        colorPreset: { enum: ['default', 'porcelain', 'emerald', 'clay'] },
      },
      required: ['appearance', 'colorPreset'],
      additionalProperties: false,
    },
    effect: 'write',
    sensitivity: 'public',
    confirmation: 'always',
    requiresForeground: true,
    requiredPermissions: [],
    timeoutMs: 10_000,
    maxConcurrency: 1,
    supportsCancellation: false,
    idempotent: true,
    resultKinds: ['json'],
  },
  {
    name: 'clipboard_write',
    title: 'Copy text to the device clipboard',
    description: 'Write plain text onto the foreground device clipboard so the user can paste it immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 20_000 },
      },
      required: ['text'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        copied: { type: 'boolean' },
        length: { type: 'integer', minimum: 0 },
      },
      required: ['copied', 'length'],
      additionalProperties: false,
    },
    effect: 'write',
    sensitivity: 'private',
    confirmation: 'always',
    requiresForeground: true,
    requiredPermissions: [],
    timeoutMs: 10_000,
    maxConcurrency: 1,
    supportsCancellation: false,
    idempotent: true,
    resultKinds: ['json'],
  },
  {
    name: 'share_content',
    title: 'Open the system share sheet',
    description: 'Present the native share sheet on the foreground device prefilled with text or a link so the user can choose where to send it.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 20_000 },
        title: { type: 'string', minLength: 1, maxLength: 200 },
      },
      required: ['text'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        presented: { type: 'boolean' },
      },
      required: ['presented'],
      additionalProperties: false,
    },
    effect: 'write',
    sensitivity: 'private',
    confirmation: 'always',
    requiresForeground: true,
    requiredPermissions: [],
    timeoutMs: 30_000,
    maxConcurrency: 1,
    supportsCancellation: false,
    idempotent: false,
    resultKinds: ['json'],
  },
  {
    name: 'schedule_reminder',
    title: 'Schedule an offline local reminder',
    description: 'Schedule a local notification reminder or countdown on the foreground device so it fires even if the Gateway is offline.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 200 },
        body: { type: 'string', maxLength: 500 },
        afterSeconds: { type: 'integer', minimum: 5, maximum: 604_800 },
      },
      required: ['title', 'afterSeconds'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        scheduled: { type: 'boolean' },
        reminderId: { type: 'string', minLength: 1, maxLength: 128 },
        fireAtMs: { type: 'integer', minimum: 0 },
      },
      required: ['scheduled', 'reminderId', 'fireAtMs'],
      additionalProperties: false,
    },
    effect: 'write',
    sensitivity: 'private',
    confirmation: 'always',
    requiresForeground: true,
    requiredPermissions: [],
    timeoutMs: 30_000,
    maxConcurrency: 1,
    supportsCancellation: false,
    idempotent: false,
    resultKinds: ['json'],
  },
  {
    name: 'scan_document',
    title: 'Scan a document or QR code on device',
    description: 'Open the foreground device scanner to scan a QR code or capture document pages and return extracted text locally without uploading raw photos.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { enum: ['document', 'qr'] },
      },
      required: ['mode'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        mode: { enum: ['document', 'qr'] },
        text: { type: 'string', maxLength: 50_000 },
        pageCount: { type: 'integer', minimum: 0 },
      },
      required: ['mode', 'text', 'pageCount'],
      additionalProperties: false,
    },
    effect: 'read',
    sensitivity: 'private',
    confirmation: 'never',
    requiresForeground: true,
    requiredPermissions: [],
    timeoutMs: 120_000,
    maxConcurrency: 1,
    supportsCancellation: true,
    idempotent: false,
    resultKinds: ['json'],
  },
] as const;

const localId = 'mobile_app';
const appProvider = providerCatalogSchema.parse({
  revision: 1,
  providers: [{
    localId,
    title: 'Mobile app UI & utilities',
    summary: 'Inspect and control foreground mobile UI, appearance, clipboard, share sheet, local reminders, and QR/document scanning.',
    tools: [...appTools],
  }],
});

for (const tool of appProvider.providers[0].tools) {
  assertProviderSchemaBudget(tool.inputSchema);
  if (tool.outputSchema) assertProviderSchemaBudget(tool.outputSchema);
  providerEndpointDescriptor(localId, tool);
}

const appCatalog = canonicalJson(appProvider);
const appToolEntries = appProvider.providers[0].tools.map((tool) => {
  const fullName = providerToolName(localId, tool.name);
  const revision = createHash('sha256')
    .update(canonicalJson(providerEndpointDescriptor(localId, tool)))
    .digest('hex');
  return [fullName, revision] as const;
});
const appName = appToolEntries[0][0];
const appRevision = appToolEntries[0][1];

const kotlinAppRevisions = appToolEntries.map(([k, v]) => `${JSON.stringify(k)} to ${JSON.stringify(v)}`).join(', ');
const swiftAppRevisions = appToolEntries.map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(', ');
const tsAppRevisions = Object.fromEntries(appToolEntries);

const outputs: Record<string, string> = {
  'apps/mobile-android/app/src/main/java/ai/xopc/mobile/gateway/DeviceToolCatalog.kt': `// Generated by scripts/devices/generate-mobile-tools.mts.\npackage ai.xopc.mobile.gateway\n\ninternal object DeviceToolCatalog {\n  const val stateJson = """${stateCatalog}"""\n  const val deviceDataJson = """${deviceDataCatalog}"""\n  const val baseDeviceDataJson = """${baseDeviceDataCatalog}"""\n  const val json = """${catalog}"""\n  const val appProviderJson = """${appCatalog}"""\n  const val appProviderId = "${localId}"\n  const val appToolName = "${appName}"\n  const val appToolRevision = "${appRevision}"\n  val appToolRevisions: Map<String, String> = mapOf(${kotlinAppRevisions})\n  val revisions = listOf(${revisions.map(value => JSON.stringify(value)).join(', ')})\n}\n`,
  'apps/mobile-harmony/entry/src/main/ets/common/deviceToolCatalog.ets': `// Generated by scripts/devices/generate-mobile-tools.mts.\nexport const DEVICE_STATE_TOOL_CATALOG_JSON: string = ${JSON.stringify(stateCatalog)};\nexport const DEVICE_TOOL_CATALOG_JSON: string = ${JSON.stringify(catalog)};\nexport const DEVICE_DATA_TOOL_CATALOG_JSON: string = ${JSON.stringify(harmonyCatalog)};\nexport const DEVICE_BASE_DATA_TOOL_CATALOG_JSON: string = ${JSON.stringify(baseDeviceDataCatalog)};\nexport const APP_PROVIDER_JSON: string = ${JSON.stringify(appCatalog)};\nexport const APP_PROVIDER_ID: string = "${localId}";\nexport const APP_TOOL_NAME: string = "${appName}";\nexport const APP_TOOL_REVISION: string = "${appRevision}";\nexport const APP_TOOL_REVISIONS: Record<string, string> = ${JSON.stringify(tsAppRevisions)};\nexport const DEVICE_TOOL_REVISIONS: string[] = ${JSON.stringify(harmonyRevisions)};\n`,
  'apps/mobile-ios/XopcMobile/Core/Networking/DeviceToolCatalog.swift': `// Generated by scripts/devices/generate-mobile-tools.mts.\nimport Foundation\n\nenum DeviceToolCatalog {\n    // swiftlint:disable:next line_length\n    static let stateJson = #"${stateCatalog}"#\n    // swiftlint:disable:next line_length\n    static let deviceDataJson = #"${deviceDataCatalog}"#\n    // swiftlint:disable:next line_length\n    static let baseDeviceDataJson = #"${baseDeviceDataCatalog}"#\n    // swiftlint:disable:next line_length\n    static let json = #"${catalog}"#\n    // swiftlint:disable:next line_length\n    static let appProviderJson = #"${appCatalog}"#\n    static let appProviderId = "${localId}"\n    static let appToolName = "${appName}"\n    static let appToolRevision = "${appRevision}"\n    // swiftlint:disable:next line_length\n    static let appToolRevisions: [String: String] = [${swiftAppRevisions}]\n    // swiftlint:disable:next line_length\n    static let revisions = [${revisions.map(value => JSON.stringify(value)).join(', ')}]\n}\n`,
};
for (const [path, content] of Object.entries(outputs)) {
  if (process.argv.includes('--check')) {
    if (readFileSync(path, 'utf8') !== content) throw new Error(`Stale generated device catalog: ${path}`);
  } else writeFileSync(path, content);
}
