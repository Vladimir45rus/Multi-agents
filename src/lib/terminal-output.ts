/**
 * Декодирование вывода терминала на Windows.
 *
 * cmd.exe и npm пишут в OEM-кодировке (cp866), а не в UTF-8. Раньше вывод
 * декодировался как UTF-8, из-за чего в терминале появлялись «в–» и прочие
 * кракозябры. Здесь пробуем UTF-8 (fatal → исключение при невалидной
 * последовательности), затем падаем на cp866.
 */
const utf8 = new TextDecoder("utf-8", { fatal: true });
const oem = new TextDecoder("ibm866");

export function decodeTerminalChunk(chunk: Uint8Array | string, platform: NodeJS.Platform = process.platform): string {
  if (typeof chunk === "string") return chunk;
  if (platform !== "win32") return new TextDecoder("utf-8").decode(chunk);
  try {
    return utf8.decode(chunk);
  } catch {
    return oem.decode(chunk);
  }
}
