/**
 * Extension API Implementation
 * 
 *  Complete extension API with strong typing, security, and provider support.
 */

import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { Command } from 'commander';
import type {
  ExtensionApi,
  ExtensionLogger,
  ExtensionRuntime,
  ExtensionCliRegistration,
  GatewayMethodHandler,
  HttpRequestHandler,
  ExtensionCommand,
  ExtensionCommandContext,
  ExtensionCommandHandler,
  ExtensionReloadHandler,
  ExtensionService,
  HookHandlerMap,
  ExtensionHookEvent,
  ExtensionHookHandler,
  HookExecutionMode,
  TuiExtensionRegistrar,
  ExtensionSendUserMessageOptions,
  ExtensionUserMessageContent,
  ExtensionCustomMessage,
  ExtensionSendMessageOptions,
} from './types/index.js';
import type { CommandContribution, ContractDeclaration } from './types/manifest.js';
import type { CommandDefinition } from '../chat-commands/types.js';
import { commandRegistry } from '../chat-commands/registry.js';
import type { ChannelPlugin } from '../channels/plugin-types.js';
import {
  HOOK_EXECUTION_MODES,
} from './types/hooks.js';
import type { Config } from '../config/config-surface.js';
import type { Config as SchemaConfig } from '../config/schema.js';
import { homedir } from 'node:os';
import { resolve, isAbsolute } from 'path';
import { EventEmitter } from 'events';
import { createLogger } from '../utils/logger.js';
import { TypedEventBus } from './typed-event-bus.js';
import { ExtensionRegistryImpl } from './extension-registry-impl.js';
import { registerMarketplaceAdapter as _registerMarketplaceAdapter, unregisterMarketplaceAdapter as _unregisterMarketplaceAdapter } from '../agent/skills/marketplace/registry.js';
import { registerEventSource, verifiedEventSourceGrant, type EventSource } from './event-source-grant.js';
import { registerSpeechProvider as registerSpeechProviderInRegistry } from '../voice/tts/speech-registry.js';
import type { SpeechProviderPlugin } from '../voice/tts/speech-provider-types.js';
import { registerMediaUnderstandingProvider as registerMediaUnderstandingProviderInRegistry } from '../media-understanding/registry.js';
import type { MediaUnderstandingProvider } from '../media-understanding/types.js';
import { registerMigration as registerRuntimeMigration, unregisterMigrationsForSource } from '../migrations/registry.js';
import type { Migration } from '../migrations/types.js';
import { getProviderRegistry } from '../providers/plugin-registry.js';
import {
  registerChannelWebhookRoute,
  type ChannelWebhookHandler,
} from '../channels/channel-webhook-bridge.js';

const EXTENSION_COMMAND_TIMEOUT_MS = 30_000;

function runCommandWithTimeout<T>(promise: Promise<T>, commandName: string): Promise<T> {
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      rejectPromise(new Error(`Extension command "/${commandName}" timed out after ${EXTENSION_COMMAND_TIMEOUT_MS}ms`));
    }, EXTENSION_COMMAND_TIMEOUT_MS);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolvePromise(val);
      },
      (err) => {
        clearTimeout(timer);
        rejectPromise(err);
      },
    );
  });
}

export class ExtensionApiImpl implements ExtensionApi {
  private _tools: Map<string, AgentTool> = new Map();
  private _hooks: Map<string, Set<Function>> = new Map();
  //  Strongly typed hooks (for on() method)
  private _typedHooks: Map<ExtensionHookEvent, Set<Function>> = new Map();
  private _eventBus = new EventEmitter();
  private _typedEventBus: TypedEventBus;
  
  //  Unified Registry
  private _registry: ExtensionRegistryImpl;

  private readonly _runtime: ExtensionRuntime;

  private _reloadConfigPrefixes: string[] = [];
  private _registeredCommandIds: string[] = [];
  private _registeredSpeechProviderIds: string[] = [];
  private _registeredMediaUnderstandingProviderIds: string[] = [];
  private _registeredMarketplaceAdapterIds: string[] = [];
  private _providerCleanup: Array<() => void> = [];
  private readonly _manifestCommands = new Map<string, CommandContribution>();

  constructor(
    public readonly id: string,
    public readonly name: string,
    public readonly version: string | undefined,
    public readonly source: string,
    public readonly config: Config,
    public readonly extensionConfig: Record<string, unknown>,
    private readonly _logger: ExtensionLogger,
    private readonly _resolvePath: (input: string) => string,
    private readonly _coreRegistry?: ExtensionRegistryImpl,
    private readonly _contracts: ContractDeclaration = {},
    runtime?: ExtensionRuntime,
  ) {
    // Initialize typed event bus
    this._typedEventBus = new TypedEventBus({
      logger: _logger,
    });
    this._attachSafeErrorListener();
    
    this._registry = _coreRegistry ?? new ExtensionRegistryImpl();
    this._runtime =
      runtime ??
      ({
        config: this.config,
        log: this._logger,
      } as ExtensionRuntime);
  }

  private _attachSafeErrorListener(): void {
    this._eventBus.on('error', (err: unknown) => {
      this._logger.error(
        `Unhandled eventBus error: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  get logger(): ExtensionLogger {
    return this._logger;
  }

  get runtime(): ExtensionRuntime {
    return this._runtime;
  }

  private _assertContract(kind: keyof ContractDeclaration, value: string): void {
    const declared = this._contracts[kind];
    if (!declared?.length) {
      throw new Error(
        `Extension ${this.id} attempted to register ${kind}:${value}, but manifest contracts.${kind} is missing`,
      );
    }
    const allowed = declared.some((entry) => {
      if (entry === value) return true;
      if (entry.endsWith('*')) return value.startsWith(entry.slice(0, -1));
      return false;
    });
    if (!allowed) {
      throw new Error(
        `Extension ${this.id} attempted to register ${kind}:${value}, but it is not declared in manifest contracts.${kind}`,
      );
    }
  }

  registerTool(tool: AgentTool): void {
    if (!tool?.name?.trim() || typeof tool.execute !== 'function') {
      throw new Error(`Extension ${this.id} attempted to register an invalid tool definition`);
    }
    this._assertContract('tools', tool.name);
    if (this._tools.has(tool.name)) {
      this._logger.warn(`Tool ${tool.name} already registered, overwriting`);
    }
    this._tools.set(tool.name, tool);
    this._logger.info(`Registered tool: ${tool.name}`);
  }

  registerHook(event: string, handler: Function, opts?: { priority?: number; once?: boolean }): void {
    this._assertContract('hooks', event);
    if (!this._hooks.has(event)) {
      this._hooks.set(event, new Set());
    }
    const hookEvent = event as ExtensionHookEvent;
    const registeredHandler: ExtensionHookHandler = opts?.once
      ? async (...args: Parameters<ExtensionHookHandler>) => {
          try {
            return await (handler as ExtensionHookHandler)(...args);
          } finally {
            this._hooks.get(event)?.delete(registeredHandler);
            this._registry.removeHook(hookEvent, registeredHandler);
          }
        }
      : handler as ExtensionHookHandler;
    this._hooks.get(event)!.add(registeredHandler);
    this._registry.addHook(hookEvent, registeredHandler, this.id, opts?.priority ?? 0);
    this._logger.info(`Registered hook: ${event}`);
  }

  /**
   *  Strongly typed hook registration
   * Provides compile-time type checking and IDE autocomplete
   * 
   * @example
   * api.on('before_agent_start', async (event, ctx) => {
   *   console.log('Agent starting with prompt:', event.prompt);
   *   return { systemPrompt: event.systemPrompt };
   * });
   */
  onHook<K extends ExtensionHookEvent>(
    hookName: K,
    handler: HookHandlerMap[K],
    opts?: { priority?: number },
  ): void {
    this._assertContract('hooks', hookName);
    // Get execution mode for this hook
    const mode = (HOOK_EXECUTION_MODES as Record<string, HookExecutionMode>)[hookName];
    
    if (!this._typedHooks.has(hookName)) {
      this._typedHooks.set(hookName, new Set());
    }
    
    this._typedHooks.get(hookName)!.add(handler);
    this._registry.addHook(
      hookName,
      handler as ExtensionHookHandler,
      this.id,
      opts?.priority ?? 0,
    );

    this._logger.debug(`Registered typed hook: ${hookName} (mode: ${mode})`);
  }

  /**
   *  Get typed hooks for a specific event
   */
  _getTypedHooks<K extends ExtensionHookEvent>(hookName: K): HookHandlerMap[K][] {
    const hooks = this._typedHooks.get(hookName);
    return hooks ? Array.from(hooks) as HookHandlerMap[K][] : [];
  }

  /** Adds a ChannelPlugin to the extension registry; emits `channel:register` for observability. */
  registerChannel(registration: { plugin: ChannelPlugin }): void {
    const plugin = registration.plugin;
    this._assertContract('channels', plugin.id);
    this._registry.addChannelPlugin(plugin, this.id);
    for (const migration of plugin.migrations ?? []) {
      this.registerMigration(migration);
    }
    this._eventBus.emit('channel:register', plugin);
    this._logger.info(`Registered channel plugin: ${plugin.id}`);
  }

  registerHttpRoute(path: string, handler: HttpRequestHandler): void {
    this._assertContract('httpRoutes', path);
    this._registry.addHttpRoute(path, handler, this.id);
    this._eventBus.emit('http:route', { path, handler });
    this._logger.info(`Registered HTTP route: ${path}`);
  }

  registerCommand(command: ExtensionCommand): void {
    this._assertContract('commands', command.name);
    const commandId = `ext.${this.id}.${command.name}`;

    const definition: CommandDefinition = {
      id: commandId,
      name: command.name,
      aliases: command.aliases,
      description: command.description,
      category: 'extension',
      scope: command.scope ?? ['global'],
      acceptsArgs: command.acceptsArgs,
      examples: command.examples,
      handler: async (ctx, args) => {
        const extensionCtx: ExtensionCommandContext = {
          conversationId: ctx.conversationId,
          source: ctx.source,
          isGroup: ctx.isGroup,
          config: ctx.config as SchemaConfig as ExtensionCommandContext['config'],
          reply: (text: string) => ctx.reply(text),
        };

        try {
          const result = await runCommandWithTimeout(
            Promise.resolve().then(() => command.handler(args, extensionCtx)),
            command.name,
          );

          if (!result) {
            return { content: '', success: true };
          }
          return {
            content: result.content,
            success: result.success ?? true,
          };
        } catch (err) {
          this._logger.error(
            `Command /${command.name} failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          throw err;
        }
      },
    };

    commandRegistry.register(definition);
    this._registeredCommandIds.push(commandId);
    this._registry.addCommand(command, this.id);

    this._eventBus.emit('command:register', command);
    this._logger.info(`Registered chat command: /${command.name}`);
  }

  /** Injected from manifest `ui.contributions.commands` by the loader. */
  _setManifestCommands(commands: CommandContribution[]): void {
    this._manifestCommands.clear();
    for (const c of commands) {
      this._manifestCommands.set(c.id, c);
    }
  }

  onCommand(commandId: string, handler: ExtensionCommandHandler): void {
    const meta = this._manifestCommands.get(commandId);
    if (!meta) {
      throw new Error(
        `Extension ${this.id} attempted to bind command ${commandId}, but it is not declared in manifest ui.contributions.commands`,
      );
    }
    let name: string;
    if (meta.chatAlias?.trim()) {
      name = meta.chatAlias.trim().replace(/^\//, '');
    } else {
      name = meta.id.includes('.') ? (meta.id.split('.').pop() ?? meta.id) : meta.id;
    }
    if (!name) {
      name = meta.id;
    }
    this.registerCommand({
      name,
      description: meta.title,
      handler,
    });
    this._logger.info(`Bound manifest command "${commandId}" as /${name}`);
  }

  registerMigration(migration: Migration): void {
    this._registry.addMigrationRegistration({ extensionId: this.id, migration });
    registerRuntimeMigration(`extension:${this.id}`, migration);
    this._logger.info(`Registered migration: ${migration.id}`);
  }

  registerReload(handler: ExtensionReloadHandler): void {
    const prefixes =
      this._reloadConfigPrefixes.length > 0
        ? this._reloadConfigPrefixes
        : [`extensions.${this.id}`];

    this._registry.addReloadRegistration({
      extensionId: this.id,
      handler,
      configPrefixes: prefixes,
    });
    this._logger.info('Registered reload handler');
  }

  /** Called from loader when manifest declares `reload.configPrefixes`. */
  _setReloadConfigPrefixes(prefixes: string[]): void {
    this._reloadConfigPrefixes = [...prefixes];
  }

  registerEventSource(source: EventSource): void {
    this._assertContract('eventSources', source.id);
    if (this.id === 'followups') throw new Error('Reserved event source namespace');
    const grant = verifiedEventSourceGrant(this.id, this.source, this.extensionConfig, source);
    this._providerCleanup.push(registerEventSource(this.id, source, grant));
  }

  registerService(service: ExtensionService): void {
    this._assertContract('services', service.id);
    this._registry.addService(service, this.id);
    this._eventBus.emit('service:register', service);
    this._logger.info(`Registered service: ${service.id}`);
  }

  registerGatewayMethod(method: string, handler: GatewayMethodHandler): void {
    this._assertContract('gatewayMethods', method);
    this._registry.addGatewayMethod(method, handler, this.id);
    this._eventBus.emit('gateway:method', { method, handler });
    this._logger.info(`Registered gateway method: ${method}`);
  }

  registerCli(
    factory: (ctx: { program: Command }) => void,
    opts?: { commands: string[] },
  ): void {
    for (const command of opts?.commands ?? []) {
      this._assertContract('cliCommands', command);
    }
    const reg: ExtensionCliRegistration = {
      extensionId: this.id,
      commands: opts?.commands ?? [],
      factory,
    };
    this._registry.addCliRegistration(reg);
    this._eventBus.emit('cli:register', reg);
    this._logger.info(
      `Registered CLI factory${opts?.commands?.length ? ` (${opts.commands.join(', ')})` : ''}`,
    );
  }

  resolvePath(input: string): string {
    return this._resolvePath(input);
  }

  emit(event: string, data: unknown): void {
    this._eventBus.emit(event, data);
  }

  on(event: string, handler: (data: unknown) => void): void {
    this._eventBus.on(event, handler);
  }

  off(event: string, handler: (data: unknown) => void): void {
    this._eventBus.off(event, handler);
  }

  //  Typed Event Bus
  get events(): TypedEventBus {
    return this._typedEventBus;
  }

  //  Unified Registry Methods
  
  /**
   * Register a full ProviderPlugin
   */
  registerProvider(plugin: import('./types/providers.js').ProviderPlugin): void {
    this._assertContract('providers', plugin.id);
    this._providerCleanup.push(getProviderRegistry().register(plugin));
    this._logger.info(`Extension registered provider: ${plugin.id}`);
  }

  registerSpeechProvider(plugin: SpeechProviderPlugin): void {
    this._assertContract('speechProviders', plugin.id);
    this._providerCleanup.push(registerSpeechProviderInRegistry(plugin));
    if (!this._registeredSpeechProviderIds.includes(plugin.id)) {
      this._registeredSpeechProviderIds.push(plugin.id);
    }
    this._logger.info(`Registered speech provider: ${plugin.id}`);
  }

  /** Speech provider ids registered through this extension API instance. */
  getRegisteredSpeechProviderIds(): readonly string[] {
    return [...this._registeredSpeechProviderIds];
  }

  registerMediaUnderstandingProvider(plugin: MediaUnderstandingProvider): void {
    this._assertContract('mediaUnderstandingProviders', plugin.id);
    this._providerCleanup.push(registerMediaUnderstandingProviderInRegistry(plugin));
    if (!this._registeredMediaUnderstandingProviderIds.includes(plugin.id)) {
      this._registeredMediaUnderstandingProviderIds.push(plugin.id);
    }
    this._logger.info(`Registered media understanding provider: ${plugin.id}`);
  }

  /** Media understanding provider ids registered through this extension API instance. */
  getRegisteredMediaUnderstandingProviderIds(): readonly string[] {
    return [...this._registeredMediaUnderstandingProviderIds];
  }

  /**
   * Register a skills marketplace adapter so it appears in the UI provider picker.
   */
  registerMarketplaceAdapter(registration: {
    adapter: import('../agent/skills/marketplace/adapter.types.js').SkillsMarketplaceAdapter;
    displayName?: string;
  }): void {
    const adapterId = registration.adapter.id;
    this._assertContract('marketplaceAdapters', adapterId);
    _registerMarketplaceAdapter(registration);
    if (!this._registeredMarketplaceAdapterIds.includes(adapterId)) {
      this._registeredMarketplaceAdapterIds.push(adapterId);
    }
    this._logger.info(`Extension registered marketplace adapter: ${adapterId}`);
  }

  registerWebhookRoute(path: string, handler: ChannelWebhookHandler): () => void {
    this._assertContract('httpRoutes', path);
    const unregister = registerChannelWebhookRoute({
      path,
      ownerId: `extension:${this.id}`,
      handler,
    });
    this._providerCleanup.push(unregister);
    this._logger.info(`Registered webhook route: ${path}`);
    return unregister;
  }

  registerTui(register: TuiExtensionRegistrar): void {
    this._assertContract('tui', this.id);
    this._registry.addTuiRegistration(this.id, register);
    this._logger.info('Registered TUI contributions (deferred until xopc tui starts)');
  }

  setLabel(entryId: string, label: string | undefined): void {
    this._runtime.setLabel?.(entryId, label);
  }

  sendUserMessage(
    content: ExtensionUserMessageContent,
    options?: ExtensionSendUserMessageOptions,
  ): void {
    this._runtime.sendUserMessage?.(content, options);
  }

  appendEntry<T = unknown>(customType: string, data?: T): void {
    this._runtime.appendEntry?.(customType, data);
  }

  sendMessage<T = unknown>(
    message: ExtensionCustomMessage<T>,
    options?: ExtensionSendMessageOptions,
  ): void {
    this._runtime.sendMessage?.(message, options);
  }

  // Internal methods for extension manager
  _getTools(): Map<string, AgentTool> {
    return this._tools;
  }

  _getHooks(): Map<string, Set<Function>> {
    return this._hooks;
  }

  _getEventBus(): EventEmitter {
    return this._eventBus;
  }

  _cleanup(): void {
    for (const commandId of this._registeredCommandIds) {
      commandRegistry.unregister(commandId);
    }
    this._registeredCommandIds = [];
    this._manifestCommands.clear();

    this._registry.removeReloadRegistration(this.id);
    unregisterMigrationsForSource(`extension:${this.id}`);

    for (const adapterId of this._registeredMarketplaceAdapterIds) {
      _unregisterMarketplaceAdapter(adapterId);
    }
    this._registeredMarketplaceAdapterIds = [];

    for (const cleanup of this._providerCleanup.splice(0).reverse()) cleanup();

    this._tools.clear();
    this._registeredSpeechProviderIds = [];
    this._registeredMediaUnderstandingProviderIds = [];
    this._typedEventBus.cleanupAll();
    this._eventBus.removeAllListeners();
    this._attachSafeErrorListener();
    this._hooks.clear();
    this._typedHooks.clear();
  }
}

// ============================================================================
// Default Logger
// ============================================================================

export function createExtensionLogger(prefix: string): ExtensionLogger {
  const childLogger = createLogger(`Extension:${prefix}`);

  return {
    debug: (msg: string) => childLogger.debug(msg),
    info: (msg: string) => childLogger.info(msg),
    warn: (msg: string) => childLogger.warn(msg),
    error: (msg: string) => childLogger.error(msg),
  };
}

// ============================================================================
// Path Resolver
// ============================================================================

export function createPathResolver(extensionDir: string, workspaceDir: string) {
  return (input: string): string => {
    if (input.startsWith('~')) {
      return input.replace(/^~/, homedir());
    }
    if (input.startsWith('.')) {
      return resolve(extensionDir, input);
    }
    if (!isAbsolute(input)) {
      return resolve(workspaceDir, input);
    }
    return input;
  };
}
