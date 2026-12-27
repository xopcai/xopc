import Ajv2020 from 'ajv/dist/2020.js';
import {
  DESKTOP_MANAGED_BROWSER_DESCRIPTOR,
  DESKTOP_MANAGED_BROWSER_TOOL,
  EMBEDDED_BROWSER_CONTROL_TOOL,
  EMBEDDED_BROWSER_DESCRIPTOR,
} from '@xopcai/browser-control-contract/embedded';
import { REMOTE_BROWSER_DESCRIPTOR, REMOTE_BROWSER_CONTROL_TOOL } from '@xopcai/browser-control-contract/remote';

import {
  BROWSER_CONTROL_ENDPOINT_DESCRIPTOR,
  BROWSER_CONTROL_ENDPOINT_INPUT_SCHEMA,
  BROWSER_CONTROL_ENDPOINT_OUTPUT_SCHEMA,
  DESKTOP_CHROME_CONTROL_TOOL_NAME,
} from '@xopcai/browser-control-contract';
import {
  ARTIFACT_CAPABLE_ENDPOINT_KINDS,
  DESKTOP_CODING_READ_POLICY_ID,
  DESKTOP_CODING_WRITE_POLICY_ID,
  DESKTOP_PROJECT_READ_POLICY_ID,
  DESKTOP_PROJECT_WRITE_POLICY_ID,
  ENDPOINT_MAX_CONCURRENT_INVOCATIONS,
  ENDPOINT_PRIVATE_MAX_TIMEOUT_MS,
  ENDPOINT_SANDBOX_MAX_CONCURRENT_INVOCATIONS,
  SANDBOX_MAX_COMMAND_TIMEOUT_MS,
  SANDBOX_WORKSPACE_ACTIONS,
  deviceDataDescriptor,
  locationDescriptor,
  deviceFolderDescriptors,
  desktopCodingDescriptors,
  desktopCommandDescriptor,
  desktopProjectDescriptors,
  desktopTerminalDescriptors,
  endpointArtifactExportDescriptor,
  endpointArtifactImportDescriptor,
  sandboxCommandDescriptor,
  sandboxWorkspaceDescriptor,
  DEVICE_DATA_TOOL_NAMES,
  LOCATION_INPUT_SCHEMA,
  LOCATION_OUTPUT_SCHEMA,
  DEVICE_EMPTY_INPUT_SCHEMA,
  DEVICE_POWER_OUTPUT_SCHEMA,
  DEVICE_STATE_OUTPUT_SCHEMA,
  ENDPOINT_CONTACT_LIST_OUTPUT_SCHEMA,
  ENDPOINT_CONTACT_OUTPUT_SCHEMA,
  ENDPOINT_FILE_OUTPUT_SCHEMA,
  ENDPOINT_TEXT_OUTPUT_SCHEMA,
  canonicalJson,
  DESKTOP_OPERATION_STATUS_INPUT_SCHEMA,
  DESKTOP_OPERATION_STATUS_OUTPUT_SCHEMA,
  DESKTOP_WORKSPACE_ACTIONS,
  desktopWorkspaceDescriptor,
  SCREEN_CAPTURE_OUTPUT_SCHEMA,
  type EndpointResultKind,
  type EndpointAvailability,
  type EndpointKind,
  type EndpointToolDescriptor,
} from '@xopcai/endpoint-tools-protocol';

export interface EndpointToolPolicyDecision {
  confirmationRequired: boolean;
}

export class EndpointToolPolicyError extends Error {}

interface TrustedToolContract {
  policyId: string;
  inputSchema?: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  resultKinds: EndpointResultKind[];
  permissions: string[];
}

function contract(
  policyId: string,
  outputSchema: Record<string, unknown>,
  resultKinds: EndpointResultKind[],
  permissions: string[],
  inputSchema?: Record<string, unknown>,
): TrustedToolContract {
  return { policyId, inputSchema, outputSchema, resultKinds, permissions };
}

const POLICY_BY_TOOL: Readonly<Record<string, TrustedToolContract>> = {
  [EMBEDDED_BROWSER_CONTROL_TOOL]: contract(
    EMBEDDED_BROWSER_DESCRIPTOR.policyId,
    EMBEDDED_BROWSER_DESCRIPTOR.outputSchema,
    ['json'],
    ['browser-control'],
    EMBEDDED_BROWSER_DESCRIPTOR.inputSchema,
  ),
  [DESKTOP_MANAGED_BROWSER_TOOL]: contract(
    DESKTOP_MANAGED_BROWSER_DESCRIPTOR.policyId,
    DESKTOP_MANAGED_BROWSER_DESCRIPTOR.outputSchema,
    ['json'],
    ['browser-control'],
    DESKTOP_MANAGED_BROWSER_DESCRIPTOR.inputSchema,
  ),
  [REMOTE_BROWSER_CONTROL_TOOL]: contract(REMOTE_BROWSER_DESCRIPTOR.policyId, REMOTE_BROWSER_DESCRIPTOR.outputSchema, ['json', 'file'], ['browser-control'], REMOTE_BROWSER_DESCRIPTOR.inputSchema),
  ...Object.fromEntries(deviceFolderDescriptors().map(descriptor => [descriptor.name,
    contract(descriptor.policyId, descriptor.outputSchema, descriptor.resultKinds, descriptor.requiredPermissions, descriptor.inputSchema)])),
  ...Object.fromEntries(desktopProjectDescriptors().map(descriptor => [descriptor.name,
    contract(descriptor.policyId, descriptor.outputSchema, descriptor.resultKinds, descriptor.requiredPermissions, descriptor.inputSchema)])),
  ...Object.fromEntries(desktopCodingDescriptors().map(descriptor => [descriptor.name,
    contract(descriptor.policyId, descriptor.outputSchema, descriptor.resultKinds, descriptor.requiredPermissions, descriptor.inputSchema)])),
  ...Object.fromEntries(desktopTerminalDescriptors().map(descriptor => [descriptor.name,
    contract(descriptor.policyId, descriptor.outputSchema, descriptor.resultKinds, descriptor.requiredPermissions, descriptor.inputSchema)])),
  'desktop.command.run': (() => {
    const descriptor = desktopCommandDescriptor();
    return contract(descriptor.policyId, descriptor.outputSchema, descriptor.resultKinds, descriptor.requiredPermissions, descriptor.inputSchema);
  })(),
  ...Object.fromEntries(DESKTOP_WORKSPACE_ACTIONS.map(action => {
    const descriptor = desktopWorkspaceDescriptor(action);
    return [descriptor.name, contract(descriptor.policyId, descriptor.outputSchema, descriptor.resultKinds, descriptor.requiredPermissions, descriptor.inputSchema)];
  })),
  ...Object.fromEntries(SANDBOX_WORKSPACE_ACTIONS.map(action => {
    const descriptor = sandboxWorkspaceDescriptor(action);
    return [descriptor.name, contract(descriptor.policyId, descriptor.outputSchema, descriptor.resultKinds, descriptor.requiredPermissions, descriptor.inputSchema)];
  })),
  'sandbox.command.run': (() => {
    const descriptor = sandboxCommandDescriptor();
    return contract(descriptor.policyId, descriptor.outputSchema, descriptor.resultKinds, descriptor.requiredPermissions, descriptor.inputSchema);
  })(),
  ...Object.fromEntries(ARTIFACT_CAPABLE_ENDPOINT_KINDS.flatMap(kind => [
    endpointArtifactExportDescriptor(kind),
    endpointArtifactImportDescriptor(kind),
  ]).map(descriptor => [
    descriptor.name,
    contract(descriptor.policyId, descriptor.outputSchema, descriptor.resultKinds, descriptor.requiredPermissions, descriptor.inputSchema),
  ])),
  ...Object.fromEntries(['sandbox', 'mobile', 'desktop', 'web', 'browser'].flatMap(kind => [
    [`${kind}.device.get_state`, contract('public.background-read', DEVICE_STATE_OUTPUT_SCHEMA, ['json'], [], DEVICE_EMPTY_INPUT_SCHEMA)],
    ...(kind === 'sandbox'
      ? []
      : [[`${kind}.device.get_power`, contract('public.background-read', DEVICE_POWER_OUTPUT_SCHEMA, ['json'], [], DEVICE_EMPTY_INPUT_SCHEMA)]]),
  ])),
  ...Object.fromEntries((['mobile', 'desktop', 'web'] as const).map(kind => {
    const descriptor = locationDescriptor(kind);
    return [descriptor.name, contract(descriptor.policyId, LOCATION_OUTPUT_SCHEMA, ['json'], ['location-read-once'], LOCATION_INPUT_SCHEMA)];
  })),
  'web.file.pick': contract('device.foreground-read', ENDPOINT_FILE_OUTPUT_SCHEMA, ['file'], ['file-read']),
  'web.file.download': contract('user.foreground-write', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['file-download']),
  'web.page.get_selection': contract('public.foreground-read', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], []),
  'web.clipboard.write': contract('user.foreground-write', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['clipboard-write']),
  'web.page.navigate': contract('user.foreground-write', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['navigation']),
  'desktop.operation.get_status': contract('public.foreground-read', DESKTOP_OPERATION_STATUS_OUTPUT_SCHEMA, ['json'], [], DESKTOP_OPERATION_STATUS_INPUT_SCHEMA),
  'desktop.file.pick': contract('device.foreground-read', ENDPOINT_FILE_OUTPUT_SCHEMA, ['file'], ['file-read']),
  'desktop.screen.capture': contract('device.foreground-read', SCREEN_CAPTURE_OUTPUT_SCHEMA, ['file'], ['screen-read-once'], DEVICE_EMPTY_INPUT_SCHEMA),
  'desktop.file.save': contract('user.foreground-write', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['file-write']),
  'desktop.notification.show': contract('user.foreground-write', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['notifications']),
  'desktop.clipboard.read': contract('device.foreground-read', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['clipboard-read']),
  'desktop.clipboard.write': contract('user.foreground-write', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['clipboard-write']),
  'desktop.app.open_external': contract('user.foreground-write', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['open-external-url']),
  'mobile.contacts.pick': contract('device.foreground-mediated-read', ENDPOINT_CONTACT_OUTPUT_SCHEMA, ['json'], ['contacts-read-selected']),
  'mobile.contacts.search': contract('device.foreground-read', ENDPOINT_CONTACT_LIST_OUTPUT_SCHEMA, ['json'], ['contacts-read']),
  'mobile.contacts.get': contract('device.foreground-read', ENDPOINT_CONTACT_OUTPUT_SCHEMA, ['json'], ['contacts-read']),
  'mobile.file.pick': contract('device.foreground-mediated-read', ENDPOINT_FILE_OUTPUT_SCHEMA, ['file'], ['file-read']),
  ...Object.fromEntries(DEVICE_DATA_TOOL_NAMES.map(name => {
    const descriptor = deviceDataDescriptor(name);
    return [name, contract(descriptor.policyId, descriptor.outputSchema, descriptor.resultKinds, descriptor.requiredPermissions, ['mobile.file.pick', 'mobile.contacts.pick'].includes(name) ? undefined : descriptor.inputSchema)];
  })),
  'mobile.file.share': contract('user.foreground-mediated-write', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['file-share']),
  'mobile.notification.show': contract('user.foreground-write', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['notifications']),
  'mobile.device.get_info': contract('public.background-read', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], []),
  'mobile.clipboard.write': contract('user.foreground-write', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['clipboard-write']),
  'mobile.app.open_url': contract('user.foreground-write', ENDPOINT_TEXT_OUTPUT_SCHEMA, ['text'], ['open-external-url']),
  'browser.control': contract('browser.control', BROWSER_CONTROL_ENDPOINT_OUTPUT_SCHEMA, ['json'], ['browser-control'], BROWSER_CONTROL_ENDPOINT_INPUT_SCHEMA),
  [DESKTOP_CHROME_CONTROL_TOOL_NAME]: contract('browser.control', BROWSER_CONTROL_ENDPOINT_OUTPUT_SCHEMA, ['json'], ['browser-control'], BROWSER_CONTROL_ENDPOINT_INPUT_SCHEMA),
};

export class EndpointToolPolicy {
  private readonly ajv = new Ajv2020({ allErrors: true, strict: true });

  validateDescriptor(kind: EndpointKind, descriptor: EndpointToolDescriptor): void {
    if (!descriptor.name.startsWith(`${kind}.`)) {
      throw new EndpointToolPolicyError(`Tool ${descriptor.name} does not belong to ${kind}`);
    }
    if (descriptor.policyId === 'sandbox.isolated-compute' && kind !== 'sandbox') {
      throw new EndpointToolPolicyError(`Tool ${descriptor.name} cannot use sandbox policy on ${kind}`);
    }
    if (descriptor.policyId === 'bridge.authorized-artifact' && kind !== 'bridge') {
      throw new EndpointToolPolicyError(`Tool ${descriptor.name} cannot use bridge artifact policy on ${kind}`);
    }
    if (
      kind !== 'sandbox'
      && (descriptor.timeoutMs > ENDPOINT_PRIVATE_MAX_TIMEOUT_MS || descriptor.maxConcurrency > ENDPOINT_MAX_CONCURRENT_INVOCATIONS)
    ) {
      throw new EndpointToolPolicyError(`Tool ${descriptor.name} exceeds personal endpoint concurrency or timeout limits`);
    }
    const contract = POLICY_BY_TOOL[descriptor.name];
    if (!contract) throw new EndpointToolPolicyError(`Tool ${descriptor.name} has no trusted server policy`);
    if (descriptor.policyId !== contract.policyId
      && !(contract.policyId === 'device.mobile-authorized-read' && descriptor.policyId === 'device.foreground-read')) {
      throw new EndpointToolPolicyError(`Tool ${descriptor.name} does not match its trusted server policy`);
    }
    if (
      (contract.inputSchema && canonicalJson(descriptor.inputSchema) !== canonicalJson(contract.inputSchema))
      || canonicalJson(descriptor.outputSchema) !== canonicalJson(contract.outputSchema)
      || canonicalJson(descriptor.resultKinds) !== canonicalJson(contract.resultKinds)
      || canonicalJson([...descriptor.requiredPermissions].sort()) !== canonicalJson([...contract.permissions].sort())
    ) {
      throw new EndpointToolPolicyError(`Tool ${descriptor.name} does not match its trusted server contract`);
    }
    this.validatePolicyFields(descriptor);
    try {
      this.ajv.compile(descriptor.outputSchema);
    } catch (error) {
      throw new EndpointToolPolicyError(
        `Tool ${descriptor.name} has an invalid output schema: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  evaluate(
    descriptor: EndpointToolDescriptor,
    availability: EndpointAvailability,
    options?: { allowBackground?: boolean },
  ): EndpointToolPolicyDecision {
    if (descriptor.requiresForeground && availability !== 'foreground' && !options?.allowBackground) {
      throw new EndpointToolPolicyError('Endpoint is not in the foreground');
    }
    return { confirmationRequired: descriptor.confirmation === 'always' };
  }

  private validatePolicyFields(descriptor: EndpointToolDescriptor): void {
    switch (descriptor.policyId) {
      case 'public.background-read':
        this.assertFields(descriptor, 'read', 'never', false, 'public');
        return;
      case 'public.foreground-read':
        this.assertFields(descriptor, 'read', 'never', true, 'public');
        return;
      case 'device.desktop-folder-read':
        this.assertFields(descriptor, 'read', 'never', false, 'private');
        if (descriptor.timeoutMs !== 25_000 || descriptor.maxConcurrency !== 2 || !descriptor.supportsCancellation || !descriptor.idempotent) {
          throw new EndpointToolPolicyError('Folder tool violates its trusted policy');
        }
        return;
      case DESKTOP_PROJECT_READ_POLICY_ID:
        this.assertFields(descriptor, 'read', 'never', false, 'private');
        if (descriptor.timeoutMs > 30_000 || descriptor.maxConcurrency > 2 || !descriptor.supportsCancellation || !descriptor.idempotent) {
          throw new EndpointToolPolicyError(`Project read tool ${descriptor.name} violates its trusted policy`);
        }
        return;
      case DESKTOP_PROJECT_WRITE_POLICY_ID:
        this.assertFields(descriptor, 'write', 'never', false, 'private');
        if (descriptor.timeoutMs > 120_000 || descriptor.maxConcurrency !== 1 || !descriptor.supportsCancellation || descriptor.idempotent) {
          throw new EndpointToolPolicyError(`Project write tool ${descriptor.name} violates its trusted policy`);
        }
        return;
      case DESKTOP_CODING_READ_POLICY_ID:
        this.assertFields(descriptor, 'read', 'never', false, 'private');
        if (descriptor.timeoutMs > 30_000 || descriptor.maxConcurrency > 2 || !descriptor.supportsCancellation || !descriptor.idempotent) {
          throw new EndpointToolPolicyError(`Coding read tool ${descriptor.name} violates its trusted policy`);
        }
        return;
      case DESKTOP_CODING_WRITE_POLICY_ID:
        this.assertFields(descriptor, 'write', 'never', false, 'private');
        if (descriptor.timeoutMs > 60_000 || descriptor.maxConcurrency > 2 || !descriptor.supportsCancellation || descriptor.idempotent) {
          throw new EndpointToolPolicyError(`Coding write tool ${descriptor.name} violates its trusted policy`);
        }
        return;
      case 'device.foreground-read':
        this.assertFields(descriptor, 'read', 'always', true, 'private');
        if (descriptor.requiredPermissions.length === 0) {
          throw new EndpointToolPolicyError(`Personal tool ${descriptor.name} must declare a permission`);
        }
        return;
      case 'device.mobile-authorized-read':
      case 'device.foreground-mediated-read':
        this.assertFields(descriptor, 'read', 'never', true, 'private');
        if (descriptor.requiredPermissions.length === 0) {
          throw new EndpointToolPolicyError(`Personal tool ${descriptor.name} must declare a permission`);
        }
        return;
      case 'user.foreground-mediated-write':
        if (descriptor.effect === 'read') {
          throw new EndpointToolPolicyError(`Mediated tool ${descriptor.name} must declare a write effect`);
        }
        if (
          descriptor.confirmation !== 'never'
          || !descriptor.requiresForeground
          || descriptor.sensitivity !== 'private'
          || descriptor.requiredPermissions.length === 0
        ) {
          throw new EndpointToolPolicyError(`Mediated tool ${descriptor.name} violates its trusted policy`);
        }
        return;
      case 'user.foreground-write':
        if (descriptor.effect === 'read') {
          throw new EndpointToolPolicyError(`Mutating tool ${descriptor.name} cannot declare a read effect`);
        }
        if (
          descriptor.confirmation !== 'always'
          || !descriptor.requiresForeground
          || descriptor.sensitivity !== 'private'
          || descriptor.requiredPermissions.length === 0
        ) {
          throw new EndpointToolPolicyError(`Mutating tool ${descriptor.name} violates its trusted policy`);
        }
        return;
      case 'browser.control':
        this.assertFields(descriptor, 'write', 'never', false, 'private');
        if (descriptor.requiredPermissions.length !== 1
          || descriptor.requiredPermissions[0] !== 'browser-control'
          || descriptor.timeoutMs !== 120_000
          || descriptor.maxConcurrency !== BROWSER_CONTROL_ENDPOINT_DESCRIPTOR.maxConcurrency
          || descriptor.supportsCancellation !== true
          || descriptor.idempotent !== false) {
          throw new EndpointToolPolicyError(`Browser tool ${descriptor.name} violates its trusted policy`);
        }
        return;
      case EMBEDDED_BROWSER_DESCRIPTOR.policyId:
      case DESKTOP_MANAGED_BROWSER_DESCRIPTOR.policyId: {
        const expected = descriptor.policyId === DESKTOP_MANAGED_BROWSER_DESCRIPTOR.policyId
          ? DESKTOP_MANAGED_BROWSER_DESCRIPTOR : EMBEDDED_BROWSER_DESCRIPTOR;
        this.assertFields(descriptor, expected.effect, expected.confirmation, expected.requiresForeground, expected.sensitivity);
        if (descriptor.timeoutMs !== expected.timeoutMs || descriptor.maxConcurrency !== expected.maxConcurrency
          || descriptor.supportsCancellation !== expected.supportsCancellation || descriptor.idempotent !== expected.idempotent) {
          throw new EndpointToolPolicyError(`Embedded browser tool ${descriptor.name} violates its trusted policy`);
        }
        return;
      }
      case 'desktop.terminal-scoped':
        this.assertFields(descriptor, 'write', 'never', true, 'private');
        if (descriptor.timeoutMs !== 60000 || descriptor.maxConcurrency !== 1 || !descriptor.supportsCancellation || descriptor.idempotent) {
          throw new EndpointToolPolicyError('Terminal transport violates its trusted policy');
        }
        return;
      case 'browser.remote-session-scoped':
        this.assertFields(descriptor, 'write', 'always', true, 'private');
        if (descriptor.timeoutMs !== 30_000 || descriptor.maxConcurrency !== 1
          || !descriptor.supportsCancellation || descriptor.idempotent) {
          throw new EndpointToolPolicyError('Remote browser transport violates its trusted policy');
        }
        return;
      case 'bridge.authorized-artifact':
        if (
          descriptor.confirmation !== 'never'
          || descriptor.requiresForeground
          || descriptor.sensitivity !== 'private'
          || descriptor.requiredPermissions.length === 0
          || descriptor.maxConcurrency > ENDPOINT_MAX_CONCURRENT_INVOCATIONS
          || descriptor.timeoutMs > ENDPOINT_PRIVATE_MAX_TIMEOUT_MS
          || !descriptor.supportsCancellation
        ) {
          throw new EndpointToolPolicyError(`Bridge artifact tool ${descriptor.name} violates its trusted policy`);
        }
        return;
      case 'sandbox.isolated-compute':
        if (
          descriptor.confirmation !== 'never'
          || descriptor.requiresForeground
          || descriptor.sensitivity !== 'public'
          || descriptor.requiredPermissions.length === 0
          || descriptor.maxConcurrency > ENDPOINT_SANDBOX_MAX_CONCURRENT_INVOCATIONS
          || descriptor.timeoutMs > SANDBOX_MAX_COMMAND_TIMEOUT_MS
          || !descriptor.supportsCancellation
        ) {
          throw new EndpointToolPolicyError(`Sandbox tool ${descriptor.name} violates its trusted policy`);
        }
        return;
      default:
        throw new EndpointToolPolicyError(`Unknown endpoint policy: ${descriptor.policyId}`);
    }
  }

  private assertFields(
    descriptor: EndpointToolDescriptor,
    effect: EndpointToolDescriptor['effect'],
    confirmation: EndpointToolDescriptor['confirmation'],
    requiresForeground: boolean,
    sensitivity: EndpointToolDescriptor['sensitivity'],
  ): void {
    if (
      descriptor.effect !== effect
      || descriptor.confirmation !== confirmation
      || descriptor.requiresForeground !== requiresForeground
      || descriptor.sensitivity !== sensitivity
    ) {
      throw new EndpointToolPolicyError(`Tool ${descriptor.name} violates its trusted policy`);
    }
  }
}
