import { cloudThinkingOverrides } from './cloud-thinking.js';
/**
 * Model Registry - manages built-in and custom models from models.json
 * 
 * Features:
 * - Loads built-in models from @earendil-works/pi-ai
 * - Loads custom models from ~/.xopc/models.json
 * - Supports provider baseUrl/headers overrides
 * - Supports per-model overrides (modelOverrides)
 * - API key resolution with shell commands, env vars, and literals
 * - Hot reload support
 */

import {
	type Api,
	getModels as getPiAiModels,
	getProviders as getPiAiProviders,
	type Model,
} from '@earendil-works/pi-ai/compat';
import { existsSync, readFileSync } from 'fs';
import { resolveHeaders } from '../config/resolve-config-value.js';
import { getModelsJsonPath } from '../config/models-json.js';
import type {
	ModelsJsonConfig,
	ModelOverride,
} from '../config/models-json.js';
import { validateModelsConfig, getDefaultModelValues } from '../config/models-json.js';
import { createLogger } from '../utils/logger.js';
import { getApiKeyFromEnv, resolveModelApiKeyConfig } from './env-keys.js';
import { getModelCatalogStore, type CatalogSource, type ModelCatalogStore } from './model-catalog-store.js';
import { splitProviderModelRef } from './model-ref.js';
import { isRetiredModelProvider } from './provider-policy.js';
import { DOMESTIC_PROVIDER_PRESETS, providerConfigFromDomesticPreset } from './domestic-presets.js';
import { isLocalCompletionsProvider } from './local-model.js';
import { isProviderApiDiscoverable } from './model-discovery.js';

const log = createLogger('ModelRegistry');

/** Provider override config (baseUrl, headers, apiKey) without custom models */
interface ProviderOverride {
	baseUrl?: string;
	headers?: Record<string, string>;
	apiKey?: string;
}

/** Result of loading custom models from models.json */
interface CustomModelsResult {
	models: Model<Api>[];
	providers: ModelsJsonConfig['providers'];
	/** Providers with baseUrl/headers/apiKey overrides for built-in models */
	overrides: Map<string, ProviderOverride>;
	/** Per-model overrides: provider -> modelId -> override */
	modelOverrides: Map<string, Map<string, ModelOverride>>;
	/** Custom provider API key configs for fallback resolution */
	apiKeyConfigs: Map<string, string>;
	error: string | undefined;
}

function emptyCustomModelsResult(error?: string): CustomModelsResult {
	return {
		models: [],
		providers: {},
		overrides: new Map(),
		modelOverrides: new Map(),
		apiKeyConfigs: new Map(),
		error,
	};
}

/**
 * Deep merge compat settings
 */
function mergeCompat(
	baseCompat: Model<Api>['compat'],
	overrideCompat: ModelOverride['compat'],
): Model<Api>['compat'] | undefined {
	if (!overrideCompat) return baseCompat;

	const base = baseCompat as Record<string, unknown> | undefined;
	const override = overrideCompat as Record<string, unknown>;
	const merged = { ...base, ...override } as Record<string, unknown>;

	// Deep merge nested routing objects
	const baseCompletions = base as { openRouterRouting?: unknown; vercelGatewayRouting?: unknown } | undefined;
	const overrideCompletions = override as { openRouterRouting?: unknown; vercelGatewayRouting?: unknown };

	if (baseCompletions?.openRouterRouting || overrideCompletions?.openRouterRouting) {
		(merged as { openRouterRouting: unknown }).openRouterRouting = {
			...((baseCompletions?.openRouterRouting as object) || {}),
			...((overrideCompletions?.openRouterRouting as object) || {}),
		};
	}

	if (baseCompletions?.vercelGatewayRouting || overrideCompletions?.vercelGatewayRouting) {
		(merged as { vercelGatewayRouting: unknown }).vercelGatewayRouting = {
			...((baseCompletions?.vercelGatewayRouting as object) || {}),
			...((overrideCompletions?.vercelGatewayRouting as object) || {}),
		};
	}

	return merged as Model<Api>['compat'];
}

/**
 * Apply a model override to a model
 */
function applyModelOverride(model: Model<Api>, override: ModelOverride): Model<Api> {
	const result = { ...model };

	if (override.name !== undefined) result.name = override.name;
	if (override.reasoning !== undefined) result.reasoning = override.reasoning;
	if (override.thinkingLevelMap !== undefined) result.thinkingLevelMap = override.thinkingLevelMap;
	if (override.input !== undefined) result.input = override.input as ('text' | 'image')[];
	if (override.contextWindow !== undefined) result.contextWindow = override.contextWindow;
	if (override.maxTokens !== undefined) result.maxTokens = override.maxTokens;

	// Merge cost (partial override)
	if (override.cost) {
		result.cost = {
			input: override.cost.input ?? model.cost.input,
			output: override.cost.output ?? model.cost.output,
			cacheRead: override.cost.cacheRead ?? model.cost.cacheRead,
			cacheWrite: override.cost.cacheWrite ?? model.cost.cacheWrite,
		};
	}

	// Merge headers
	if (override.headers) {
		const resolvedHeaders = resolveHeaders(override.headers);
		result.headers = resolvedHeaders ? { ...model.headers, ...resolvedHeaders } : model.headers;
	}

	// Deep merge compat
	result.compat = mergeCompat(model.compat, override.compat);
	if (override.supportsTools !== undefined) Object.assign(result, { supportsTools: override.supportsTools });
	return result;
}

/**
 * Model Registry - manages all models (built-in + custom)
 */
export class ModelRegistry {
	private models: Model<Api>[] = [];
	private customProviderApiKeys: Map<string, string> = new Map();
	private loadError: string | undefined = undefined;
	private loaded = false;
	private prewarmPromise: Promise<void> | null = null;

	// Performance caches
	private _availableModelsCache: Model<Api>[] | undefined;
	private _authStatusCache: Map<string, boolean> = new Map();

	constructor(
		private modelsJsonPath: string = getModelsJsonPath(),
		private catalogStore: ModelCatalogStore = getModelCatalogStore(),
	) {
		// Catalog loads on first use or via prewarm() — keeps gateway constructor off the hot path.
	}

	isLoaded(): boolean {
		return this.loaded;
	}

	/** Synchronously materialize the catalog (idempotent). */
	ensureLoaded(): void {
		if (this.loaded) {
			return;
		}
		this.loadModels();
		this.loaded = true;
	}

	/** Background-friendly catalog load (idempotent). */
	prewarm(): Promise<void> {
		if (this.loaded) {
			return Promise.resolve();
		}
		if (this.prewarmPromise) {
			return this.prewarmPromise;
		}
		this.prewarmPromise = Promise.resolve().then(() => {
			this.ensureLoaded();
		});
		return this.prewarmPromise;
	}

	/**
	 * Reload models from disk (built-in + custom from models.json)
	 * Clears all caches
	 */
	refresh(): void {
		this.customProviderApiKeys.clear();
		this.loadError = undefined;
		this._availableModelsCache = undefined;
		this._authStatusCache.clear();
		this.prewarmPromise = null;
		this.loadModels();
		this.loaded = true;
		log.info('Model registry refreshed');
	}

	/**
	 * Get any error from loading models.json (undefined if no error)
	 */
	getError(): string | undefined {
		return this.loadError;
	}

	/**
	 * Get all models (built-in + custom)
	 * Results are cached until refresh() is called
	 */
	getAll(): readonly Model<Api>[] {
		this.ensureLoaded();
		return this.models;
	}

	/**
	 * Get only models that have auth configured
	 * Results are cached on first call until refresh()
	 */
	getAvailable(): readonly Model<Api>[] {
		this.ensureLoaded();
		// Lazy initialization with caching
		if (!this._availableModelsCache) {
			this._availableModelsCache = this.models.filter((m) => this.hasAuth(m.provider));
		}
		return this._availableModelsCache;
	}

	/**
	 * Find a model by provider and ID
	 */
	find(provider: string, modelId: string): Model<Api> | undefined {
		this.ensureLoaded();
		return this.models.find((m) => m.provider === provider && m.id === modelId);
	}

	/**
	 * Resolve a model reference (provider/modelId or just modelId).
	 * For unqualified model IDs, prefers providers with configured credentials.
	 */
	resolve(ref: string, isProviderConfiguredFn?: (provider: string) => boolean): Model<Api> | undefined {
		this.ensureLoaded();
		// Handle provider/modelId format
		const qualifiedRef = splitProviderModelRef(ref);
		if (qualifiedRef) {
			const { provider, modelId } = qualifiedRef;
			return this.find(provider, modelId);
		}

		// Try to find by model ID only (search all providers), preferring configured providers
		const isConfigured = isProviderConfiguredFn ?? ((provider: string) => this.hasAuth(provider));
		let fallback: Model<Api> | undefined;
		for (const model of this.models) {
			if (model.id !== ref) continue;
			if (isConfigured(model.provider)) {
				return model;
			}
			fallback ??= model;
		}

		return fallback;
	}

	/**
	 * Get API key for a provider (for custom providers from models.json)
	 */
	getApiKey(provider: string): string | undefined {
		this.ensureLoaded();
		// First check custom provider configs
		const keyConfig = this.customProviderApiKeys.get(provider);
		if (keyConfig) {
			return resolveModelApiKeyConfig(provider, keyConfig);
		}
		return undefined;
	}

	/**
	 * Check if a provider has auth configured
	 * Results are cached until refresh() is called
	 */
	private hasAuth(provider: string): boolean {
		// Check cache first
		if (this._authStatusCache.has(provider)) {
			return this._authStatusCache.get(provider)!;
		}

		// Compute and cache
		let result: boolean;
		
		// Check custom provider configs from models.json first
		if (this.customProviderApiKeys.has(provider)) {
			const key = this.getApiKey(provider);
			result = !!key;
		} else {
			// Also check environment variables
			const envKey = getApiKeyFromEnv(provider);
			result = !!envKey;
		}

		this._authStatusCache.set(provider, result);
		return result;
	}

	/**
	 * Load all models
	 * Clears caches to ensure fresh data
	 */
	private loadModels(): void {
		// Clear caches before loading
		this._availableModelsCache = undefined;
		this._authStatusCache.clear();

		// Load custom models and overrides from models.json
		const {
			models: customModels,
			providers,
			overrides,
			modelOverrides,
			apiKeyConfigs,
			error,
		} = this.loadCustomModels();

		if (error) {
			this.loadError = error;
			log.warn({ error }, 'Failed to load models.json, using built-in models only');
		}

		// Store API key configs for fallback resolution
		this.customProviderApiKeys = apiKeyConfigs;

		// Load built-in models with overrides applied
		const builtInModels = this.loadBuiltInModels(overrides, modelOverrides);

		const explicitProviders = new Set(customModels.map(model => model.provider));
		const presetProviders = Object.fromEntries(DOMESTIC_PROVIDER_PRESETS
			.filter(preset => !explicitProviders.has(preset.id))
			.map(preset => [preset.id, providerConfigFromDomesticPreset(preset)]));
		const presetModels = this.parseModels({ providers: presetProviders }).map(model =>
			this.applyOverrides(model, overrides.get(model.provider), modelOverrides.get(model.provider)?.get(model.id)),
		);
		const remoteModels = this.loadRemoteModels(providers).map(model =>
			this.applyOverrides(model, overrides.get(model.provider), modelOverrides.get(model.provider)?.get(model.id)),
		);
		const discoveredThinking = new Map(remoteModels.map(model => [`${model.provider}/${model.id}`, model.thinkingLevelMap]));
		const enrichedCustomModels = customModels.map(model => {
			if (!isLocalCompletionsProvider(model.baseUrl, model.api) || model.thinkingLevelMap) return model;
			const definition = providers[model.provider]?.models?.find(({ id }) => id === model.id);
			const compat = model.compat as { supportsReasoningEffort?: boolean; thinkingFormat?: string } | undefined;
			if (definition?.reasoning === false || compat?.supportsReasoningEffort === false
				|| (compat?.thinkingFormat && compat.thinkingFormat !== 'openai')) return model;
			const thinkingLevelMap = discoveredThinking.get(`${model.provider}/${model.id}`);
			if (thinkingLevelMap) return { ...model, reasoning: true, thinkingLevelMap };
			if (compat?.supportsReasoningEffort === true) return model;
			return { ...model, compat: { ...model.compat, supportsReasoningEffort: false } };
		});
		this.models = this.mergeCustomModels(
			this.mergeCustomModels([...builtInModels, ...presetModels], remoteModels),
			enrichedCustomModels,
		);

		log.debug(
			{ builtIn: builtInModels.length, remote: remoteModels.length, custom: customModels.length, total: this.models.length },
			'Models loaded'
		);
	}

	private loadRemoteModels(providers: ModelsJsonConfig['providers']): Model<Api>[] {
		let sources: Record<string, CatalogSource>;
		try {
			sources = this.catalogStore.load().sources;
		} catch (err) {
			log.warn({ err }, 'Failed to load remote model catalog');
			return [];
		}

		return Object.entries(sources).filter(([id, source]) => {
			if (isRetiredModelProvider(source.providerId)) return false;
			if (id === 'unbound') return !providers.unbound;
			if (!id.startsWith('provider:')) return true;
			const config = providers[source.providerId];
			return config?.baseUrl === source.baseUrl
				&& (config.modelDiscovery?.enabled === true || isLocalCompletionsProvider(source.baseUrl, config.api))
				&& isProviderApiDiscoverable(config.api) && (config.api ?? 'openai-completions') === source.api;
		}).flatMap(([sourceId, source]) => {
			const config = providers[source.providerId];
			const restrictToConfigured = sourceId.startsWith('provider:') && !config?.modelDiscovery?.enabled;
			const configuredIds = restrictToConfigured ? new Set(config?.models?.map(({ id }) => id)) : undefined;
			return source.models
				.filter((model) => model.availability === 'available' && model.kind === 'language'
					&& (!configuredIds || (model.thinkingLevelMap && configuredIds.has(model.id))))
				.map((model) => ({
					id: model.id,
					name: model.name,
					api: source.api as Api,
					provider: source.providerId,
					baseUrl: source.baseUrl,
					reasoning: model.reasoning,
					thinkingLevelMap: model.thinkingLevelMap,
					...cloudThinkingOverrides(source.providerId, model.id),
					input: model.input.filter((value): value is 'text' | 'image' => value === 'text' || value === 'image'),
					cost: model.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					...(sourceId === 'unbound' ? { compat: { supportsStore: false, supportsReasoningEffort: false, maxTokensField: 'max_tokens' as const } } : {}),
					contextWindow: model.contextWindow,
					maxTokens: model.maxOutputTokens ?? 16_384,
				}));
		});
	}

	/**
	 * Load built-in models and apply provider/model overrides
	 */
	private loadBuiltInModels(
		overrides: Map<string, ProviderOverride>,
		modelOverrides: Map<string, Map<string, ModelOverride>>,
	): Model<Api>[] {
		return getPiAiProviders().filter((provider) => !isRetiredModelProvider(provider)).flatMap((provider) => {
			try {
				const models = getPiAiModels(provider as any) as Model<Api>[];
				const providerOverride = overrides.get(provider);
				const perModelOverrides = modelOverrides.get(provider);

				return models.map(model => this.applyOverrides(model, providerOverride, perModelOverrides?.get(model.id)));
			} catch (err) {
				const errorMsg = err instanceof Error ? err.message : String(err);
				log.error({ provider, error: errorMsg }, 'Failed to load built-in models for provider');
				return [];
			}
		});
	}

	private applyOverrides(model: Model<Api>, provider?: ProviderOverride, override?: ModelOverride): Model<Api> {
		if (provider) {
			const headers = resolveHeaders(provider.headers);
			model = {
				...model,
				baseUrl: provider.baseUrl ?? model.baseUrl,
				headers: headers ? { ...model.headers, ...headers } : model.headers,
			};
		}
		return override ? applyModelOverride(model, override) : model;
	}

	/** Merge custom models into the catalog (custom wins on conflicts). */
	private mergeCustomModels(builtInModels: Model<Api>[], customModels: Model<Api>[]): Model<Api>[] {
		const merged = [...builtInModels];
		for (const customModel of customModels) {
			const existingIndex = merged.findIndex(
				(m) => m.provider === customModel.provider && m.id === customModel.id
			);
			if (existingIndex >= 0) {
				merged[existingIndex] = customModel;
			} else {
				merged.push(customModel);
			}
		}
		return merged;
	}

	/**
	 * Load custom models from models.json
	 */
	private loadCustomModels(): CustomModelsResult {
		if (!existsSync(this.modelsJsonPath)) {
			return emptyCustomModelsResult();
		}

		try {
			const content = readFileSync(this.modelsJsonPath, 'utf-8');
			const config: ModelsJsonConfig = JSON.parse(content);

			// Validate schema
			const validation = validateModelsConfig(config);
			if (!validation.valid) {
				const errors = validation.errors
					.map((e) => `  - ${e.path}: ${e.message}`)
					.join('\n');
				return emptyCustomModelsResult(
					`Invalid models.json schema:\n${errors}\n\nFile: ${this.modelsJsonPath}`
				);
			}

			const overrides = new Map<string, ProviderOverride>();
			const modelOverrides = new Map<string, Map<string, ModelOverride>>();
			const apiKeyConfigs = new Map<string, string>();
			const activeProviders = Object.fromEntries(
				Object.entries(config.providers).filter(([providerName]) => !isRetiredModelProvider(providerName)),
			);

			for (const [providerName, providerConfig] of Object.entries(activeProviders)) {
				// Apply provider-level baseUrl/headers/apiKey override
				if (providerConfig.baseUrl || providerConfig.headers || providerConfig.apiKey) {
					overrides.set(providerName, {
						baseUrl: providerConfig.baseUrl,
						headers: providerConfig.headers,
						apiKey: providerConfig.apiKey,
					});
				}

				// Store API key config for fallback resolver
				if (providerConfig.apiKey) {
					apiKeyConfigs.set(providerName, providerConfig.apiKey);
				}

				// Store model overrides
				if (providerConfig.modelOverrides) {
					modelOverrides.set(providerName, new Map(Object.entries(providerConfig.modelOverrides)));
				}
			}

			return {
				models: this.parseModels({ ...config, providers: activeProviders }),
				providers: activeProviders,
				overrides,
				modelOverrides,
				apiKeyConfigs,
				error: undefined,
			};
		} catch (error) {
			if (error instanceof SyntaxError) {
				return emptyCustomModelsResult(
					`Failed to parse models.json: ${error.message}\n\nFile: ${this.modelsJsonPath}`
				);
			}
			return emptyCustomModelsResult(
				`Failed to load models.json: ${error instanceof Error ? error.message : error}\n\nFile: ${this.modelsJsonPath}`
			);
		}
	}

	/**
	 * Parse custom models from config
	 */
	private parseModels(config: ModelsJsonConfig): Model<Api>[] {
		const models: Model<Api>[] = [];
		const defaults = getDefaultModelValues();

		for (const [providerName, providerConfig] of Object.entries(config.providers)) {
			const modelDefs = providerConfig.models ?? [];
			if (modelDefs.length === 0) continue;

			for (const modelDef of modelDefs) {
				// Older Ark presets saved an endpoint ID placeholder as a model.
				if (providerName === 'volcengine-ark' && modelDef.id === 'ep-your-endpoint-id') continue;
				const api = modelDef.api || providerConfig.api;
				if (!api) continue;

				// Merge headers: provider headers are base, model headers override
				// Resolve env vars and shell commands in header values
				const providerHeaders = resolveHeaders(providerConfig.headers);
				const modelHeaders = resolveHeaders(modelDef.headers);
				let headers =
					providerHeaders || modelHeaders ? { ...providerHeaders, ...modelHeaders } : undefined;

				// If authHeader is true, add Authorization header with resolved API key
				if (providerConfig.authHeader && providerConfig.apiKey) {
					const resolvedKey = resolveModelApiKeyConfig(providerName, providerConfig.apiKey);
					if (resolvedKey) {
						headers = { ...headers, Authorization: `Bearer ${resolvedKey}` };
					}
				}

				models.push({
					id: modelDef.id,
					supportsTools: modelDef.supportsTools,
					name: modelDef.name ?? modelDef.id,
					api: api as Api,
					provider: providerName,
					baseUrl: providerConfig.baseUrl!,
					reasoning: modelDef.reasoning ?? false,
					thinkingLevelMap: modelDef.thinkingLevelMap,
					input: (modelDef.input ?? defaults.input) as ('text' | 'image')[],
					cost: modelDef.cost ?? defaults.cost,
					contextWindow: modelDef.contextWindow ?? defaults.contextWindow,
					maxTokens: modelDef.maxTokens ?? defaults.maxTokens,
					headers,
					compat: modelDef.compat as Model<Api>['compat'],
				} as Model<Api>);
			}
		}

		return models;
	}
}

// ============================================
// Global Registry Instance
// ============================================

let globalRegistry: ModelRegistry | undefined;

export function getModelRegistry(): ModelRegistry {
	if (!globalRegistry) {
		globalRegistry = new ModelRegistry();
	}
	return globalRegistry;
}

export function resetModelRegistry(): void {
	globalRegistry = undefined;
}

/** Schedule catalog load on a background turn (gateway post-ready sidecar). */
export function prewarmModelRegistry(): Promise<void> {
	return getModelRegistry().prewarm();
}
