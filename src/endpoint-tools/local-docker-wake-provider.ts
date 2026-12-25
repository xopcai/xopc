import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

import {
  endpointArtifactExportDescriptor,
  endpointArtifactImportDescriptor,
  sandboxCommandDescriptor,
  SANDBOX_WORKSPACE_ACTIONS,
  sandboxWorkspaceDescriptor,
  type EndpointToolDescriptor,
} from '@xopcai/endpoint-tools-protocol';

import { runProcess } from '../process/run-process.js';
import {
  ManagedSandboxWakeCoordinator,
  type ManagedSandboxRecord,
  type ManagedSandboxWakeCoordinatorOptions,
  type SandboxWakeDriver,
} from './wake-coordinator.js';

const CONTAINER_NAME_RE = /^xopc-sandbox-[a-z0-9-]{1,64}$/;
const IMAGE_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9./:@_-]{1,255}$/;

export interface DockerSandboxContainerSpec {
  containerName: string;
  image: string;
  containerGatewayUrl: string;
  endpointId: string;
  displayName: string;
  workspaceVolumeOrPath: string;
  identityDir: string;
  bootstrapToken?: string;
  memoryLimit?: string;
  cpus?: string;
  pidsLimit?: number;
  hostPlatform?: NodeJS.Platform;
  cliEntrypointArgs?: string[];
}

export function defaultSandboxToolCatalog(): EndpointToolDescriptor[] {
  return [
    ...SANDBOX_WORKSPACE_ACTIONS.map((action) => sandboxWorkspaceDescriptor(action)),
    sandboxCommandDescriptor(),
    endpointArtifactExportDescriptor('sandbox'),
    endpointArtifactImportDescriptor('sandbox'),
  ];
}

/**
 * Rewrites loopback Gateway origins (`127.0.0.1` / `localhost`) to `host.docker.internal`
 * so `xopc sandbox-host` and `ArtifactBroker` transfers inside a local Docker container
 * reach the host Gateway cleanly on macOS, Windows, and Linux.
 */
export function toContainerReachableGatewayUrl(rawGatewayUrl: string): string {
  const parsed = new URL(rawGatewayUrl);
  if (['127.0.0.1', 'localhost', '[::1]', '0.0.0.0'].includes(parsed.hostname)) {
    parsed.hostname = 'host.docker.internal';
  }
  return parsed.origin;
}

export function assertValidSandboxContainerName(name: string): void {
  if (!CONTAINER_NAME_RE.test(name)) {
    throw new Error(`Invalid sandbox container name "${name}"; expected pattern ${CONTAINER_NAME_RE.source}`);
  }
}

export function buildDockerCreateArgs(spec: DockerSandboxContainerSpec): string[] {
  assertValidSandboxContainerName(spec.containerName);
  if (!IMAGE_REF_RE.test(spec.image)) {
    throw new Error(`Invalid Docker image reference: ${spec.image}`);
  }
  const platform = spec.hostPlatform ?? process.platform;
  const isBindPath = spec.workspaceVolumeOrPath.startsWith('/') || spec.workspaceVolumeOrPath.includes('\\');
  const workspaceMount = isBindPath
    ? `type=bind,source=${resolve(spec.workspaceVolumeOrPath)},target=/workspace`
    : `type=volume,source=${spec.workspaceVolumeOrPath},target=/workspace`;
  const identityMount = `type=bind,source=${resolve(spec.identityDir)},target=/var/lib/xopc-sandbox`;

  const entrypointArgs = spec.cliEntrypointArgs ?? [
    'sandbox-host',
    '--gateway-url',
    spec.containerGatewayUrl,
    '--workspace',
    '/workspace',
    '--identity',
    '/var/lib/xopc-sandbox/identity.json',
    '--endpoint-id',
    spec.endpointId,
    '--name',
    spec.displayName,
  ];

  return [
    'create',
    '--name',
    spec.containerName,
    '--init',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    `--pids-limit=${String(spec.pidsLimit ?? 256)}`,
    '--memory',
    spec.memoryLimit ?? '2g',
    '--cpus',
    spec.cpus ?? '2',
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,size=512m',
    ...(platform === 'linux' ? ['--add-host=host.docker.internal:host-gateway'] : []),
    '--mount',
    workspaceMount,
    '--mount',
    identityMount,
    ...(spec.bootstrapToken ? ['--env', `XOPC_SANDBOX_TOKEN=${spec.bootstrapToken}`] : []),
    spec.image,
    ...entrypointArgs,
  ];
}

export interface LocalDockerRunner {
  (args: string[], timeoutMs: number): Promise<{ exitCode: number | null; stdout: string; stderr: string }>;
}

const defaultDockerRunner: LocalDockerRunner = async (args, timeoutMs) => {
  const res = await runProcess({
    program: 'docker',
    args,
    timeoutMs,
    terminationPolicy: 'tree',
  });
  return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr };
};

export interface LocalDockerSandboxDriverOptions {
  image: string;
  resolveGatewayUrl: () => string;
  resolveBootstrapToken?: () => string | undefined;
  stateRootDir: string;
  memoryLimit?: string;
  cpus?: string;
  stopGraceSeconds?: number;
  hostPlatform?: NodeJS.Platform;
  runDocker?: LocalDockerRunner;
}

/**
 * Local Docker Engine implementation of `SandboxWakeDriver`.
 * Keeps workspace state in a named Docker volume (or host directory) and stops the container
 * on idle so CPU & RAM drop to zero while preserving instant `docker start` wake-up.
 */
export class LocalDockerSandboxDriver implements SandboxWakeDriver {
  private readonly runDocker: LocalDockerRunner;
  private readonly stopGraceSeconds: number;

  constructor(private readonly options: LocalDockerSandboxDriverOptions) {
    this.runDocker = options.runDocker ?? defaultDockerRunner;
    this.stopGraceSeconds = Math.max(1, Math.min(60, options.stopGraceSeconds ?? 10));
  }

  containerNameFor(record: ManagedSandboxRecord): string {
    const custom = typeof record.driverMetadata?.containerName === 'string'
      ? record.driverMetadata.containerName
      : undefined;
    if (custom) {
      assertValidSandboxContainerName(custom);
      return custom;
    }
    const slug = record.principalId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'default';
    return `xopc-sandbox-${slug}`;
  }

  async startInstance(record: ManagedSandboxRecord): Promise<void> {
    const containerName = this.containerNameFor(record);
    const inspect = await this.runDocker(['inspect', '--format', '{{.State.Status}}', containerName], 10_000);
    if (inspect.exitCode !== 0) {
      const identityDir = resolve(this.options.stateRootDir, 'identities', containerName);
      await mkdir(identityDir, { recursive: true, mode: 0o700 });
      const workspaceVolume = typeof record.driverMetadata?.workspaceVolumeOrPath === 'string'
        ? record.driverMetadata.workspaceVolumeOrPath
        : `${containerName}-ws`;
      const createArgs = buildDockerCreateArgs({
        containerName,
        image: this.options.image,
        containerGatewayUrl: toContainerReachableGatewayUrl(this.options.resolveGatewayUrl()),
        endpointId: record.endpointId,
        displayName: record.displayName,
        workspaceVolumeOrPath: workspaceVolume,
        identityDir,
        bootstrapToken: this.options.resolveBootstrapToken?.(),
        memoryLimit: this.options.memoryLimit,
        cpus: this.options.cpus,
        hostPlatform: this.options.hostPlatform,
      });
      const created = await this.runDocker(createArgs, 30_000);
      if (created.exitCode !== 0) {
        throw new Error(`docker create failed for ${containerName}: ${created.stderr || created.stdout}`);
      }
    }

    const status = inspect.stdout.trim();
    if (status !== 'running') {
      const started = await this.runDocker(['start', containerName], 20_000);
      if (started.exitCode !== 0) {
        throw new Error(`docker start failed for ${containerName}: ${started.stderr || started.stdout}`);
      }
    }
  }

  async stopInstance(record: ManagedSandboxRecord): Promise<void> {
    const containerName = this.containerNameFor(record);
    const stopped = await this.runDocker(['stop', '--time', String(this.stopGraceSeconds), containerName], (this.stopGraceSeconds + 10) * 1000);
    if (stopped.exitCode !== 0 && !stopped.stderr.includes('No such container')) {
      throw new Error(`docker stop failed for ${containerName}: ${stopped.stderr || stopped.stdout}`);
    }
  }
}

export function createLocalContainerWakeProvider(
  driverOptions: LocalDockerSandboxDriverOptions,
  coordinatorOptions?: Omit<ManagedSandboxWakeCoordinatorOptions, 'driver'>,
): { driver: LocalDockerSandboxDriver; coordinator: ManagedSandboxWakeCoordinator } {
  const driver = new LocalDockerSandboxDriver(driverOptions);
  const coordinator = new ManagedSandboxWakeCoordinator({
    ...coordinatorOptions,
    driver,
  });
  return { driver, coordinator };
}
