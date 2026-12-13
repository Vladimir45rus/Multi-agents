export type ProviderPreset = {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  fallbackModels: string[];
  supportsPublicModels?: boolean;
  /** Официальная страница, где пользователь берёт API-ключ. */
  apiKeyUrl?: string;
};

export const OPENROUTER_MODEL_IDS = [
  "google/gemini-2.0-flash-lite-001:free",
  "qwen/qwen-2.5-coder-32b-instruct:free",
  "anthropic/claude-3.5-sonnet",
  "openai/gpt-4o",
  "deepseek/deepseek-chat",
] as const;

const OPENROUTER_MODEL_ALIASES: Record<string, string> = {
  "anthropic/claude-3.7-sonnet": "anthropic/claude-3.5-sonnet",
  "deepseek/deepseek-r1": "deepseek/deepseek-chat",
};

// DeepSeek V4 naming is easy to get wrong: the public ids are `deepseek-flash`
// (V4.1-Flash) and `deepseek-v4-pro` (V4-Pro). Users type versions such as
// `deepseek-v4.1-flash`, which the API rejects with a 400 — map the common
// spellings instead of failing the request.
const DEEPSEEK_MODEL_ALIASES: Record<string, string> = {
  "deepseek-v4.1-flash": "deepseek-flash",
  "deepseek-v4.1-flash-1017": "deepseek-flash",
  "deepseek-flash-1017": "deepseek-flash",
  "deepseek-v4-flash": "deepseek-flash",
  "deepseek-v4.1-pro": "deepseek-v4-pro",
  "deepseek-v4-pro-0813": "deepseek-v4-pro",
  "deepseek-v4": "deepseek-v4-pro",
};

export function normalizeProviderModel(providerId: string | undefined, model: string | undefined) {
  const value = (model ?? "").trim();
  if (providerId === "openrouter") return OPENROUTER_MODEL_ALIASES[value] ?? value;
  if (providerId === "deepseek") return DEEPSEEK_MODEL_ALIASES[value.toLowerCase()] ?? value;
  // Google: OpenAI-совместимый endpoint принимает «gemini-2.0-flash», а список
  // моделей отдаёт имена с префиксом «models/» — иначе запрос падает 404.
  if (providerId === "google") return value.replace(/^models\//i, "");
  return value;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: OPENROUTER_MODEL_IDS[0],
    fallbackModels: [...OPENROUTER_MODEL_IDS],
    supportsPublicModels: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1-mini",
    fallbackModels: ["gpt-4.1", "gpt-4.1-mini", "gpt-4o-mini"],
  },
  {
    id: "anthropic",
    label: "Anthropic / Claude",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-20250514",
    fallbackModels: ["claude-sonnet-4-20250514", "claude-3-7-sonnet-latest", "claude-3-5-haiku-latest"],
  },
  {
    id: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
    fallbackModels: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "mixtral-8x7b-32768"],
  },
  {
    id: "qwen",
    label: "Qwen / DashScope",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen2.5-coder-32b-instruct",
    fallbackModels: ["qwen2.5-coder-32b-instruct", "qwen2.5-coder-14b-instruct", "qwen-plus"],
  },
  {
    id: "together",
    label: "Together AI",
    baseUrl: "https://api.together.xyz/v1",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    fallbackModels: [
      "meta-llama/Llama-3.3-70B-Instruct-Turbo",
      "Qwen/Qwen2.5-Coder-32B-Instruct",
      "deepseek-ai/DeepSeek-R1",
    ],
  },
  {
    id: "xai",
    label: "xAI (Grok)",
    baseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-3-mini",
    fallbackModels: ["grok-3-mini", "grok-3"],
  },
  {
    id: "perplexity",
    label: "Perplexity",
    baseUrl: "https://api.perplexity.ai",
    defaultModel: "sonar",
    fallbackModels: ["sonar", "sonar-pro", "sonar-reasoning"],
  },
  {
    id: "fireworks",
    label: "Fireworks AI",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    defaultModel: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    fallbackModels: [
      "accounts/fireworks/models/llama-v3p3-70b-instruct",
      "accounts/fireworks/models/deepseek-v3",
      "accounts/fireworks/models/qwen2p5-coder-32b-instruct",
    ],
  },
  {
    id: "cerebras",
    label: "Cerebras",
    baseUrl: "https://api.cerebras.ai/v1",
    defaultModel: "llama3.1-70b",
    fallbackModels: ["llama3.1-8b", "llama3.1-70b"],
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    // V4 line-up: "deepseek-flash" is V4.1-Flash-1017, "deepseek-v4-pro" is
    // V4-Pro-0813. Legacy names still work but are not shown first.
    defaultModel: "deepseek-flash",
    fallbackModels: ["deepseek-flash", "deepseek-v4-pro", "deepseek-chat", "deepseek-reasoner"],
  },
  {
    // Local models: Ollama exposes an OpenAI-compatible endpoint and needs no
    // API key, so the same pipeline works fully offline.
    id: "ollama",
    label: "Ollama (локально)",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5-coder:7b",
    fallbackModels: ["llama3.1:8b", "qwen2.5-coder:7b"],
  },
  {
    id: "google",
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.0-flash",
    fallbackModels: ["gemini-2.5-pro", "gemini-2.0-flash"],
  },
  {
    id: "mock",
    label: "Mock-Agent (Demo)",
    baseUrl: "local://mock",
    defaultModel: "mock-agent-v1",
    fallbackModels: ["mock-agent-v1", "mock-script-runner"],
  },
  {
    id: "mistral",
    label: "Mistral AI / Codestral",
    baseUrl: "https://api.mistral.ai/v1",
    defaultModel: "codestral-latest",
    fallbackModels: ["codestral-latest", "mistral-large-latest", "mistral-small-latest"],
  },
  {
    id: "sambanova",
    label: "SambaNova Cloud",
    baseUrl: "https://api.sambanova.ai/v1",
    defaultModel: "Meta-Llama-3.3-70B-Instruct",
    fallbackModels: ["Meta-Llama-3.3-70B-Instruct", "Qwen2.5-Coder-32B-Instruct"],
  },
  {
    id: "siliconflow",
    label: "SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen2.5-Coder-32B-Instruct",
    fallbackModels: ["Qwen/Qwen2.5-Coder-32B-Instruct", "deepseek-ai/DeepSeek-V3"],
  },
  {
    id: "moonshot",
    label: "Moonshot AI (Kimi)",
    baseUrl: "https://api.moonshot.ai/v1",
    defaultModel: "kimi-k2-0711-preview",
    fallbackModels: ["kimi-k2-0711-preview", "moonshot-v1-128k", "moonshot-v1-32k"],
  },
  {
    id: "zhipu",
    label: "Z.ai / GLM (Zhipu)",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4.6",
    fallbackModels: ["glm-4.6", "glm-4-plus", "glm-4-flash"],
  },
  {
    id: "minimax",
    label: "MiniMax",
    baseUrl: "https://api.minimax.chat/v1",
    defaultModel: "abab6.5s-chat",
    fallbackModels: ["abab6.5s-chat", "abab6.5g-chat"],
  },
  {
    id: "nvidia",
    label: "NVIDIA NIM",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    defaultModel: "meta/llama-3.3-70b-instruct",
    fallbackModels: ["meta/llama-3.3-70b-instruct", "deepseek-ai/deepseek-r1", "qwen/qwen2.5-coder-32b-instruct"],
  },
  {
    id: "deepinfra",
    label: "DeepInfra",
    baseUrl: "https://api.deepinfra.com/v1/openai",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct",
    fallbackModels: ["meta-llama/Llama-3.3-70B-Instruct", "deepseek-ai/DeepSeek-V3", "Qwen/Qwen2.5-Coder-32B-Instruct"],
  },
  {
    id: "cohere",
    label: "Cohere",
    baseUrl: "https://api.cohere.com/compatibility/v1",
    defaultModel: "command-r-plus-08-2024",
    fallbackModels: ["command-r-plus-08-2024", "command-r-08-2024"],
  },
  {
    id: "nebius",
    label: "Nebius AI Studio",
    baseUrl: "https://api.studio.nebius.ai/v1",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct",
    fallbackModels: ["meta-llama/Llama-3.3-70B-Instruct", "Qwen/Qwen2.5-Coder-32B-Instruct"],
  },
  {
    id: "novita",
    label: "Novita AI",
    baseUrl: "https://api.novita.ai/v3/openai",
    defaultModel: "meta-llama/llama-3.3-70b-instruct",
    fallbackModels: ["meta-llama/llama-3.3-70b-instruct", "deepseek/deepseek-v3"],
  },
  {
    // Локальные серверы: ключ не нужен, модели подтягиваются с самого сервера.
    id: "lmstudio",
    label: "LM Studio (локально)",
    baseUrl: "http://127.0.0.1:1234/v1",
    defaultModel: "local-model",
    fallbackModels: ["local-model"],
    supportsPublicModels: true,
  },
  {
    id: "vllm",
    label: "vLLM / локальный сервер",
    baseUrl: "http://127.0.0.1:8000/v1",
    defaultModel: "default",
    fallbackModels: ["default"],
    supportsPublicModels: true,
  },
  {
    id: "custom",
    label: "Custom OpenAI Endpoint (Ollama / proxy)",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "custom-model",
    fallbackModels: ["custom-model"],
  },
];

// Официальные страницы получения ключей: в настройках рядом с полем ключа
// появляется ссылка «получить ключ», чтобы не искать по интернету.
const API_KEY_PAGES: Record<string, string> = {
  openrouter: "https://openrouter.ai/keys",
  openai: "https://platform.openai.com/api-keys",
  anthropic: "https://console.anthropic.com/settings/keys",
  google: "https://aistudio.google.com/apikey",
  deepseek: "https://platform.deepseek.com/api_keys",
  groq: "https://console.groq.com/keys",
  mistral: "https://console.mistral.ai/api-keys/",
  together: "https://api.together.xyz/settings/api-keys",
  fireworks: "https://fireworks.ai/account/api-keys",
  perplexity: "https://www.perplexity.ai/settings/api",
  cerebras: "https://cloud.cerebras.ai/",
  qwen: "https://bailian.console.aliyun.com/",
  sambanova: "https://cloud.sambanova.ai/apis",
  siliconflow: "https://cloud.siliconflow.cn/account/ak",
  moonshot: "https://platform.moonshot.ai/console/api-keys",
  zhipu: "https://open.bigmodel.cn/usercenter/apikeys",
  minimax: "https://platform.minimaxi.com/user-center/basic-information/interface-key",
  nvidia: "https://build.nvidia.com/",
  deepinfra: "https://deepinfra.com/dash/api_keys",
  cohere: "https://dashboard.cohere.com/api-keys",
  nebius: "https://studio.nebius.ai/settings/api-keys",
  novita: "https://novita.ai/settings/key-management",
  xai: "https://console.x.ai/",
};

for (const preset of PROVIDER_PRESETS) {
  const page = API_KEY_PAGES[preset.id];
  if (page) preset.apiKeyUrl = page;
}

export const PROVIDER_BY_ID = Object.fromEntries(PROVIDER_PRESETS.map((provider) => [provider.id, provider]));
export function getProviderPreset(providerId: string | undefined) {
  return PROVIDER_BY_ID[providerId ?? ""] ?? PROVIDER_BY_ID.custom;
}
