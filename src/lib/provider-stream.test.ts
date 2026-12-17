import { describe, expect, it } from "vitest";
import { streamProviderResponse } from "@/lib/provider-gateway";

// Проверяем разбор SSE без реального провайдера: подменяем global fetch.
function sseResponse(chunks: string[]) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

async function collect(chunks: string[]) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => sseResponse(chunks)) as typeof fetch;
  try {
    let output = "";
    for await (const part of streamProviderResponse(
      { provider: "google", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash", apiKey: "test" },
      [{ role: "user", content: "привет" }],
    )) {
      output += part;
    }
    return output;
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const sse = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

describe("provider stream parsing", () => {
  it("reads ordinary OpenAI content deltas", async () => {
    const output = await collect([
      sse({ choices: [{ index: 0, delta: { content: "Привет" } }] }),
      sse({ choices: [{ index: 0, delta: { content: "!" } }] }),
      "data: [DONE]\n\n",
    ]);
    expect(output).toBe("Привет!");
  });

  it("keeps the text when usage arrives in the same chunk", async () => {
    const output = await collect([
      sse({ choices: [{ index: 0, delta: { content: "Ответ" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }),
      sse({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } }),
      "data: [DONE]\n\n",
    ]);
    expect(output).toBe("Ответ");
  });

  it("falls back to reasoning_content when Google leaves content empty", async () => {
    const output = await collect([
      sse({ choices: [{ index: 0, delta: { reasoning_content: "Думаю" } }] }),
      sse({ choices: [{ index: 0, delta: { reasoning_content: ", отвечаю" } }] }),
      "data: [DONE]\n\n",
    ]);
    expect(output).toBe("Думаю, отвечаю");
  });

  it("reads a final message object when a provider does not stream deltas", async () => {
    const output = await collect([
      sse({ choices: [{ index: 0, message: { content: "Готово" } }] }),
      "data: [DONE]\n\n",
    ]);
    expect(output).toBe("Готово");
  });
});
