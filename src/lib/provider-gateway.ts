import "server-only";

import { getProviderPreset } from "@/lib/providers";
import { extractJson } from "@/lib/json-extract";
import { estimateCost, formatCost } from "@/lib/pricing";
import { effortForRequest, normalizeEffort } from "@/lib/reasoning";
import { recordSystemEvent } from "@/lib/system-events";

export { extractJson };

export type GatewayRole = "system" | "user" | "assistant";

export type GatewayImage = { url: string; mimeType?: string };

export type GatewayMessage = {
  role: GatewayRole;
  content: string;
  // Vision input: data URLs of images attached by the user. Providers that
  // do not support images simply ignore the extra parts.
  images?: GatewayImage[];
};

export type ProviderRequest = {
  provider: string;
  apiKey: string;
  baseUrl?: string;
  model: string;
  // Custom registry providers may define extra headers (merged last, after
  // the built-in auth headers).
  headers?: Record<string, string>;
  // «Сила мозга»: low | medium | high | minimal (пусто — не передавать).
  reasoningEffort?: string;
};

export type ProviderGatewayOptions = {
  timeoutMs?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  jsonMode?: boolean;
  tools?: Array<Record<string, unknown>>;
  fallbackModels?: string[];
  onFallback?: (model: string, error: ProviderGatewayError) => void | Promise<void>;
  // Real token counts reported by the provider at the end of a stream.
  onUsage?: (usage: { prompt: number; completion: number }, model: string) => void;
};

const DEFAULT_TIMEOUT_MS = 120_000;
// Pipeline fix: three automatic retries with exponential backoff before the
// fallback chain engages.
const DEFAULT_MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2_000;
const MAX_RETRY_DELAY_MS = 15_000;
const MAX_KEY_LENGTH = 2_048;
const MAX_MODEL_LENGTH = 256;

export class ProviderGatewayError extends Error {
  readonly provider: string;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(message: string, options: { provider: string; status?: number; retryable?: boolean }) {
    super(message);
    this.name = "ProviderGatewayError";
    this.provider = options.provider;
    this.status = options.status;
    this.retryable = Boolean(options.retryable);
  }
}

function compact(value: string | undefined) {
  return (value ?? "").trim();
}

function providerLabel(provider: string) {
  return getProviderPreset(provider).label || provider;
}

function connectionErrorMessage(provider: string) {
  return `Ошибка подключения к модели ${providerLabel(provider)}. Повторите попытку`;
}

export function validateApiKey(apiKey: string | undefined) {
  const value = compact(apiKey);
  if (!value) throw new Error("API key is required");
  if (value.length > MAX_KEY_LENGTH) throw new Error("API key is too long");
  if(/[\u0000-\u001f\u007f]/.test(value)) throw new Error("API key contains invalid control characters");
  return value;
}

function normalizeBaseUrl(provider: string, requestedBaseUrl?: string) {
  const preset = getProviderPreset(provider);
  const raw = compact(requestedBaseUrl) || preset.baseUrl;
  if (!raw) throw new Error(`Base URL is required for ${providerLabel(provider)}`);
  if (raw.startsWith("local://")) return raw;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid Base URL for ${providerLabel(provider)}`);
  }

  const localHost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && localHost)) {
    throw new Error("Provider Base URL must use HTTPS (HTTP is allowed only for localhost)");
  }

  return parsed.toString().replace(/\/+$/, "").replace(/\/chat\/completions$/, "").replace(/\/models$/, "");
}

function validateRequest(request: ProviderRequest) {
  const provider = compact(request.provider) || "custom";
  const model = compact(request.model);
  if (!model) throw new Error("Model is required");
  if (model.length > MAX_MODEL_LENGTH) throw new Error("Model name is too long");
  if (provider === "mock") throw new Error("Mock provider is disabled for real API requests");

  return {
    provider,
    model,
    // Custom registry providers may authenticate via user-defined headers
    // instead of a bearer key, and local Ollama needs no key at all.
    apiKey: provider.startsWith("custom:") || provider === "ollama" ? compact(request.apiKey) : validateApiKey(request.apiKey),
    baseUrl: normalizeBaseUrl(provider, request.baseUrl),
    headers: request.headers,
    reasoningEffort: compact(request.reasoningEffort ?? ""),
  };
}

export function validateProviderBaseUrl(provider: string, requestedBaseUrl?: string) {
  return normalizeBaseUrl(provider, requestedBaseUrl);
}

function isAnthropic(provider: string) {
  return provider === "anthropic";
}

function isNativeGemini(provider: string, baseUrl: string) {
  return provider === "google" && !baseUrl.includes("/openai");
}

function retryableStatus(status: number) {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

// Rate-limit guard: honor Retry-After when the provider sends it, otherwise
// back off exponentially (2s → 4s → 8s…, capped).
function retryAfterMs(response: Response, attempt: number) {
  const retryAfter = Number(response.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1_000, 20_000);
  return Math.min(RETRY_DELAY_MS * 2 ** attempt, MAX_RETRY_DELAY_MS);
}

function redact(value: string, apiKey: string) {
  const safe = value.replace(/\s+/g, " ").trim().slice(0, 700);
  return apiKey && safe.includes(apiKey) ? safe.replaceAll(apiKey, "[redacted]") : safe;
}

async function responseError(response: Response, provider: string, apiKey: string, attempt: number, maxRetries: number) {
  const body = await response.text().catch(() => "");
  const detail = redact(body, apiKey);
  const message = detail ? `${providerLabel(provider)} returned HTTP ${response.status}: ${detail}` : `${providerLabel(provider)} returned HTTP ${response.status}`;
  return new ProviderGatewayError(message, {
    provider,
    status: response.status,
    retryable: retryableStatus(response.status) && attempt < maxRetries,
  });
}

function abortError(provider: string) {
  // Hotfix: timeouts are reported as HTTP 408 (request timeout) and retryable,
  // so the model-fallback loop gets a chance to switch to a reserve model
  // instead of failing the whole agent round.
  return new ProviderGatewayError(connectionErrorMessage(provider), {
    provider,
    status: 408,
    retryable: true,
  });
}

function buildOpenAiUrl(baseUrl: string) {
  return `${baseUrl}/chat/completions`;
}

function buildAnthropicUrl(baseUrl: string) {
  return `${baseUrl}/messages`;
}

function buildGeminiUrl(baseUrl: string, model: string) {
  return `${baseUrl}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
}

function anthropicContent(message: GatewayMessage) {
  if (!message.images?.length) return message.content;
  const parts: Array<Record<string, unknown>> = [];
  if (message.content.trim()) parts.push({ type: "text", text: message.content });
  for (const image of message.images.slice(0, 4)) {
    const match = /^data:([^;]+);base64,(.+)$/.exec(image.url);
    if (!match) continue;
    parts.push({ type: "image", source: { type: "base64", media_type: match[1], data: match[2] } });
  }
  return parts.length > 0 ? parts : message.content;
}

function buildAnthropicBody(model: string, messages: GatewayMessage[]) {
  const system = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
  const conversation = messages
    .filter((message) => message.role !== "system")
    .map((message) => ({ role: message.role === "assistant" ? "assistant" : "user", content: anthropicContent(message) }));

  return {
    model,
    max_tokens: 8_192,
    stream: true,
    ...(system ? { system } : {}),
    messages: conversation,
  };
}

function buildGeminiBody(messages: GatewayMessage[], jsonMode = false) {
  const system = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
  const contents = messages
    .filter((message) => message.role !== "system")
    .map((message) => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [
        { text: message.content },
        ...(message.images ?? []).slice(0, 4).flatMap((image) => {
          const match = /^data:([^;]+);base64,(.+)$/.exec(image.url);
          return match ? [{ inlineData: { mimeType: match[1], data: match[2] } }] : [];
        }),
      ],
    }));

  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    ...(jsonMode ? { generationConfig: { responseMimeType: "application/json" } } : {}),
    contents,
  };
}

function openAiContent(message: GatewayMessage) {
  if (!message.images?.length) return message.content;
  const images = message.images.filter((image) => image.url.startsWith("data:")).slice(0, 4);
  if (images.length === 0) return message.content;
  return [
    ...(message.content.trim() ? [{ type: "text", text: message.content }] : []),
    ...images.map((image) => ({ type: "image_url", image_url: { url: image.url } })),
  ];
}

function buildOpenAiBody(model: string, messages: GatewayMessage[], jsonMode = false, tools?: Array<Record<string, unknown>>) {
  return {
    model,
    messages: messages.map((message) => ({ role: message.role, content: openAiContent(message) })),
    stream: true,
    // Real numbers instead of guesses: the final SSE chunk carries usage.
    stream_options: { include_usage: true },
    ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
    ...(tools?.length ? { tools, tool_choice: "auto" } : {}),
  };
}

function headersFor(provider: string, apiKey: string): Record<string, string> {
  if (isAnthropic(provider)) {
    return {
      Accept: "text/event-stream",
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    };
  }

  return {
    Accept: "text/event-stream",
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "HTTP-Referer": "https://github.com/Vladimir45rus/Multi-agents",
    "X-Title": "Multi-Agent Code Studio",
  };
}

async function fetchWithRetry(
  request: ReturnType<typeof validateRequest>,
  messages: GatewayMessage[],
  options: ProviderGatewayOptions,
  tools?: Array<Record<string, unknown>>,
) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = Math.max(0, Math.min(options.maxRetries ?? DEFAULT_MAX_RETRIES, 5));

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const abortFromCaller = () => controller.abort();
    options.signal?.addEventListener("abort", abortFromCaller, { once: true });
    let handedOff = false;
    const cleanup = () => {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abortFromCaller);
    };

    try {
      const nativeGemini = isNativeGemini(request.provider, request.baseUrl);
      const url = nativeGemini
        ? buildGeminiUrl(request.baseUrl, request.model)
        : isAnthropic(request.provider)
          ? buildAnthropicUrl(request.baseUrl)
          : buildOpenAiUrl(request.baseUrl);
      const effort = compact(request.reasoningEffort ?? "");
      const body = nativeGemini
        ? buildGeminiBody(messages, options.jsonMode)
        : isAnthropic(request.provider)
          ? buildAnthropicBody(request.model, messages)
          : {
              ...buildOpenAiBody(request.model, messages, options.jsonMode, tools),
              // Провайдеры, поддерживающие рассуждения, читают это поле.
              ...(effort ? { reasoning_effort: effort } : {}),
              // OpenRouter ждёт объект reasoning.effort.
              ...(effort && request.provider === "openrouter" ? { reasoning: { effort } } : {}),
            };
      const headers = nativeGemini
        ? { Accept: "text/event-stream", "Content-Type": "application/json", "x-goog-api-key": request.apiKey }
        : { ...headersFor(request.provider, request.apiKey), ...(request.headers ?? {}) };

      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        cache: "no-store",
      });

      if (response.ok) {
        handedOff = true;
        // Hotfix: the controller is handed back to the caller so the streaming
        // loop can enforce an idle (stall) timeout after the headers arrived.
        return { response, cleanup, controller };
      }

      const error = await responseError(response, request.provider, request.apiKey, attempt, maxRetries);
      if (!error.retryable || attempt >= maxRetries) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryAfterMs(response, attempt)));
    } catch (error) {
      if (options.signal?.aborted) throw abortError(request.provider);
      if (error instanceof ProviderGatewayError) {
        if (!error.retryable || attempt >= maxRetries) throw error;
      } else if (attempt >= maxRetries) {
        if (error instanceof DOMException && error.name === "AbortError") throw abortError(request.provider);
        throw new ProviderGatewayError(connectionErrorMessage(request.provider), {
          provider: request.provider,
          retryable: false,
        });
      }

      if (error instanceof DOMException && error.name === "AbortError" && attempt >= maxRetries) {
        throw abortError(request.provider);
      }

      await new Promise((resolve) => setTimeout(resolve, Math.min(RETRY_DELAY_MS * 2 ** attempt, MAX_RETRY_DELAY_MS)));
    } finally {
      if (!handedOff) cleanup();
    }
  }

  throw new ProviderGatewayError(connectionErrorMessage(request.provider), {
    provider: request.provider,
    retryable: false,
  });
}

function parseSseBlock(block: string) {
  const data = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n")
    .trim();
  return data || null;
}

async function* readSse(response: Response): AsyncGenerator<string> {
  if (!response.body) throw new Error("Provider returned an empty stream");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });

      let separator = buffer.search(/\r?\n\r?\n/);
      while (separator >= 0) {
        const block = buffer.slice(0, separator);
        buffer = buffer.slice(separator).replace(/^\r?\n\r?\n/, "");
        const data = parseSseBlock(block);
        if (data) yield data;
        separator = buffer.search(/\r?\n\r?\n/);
      }

      if (done) break;
    }

    const finalData = parseSseBlock(buffer);
    if (finalData) yield finalData;
  } finally {
    reader.releaseLock();
  }
}

// H6 fix: streamed OpenAI-style tool_call deltas arrive fragmented (name in
// the first delta, argument pieces spread over the rest of the stream). The
// accumulator joins them per tool-call index so one complete call can be
// emitted when the stream finishes.
type ToolCallAccumulator = {
  calls: Map<number, { name: string; arguments: string }>;
  order: number[];
};

function createToolCallAccumulator(): ToolCallAccumulator {
  return { calls: new Map(), order: [] };
}

function extractText(
  provider: string,
  raw: string,
  tools?: ToolCallAccumulator,
): { done: boolean; text: string; usage?: { prompt: number; completion: number } } {
  if (raw === "[DONE]") return { done: true, text: "" };

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return { done: false, text: raw };
  }

  if (!payload || typeof payload !== "object") return { done: false, text: "" };
  const value = payload as Record<string, unknown>;

  // OpenAI-compatible providers send usage on the last chunk. Some send it in
  // the same chunk as the final text, so keep parsing instead of returning.
  let usage: { prompt: number; completion: number } | undefined;
  if (value.usage && typeof value.usage === "object") {
    const rawUsage = value.usage as Record<string, unknown>;
    const prompt = Number(rawUsage.prompt_tokens ?? rawUsage.input_tokens ?? 0);
    const completion = Number(rawUsage.completion_tokens ?? rawUsage.output_tokens ?? 0);
    if (Number.isFinite(prompt) || Number.isFinite(completion)) {
      usage = { prompt: prompt || 0, completion: completion || 0 };
    }
  }
  const withUsage = <T extends { done: boolean; text: string }>(result: T) => (usage ? { ...result, usage } : result);
  const textOf = (input: unknown): string => {
    if (typeof input === "string") return input;
    if (Array.isArray(input)) {
      return input
        .map((part) => {
          if (typeof part === "string") return part;
          if (part && typeof part === "object") {
            const item = part as Record<string, unknown>;
            if (item.thought === true) return "";
            return typeof item.text === "string" ? item.text : "";
          }
          return "";
        })
        .join("");
    }
    return "";
  };

  if (typeof value.error === "object" && value.error) {
    const errorMessage = (value.error as Record<string, unknown>).message;
    throw new ProviderGatewayError(typeof errorMessage === "string" ? errorMessage : "Provider returned an error", {
      provider,
      retryable: false,
    });
  }

  if (value.type === "message_stop") return withUsage({ done: true, text: "" });
  if (value.type === "content_block_delta") {
    const delta = value.delta as Record<string, unknown> | undefined;
    return withUsage({ done: false, text: typeof delta?.text === "string" ? delta.text : "" });
  }

  const choices = Array.isArray(value.choices) ? value.choices : [];
  const firstChoice = choices[0] as Record<string, unknown> | undefined;
  const delta = firstChoice?.delta as Record<string, unknown> | undefined;

  // Tool call delta
  const toolCalls = Array.isArray(delta?.tool_calls) ? delta.tool_calls : [];
  if (toolCalls.length > 0) {
    if (tools) {
      for (const entry of toolCalls) {
        const tc = entry as Record<string, unknown>;
        const index = typeof tc.index === "number" ? tc.index : 0;
        const func = tc.function as Record<string, unknown> | undefined;
        let slot = tools.calls.get(index);
        if (!slot) {
          slot = { name: "", arguments: "" };
          tools.calls.set(index, slot);
          tools.order.push(index);
        }
        if (typeof func?.name === "string" && func.name) slot.name = func.name;
        if (typeof func?.arguments === "string") slot.arguments += func.arguments;
      }
      return withUsage({ done: false, text: "" });
    }

    const tc = toolCalls[0] as Record<string, unknown>;
    const func = tc?.function as Record<string, unknown> | undefined;
    if (typeof func?.name === "string" && typeof func?.arguments === "string") {
      return withUsage({ done: false, text: JSON.stringify({ function: { name: func.name, arguments: func.arguments } }) });
    }
    if (typeof func?.arguments === "string") {
      return withUsage({ done: false, text: func.arguments });
    }
    return withUsage({ done: false, text: JSON.stringify(tc) });
  }

  // Gemini 3.x через OpenAI-совместимый вход Google отдаёт размышление отдельным
  // полем (reasoning_content / reasoning / thinking), а content может остаться
  // пустым. Читаем оба варианта и не теряем ответ модели.
  const deltaText =
    textOf(delta?.content)
    || textOf(delta?.reasoning_content)
    || textOf(delta?.reasoning)
    || textOf(delta?.thinking);
  if (deltaText) return withUsage({ done: false, text: deltaText });

  // Некоторые провайдеры присылают финальный текст в message, а не в delta.
  const message = firstChoice?.message as Record<string, unknown> | undefined;
  const messageText =
    textOf(message?.content)
    || textOf(message?.reasoning_content)
    || textOf(message?.reasoning);
  if (messageText) return withUsage({ done: false, text: messageText });

  // Check finish_reason for tool_calls
  if (firstChoice?.finish_reason === "tool_calls") return withUsage({ done: true, text: "" });

  const candidates = Array.isArray(value.candidates) ? value.candidates : [];
  const firstCandidate = candidates[0] as Record<string, unknown> | undefined;
  const content = firstCandidate?.content as Record<string, unknown> | undefined;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const collect = (skipThoughts: boolean) => parts
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      const item = part as Record<string, unknown>;
      if (skipThoughts && item.thought === true) return "";
      return typeof item.text === "string" ? item.text : "";
    })
    .join("");
  const answerText = collect(true) || collect(false);

  return withUsage({ done: false, text: answerText });
}

export async function* streamProviderResponse(
  request: ProviderRequest,
  messages: GatewayMessage[],
  options: ProviderGatewayOptions = {},
): AsyncGenerator<string> {
  const models = [request.model, ...(options.fallbackModels ?? [])].map(compact).filter((model, index, all) => model && all.indexOf(model) === index);
  let lastError: ProviderGatewayError | null = null;
  for (const model of models) {
    const candidate = { ...request, model };
    try {
      const normalized = validateRequest(candidate);
      const { response, cleanup, controller } = await fetchWithRetry(normalized, messages, options, options.tools);
      // Hotfix (hang guard): after the response headers arrive the connect
      // timeout is cleared, so a stalled SSE stream could previously hang the
      // whole agent/orchestrator loop forever. An idle timer now aborts the
      // stream when no chunks arrive within the timeout window; the abort is
      // surfaced as HTTP 408 so the fallback chain can switch models.
      const idleTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => controller.abort(), idleTimeoutMs);
      };
      try {
        resetIdleTimer();
        // H6 fix: accumulate fragmented tool_call deltas and emit complete
        // calls when the stream ends, instead of forwarding raw fragments
        // that concatenate into unparseable JSON downstream.
        const toolStream = createToolCallAccumulator();
        for await (const raw of readSse(response)) {
          resetIdleTimer();
          const parsed = extractText(normalized.provider, raw, toolStream);
          if (parsed.text) yield parsed.text;
          if (parsed.usage) {
            options.onUsage?.(parsed.usage, model);
            // One line per provider response: real tokens and a price estimate.
            const cost = estimateCost(model, parsed.usage);
            void recordSystemEvent(
              "info",
              "tokens",
              `${model} · ${parsed.usage.prompt}+${parsed.usage.completion} токенов ≈ ${formatCost(cost)}`,
            ).catch(() => undefined);
          }
          if (parsed.done) break;
        }
        for (const index of toolStream.order) {
          const call = toolStream.calls.get(index);
          if (call && call.name) yield JSON.stringify({ function: { name: call.name, arguments: call.arguments } });
        }
        return;
      } finally {
        if (idleTimer) clearTimeout(idleTimer);
        cleanup();
      }
    } catch (error) {
      if (options.signal?.aborted) throw error;
      // Hotfix: an idle-timeout abort is not a ProviderGatewayError yet —
      // convert it to a 408 gateway error so the fallback chain engages.
      if (error instanceof DOMException && error.name === "AbortError") {
        const stall = new ProviderGatewayError(connectionErrorMessage(request.provider), {
          provider: request.provider,
          status: 408,
          retryable: false,
        });
        lastError = stall;
        if (model !== models[models.length - 1]) {
          await options.onFallback?.(models[models.indexOf(model) + 1], stall);
          continue;
        }
        throw stall;
      }
      if (error instanceof ProviderGatewayError) {
        lastError = error;
        // Hotfix: HTTP 404 (model unavailable/renamed) now triggers the same
        // automatic reserve-model switch as 429/5xx.
        const canFallback = error.status === 403 || error.status === 404 || error.status === 408 || error.status === 429 || error.status === 500 || error.status === 502 || error.status === 503 || error.status === 504 || error.retryable;
        if (canFallback && model !== models[models.length - 1]) {
          await options.onFallback?.(models[models.indexOf(model) + 1], error);
          continue;
        }
      }
      throw error;
    }
  }
  throw lastError ?? new ProviderGatewayError("All fallback models failed", { provider: request.provider, retryable: false });
}

export async function completeProviderResponse(
  request: ProviderRequest,
  messages: GatewayMessage[],
  options: ProviderGatewayOptions = {},
) {
  let result = "";
  for await (const chunk of streamProviderResponse(request, messages, options)) result += chunk;
  return result;
}

export async function completeProviderJson<T>(
  request: ProviderRequest,
  messages: GatewayMessage[],
  options: ProviderGatewayOptions = {},
): Promise<T> {
  const text = await completeProviderResponse(request, messages, { ...options, jsonMode: true });
  return extractJson<T>(text);
}

export function providerRequestFromAgent(agent: { provider: string; baseUrl: string; model: string; reasoningEffort?: string }, apiKey: string, headers?: Record<string, string>): ProviderRequest {
  return {
    provider: agent.provider,
    baseUrl: agent.baseUrl,
    model: agent.model,
    apiKey,
    reasoningEffort: effortForRequest(normalizeEffort(agent.reasoningEffort), agent.model),
    ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
  };
}
