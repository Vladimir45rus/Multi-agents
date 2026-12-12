// Патчи шаблонов NSIS из app-builder-lib под наши грабли.
//
// 1) allowOnlyOneInstallerInstance.nsh — стандартная проверка «приложение
//    запущено» на некоторых машинах находит несуществующий процесс и после
//    двух попыток показывает «Не удалось закрыть Multi-Agent Code Studio».
//    Подключить свой макрос через nsis.include не помогает: !ifmacrodef
//    вычисляется раньше, чем подключается пользовательский .nsh. Поэтому тело
//    макроса заменяем на «прибить остатки и идти дальше».
//
// 2) installUtil.nsh — старый деинсталлятор NSIS перезапускает себя копией из
//    %TEMP% и возвращает управление сразу. Установщик вызывал его через
//    ExecWait, считал, что всё удалено, и начинал копировать файлы, пока та
//    самая копия ещё дописывала удаление. Копирование падало на заблокированных
//    файлах и вылезало «Не удалось закрыть ... → Повторить». Мы просто не
//    запускаем чужой деинсталлятор: новый установщик перезаписывает файлы и
//    перерегистрирует uninstall-запись.
//
// Скрипт идемпотентен и вызывается перед сборкой (predist / prepackage).
const fs = require("node:fs");
const path = require("node:path");

const nsisDir = path.join(__dirname, "..", "node_modules", "app-builder-lib", "templates", "nsis");
const MARKER = "; [patched by scripts/patch-nsis.cjs]";

const eolOf = (text) => (text.includes("\r\n") ? "\r\n" : "\n");

function patchCheckAppRunning() {
  const file = path.join(nsisDir, "include", "allowOnlyOneInstallerInstance.nsh");
  if (!fs.existsSync(file)) {
    console.log("[patch-nsis] allowOnlyOneInstallerInstance.nsh не найден — пропускаю");
    return;
  }
  let text = fs.readFileSync(file, "utf8");
  if (text.includes(MARKER)) {
    console.log("[patch-nsis] проверка «приложение запущено» уже отключена");
    return;
  }

  const start = text.indexOf("!macro _CHECK_APP_RUNNING");
  const end = text.indexOf("!macroend", start);
  if (start === -1 || end === -1) {
    console.log("[patch-nsis] макрос _CHECK_APP_RUNNING не найден — шаблон изменился");
    return;
  }

  const eol = eolOf(text);
  const block = [
    "!macro _CHECK_APP_RUNNING",
    `  ${MARKER}`,
    '  DetailPrint "Закрываю предыдущую версию (если запущена)..."',
    '  nsExec::Exec \'taskkill /IM "${APP_EXECUTABLE_FILENAME}" /T /F\'',
    "  Pop $0",
    "  Sleep 1200",
    "!macroend",
  ].join(eol);

  text = text.slice(0, start) + block + text.slice(end + "!macroend".length);
  fs.writeFileSync(file, text, "utf8");
  console.log("[patch-nsis] проверка «приложение запущено» отключена");
}

function patchOldUninstaller() {
  const file = path.join(nsisDir, "include", "installUtil.nsh");
  if (!fs.existsSync(file)) {
    console.log("[patch-nsis] installUtil.nsh не найден — пропускаю");
    return;
  }
  let text = fs.readFileSync(file, "utf8");
  const eol = eolOf(text);
  let changed = false;

  // Всегда переписываем функцию целиком: так патч идемпотентен и обновляется,
  // даже если предыдущая версия патча уже лежала в файле.
  {
    const start = text.indexOf("Function uninstallOldVersion");
    const end = start === -1 ? -1 : text.indexOf("FunctionEnd", start);
    if (start === -1 || end === -1) {
      console.log("[patch-nsis] uninstallOldVersion не найден — шаблон изменился");
    } else {
      const block = [
        "Function uninstallOldVersion",
        "  Var /GLOBAL uninstallerFileName",
        "  Var /Global uninstallerFileNameTemp",
        "  Var /GLOBAL installationDir",
        "  Var /GLOBAL uninstallString",
        "  Var /GLOBAL rootKey",
        `  ${MARKER} skip-old-uninstaller`,
        "  ; Старый деинсталлятор перезапускается из %TEMP% и возвращает управление",
        "  ; сразу, поэтому ExecWait гонялся с копированием файлов. Просто перезаписываем.",
        "  Exch $rootKey",
        "  StrCpy $R0 0",
        "  ClearErrors",
        "  ; Держим ссылку на вспомогательную функцию: иначе makensis ругается",
        "  ; предупреждением 6010 «not referenced», а electron-builder считает",
        "  ; предупреждения ошибками (-WX).",
        "  Push $INSTDIR",
        "  Call GetFileParent",
        "  Pop $0",
        "  Return",
        "FunctionEnd",
      ].join(eol);
      text = text.slice(0, start) + block + text.slice(end + "FunctionEnd".length);
      changed = true;
      console.log("[patch-nsis] запуск старого деинсталлятора отключён");
    }
  }

  // GetInQuotes больше никем не используется, а NSIS считает неиспользуемые
  // функции предупреждением, которое electron-builder превращает в ошибку.
  for (const [open, close, label] of [
    ["Function GetInQuotes", "FunctionEnd", "функция GetInQuotes"],
    ["!macro GetInQuotes", "!macroend", "макрос GetInQuotes"],
  ]) {
    const start = text.indexOf(open);
    if (start === -1) continue;
    const end = text.indexOf(close, start);
    if (end === -1) continue;
    text =
      text.slice(0, start) +
      `${MARKER} removed unused ${label}` +
      eol +
      text.slice(end + close.length);
    changed = true;
  }

  if (changed) fs.writeFileSync(file, text, "utf8");
}

function patchRobocopyCopy() {
  const file = path.join(nsisDir, "include", "extractAppPackage.nsh");
  if (!fs.existsSync(file)) {
    console.log("[patch-nsis] extractAppPackage.nsh не найден — пропускаю");
    return;
  }
  const text = fs.readFileSync(file, "utf8");
  const marker = `${MARKER} robocopy-copy`;
  if (text.includes(marker)) {
    console.log("[patch-nsis] копирование через robocopy уже включено");
    return;
  }

  // NSIS CopyFiles идёт через SHFileOperation и падает на транзиентных
  // блокировках Defender при копировании тысяч мелких файлов node_modules.
  // robocopy умеет повторять попытки (/R:5 /W:1) и возвращает 0..7 при успехе.
  const pattern =
    /(\s*)CopyFiles \/SILENT "\$PLUGINSDIR\\7z-out\\\*" \$OUTDIR\s*\r?\n\s*IfErrors 0 DoneExtract7za/;
  const replacement = [
    '',
    '    ; [patched by scripts/patch-nsis.cjs] robocopy-copy',
    '    nsExec::ExecToLog \'robocopy "$PLUGINSDIR\\7z-out" "$OUTDIR" /E /R:5 /W:1 /NFL /NDL /NJH /NJS\'',
    '    Pop $R2',
    '    ${if} $R2 < 8',
    '      Goto DoneExtract7za',
    '    ${endif}',
    '    DetailPrint `robocopy exit code: $R2`',
  ].join("\r\n");

  if (!pattern.test(text)) {
    console.log("[patch-nsis] блок CopyFiles не найден — шаблон изменился");
    return;
  }

  const eol = eolOf(text);
  const updated = text.replace(pattern, replacement.replace(/\r\n/g, eol));
  fs.writeFileSync(file, updated, "utf8");
  console.log("[patch-nsis] копирование переведено на robocopy");
}

patchCheckAppRunning();
patchOldUninstaller();
patchRobocopyCopy();
