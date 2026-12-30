import { listImageProviderSpecs } from '@xopcai/image-providers';
import { input, password } from '@inquirer/prompts';
import { Command } from 'commander';

import { CredentialResolver } from '../../auth/credentials.js';
import { loadConfig } from '../../config/index.js';
import { getAgentDefaultModelRef, type Config } from '../../config/schema.js';
import { prepareUpdateGlobalDefaults } from '../../gateway/global-defaults-admin.js';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { AgentCatalogService } from '../../agent-catalog/service.js';
import {
  getAllModels,
  getAvailableModels,
  getConfiguredProviders,
  getProviderAuthState,
  getProviderDisplayName,
  isProviderConfigured,
  providerSupportsApiKey,
  providerSupportsOAuth,
  resolveModel,
} from '../../providers/index.js';

import { getContextWithOpts } from '../context.js';
import { register, formatExamples, type CLIContext } from '../registry.js';
import { colors } from '../utils/colors.js';
import { runCliOAuthLogin } from '../utils/oauth-login.js';
import { refreshUnboundCatalog } from '../../providers/unbound-catalog.js';
import { disconnectProvider } from '../../providers/provider-disconnect.js';
import { isRetiredModelProvider } from '../../providers/provider-policy.js';
import { XopcCloudAccountService } from '../../providers/xopc-cloud-account-service.js';
import { creditDecimal } from '@xopcai/gateway-contract';

const IMAGE_GENERATION_IDS = new Set(listImageProviderSpecs().flatMap(provider => provider.models.map(model => model.id)));

const VISION_IDS = new Set([
  'gpt-6-sol',
  'gpt-5.6-luna',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'claude-sonnet-5',
  'gemini-3.5-flash',
  'gemini-3.1-pro-preview',
  'gemini-3-flash-preview',
  'gemini-3-pro-preview',
  'gpt-4o',
  'gpt-4o-mini',
  'gpt-4-turbo',
  'claude-sonnet-4-5',
  'claude-haiku-3-5',
  'gemini-2.0-flash',
  'gemini-1.5-pro',
  'qwen-vl-max',
  'qwen2.5-vl-72b-instruct',
]);

type ModelsListOptions = {
  json?: boolean;
  all?: boolean;
  provider?: string;
};

type ModelsAuthListOptions = {
  provider?: string;
  json?: boolean;
};

type ModelsAuthLoginOptions = {
  method?: 'oauth' | 'api-key';
  setDefault?: boolean;
};

function currentModelRef(_config: Config): string | undefined {
  return getAgentDefaultModelRef();
}

function setDefaultModel(modelRef: string): void {
  const defaults = new AgentCatalogRepository().getSettings().defaults;
  const prep = prepareUpdateGlobalDefaults({
    defaults: {
      ...defaults,
      models: { ...defaults.models, chat: { primary: modelRef, fallbacks: [] } },
    },
  });
  if (prep.ok === false) {
    throw new Error(prep.error);
  }
  if (prep.data.changed) new AgentCatalogService().updateDefaults(prep.data.defaults);
}

function modelRef(provider: string, id: string): string {
  return `${provider}/${id}`;
}

async function runModelsList(options: ModelsListOptions): Promise<void> {
  const ctx = getContextWithOpts();
  const config = loadConfig(ctx.configPath);
  const configuredProviders = await getConfiguredProviders();
  const providerFilter = options.provider?.trim();
  if ((!providerFilter || providerFilter === 'unbound') && configuredProviders.includes('unbound')) {
    try {
      await refreshUnboundCatalog();
    } catch (err) {
      if (providerFilter) throw err;
      console.warn('Unbound AI catalog unavailable. Run xopc models list --provider unbound for details.');
    }
  }
  const models = (options.all ? getAllModels() : await getAvailableModels()).filter((m) =>
    providerFilter ? m.provider === providerFilter : true,
  );

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          defaultModel: currentModelRef(config) ?? null,
          providers: configuredProviders,
          models: models.map((m) => ({
            id: modelRef(m.provider, m.id),
            name: m.name,
            provider: m.provider,
            authConfigured: configuredProviders.includes(m.provider),
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log('\n🤖 Models\n');
  console.log('═'.repeat(60));

  console.log(`\n📌 Current default model: ${currentModelRef(config) ?? 'Not set'}\n`);

  const byProvider = new Map<string, typeof models>();
  for (const model of models) {
    const list = byProvider.get(model.provider) ?? [];
    list.push(model);
    byProvider.set(model.provider, list);
  }

  for (const [provider, providerModels] of byProvider) {
    const available = await isProviderConfigured(provider);
    console.log(`  [${provider}] ${available ? colors.green('configured') : colors.gray('not configured')}`);
    for (const model of providerModels) {
      const badges: string[] = [];
      if (model.provider !== 'unbound' && IMAGE_GENERATION_IDS.has(model.id)) badges.push('gen');
      if (model.input?.includes('image') || (model.provider !== 'unbound' && VISION_IDS.has(model.id))) badges.push('vision');
      const badgeStr = badges.length > 0 ? ` [${badges.join(', ')}]` : '';
      console.log(`    ${available ? '✓' : '○'} ${modelRef(model.provider, model.id)}${badgeStr}`);
    }
  }

  console.log('\nUsage:');
  console.log('   xopc models set deepseek/deepseek-flash');
  console.log('   xopc models auth login --provider anthropic');
  console.log('   xopc models auth paste-api-key --provider deepseek');
}

async function runModelsStatus(options: { json?: boolean }): Promise<void> {
  const ctx = getContextWithOpts();
  const config = loadConfig(ctx.configPath);
  const providers = Array.from(new Set(['unbound', ...getAllModels().map((m) => m.provider)])).sort();
  const auth = [];
  for (const provider of providers) {
    const state = await getProviderAuthState(provider);
    if (state.authMode !== 'none') {
      auth.push({ provider, ...state });
    }
  }

  if (options.json) {
    console.log(JSON.stringify({ defaultModel: currentModelRef(config) ?? null, auth }, null, 2));
    return;
  }

  console.log('\n🤖 Model status\n');
  console.log(`Default: ${currentModelRef(config) ?? 'Not set'}`);
  console.log('\nAuth:');
  if (auth.length === 0) {
    console.log('  No provider credentials configured.');
    return;
  }
  for (const entry of auth) {
    const status = entry.authStatus === 'connected' ? colors.green(entry.authStatus) : colors.yellow(entry.authStatus);
    console.log(`  ${entry.provider}: ${status} (${entry.authMode})`);
  }
}

async function runModelsSet(model: string): Promise<void> {
  if (model.startsWith('unbound/') && !getAllModels().some(m => m.provider === 'unbound')) {
    await refreshUnboundCatalog();
  }
  const resolved = resolveModel(model);
  const ref = modelRef(resolved.provider, resolved.id);
  setDefaultModel(ref);
  console.log(`✅ Default model set: ${ref}`);
}

async function runAuthList(options: ModelsAuthListOptions): Promise<void> {
  const resolver = new CredentialResolver();
  const profiles = (await resolver.listProfiles()).filter((profile) =>
    !isRetiredModelProvider(profile.provider) && (!options.provider || profile.provider === options.provider),
  );
  const oauthTokens = (await resolver.listOAuthTokens()).filter((token) =>
    !isRetiredModelProvider(token.provider) && (!options.provider || token.provider === options.provider),
  );

  if (options.json) {
    console.log(JSON.stringify({ profiles, oauth: oauthTokens }, null, 2));
    return;
  }

  console.log('\n🔐 Model auth\n');
  if (profiles.length === 0 && oauthTokens.length === 0) {
    console.log('  No model credentials configured.');
    return;
  }
  for (const profile of profiles) {
    console.log(`  ${profile.id}  ${colors.blue('api-key')}  ${profile.provider}  ${profile.source}`);
  }
  for (const token of oauthTokens) {
    const expires = token.expiresAt ? ` expires ${new Date(token.expiresAt).toLocaleString()}` : '';
    console.log(`  ${token.provider}:oauth  ${colors.yellow('oauth')}  ${token.hasAccess ? 'configured' : 'missing'}${expires}`);
  }
}

async function runAuthPasteApiKey(provider: string): Promise<void> {
  if (!providerSupportsApiKey(provider)) {
    throw new Error(`Provider ${provider} does not support API key auth`);
  }
  const prompt = provider === 'unbound' ? password : input;
  const key = await prompt({
    message: `API key for ${provider}:`,
    validate: (value: string) => value.trim().length > 0 || 'Required',
  });
  await new CredentialResolver().saveApiKey(provider, key.trim(), { profileName: 'default' });
  console.log(`✅ API key saved for ${provider}`);
}

function resolveAuthMethod(provider: string, rawMethod?: string): 'oauth' | 'api-key' {
  if (rawMethod && rawMethod !== 'oauth' && rawMethod !== 'api-key') {
    throw new Error(`Unsupported auth method: ${rawMethod}`);
  }
  if (rawMethod === 'oauth' || rawMethod === 'api-key') return rawMethod;
  return providerSupportsOAuth(provider) ? 'oauth' : 'api-key';
}

async function runAuthLogin(provider: string, options: ModelsAuthLoginOptions): Promise<void> {
  const method = resolveAuthMethod(provider, options.method);
  if (method === 'api-key') {
    await runAuthPasteApiKey(provider);
  } else {
    if (!providerSupportsOAuth(provider)) {
      throw new Error(`Provider ${provider} does not support OAuth`);
    }
    console.log(`\n🔐 Starting ${getProviderDisplayName(provider)} OAuth login...`);
    await runCliOAuthLogin({ provider, onProgress: (message) => console.log(' →', message) });
    console.log(`✅ OAuth login successful for ${provider}`);
  }

  if (options.setDefault) {
    if (provider === 'unbound') await refreshUnboundCatalog();
    const first = getAllModels().find((model) => model.provider === provider);
    if (!first) throw new Error(`No models found for provider ${provider}`);
    await runModelsSet(modelRef(first.provider, first.id));
  }
}

async function runAuthLogout(provider: string): Promise<void> {
  await disconnectProvider(provider);
  console.log(`✅ Credentials removed for ${provider}`);
}

function createModelsCommand(_ctx: CLIContext): Command {
  const cmd = new Command('models')
    .description('List and manage models and model auth')
    .addHelpText(
      'after',
      formatExamples([
        'xopc models --json',
        'xopc models list',
        'xopc models status',
        'xopc models set deepseek/deepseek-flash',
        'xopc models auth list',
        'xopc models auth login --provider anthropic',
        'xopc models auth paste-api-key --provider deepseek',
      ]),
    );

  cmd
    .command('list', { isDefault: true })
    .description('List available models (default)')
    .option('--json', 'Output as JSON', false)
    .option('--all, -a', 'Show all built-in models', false)
    .option('--provider <id>', 'Filter by provider id')
    .action(async (options) => {
      await runModelsList(options);
    });

  cmd
    .command('status')
    .description('Show default model and provider auth status')
    .option('--json', 'Output as JSON', false)
    .action(async (options: { json?: boolean }) => {
      await runModelsStatus(options);
    });

  cmd
    .command('set <model>')
    .description('Set the default model')
    .action(async (model: string) => {
      await runModelsSet(model);
    });

  const cloud = cmd.command('cloud').description('Inspect XOPC Cloud Credit usage');
  cloud.command('balance').option('--json', 'Output the versioned Credit summary').action(async (options) => {
    const summary = await new XopcCloudAccountService().getSummary();
    if (!summary) throw new Error('XOPC Cloud is not configured');
    if (options.json) { console.log(JSON.stringify(summary, null, 2)); return; }
    console.log(`Available: ${creditDecimal(summary.balance.availableCreditMicro)} Credits`);
    console.log(`Reserved: ${creditDecimal(summary.balance.usageReservedCreditMicro)} Credits`);
    console.log(`Last 7 days: ${creditDecimal(summary.usage.chargedCreditMicro)} Credits`);
    console.log(`Details: ${summary.links.details}`);
  });
  cloud.command('receipt <requestId>').option('--json', 'Output the billing receipt').action(async (requestId, options) => {
    const receipt = await new XopcCloudAccountService().getReceipt(requestId);
    if (!receipt) throw new Error('XOPC Cloud is not configured');
    if (options.json) { console.log(JSON.stringify(receipt, null, 2)); return; }
    console.log(`State: ${receipt.state}`);
    console.log(`Charged: ${receipt.chargedCreditMicro === null ? 'pending' : `${creditDecimal(receipt.chargedCreditMicro)} Credits`}`);
    console.log(`Reserved: ${creditDecimal(receipt.reservedCreditMicro)} Credits`);
    console.log(`Released: ${creditDecimal(receipt.releasedCreditMicro)} Credits`);
  });
  cloud.command('budget <id>').option('--json', 'Output the budget contract').action(async (id, options) => {
    const budget = await new XopcCloudAccountService().getBudget(id);
    if (!budget) throw new Error('XOPC Cloud is not configured');
    if (options.json) { console.log(JSON.stringify(budget, null, 2)); return; }
    console.log(`Limit: ${creditDecimal(budget.limitCreditMicro)} Credits`);
    console.log(`Charged: ${creditDecimal(budget.chargedCreditMicro)} Credits`);
    console.log(`Reserved: ${creditDecimal(budget.reservedCreditMicro)} Credits`);
    console.log(`Remaining: ${creditDecimal(budget.remainingCreditMicro)} Credits`);
  });

  const auth = cmd.command('auth').description('Manage model provider auth');

  auth
    .command('list')
    .description('List model auth credentials')
    .option('--provider <id>', 'Filter by provider id')
    .option('--json', 'Output as JSON', false)
    .action(async (options: ModelsAuthListOptions) => {
      await runAuthList(options);
    });

  auth
    .command('login')
    .description('Run provider auth flow')
    .requiredOption('--provider <id>', 'Provider id')
    .option('--method <method>', 'Auth method: oauth or api-key')
    .option('--set-default', 'Set the provider first model as default after login', false)
    .action(async (options: ModelsAuthLoginOptions & { provider: string }) => {
      try {
        await runAuthLogin(options.provider, options);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  auth
    .command('paste-api-key')
    .description('Paste and save an API key')
    .requiredOption('--provider <id>', 'Provider id')
    .action(async (options: { provider: string }) => {
      await runAuthPasteApiKey(options.provider);
    });

  auth
    .command('logout')
    .description('Remove provider credentials')
    .requiredOption('--provider <id>', 'Provider id')
    .action(async (options: { provider: string }) => {
      await runAuthLogout(options.provider);
    });

  return cmd;
}

register({
  id: 'models',
  name: 'models',
  description: 'List and manage models and model auth',
  factory: createModelsCommand,
  metadata: {
    category: 'utility',
    examples: ['xopc models list', 'xopc models status', 'xopc models auth list'],
  },
});

export { createModelsCommand };
