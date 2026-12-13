import { describe, expect, it } from "vitest";
import { PROVIDER_BY_ID, PROVIDER_PRESETS, getProviderPreset, normalizeProviderModel } from "@/lib/providers";

describe("provider catalog", () => {
  it("has unique ids", () => {
    const ids = PROVIDER_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("every preset has an official base url, default model and fallbacks", () => {
    for (const preset of PROVIDER_PRESETS) {
      expect(preset.baseUrl, preset.id).toMatch(/^(https?:\/\/|local:\/\/)/);
      expect(preset.defaultModel.trim().length, preset.id).toBeGreaterThan(0);
      expect(preset.fallbackModels.length, preset.id).toBeGreaterThan(0);
      expect(preset.fallbackModels).toContain(preset.defaultModel);
    }
  });

  it("covers the major cloud providers and local servers", () => {
    for (const id of [
      "openai", "anthropic", "google", "deepseek", "openrouter", "xai",
      "groq", "mistral", "together", "fireworks", "perplexity", "cerebras",
      "qwen", "moonshot", "zhipu", "minimax", "nvidia", "deepinfra",
      "cohere", "nebius", "novita", "sambanova", "siliconflow",
      "ollama", "lmstudio", "vllm", "custom",
    ]) {
      expect(PROVIDER_BY_ID[id], id).toBeTruthy();
    }
  });

  it("falls back to the custom preset for unknown providers", () => {
    expect(getProviderPreset("unknown-provider").id).toBe("custom");
  });

  it("gives cloud providers a page to get an API key", () => {
    const local = new Set(["ollama", "lmstudio", "vllm", "mock", "custom"]);
    for (const preset of PROVIDER_PRESETS) {
      if (local.has(preset.id)) continue;
      expect(preset.apiKeyUrl, preset.id).toMatch(/^https:\/\//);
    }
  });

  it("normalizes Google model ids from the native list", () => {
    expect(normalizeProviderModel("google", "models/gemini-2.5-pro")).toBe("gemini-2.5-pro");
    expect(normalizeProviderModel("google", "gemini-2.0-flash")).toBe("gemini-2.0-flash");
  });
});
