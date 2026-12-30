/**
 * Provider → environment variable resolution (no credentials module dependency).
 * Keys align with pi-ai KnownProvider + @earendil-works/pi-ai getEnvApiKey where applicable.
 */

import { resolveConfigValue } from '../config/resolve-config-value.js';

export const PROVIDER_ENV_MAP: Record<string, string[]> = {
	openai: ['OPENAI_API_KEY'],
	anthropic: ['ANTHROPIC_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'],
	deepseek: ['DEEPSEEK_API_KEY'],
	'qwen-token-plan-cn': ['QWEN_TOKEN_PLAN_TEAM_CN_API_KEY', 'QWEN_TOKEN_PLAN_CN_API_KEY'],
	'qwen-token-plan': ['QWEN_TOKEN_PLAN_TEAM_API_KEY', 'QWEN_TOKEN_PLAN_API_KEY'],
	'qwen-token-plan-individual': ['QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY', 'QWEN_TOKEN_PLAN_API_KEY'],
	'qwen-token-plan-individual-cn': ['QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY', 'QWEN_TOKEN_PLAN_CN_API_KEY'],
	google: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
	'google-vertex': ['GOOGLE_CLOUD_API_KEY'],
	groq: ['GROQ_API_KEY'],
	xai: ['XAI_API_KEY'],
	cerebras: ['CEREBRAS_API_KEY'],
	mistral: ['MISTRAL_API_KEY'],
	unbound: ['UNBOUND_API_KEY'],
	openrouter: ['OPENROUTER_API_KEY'],
	azure: ['AZURE_OPENAI_API_KEY'],
	'amazon-bedrock': ['AWS_BEARER_TOKEN_BEDROCK'],
	'cloudflare-ai-gateway': ['CLOUDFLARE_API_KEY'],
	'cloudflare-workers-ai': ['CLOUDFLARE_API_KEY'],
	fireworks: ['FIREWORKS_API_KEY'],
	minimax: ['MINIMAX_API_KEY'],
	'minimax-cn': ['MINIMAX_CN_API_KEY', 'MINIMAX_API_KEY'],
	'kimi-coding': ['KIMI_API_KEY', 'MOONSHOT_API_KEY'],
	moonshotai: ['MOONSHOT_API_KEY'],
	'moonshotai-cn': ['MOONSHOT_API_KEY'],
	huggingface: ['HF_TOKEN', 'HUGGINGFACE_TOKEN'],
	opencode: ['OPENCODE_API_KEY'],
	'opencode-go': ['OPENCODE_API_KEY'],
	zai: ['ZAI_API_KEY', 'Z_AI_API_KEY'],
	'zai-api': ['ZAI_API_KEY', 'Z_AI_API_KEY'],
	together: ['TOGETHER_API_KEY'],
	xiaomi: ['XIAOMI_API_KEY'],
	'xiaomi-token-plan-cn': ['XIAOMI_TOKEN_PLAN_CN_API_KEY', 'XIAOMI_TOKEN_PLAN_API_KEY'],
	'xiaomi-token-plan-ams': ['XIAOMI_TOKEN_PLAN_AMS_API_KEY', 'XIAOMI_TOKEN_PLAN_API_KEY'],
	'xiaomi-token-plan-sgp': ['XIAOMI_TOKEN_PLAN_SGP_API_KEY', 'XIAOMI_TOKEN_PLAN_API_KEY'],
	'google-gemini-cli': ['GEMINI_CLI_TOKEN', 'GOOGLE_TOKEN'],
	'vercel-ai-gateway': ['AI_GATEWAY_API_KEY', 'VERCEL_AI_GATEWAY_API_KEY'],
	'github-copilot': ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'GITHUB_COPILOT_TOKEN'],
	/** DashScope HTTP APIs (image gen, STT, TTS) — not an LLM KnownProvider. */
	seedream: ['ARK_API_KEY', 'VOLCENGINE_API_KEY'],
	ideogram: ['IDEOGRAM_API_KEY'],
	bfl: ['BFL_API_KEY'],
	tokenhub: ['TOKENHUB_API_KEY'],
	stability: ['STABILITY_API_KEY'],
	fal: ['FAL_KEY', 'FAL_API_KEY'],
	dashscope: ['DASHSCOPE_API_KEY', 'QWEN_API_KEY'],
	'dashscope-cn': ['DASHSCOPE_API_KEY', 'QWEN_API_KEY'],
	'dashscope-intl': ['DASHSCOPE_API_KEY', 'QWEN_API_KEY'],
	modelscope: ['MODELSCOPE_TOKEN', 'MODELSCOPE_API_KEY'],
	'volcengine-ark': ['ARK_API_KEY', 'VOLCENGINE_API_KEY'],
	'volcengine-plan': ['ARK_API_KEY', 'VOLCENGINE_API_KEY'],
	'byteplus-plan': ['BYTEPLUS_API_KEY', 'ARK_API_KEY'],
	stepfun: ['STEPFUN_API_KEY'],
	'stepfun-cn': ['STEPFUN_API_KEY'],
	'stepfun-intl': ['STEPFUN_API_KEY'],
	'stepfun-plan': ['STEPFUN_API_KEY'],
	'stepfun-plan-cn': ['STEPFUN_API_KEY'],
	'stepfun-plan-intl': ['STEPFUN_API_KEY'],
	'ant-ling': ['ANT_LING_API_KEY', 'LING_API_KEY'],
	'zhipu-cn': ['ZHIPU_API_KEY', 'BIGMODEL_API_KEY'],
	'zai-coding-cn': ['ZAI_CODING_CN_API_KEY', 'ZHIPU_API_KEY', 'BIGMODEL_API_KEY', 'ZAI_API_KEY'],
};

/**
 * Get API key from environment variables for a provider
 */
export function getApiKeyFromEnv(provider: string): string | undefined {
	const normalizedProvider = provider.toLowerCase();
	const envVar = providerApiKeyEnvName(normalizedProvider);
	const envKey = process.env[envVar]?.trim();
	if (envKey) return envKey;

	const keys = PROVIDER_ENV_MAP[normalizedProvider] || [];
	for (const key of keys) {
		const value = process.env[key]?.trim();
		if (value) return value;
	}

	return undefined;
}

function providerApiKeyEnvName(provider: string): string {
	return provider.toUpperCase().replace(/-/g, '_') + '_API_KEY';
}

/** Resolve models.json credentials without treating an unset provider variable as a key. */
export function resolveModelApiKeyConfig(provider: string, value: string): string | undefined {
	const normalizedProvider = provider.toLowerCase();
	if (value === providerApiKeyEnvName(normalizedProvider) || PROVIDER_ENV_MAP[normalizedProvider]?.includes(value)) {
		return process.env[value]?.trim() || getApiKeyFromEnv(normalizedProvider);
	}
	return resolveConfigValue(value);
}
