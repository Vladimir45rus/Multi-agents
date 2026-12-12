import { describe, expect, it } from "vitest";
import { decodeTerminalChunk } from "@/lib/terminal-output";

describe("terminal output decoding", () => {
  it("decodes utf-8 output as-is", () => {
    const buffer = Buffer.from("Сборка завершена", "utf8");
    expect(decodeTerminalChunk(buffer, "win32")).toBe("Сборка завершена");
  });

  it("falls back to cp866 for OEM output", () => {
    // «Проверка» в cp866 — байты, невалидные как UTF-8.
    const oem = Buffer.from([0x8f, 0xe0, 0xae, 0xa2, 0xa5, 0xe0, 0xaa, 0xa0]);
    expect(decodeTerminalChunk(oem, "win32")).toBe("Проверка");
  });

  it("keeps strings untouched and decodes utf-8 on posix", () => {
    expect(decodeTerminalChunk("plain", "linux")).toBe("plain");
    expect(decodeTerminalChunk(Buffer.from("ok", "utf8"), "linux")).toBe("ok");
  });
});
