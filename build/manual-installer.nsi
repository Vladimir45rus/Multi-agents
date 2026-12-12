; Собственный установщик Multi-Agent Code Studio.
;
; Зачем: штатный electron-builder-установщик на этой машине падает на шаге
; копирования (CopyFiles) и на zip-плагине («Error opening ZIP file»), хотя
; сам пакет целый. Здесь файлы из release\win-unpacked кладутся напрямую
; директивами File — без промежуточной распаковки и без CopyFiles.
;
; Сборка:
;   makensis /DAPP_SRC=release\win-unpacked /DOUTFILE=release\Setup.exe build\manual-installer.nsi

Unicode true
!include "MUI2.nsh"

!ifndef APP_SRC
  !define APP_SRC "release\win-unpacked"
!endif
!ifndef OUTFILE
  !define OUTFILE "release\Multi-Agent Code Studio-1.6.3-manual-setup.exe"
!endif

!define APP_NAME "Multi-Agent Code Studio"
!define APP_VERSION "1.6.3"
!define APP_EXE "MultiAgentCodeStudio.exe"
!define APP_REG_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\MultiAgentCodeStudio"

Name "${APP_NAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\MultiAgentCodeStudio"
InstallDirRegKey HKCU "${APP_REG_KEY}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show

!define MUI_ICON "C:\TsarProjects\d\a multi-agent-ai-code-editor\build\icon.ico"
!define MUI_UNICON "C:\TsarProjects\d\a multi-agent-ai-code-editor\build\icon.ico"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Russian"

Section "Установка" SecInstall
  SetOutPath "$INSTDIR"
  ; Весь пакет: файлы пишутся прямо в папку установки, без временной копии.
  File /r "${APP_SRC}\*.*"

  WriteUninstaller "$INSTDIR\Uninstall MultiAgentCodeStudio.exe"
  CreateShortcut "$DESKTOP\Multi-Agent Code Studio.lnk" "$INSTDIR\${APP_EXE}"
  CreateDirectory "$SMPROGRAMS\Multi-Agent Code Studio"
  CreateShortcut "$SMPROGRAMS\Multi-Agent Code Studio\Multi-Agent Code Studio.lnk" "$INSTDIR\${APP_EXE}"

  WriteRegStr HKCU "${APP_REG_KEY}" "DisplayName" "${APP_NAME} ${APP_VERSION}"
  WriteRegStr HKCU "${APP_REG_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${APP_REG_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${APP_REG_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${APP_REG_KEY}" "UninstallString" '"$INSTDIR\Uninstall MultiAgentCodeStudio.exe"'
  WriteRegStr HKCU "${APP_REG_KEY}" "Publisher" "Tsarskiy Soft"
  WriteRegDWORD HKCU "${APP_REG_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${APP_REG_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\Multi-Agent Code Studio.lnk"
  Delete "$SMPROGRAMS\Multi-Agent Code Studio\Multi-Agent Code Studio.lnk"
  RMDir "$SMPROGRAMS\Multi-Agent Code Studio"
  DeleteRegKey HKCU "${APP_REG_KEY}"
  RMDir /r "$INSTDIR"
SectionEnd
