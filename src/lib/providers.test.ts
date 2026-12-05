import { describe, expect, it } from "vitest";
import { getProviderPreset, normalizeProviderModel, OPENROUTER_MODEL_IDS } from "@/lib/providers";

describe("OpenRouter model presets", () => {
  it("exposes valid fallback models for agent settings", () => {
    const preset = getProviderPreset("openrouter");

    expect(preset.defaultModel).toBe("google/gemini-2.0-flash-lite-001:free");
    expect(preset.fallbackModels).toEqual([...OPENROUTER_MODEL_IDS]);
    expect(preset.fallbackModels).toEqual([
      "google/gemini-2.0-flash-lite-001:free",
      "qwen/qwen-2.5-coder-32b-instruct:free",
      "anthropic/claude-3.5-sonnet",
      "openai/gpt-4o",
      "deepseek/deepseek-chat",
    ]);
  });

  it("migrates the retired Claude model id", () => {
    expect(normalizeProviderModel("openrouter", "anthropic/claude-3.7-sonnet")).toBe("anthropic/claude-3.5-sonnet");
  });

  it("migrates the retired DeepSeek model id", () => {
    expect(normalizeProviderModel("openrouter", "deepseek/deepseek-r1")).toBe("deepseek/deepseek-chat");
  });

  it("does not rewrite models belonging to another provider", () => {
    expect(normalizeProviderModel("anthropic", "anthropic/claude-3.7-sonnet")).toBe("anthropic/claude-3.7-sonnet");
  });
});

describe("DeepSeek V4 presets", () => {
  it("offers the current V4 models first", () => {
    const preset = getProviderPreset("deepseek");

    expect(preset.defaultModel).toBe("deepseek-flash");
    expect(preset.fallbackModels.slice(0, 2)).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
  });

  it("maps spelled-out V4 names to the public ids", () => {
    expect(normalizeProviderModel("deepseek", "deepseek-v4.1-flash")).toBe("deepseek-flash");
    expect(normalizeProviderModel("deepseek", "deepseek-v4.1-pro")).toBe("deepseek-v4-pro");
    expect(normalizeProviderModel("deepseek", "DeepSeek-V4-Flash")).toBe("deepseek-flash");
  });

  it("keeps an unknown model id untouched so the provider can report it", () => {
    expect(normalizeProviderModel("deepseek", "deepseek-chat")).toBe("deepseek-chat");
  });
});
