import { Command } from 'commander';

import { connectSandboxHost } from '../../endpoint-tools/sandbox-host.js';
import { register } from '../registry.js';

register({
  id: 'sandbox-host',
  name: 'sandbox-host',
  description: 'Connect an isolated stateless sandbox workspace daemon to a Gateway',
  metadata: { category: 'runtime' },
  factory: () =>
    new Command('sandbox-host')
      .description('Connect an isolated stateless sandbox workspace daemon to a Gateway')
      .requiredOption('--gateway-url <url>', 'Gateway origin URL (https://... or http://127.0.0.1:PORT)')
      .requiredOption('--workspace <path>', 'Isolated sandbox workspace root directory')
      .requiredOption('--identity <path>', 'Private 0600 ECDSA identity file path for this sandbox host')
      .option('--token-env <name>', 'Environment variable holding the bootstrap token for first enrollment', 'XOPC_SANDBOX_TOKEN')
      .option('--endpoint-id <id>', 'Optional explicit endpoint ID (defaults to <principalId>:sandbox)')
      .option('--name <displayName>', 'Display name advertised to the Brain', 'xopc Cloud Sandbox')
      .action(
        async (options: {
          gatewayUrl: string;
          workspace: string;
          identity: string;
          tokenEnv: string;
          endpointId?: string;
          name?: string;
        }) => {
          if (!/^[A-Z][A-Z0-9_]*$/.test(options.tokenEnv)) {
            throw new Error('--token-env must be an uppercase environment variable name');
          }
          const token = process.env[options.tokenEnv];
          const host = await connectSandboxHost({
            gatewayUrl: options.gatewayUrl,
            token,
            identityPath: options.identity,
            workspaceRoot: options.workspace,
            endpointId: options.endpointId,
            displayName: options.name,
          });
          console.log(`Sandbox host connected: ${host.endpointId} (principal=${host.principalId})`);
          let stop!: () => void;
          const stopped = new Promise<void>((resolve) => {
            stop = resolve;
          });
          process.once('SIGINT', stop);
          process.once('SIGTERM', stop);
          try {
            await stopped;
          } finally {
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
            await host.close();
          }
        },
      ),
});
