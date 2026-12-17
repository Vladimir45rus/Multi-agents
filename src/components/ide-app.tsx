"use client";

import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState, useCallback, lazy, Suspense } from "react";
import { PROVIDER_PRESETS, getProviderPreset, normalizeProviderModel } from "@/lib/providers";
import { needsReplacement, pickReplacementModel } from "@/lib/model-sync";
import { REASONING_OPTIONS, effortForRequest, normalizeEffort, supportsReasoning } from "@/lib/reasoning";
import { OrchestratorPanel } from "@/components/orchestrator-panel";
import { BrandMark } from "@/components/brand-mark";
import { TeamMeeting, type MeetingLine, type MeetingStance } from "@/components/team-meeting";
import { TeamState } from "@/components/team-state";
import { QuickStart } from "@/components/quick-start";
import { PixelOffice } from "@/components/pixel-office";
import { ThemeToggle } from "@/components/theme-toggle";
import { hasSseData, parseSseJson } from "@/lib/sse-json";
import type { AgentIdentity } from "@/lib/agent-identity";
import { useVoiceInput, VoiceSettings, loadVoicePrefs, saveVoicePrefs, type VoicePrefs } from "@/components/voice-input";
import { appendStreamDelta, finishStream, type ChatStreamState } from "@/lib/chat-state";
import { sanitizeChatContent } from "@/lib/chat-display";
import { PreviewModal } from "@/components/preview-modal";

const CodeEditor = lazy(() => import("@/components/code-editor"));

type ChatMessageStatus = "sending" | "sent" | "error" | "cancelled";
type ChatRetryRequest = {
  channel: ChatChannel;
  message: string;
  duplicate: boolean;
  attachments: ChatAttachment[];
  optimisticIds: number[];
};

type UiLocale = "ru" | "en";
type ChatChannel = "group" | "lead";
type GroupRoleFilter = "all" | "tester" | "uiux" | "architect";

type ChatAttachment = {
  type: "image" | "link";
  url?: string;
  name?: string;
  title?: string;
  previewText?: string;
};

type MentionState = {
  channel: ChatChannel;
  query: string;
  start: number;
  cursor: number;
};

const TASK_TEMPLATES = [
  {
    id: "refactor",
    label: "Рефакторинг кода",
    prompt: "Выполни рефакторинг кода: сначала изучи связанные файлы, найди дублирование и слабые места, внеси минимальные безопасные изменения и проверь typecheck и тесты.",
  },
  {
    id: "tests",
    label: "Покрытие тестами",
    prompt: "Увеличь покрытие тестами: изучи текущие тесты, добавь проверки основных и пограничных сценариев, не меняй рабочую логику без необходимости и запусти тесты.",
  },
  {
    id: "security",
    label: "Поиск багов/уязвимостей",
    prompt: "Проведи поиск багов и уязвимостей: проверь входные данные, обработку ошибок, секреты и права доступа, укажи точные файлы и внеси только подтверждённые исправления.",
  },
  {
    id: "docs",
    label: "Документирование",
    prompt: "Подготовь документацию по текущей реализации: изучи код, опиши запуск, основные сценарии, настройки и ограничения, не изменяя рабочую логику.",
  },
] as const;

type WorkspaceMessage = {
  id: number;
  chatChannel: ChatChannel;
  senderType: string;
  agentName: string | null;
  content: string;
  metadata: {
    attachments?: ChatAttachment[];
    identity?: AgentIdentity;
    systemVisible?: boolean;
  };
  createdAt: string;
  status?: ChatMessageStatus;
};

type ChatStreamEvent =
  | { type: "agent_start"; channel: ChatChannel; identity: AgentIdentity }
  | { type: "delta"; channel: ChatChannel; identity: AgentIdentity; text: string }
  | { type: "agent_done"; channel: ChatChannel; identity: AgentIdentity; content: string; messageId?: number }
  | { type: "agent_error"; channel: ChatChannel; identity: AgentIdentity; message: string; status?: number; rateLimited?: boolean }
  | { type: "done"; channel: ChatChannel }
  | { type: "error"; channel: ChatChannel; message: string };

type Agent = {
  id: number;
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  role: string;
  description: string;
  skill: string;
  systemPrompt: string;
  color: string;
  isActive: boolean;
  apiKeyConfigured?: boolean;
};

type WorkspaceTreeEntry = {
  path: string;
  language: string;
  size: number;
  updatedAt: string;
  kind: "file" | "directory";
};

// Multi-terminal: each tab keeps its own output buffer and runs its own
// commands independently of the other tabs.
type TerminalTab = {
  id: number;
  name: string;
  lines: Array<{ id: number; command: string; output: string; status: string; createdAt: string }>;
};

type WorkspaceData = {
  settings: {
    id: number;
    workspaceName: string;
    projectRoot: string;
    mainCoderAgentId: number | null;
    apiKeys: Record<string, string>;
    apiKeysConfigured: Record<string, boolean>;
    githubToken: string;
    githubTokenConfigured: boolean;
    githubRepo: string;
    githubAutoPush: boolean;
    autoApprove: boolean;
    teamMode: boolean;
    perProjectAgents: boolean;
    decisionMode: string;
    mobileAuthToken: string;
    localtunnelEnabled: boolean;
    localtunnelUrl: string;
    telegramTokenConfigured: boolean;
    telegramChatId: string;
    fallbackModels: string[];
    previewCommand: string;
    previewPort: number;
    previewUrl: string;
    projectTemplate: string;
    projectTemplatePrompt: string;
    vaultAvailable: boolean;
  };
  agents: Agent[];
  customProviders: Array<{ id: number; providerId: string; name: string; baseUrl: string; models: Array<{ id: string; name: string }>; headers: Array<{ name: string; value: string }>; apiKeyConfigured: boolean }>;
  files: Array<{ id: number; path: string; language: string; content: string; updatedAt: string }>;
  messages: WorkspaceMessage[];
  terminal: Array<{ id: number; command: string; output: string; status: string; createdAt: string }>;
  systemEvents: Array<{ id: number; level: string; source: string; message: string; details: string; createdAt: string }>;
  findings: Array<{ id: number; filePath: string; severity: string; message: string; line: number | null; createdAt: string }>;
};

type AgentDraft = {
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  role: string;
  description: string;
  skill: string;
  systemPrompt: string;
  color: string;
  manualModel: boolean;
  reasoningEffort?: string;
};

type NewAgentDraft = {
  reasoningEffort?: string;
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  role: string;
  description: string;
  skill: string;
  systemPrompt: string;
  color: string;
  manualModel: boolean;
};

type DesktopBridge = {
  selectDirectory: () => Promise<string | null>;
  toggleOverlay?: () => Promise<boolean>;
  isOverlayOpen?: () => Promise<boolean>;
  expandFromOverlay?: () => Promise<void>;
  closeOverlay?: () => Promise<void>;
  onUpdateAvailable?: (callback: (data: { version: string }) => void) => void;
  onUpdateDownloaded?: (callback: (data: { version: string }) => void) => void;
  installUpdate?: () => Promise<void>;
  notify?: (opts: { title: string; body: string }) => Promise<void>;
  writeClipboard?: (text: string) => Promise<boolean>;
  openExternal?: (url: string) => Promise<boolean>;
  openChatPopout?: (channel: "lead" | "group") => Promise<boolean>;
  isChatWindowOpen?: (channel: "lead" | "group") => Promise<boolean>;
  safeStorage?: {
    isAvailable: () => Promise<boolean>;
    encryptString: (plaintext: string) => Promise<string>;
    decryptString: (encrypted: string) => Promise<string>;
  };
  wasRecoveredFromCrash?: () => Promise<boolean>;
};

const roleOptions = ["main", "advisor", "reviewer", "tester", "architect", "uiux", "security", "skeptic", "observer", "auto"];

// Role-change fix: switching the role selector re-skins the whole card — name,
// description, skills and system prompt all follow the selected role.
const ROLE_NAMES_RU: Record<string, string> = { main: "Главный агент", advisor: "Советник", reviewer: "Ревьюер", tester: "Тестировщик", architect: "Архитектор", uiux: "UI/UX Дизайнер", security: "Секурити", skeptic: "Фома неверующий", observer: "Наблюдатель", auto: "AUTO" };
const ROLE_NAMES_EN: Record<string, string> = { main: "Lead agent", advisor: "Advisor", reviewer: "Reviewer", tester: "Tester", architect: "Architect", uiux: "UI/UX Designer", security: "Security", skeptic: "Skeptic", observer: "Observer", auto: "AUTO" };

const ROLE_TEMPLATES: Record<string, { description: string; skill: string; systemPrompt: string }> = {
  main: { description: "Главный кодер: принимает решения и пишет рабочий код.", skill: "Fullstack-разработка, декомпозиция задач, тестирование и безопасные изменения.", systemPrompt: "Ты Главный агент IDE. Анализируй контекст проекта, вноси минимальные проверяемые изменения и запускай подходящие проверки." },
  advisor: { description: "Советник: исследует задачу и предлагает конкретные решения.", skill: "Анализ требований, поиск рисков и ясные технические рекомендации.", systemPrompt: "Ты Советник. Не изменяй код самостоятельно; изучай контекст и формулируй конкретные рекомендации Главному агенту." },
  reviewer: { description: "Ревьюер: находит дефекты и регрессии.", skill: "Code review, типизация, корректность, безопасность и поддерживаемость.", systemPrompt: "Ты Ревьюер. Ищи реальные ошибки и регрессии, указывай файл, строку и способ исправления." },
  tester: { description: "QA: проверяет поведение и крайние случаи.", skill: "Тест-дизайн, регрессии, интеграционные и негативные сценарии.", systemPrompt: "Ты QA-инженер. Проверяй требования, крайние случаи и тестируемость; предлагай воспроизводимые проверки." },
  architect: { description: "Архитектор: отвечает за структуру и границы системы.", skill: "Проектирование модулей, API, потоков данных и масштабируемости.", systemPrompt: "Ты Архитектор. Оценивай структуру проекта, зависимости и долгосрочные риски; предлагай простые устойчивые решения." },
  uiux: { description: "UI/UX: отвечает за удобство и визуальную целостность.", skill: "Адаптивная верстка, доступность, UX-потоки и дизайн-системы.", systemPrompt: "Ты UI/UX дизайнер. Анализируй интерфейс, responsive-поведение, доступность и ясность пользовательских сценариев." },
  security: { description: "Security: ищет уязвимости и утечки данных.", skill: "Моделирование угроз, валидация входных данных и безопасное хранение секретов.", systemPrompt: "Ты Security-аналитик. Ищи уязвимости, утечки секретов и опасные границы доверия; предлагай практичные исправления." },
  skeptic: { description: "Фома неверующий: обязан найти, что именно сломается.", skill: "Критическое ревью, контрпримеры, крайние данные, гонки, пустые состояния и отказоустойчивость.", systemPrompt: "Ты Фома неверующий. Твоя работа — не соглашаться. Ищи конкретный сценарий, в котором предложение ломается: пустые и огромные данные, гонки, права, мобильный экран, офлайн, ошибки сети, повторные нажатия. Запрещено писать «согласен», «всё верно» без доказательств. Каждое возражение — с файлом, строкой или шагами воспроизведения. Заканчивай строкой [STANCE: approve|change|blocker]." },
  observer: { description: "Наблюдатель: следит за состоянием процесса и результатами.", skill: "Мониторинг прогресса, диагностика сбоев и контроль критериев готовности.", systemPrompt: "Ты Наблюдатель. Сверяй прогресс с задачей, фиксируй блокеры и критерии готовности." },
  auto: { description: "AUTO: автономно контролирует цикл выполнения.", skill: "Контроль прогресса, критериев готовности и безопасного завершения цикла.", systemPrompt: "Ты AUTO-агент. Контролируй автономный цикл, фиксируй блокеры и проверяй критерии RELEASE_READY." },
};

const ROLE_COLORS: Record<string, string> = {
  main: "#8b5cf6",
  architect: "#10b981",
  reviewer: "#f97316",
  tester: "#ef4444",
  uiux: "#ec4899",
  advisor: "#06b6d4",
  security: "#f59e0b",
  skeptic: "#e11d48",
  observer: "#64748b",
};

// Language switcher: flags for the main page. Only ru/en are translated,
// the rest are listed as upcoming so the roadmap is visible.
const LANGUAGE_OPTIONS: Array<{ id: UiLocale | string; flag: string; label: string; ready: boolean }> = [
  { id: "ru", flag: "🇷🇺", label: "Русский", ready: true },
  { id: "en", flag: "🇺🇸", label: "English", ready: true },
  { id: "zh", flag: "🇨🇳", label: "中文", ready: false },
  { id: "de", flag: "🇩🇪", label: "Deutsch", ready: false },
  { id: "fr", flag: "🇫🇷", label: "Français", ready: false },
];

const AGENT_COLOR_PALETTE = [
  "#4fc1ff", "#6a9955", "#ce9178", "#dcdcaa", "#c586c0",
  "#f48771", "#9da3b2", "#569cd6", "#d7ba7d", "#b5cea8",
  "#e8ab53", "#4ec9b0", "#f8c555", "#d16969", "#646695",
  "#c586c0", "#7cdc8a", "#f97cb5", "#61afef", "#e06c75",
];

function pickUniqueColor(existingColors: string[], role?: string): string {
  const used = new Set(existingColors.map((c) => c.toLowerCase()));
  const roleColor = role ? ROLE_COLORS[role] : undefined;
  if (roleColor && !used.has(roleColor.toLowerCase())) return roleColor;
  for (const color of AGENT_COLOR_PALETTE) {
    if (!used.has(color.toLowerCase())) return color;
  }
  return AGENT_COLOR_PALETTE[0];
}

const ROLE_PRIORITY: Record<string, number> = {
  main: 0,
  architect: 1,
  uiux: 2,
  advisor: 3,
  reviewer: 4,
  tester: 5,
  security: 6,
  skeptic: 7,
  observer: 8,
};

function sortAgents(agents: Agent[]): Agent[] {
  return [...agents].sort((a, b) => {
    const pa = ROLE_PRIORITY[a.role] ?? 99;
    const pb = ROLE_PRIORITY[b.role] ?? 99;
    if (pa !== pb) return pa - pb;
    return a.id - b.id;
  });
}

const COLLAPSED_SIDE = 32;

// UX fix (color indication): every workspace panel carries its own accent
// color used for the header highlight and the collapsed-state badge.
const PANEL_ACCENTS: Record<string, string> = {
  explorer: "#22d3ee",
  editor: "#3b82f6",
  lead: "#8b5cf6",
  group: "#a855f7",
  terminal: "#22c55e",
  logs: "#f97316",
};

const PANEL_ICONS: Record<string, string> = {
  explorer: "📁",
  editor: "📝",
  lead: "👑",
  group: "👥",
  terminal: "💻",
  logs: "📜",
};
const COLLAPSED_BOTTOM = 32;

type PanelName = "explorer" | "editor" | "lead" | "group" | "terminal" | "logs";

type ContextMenuState = {
  x: number;
  y: number;
  entry: WorkspaceTreeEntry;
};

type WorkspaceTreeNode = WorkspaceTreeEntry & {
  children: WorkspaceTreeNode[];
};

type CreateEntryDraft = {
  kind: "file" | "directory";
  parentPath: string;
};

// Availability fix: an agent that errored in the last 10 minutes counts as
// failing, so "Активны" reflects working agents, not just DB flags.
function agentRecentlyFailed(agentName: string, events: WorkspaceData["systemEvents"] | undefined) {
  const cutoff = Date.now() - 10 * 60_000;
  return (events ?? []).some((event) => event.source === agentName && event.level === "error" && new Date(event.createdAt).getTime() >= cutoff);
}

function buildWorkspaceTree(entries: WorkspaceTreeEntry[]) {
  const nodes = new Map<string, WorkspaceTreeNode>();
  const roots: WorkspaceTreeNode[] = [];

  for (const entry of entries) {
    nodes.set(entry.path, { ...entry, children: [] });
  }

  for (const node of nodes.values()) {
    const parentPath = node.path.split("/").slice(0, -1).join("/");
    const parent = parentPath ? nodes.get(parentPath) : undefined;
    if (parent?.kind === "directory") parent.children.push(node);
    else roots.push(node);
  }

  const sortNodes = (items: WorkspaceTreeNode[]) => {
    items.sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
      return left.path.localeCompare(right.path);
    });
    items.forEach((item) => sortNodes(item.children));
  };

  sortNodes(roots);
  return roots;
}

const dict = {
  ru: {
    loading: "Загрузка рабочей среды...",
    synced: "Синхронизировано",
    errLoad: "Не удалось загрузить рабочую среду",
    recovered: "Восстановлено после сбоя",
    settings: "Настройки",
    openSettings: "Открыть настройки",
    close: "Закрыть",
    lang: "Язык",
    explorer: "ДЕРЕВО ПРОЕКТА",
    editor: "РЕДАКТОР",
    noFile: "Файл не выбран",
    saveMain: "Сохранить от Главного",
    rollback: "Откатить изменения",
    pushGithub: "Пуш в GitHub",
    donateBtn: "💛 Поддержать / Донат",
    supportTitle: "Поддержка и связь",
    supportDonateTitle: "Донаты",
    supportDonateDesc: "Если проект полезен — поддержите разработку. Донаты помогают делать инструмент лучше.",
    supportProjectBtn: "Поддержать проект ❤️",
    emailTitle: "Почта для связи",
    emailLabel: "Email",
    emailDesc: "Для багрепортов, предложений и техподдержки",
    supportThanks: "Спасибо за поддержку!",
    github: "GitHub",
    githubToken: "GitHub Token",
    githubRepo: "Репозиторий (username/repo)",
    githubAutoPush: "Автосохранение в GitHub после правок ИИ",
    leadChat: "ЧАТ С ГЛАВНЫМ",
    allChat: "ОБЩИЙ ЧАТ АГЕНТОВ",
    send: "Отправить",
    duplicate: "Дублировать в чат с главным",
    terminal: "ТЕРМИНАЛ",
    checks: "ПРОВЕРКИ",
    importCode: "Импорт кода",
    projectFolder: "Папка проекта",
    folderPath: "Путь к локальной папке",
    connectFolder: "Подключить папку",
    browseFolder: "Выбрать папку",
    folderConnected: "Папка подключена",
    importHint: "Загрузите .ts/.tsx/.js/.py/.md и другие текстовые файлы",
    importBtn: "Импортировать файлы",
    attachLink: "Ссылка",
    attachImage: "Картинка",
    addLink: "Добавить ссылку",
    clearAttach: "Очистить вложения",
    apiKeys: "API-ключи",
    saveKeys: "Сохранить ключи",
    freeOpenRouter: "Получить бесплатный ключ OpenRouter",
    provider: "Провайдер",
    baseUrl: "Base URL",
    defaultModel: "Модель по умолчанию",
    agents: "Агенты",
    createAgent: "Создать агента",
    role: "Роль",
    name: "Имя",
    model: "Модель",
    loadModels: "Обновить модели",
    manualModel: "Ввести вручную...",
    profile: "Профиль",
    skill: "Скилл",
    prompt: "Системный промпт",
    saveProfile: "Сохранить профиль",
    setMain: "Назначить главным",
    mockHint: "Для реального ответа агенту нужен API-ключ выбранного провайдера.",
    ready: "✅ Готово",
    busy: "⏳ Выполняется...",
    stop: "Остановить",
    retry: "Повторить",
    copy: "Копировать",
    copied: "Скопировано",
    sending: "Отправляется",
    streaming: "Генерация",
    sent: "Готово",
    cancelled: "Остановлено",
    errorStatus: "Ошибка",
    unsaved: "● Не сохранено",
    collapse: "Свернуть",
    expand: "Развернуть",
    newFile: "Создать файл",
    newFolder: "Создать папку",
    rename: "Переименовать",
    delete: "Удалить",
    create: "Создать",
    error429: "⚠️ Ошибка 429 (Превышен лимит запросов). Смените модель или провайдера.",
    errorDefault: "⚠️ Произошла ошибка. Попробуйте ещё раз или смените модель.",
    logsTitle: "ЛОГИ / СИСТЕМНЫЕ СОБЫТИЯ",
    search: "Поиск по файлам",
    searchPlaceholder: "Поиск по проекту (Ctrl+P)...",
    noResults: "Ничего не найдено",
    exportAgents: "Экспорт настроек и профайлов",
    importAgents: "Импорт настроек",
    importAgentsDesc: "JSON без API-ключей и токенов: настройки и профили агентов",
    diff: "Изменения",
  },
  en: {
    loading: "Loading workspace...",
    synced: "Synchronized",
    errLoad: "Failed to load workspace",
    recovered: "Recovered after a crash",
    settings: "Settings",
    openSettings: "Open settings",
    close: "Close",
    lang: "Language",
    explorer: "PROJECT TREE",
    editor: "EDITOR",
    noFile: "No file selected",
    saveMain: "Save as Lead",
    rollback: "Rollback changes",
    pushGithub: "Push to GitHub",
    donateBtn: "💛 Support / Donate",
    supportTitle: "Support & Contact",
    supportDonateTitle: "Donations",
    supportDonateDesc: "If the project is useful — support its development. Donations help make the tool better.",
    supportProjectBtn: "Support the project ❤️",
    emailTitle: "Contact email",
    emailLabel: "Email",
    emailDesc: "For bug reports, ideas and tech support",
    supportThanks: "Thanks for your support!",
    github: "GitHub",
    githubToken: "GitHub Token",
    githubRepo: "Repository (username/repo)",
    githubAutoPush: "Auto push to GitHub after AI edits",
    leadChat: "LEAD CHAT",
    allChat: "ALL AGENTS CHAT",
    send: "Send",
    duplicate: "Duplicate to lead chat",
    terminal: "TERMINAL",
    checks: "CHECKS",
    importCode: "Code import",
    projectFolder: "Project folder",
    folderPath: "Local project folder path",
    connectFolder: "Connect folder",
    browseFolder: "Browse folder",
    folderConnected: "Folder connected",
    importHint: "Upload .ts/.tsx/.js/.py/.md and other text files",
    importBtn: "Import files",
    attachLink: "Link",
    attachImage: "Image",
    addLink: "Add link",
    clearAttach: "Clear attachments",
    apiKeys: "API keys",
    saveKeys: "Save keys",
    freeOpenRouter: "Get free OpenRouter key",
    provider: "Provider",
    baseUrl: "Base URL",
    defaultModel: "Default model",
    agents: "Agents",
    createAgent: "Create agent",
    role: "Role",
    name: "Name",
    model: "Model",
    loadModels: "Reload models",
    manualModel: "Enter manually...",
    profile: "Profile",
    skill: "Skill",
    prompt: "System prompt",
    saveProfile: "Save profile",
    setMain: "Set lead",
    mockHint: "A real provider API key is required for an agent to answer.",
    ready: "✅ Ready",
    busy: "⏳ Processing...",
    stop: "Stop",
    retry: "Retry",
    copy: "Copy",
    copied: "Copied",
    sending: "Sending",
    streaming: "Generating",
    sent: "Done",
    cancelled: "Stopped",
    errorStatus: "Error",
    unsaved: "● Unsaved",
    collapse: "Collapse",
    expand: "Maximize",
    newFile: "New file",
    newFolder: "New folder",
    rename: "Rename",
    delete: "Delete",
    create: "Create",
    error429: "⚠️ Error 429 (Rate limit exceeded). Switch model or provider.",
    errorDefault: "⚠️ An error occurred. Try again or switch models.",
    logsTitle: "LOGS / SYSTEM EVENTS",
    search: "Search files",
    searchPlaceholder: "Search project (Ctrl+P)...",
    noResults: "No results found",
    exportAgents: "Export settings and profiles",
    importAgents: "Import settings",
    importAgentsDesc: "JSON without API keys or tokens: settings and agent profiles",
    diff: "Changes",
  },
};

const emptyNewAgent = (overrides: Partial<NewAgentDraft> = {}, existingColors: string[] = []): NewAgentDraft => {
  const preset = getProviderPreset("openrouter");
  const role = overrides.role ?? "advisor";
  return {
    name: "",
    provider: preset.id,
    baseUrl: preset.baseUrl,
    model: preset.defaultModel,
    role,
    description: ROLE_TEMPLATES[role]?.description ?? "",
    skill: ROLE_TEMPLATES[role]?.skill ?? "",
    systemPrompt: ROLE_TEMPLATES[role]?.systemPrompt ?? "",
    color: overrides.color ?? pickUniqueColor(existingColors, role),
    manualModel: false,
    reasoningEffort: "auto",
    ...overrides,
  };
};

// Audit H5: the background poll carries file metadata only (files=meta).
// Bodies already known to the client are preserved, so open buffers survive.
function mergeSnapshot(previous: WorkspaceData | null, next: WorkspaceData): WorkspaceData {
  if (!previous) return next;
  const contentByPath = new Map(previous.files.map((file) => [file.path, file.content]));
  return {
    ...next,
    files: next.files.map((file) => ({ ...file, content: contentByPath.get(file.path) ?? file.content ?? "" })),
  };
}

export function IdeApp() {
  const [locale, setLocale] = useState<UiLocale>("ru");
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [selectedFileId, setSelectedFileId] = useState<number | null>(null);
  const [editorText, setEditorText] = useState("");
  const [leadMessage, setLeadMessage] = useState("");
  const [groupMessage, setGroupMessage] = useState("");
  // UX fix: duplicated replies to the Lead chat are on by default.
  const [duplicateToLead, setDuplicateToLead] = useState(true);
  const [groupRoleFilter, setGroupRoleFilter] = useState<GroupRoleFilter>("all");
  const [terminalCommand, setTerminalCommand] = useState("");
  // Voice input: dictation for both chat inputs (Web Speech API; in Electron
  // it requires the window to have internet permissions — falls back silently
  // when unsupported).
  const [voicePrefs, setVoicePrefs] = useState<VoicePrefs>(() => loadVoicePrefs());
  const updateVoicePrefs = useCallback((next: VoicePrefs) => { setVoicePrefs(next); saveVoicePrefs(next); }, []);
  const voiceLead = useVoiceInput((text) => { if (text.trim()) setLeadMessage((prev) => prev ? `${prev} ${text}` : text); }, voicePrefs);
  const voiceGroup = useVoiceInput((text) => { if (text.trim()) setGroupMessage((prev) => prev ? `${prev} ${text}` : text); }, voicePrefs);

  const voiceButtonProps = (v: { listening: boolean; start: () => void; stop: () => void; toggle: () => void }) =>
    voicePrefs.mode === "hold"
      ? {
          onPointerDown: (e: React.PointerEvent) => { e.preventDefault(); v.start(); },
          onPointerUp: () => v.stop(),
          onPointerLeave: () => v.stop(),
        }
      : { onClick: v.toggle };
  // Multi-terminal sessions: independent tabs with their own output state.
  const [terminalTabs, setTerminalTabs] = useState<TerminalTab[]>([{ id: 1, name: "Терминал 1", lines: [] }]);
  const [activeTerminalTab, setActiveTerminalTab] = useState(1);
  const terminalTabIdRef = useRef(2);
  const terminalLineIdRef = useRef(1);
  const terminalSeededRef = useRef(false);
  const [status, setStatus] = useState(dict.ru.loading);
  const [busy, setBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [orchestratorOpen, setOrchestratorOpen] = useState(false);
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [updateDownloaded, setUpdateDownloaded] = useState(false);
  const [providersOpen, setProvidersOpen] = useState(true);
  const [agentsOpen, setAgentsOpen] = useState(true);
  const [showAddAgent, setShowAddAgent] = useState(false);
  const [addAgentMode, setAddAgentMode] = useState<"template" | "custom" | null>(null);
  const [fullscreenPanel, setFullscreenPanel] = useState<string | null>(null);
  const [collapsedPanels, setCollapsedPanels] = useState<Record<PanelName, boolean>>({
    explorer: false,
    editor: false,
    lead: false,
    // Layout fix: the group chat starts hidden behind an indicator button —
    // the Lead chat gets the width, the screen stays readable.
    group: true,
    terminal: false,
    logs: false,
  });
  const [topProportions, setTopProportions] = useState([240, 560, 320, 320]);
  const [bottomProportions, setBottomProportions] = useState([0.5, 0.5]);
  const [workspaceTreeEntries, setWorkspaceTreeEntries] = useState<WorkspaceTreeEntry[]>([]);
  const [workspaceTreeRoot, setWorkspaceTreeRoot] = useState("");
  const [fileStatuses, setFileStatuses] = useState<Record<string, "new" | "modified" | "saved">>({});
  const [selectedDirectory, setSelectedDirectory] = useState("");
  const [expandedDirectories, setExpandedDirectories] = useState<string[]>([]);
  const expandedDirectoriesInitializedRef = useRef(false);
  const [createEntryDraft, setCreateEntryDraft] = useState<CreateEntryDraft | null>(null);
  const [createEntryName, setCreateEntryName] = useState("");
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [openTabs, setOpenTabs] = useState<Array<{ id: number; path: string; content: string }>>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Array<{ path: string; line: number; content: string }>>([]);

  const [apiKeysDraft, setApiKeysDraft] = useState<Record<string, string>>({});
  const [apiKeysToRemove, setApiKeysToRemove] = useState<Record<string, boolean>>({});
  const [githubTokenDraft, setGithubTokenDraft] = useState("");
  const [removeGithubToken, setRemoveGithubToken] = useState(false);
  const [githubRepoDraft, setGithubRepoDraft] = useState("");
  const [githubAutoPushDraft, setGithubAutoPushDraft] = useState(false);
  const [autoApproveDraft, setAutoApproveDraft] = useState(false);
  const [teamModeDraft, setTeamModeDraft] = useState(false);
  const [perProjectAgentsDraft, setPerProjectAgentsDraft] = useState(false);
  // Мастер назначения ролей при первом входе в проект (режим «команда на проект»).
  const [teamWizardOpen, setTeamWizardOpen] = useState(false);
  const [teamWizardRoles, setTeamWizardRoles] = useState<string[]>(["main", "architect", "reviewer"]);
  const [teamWizardBusy, setTeamWizardBusy] = useState(false);
  // Логи: фильтр «только проблемы» и поиск по тексту/источнику.
  const [logOnlyProblems, setLogOnlyProblems] = useState(false);
  const [logQuery, setLogQuery] = useState("");
  const [decisionModeDraft, setDecisionModeDraft] = useState("lead");
  const [mobileTokenDraft, setMobileTokenDraft] = useState("");
  const [localtunnelEnabledDraft, setLocaltunnelEnabledDraft] = useState(false);
  const [localtunnelUrl, setLocaltunnelUrl] = useState("");
  const [localtunnelLoading, setLocaltunnelLoading] = useState(false);
  const localtunnelAutoStartRef = useRef(false);
  const [githubModalOpen, setGithubModalOpen] = useState(false);
  const [githubPushToken, setGithubPushToken] = useState("");
  const [githubPushRepo, setGithubPushRepo] = useState("");
  const [githubPushLoading, setGithubPushLoading] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewCommandDraft, setPreviewCommandDraft] = useState("npm run dev");
  const [previewPortDraft, setPreviewPortDraft] = useState(4173);
  const [telegramTokenDraft, setTelegramTokenDraft] = useState("");
  const [removeTelegramToken, setRemoveTelegramToken] = useState(false);
  const [telegramChatIdDraft, setTelegramChatIdDraft] = useState("");
  const [fallbackModelsDraft, setFallbackModelsDraft] = useState("");
  const [fallbackModelInput, setFallbackModelInput] = useState("");
  // Live provider checks: "Проверить всё" asks each configured provider for
  // its model list and shows a real ok/fail state instead of a promise.
  const [providerHealth, setProviderHealth] = useState<Record<string, "ok" | "fail" | "checking">>({});
  // Явный результат проверки ключа: провайдер либо принял ключ и отдал модели, либо нет.
  const [keyChecks, setKeyChecks] = useState<Record<string, { status: "ok" | "fail" | "checking"; message: string }>>({});
  const [keyEditing, setKeyEditing] = useState<Record<string, boolean>>({});
  const [memory, setMemory] = useState({ ready: false, files: 0, stack: 0, dependencies: 0, savedTokens: 0, updatedAt: null as string | null });
  const [memoryBusy, setMemoryBusy] = useState(false);
  // Custom-provider support: per-agent API key drafts (plaintext only in
  // memory; the server stores them encrypted).
  const [agentKeyDrafts, setAgentKeyDrafts] = useState<Record<number, string>>({});
  const [newAgentApiKey, setNewAgentApiKey] = useState("");
  // Custom provider constructor state (Settings → Кастомные провайдеры).
  const [customProviderForm, setCustomProviderForm] = useState<{
    id: number | null;
    providerId: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    models: Array<{ id: string; name: string }>;
    headers: Array<{ name: string; value: string }>;
  } | null>(null);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [templateId, setTemplateId] = useState("web");
  const [telegramTesting, setTelegramTesting] = useState(false);
  const [agentDrafts, setAgentDrafts] = useState<Record<number, AgentDraft>>({});
  const [newAgent, setNewAgent] = useState<NewAgentDraft>(emptyNewAgent());
  const [modelsLoading, setModelsLoading] = useState<Record<string, boolean>>({});
  const [modelOptions, setModelOptions] = useState<Record<string, string[]>>({});
  const [modelSearch, setModelSearch] = useState<Record<string, string>>({});

  const [importFiles, setImportFiles] = useState<File[]>([]);
  const [workspaceRootDraft, setWorkspaceRootDraft] = useState("");
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  // First-run onboarding: shown only while no project is connected.
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingIdea, setOnboardingIdea] = useState("");
  const [onboardingTemplate, setOnboardingTemplate] = useState<"web" | "mobile" | "desktop">("web");
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [newProjectName, setNewProjectName] = useState("");
  // Реестр проектов (сервер): у каждого проекта свой чат и своя папка.
  const [projects, setProjects] = useState<Array<{ id: number; name: string; root: string; template: string; lastOpenedAt: number }>>([]);
  const [activeProjectId, setActiveProjectId] = useState<number | null>(null);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [projectBusy, setProjectBusy] = useState(false);
  const [newProjectParent, setNewProjectParent] = useState("C:\\TsarProjects");
  const [newProjectTemplate, setNewProjectTemplate] = useState("empty");
  // Сессии внутри проекта: несколько независимых диалогов на одну папку.
  const [sessions, setSessions] = useState<Array<{ id: number; projectId: number; title: string; updatedAt: number }>>([]);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [recentProjects, setRecentProjects] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const raw = window.localStorage.getItem("ma-recent-projects");
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string").slice(0, 5) : [];
    } catch {
      return [];
    }
  });
  const [attachmentLink, setAttachmentLink] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [optimisticMessages, setOptimisticMessages] = useState<WorkspaceMessage[]>([]);
  const optimisticMessageIdRef = useRef(-1);
  const leadChatEndRef = useRef<HTMLDivElement>(null);
  const groupChatEndRef = useRef<HTMLDivElement>(null);
  const systemEventsEndRef = useRef<HTMLDivElement>(null);
  const [streamingMessages, setStreamingMessages] = useState<Record<number, ChatStreamState>>({});
  const [chatRunning, setChatRunning] = useState(false);
  const [retryRequest, setRetryRequest] = useState<ChatRetryRequest | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState<number | string | null>(null);
  const [mentionState, setMentionState] = useState<MentionState | null>(null);
  const [templateMenu, setTemplateMenu] = useState<ChatChannel | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportText, setReportText] = useState("");
  const chatAbortRef = useRef<AbortController | null>(null);

  // Audit M14: a per-process session secret proves the write comes from this
  // UI. It is fetched once over loopback and sent with every mutating call.
  const studioSessionRef = useRef<string>("");
  async function studioHeaders(): Promise<Record<string, string>> {
    if (!studioSessionRef.current) {
      try {
        const response = await fetch("/api/session", { cache: "no-store" });
        if (response.ok) {
          const payload = (await response.json()) as { token?: string };
          studioSessionRef.current = payload.token ?? "";
        }
      } catch {
        /* the mutation below will answer with a clear 403 */
      }
    }
    return studioSessionRef.current ? { "x-studio-session": studioSessionRef.current } : {};
  }

  // Listen for auto-updater events from Electron main process.
  useEffect(() => {
    const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
    bridge?.onUpdateAvailable?.((data: { version: string }) => {
      setUpdateVersion(data.version);
      setUpdateDownloaded(false);
    });
    bridge?.onUpdateDownloaded?.((data: { version: string }) => {
      setUpdateVersion(data.version);
      setUpdateDownloaded(true);
    });
  }, []);

  const t = dict[locale];
  const appPort = typeof window !== "undefined" ? window.location.port || "80" : "";
  const workspaceTree = useMemo(() => buildWorkspaceTree(workspaceTreeEntries), [workspaceTreeEntries]);

  useEffect(() => {
    if (expandedDirectoriesInitializedRef.current || workspaceTreeEntries.length === 0) return;
    expandedDirectoriesInitializedRef.current = true;
    setExpandedDirectories(workspaceTreeEntries.filter((entry) => entry.kind === "directory").map((entry) => entry.path));
  }, [workspaceTreeEntries]);

  // Seed the first terminal tab with the persisted history once.
  useEffect(() => {
    if (terminalSeededRef.current || !data?.terminal?.length) return;
    terminalSeededRef.current = true;
    setTerminalTabs((prev) => prev.map((tab) => tab.id === 1
      ? { ...tab, lines: data.terminal.map((entry) => ({ id: entry.id, command: entry.command, output: entry.output, status: entry.status, createdAt: entry.createdAt })) }
      : tab));
  }, [data?.terminal]);

  function addTerminalTab() {
    const id = terminalTabIdRef.current++;
    setTerminalTabs((prev) => [...prev, { id, name: locale === "ru" ? `Терминал ${prev.length + 1}` : `Terminal ${prev.length + 1}`, lines: [] }]);
    setActiveTerminalTab(id);
  }

  function closeTerminalTab(id: number) {
    const next = terminalTabs.filter((tab) => tab.id !== id);
    if (next.length === 0) {
      const fresh: TerminalTab = { id: terminalTabIdRef.current++, name: locale === "ru" ? "Терминал 1" : "Terminal 1", lines: [] };
      setTerminalTabs([fresh]);
      setActiveTerminalTab(fresh.id);
      return;
    }
    setTerminalTabs(next);
    if (activeTerminalTab === id) setActiveTerminalTab(next[next.length - 1].id);
  }

  // Sync fix: the main window never refreshed on its own, so messages sent
  // from the overlay widget or mobile stayed invisible until the user acted.
  // A light 4s snapshot poll keeps every channel in sync; only `data` is
  // updated — user-typed drafts in Settings are never clobbered.
  useEffect(() => {
    const timer = setInterval(async () => {
      if (chatAbortRef.current || document.hidden) return;
      try {
        // Audit H5: metadata only - full file bodies made this poll ~0.5 MB.
        const res = await fetch("/api/workspace?files=meta", { cache: "no-store" });
        if (res.ok) {
          const payload = (await res.json()) as WorkspaceData;
          setData((previous) => mergeSnapshot(previous, payload));
        }
      } catch { /* offline - retry on next tick */ }
    }, 4000);
    return () => clearInterval(timer);
  }, []);

  // Widget indicator: highlight the 📌 Виджет button while the overlay window
  // is open, so the user always knows the widget is active somewhere.
  const [overlayActive, setOverlayActive] = useState(false);
  useEffect(() => {
    const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
    if (!bridge?.isOverlayOpen) return;
    const check = () => { void bridge.isOverlayOpen?.().then((open) => setOverlayActive(Boolean(open))).catch(() => undefined); };
    check();
    const timer = setInterval(check, 2000);
    return () => clearInterval(timer);
  }, []);

  // Pop-out chat: the group chat can live in its own OS window (outside the
  // app UI), sized and moved freely like the overlay widget.
  const [chatWindowOpen, setChatWindowOpen] = useState(false);
  useEffect(() => {
    const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
    if (!bridge?.isChatWindowOpen) return;
    const check = () => {
      void Promise.all([
        bridge.isChatWindowOpen?.("group").catch(() => false),
        bridge.isChatWindowOpen?.("lead").catch(() => false),
      ]).then(([groupOpen, leadOpen]) => setChatWindowOpen(Boolean(groupOpen) || Boolean(leadOpen)));
    };
    check();
    const timer = setInterval(check, 2000);
    return () => clearInterval(timer);
  }, []);

  // Font-size control for chat windows (persisted in localStorage).
  const [chatFontScale, setChatFontScale] = useState<number>(() => {
    if (typeof window === "undefined") return 1;
    const stored = Number(window.localStorage.getItem("chatFontScale"));
    return Number.isFinite(stored) && stored >= 0.8 && stored <= 1.6 ? stored : 1;
  });
  const changeChatFont = (delta: number) => {
    setChatFontScale((prev) => {
      const next = Math.min(1.6, Math.max(0.8, Math.round((prev + delta) * 100) / 100));
      window.localStorage.setItem("chatFontScale", String(next));
      return next;
    });
  };

  // Command palette (Ctrl+K): one entry point for every action.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((value) => !value);
        setPaletteQuery("");
        setPaletteIndex(0);
        return;
      }
      if (event.key === "Escape") setPaletteOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // First run: guide the user instead of showing an empty tree.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const timer = window.setTimeout(() => {
      if (!data?.settings) return;
      if (data.settings.projectRoot && data.files.length > 0) return;
      if (window.localStorage.getItem("ma-onboarding-done") === "true") return;
      setOnboardingOpen(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [data?.settings, data?.files.length]);

  async function startOnboarding() {
    const idea = onboardingIdea.trim();
    if (!workspaceRootDraft.trim()) {
      await pickWorkspaceFolder();
      if (!workspaceRootDraft.trim()) {
        setStatus(locale === "ru" ? "Выберите папку для проекта" : "Choose a project folder");
        return;
      }
    }
    setTemplateId(onboardingTemplate);
    try {
      const created = await generateTemplate();
      if (!created) return;
      window.localStorage.setItem("ma-onboarding-done", "true");
      setOnboardingOpen(false);
      if (idea) setLeadMessage(idea);
      setPreviewOpen(true);
    } catch {
      /* generateTemplate already reports the error via status */
    }
  }

  function skipOnboarding() {
    try { window.localStorage.setItem("ma-onboarding-done", "true"); } catch { /* ignore */ }
    setOnboardingOpen(false);
  }

  // Collapse/expand helpers moved outside via useMemo render functions
  const renderCollapseButton = (name: PanelName) => {
    const collapsed = collapsedPanels[name];
    return (
      <button
        key={`collapse-${name}`}
        type="button"
        onClick={() => toggleCollapse(name)}
        title={collapsed ? t.expand : t.collapse}
        className="flex h-7 w-7 items-center justify-center rounded text-xs hover:bg-white/10"
        style={{ color: "var(--text-secondary)" }}
      >
        {collapsed ? "»" : "«"}
      </button>
    );
  };

  const renderExpandButton = (name: string) => (
    <button
      key={`expand-${name}`}
      type="button"
      onClick={() => toggleFullscreen(name)}
      title={t.expand}
      className="flex h-7 w-7 items-center justify-center rounded text-xs hover:bg-white/10"
      style={{ color: "var(--text-secondary)" }}
    >
      □
    </button>
  );

  const settingsDirty = useMemo(() => {
    const saved = data?.settings;
    if (!saved) return false;
    return Object.values(apiKeysDraft).some((value) => Boolean(value.trim()))
      || githubTokenDraft.trim() !== ""
      || removeGithubToken
      || githubRepoDraft !== saved.githubRepo
      || githubAutoPushDraft !== saved.githubAutoPush
      || autoApproveDraft !== saved.autoApprove
      || teamModeDraft !== saved.teamMode
      || perProjectAgentsDraft !== saved.perProjectAgents
      || decisionModeDraft !== saved.decisionMode
      || mobileTokenDraft !== (saved.mobileAuthToken ?? "")
      || localtunnelEnabledDraft !== Boolean(saved.localtunnelEnabled)
      || previewCommandDraft !== saved.previewCommand
      || previewPortDraft !== saved.previewPort
      || telegramTokenDraft.trim() !== ""
      || removeTelegramToken
      || telegramChatIdDraft !== saved.telegramChatId
      || fallbackModelsDraft !== saved.fallbackModels.join("\n")
      || Object.values(apiKeysToRemove).some(Boolean);
  }, [apiKeysDraft, apiKeysToRemove, data?.settings, githubAutoPushDraft, githubRepoDraft, githubTokenDraft, removeGithubToken, autoApproveDraft, teamModeDraft, perProjectAgentsDraft, decisionModeDraft, mobileTokenDraft, localtunnelEnabledDraft, previewCommandDraft, previewPortDraft, telegramTokenDraft, removeTelegramToken, telegramChatIdDraft, fallbackModelsDraft]);

  const newAgentDirty = useMemo(() => Boolean(
    newAgent.name.trim()
      || newAgent.description.trim()
      || newAgent.skill.trim()
      || newAgent.systemPrompt.trim()
      || newAgent.provider !== getProviderPreset("openrouter").id
      || newAgent.baseUrl !== getProviderPreset("openrouter").baseUrl
      || newAgent.model !== getProviderPreset("openrouter").defaultModel
      || newAgent.role !== "advisor"
      || newAgent.color !== (ROLE_COLORS[newAgent.role] ?? "#4fc1ff")
      || newAgent.manualModel,
  ), [newAgent]);

  const selectedFile = useMemo(() => data?.files.find((f) => f.id === selectedFileId) ?? null, [data, selectedFileId]);
  const mainAgent = useMemo(() => data?.agents.find((a) => a.role === "main") ?? null, [data?.agents]);
  // Dedupe fix: streaming cards carry a stable tempId and, once finished, the
  // real persisted message id delivered by the done event. Saved copies whose
  // id already belongs to a stream card are hidden until the card is removed,
  // so a message can never appear twice — no content comparison involved.
  const finishedSavedIds = useMemo(
    () => new Set(Object.values(streamingMessages).map((m) => m.savedId).filter((value): value is number => typeof value === "number")),
    [streamingMessages],
  );
  const leadMessages = useMemo(() => {
    const mainAgentId = data?.agents?.find((a) => a.role === "main")?.id ?? -1;
    const existing = data?.messages.filter((m) =>
      m.chatChannel === "lead"
      && (m.senderType !== "system" || m.metadata?.systemVisible)
      // Lead chat: only user messages + main agent messages. Advisors filtered out.
      && (m.senderType !== "agent" || !m.metadata?.identity?.agentId || m.metadata.identity.agentId === mainAgentId)
      && !finishedSavedIds.has(m.id)
    ) ?? [];
    const optimistic = optimisticMessages.filter((m) => m.chatChannel === "lead" && m.senderType === "user");
    return [...existing, ...optimistic];
  }, [data?.messages, data?.agents, optimisticMessages, finishedSavedIds]);
  const groupMessages = useMemo(() => {
    const messages = [...(data?.messages.filter((m) => m.chatChannel === "group" && (m.senderType !== "system" || m.metadata?.systemVisible) && !finishedSavedIds.has(m.id)) ?? []), ...optimisticMessages.filter((m) => m.chatChannel === "group")];
    if (groupRoleFilter === "all") return messages;
    return messages.filter((message) => message.metadata?.identity?.role === groupRoleFilter);
  }, [data?.messages, groupRoleFilter, optimisticMessages, finishedSavedIds]);
  const liveMessages = useMemo(() => Object.values(streamingMessages), [streamingMessages]);
  const liveMessagesVersion = liveMessages.map((message) => `${message.identity.agentId}:${message.content.length}:${message.status}`).join("|");
  const contextStats = useMemo(() => {
    const messages = [...leadMessages, ...groupMessages];
    const tokens = messages.reduce((total, message) => total + Math.max(1, Math.ceil(message.content.length / 4)), 0);
    const compressed = Math.max(leadMessages.length, groupMessages.length) > 20;
    return { percent: Math.min(100, Math.round((tokens / 8000) * 100)), compressed };
  }, [leadMessages, groupMessages]);

  useEffect(() => {
    leadChatEndRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
    groupChatEndRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, [leadMessages.length, groupMessages.length, liveMessagesVersion]);

  useEffect(() => {
    systemEventsEndRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, [data?.systemEvents?.length]);

  useEffect(() => () => chatAbortRef.current?.abort(), []);

  // UI-fix safety net: on (re)mount the input is always unlocked, whatever
  // happened to a previous session's stream. Deferred to a macro-task so the
  // lint rule against synchronous setState-in-effect stays satisfied.
  useEffect(() => {
    const id = setTimeout(() => { setChatRunning(false); setBusy(false); }, 0);
    return () => clearTimeout(id);
  }, []);

  // Stuck-state guard: chatRunning=true WITHOUT a live request ref is an
  // impossible state (a finished or aborted stream always nulls the ref) —
  // unlock the input automatically instead of freezing it forever.
  const chatRunningRef = useRef(false);
  useEffect(() => { chatRunningRef.current = chatRunning; }, [chatRunning]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (chatRunningRef.current && !chatAbortRef.current) {
        setChatRunning(false);
        setBusy(false);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (contextMenu && !(e.target as HTMLElement).closest(".context-menu")) setContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && contextMenu) { setContextMenu(null); return; }
      // UX fix: Esc collapses the fullscreen panel (e.g., logs covering the
      // whole app) so the user can never get "stuck" without the chat.
      if (e.key === "Escape" && fullscreenPanel) { setFullscreenPanel(null); return; }
      if (e.key === "Escape" && searchQuery) { setSearchQuery(""); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === "p") { e.preventDefault(); setSearchQuery(""); setSearchResults([]); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); saveFileRef.current(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") { e.preventDefault(); window.location.reload(); return; }
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu, searchQuery, fullscreenPanel]);

  function roleLabel(role: string) {
    if (locale === "ru") {
      if (role === "main") return "Главный";
      if (role === "advisor") return "Советник";
      if (role === "reviewer") return "Ревьюер";
      if (role === "tester") return "Тестировщик";
      if (role === "architect") return "Архитектор";
      if (role === "uiux") return "UI/UX Дизайнер";
      if (role === "security") return "Секурити";
      if (role === "skeptic") return "Фома неверующий";
      if (role === "observer") return "Наблюдатель";
      if (role === "auto") return "AUTO";
    }
    return role === "auto" ? "AUTO" : role;
  }

  // Role-change fix: a role switch re-skins the entire form — name,
  // description, skills and system prompt follow the selected role. Roles
  // without a template keep their texts (only name/color update).
  function rolePresetPatch(role: string) {
    const template = ROLE_TEMPLATES[role];
    return {
      role,
      name: (locale === "ru" ? ROLE_NAMES_RU[role] : ROLE_NAMES_EN[role]) ?? role,
      ...(template ?? {}),
      color: ROLE_COLORS[role] ?? "#4fc1ff",
    };
  }

  function providerModelLabel(provider: string, model: string) {
    // Custom registry providers show their own name instead of the generic
    // "Custom OpenAI Endpoint" preset label.
    if (provider.startsWith("custom:")) {
      const cp = data?.customProviders.find((item) => `custom:${item.id}` === provider);
      return `${cp?.name ?? "Custom"} / ${model}`;
    }
    return `${getProviderPreset(provider).label} / ${normalizeProviderModel(provider, model)}`;
  }

  function isAgentDraftDirty(agent: Agent, draft: AgentDraft) {
    const agentColor = agent.color ?? ROLE_COLORS[agent.role] ?? "#4fc1ff";
    return agent.name !== draft.name || agent.provider !== draft.provider || agent.baseUrl !== draft.baseUrl || agent.model !== draft.model || agent.role !== draft.role || agent.description !== draft.description || agent.skill !== draft.skill || agent.systemPrompt !== draft.systemPrompt || agentColor !== draft.color;
  }

  function agentColorForIdentity(identity?: AgentIdentity, fallbackAgent?: Agent | null) {
    if (identity?.agentId) {
      const agent = data?.agents.find((a) => a.id === identity.agentId);
      if (agent) return agent.color ?? ROLE_COLORS[agent.role] ?? "#4fc1ff";
    }
    if (fallbackAgent) return fallbackAgent.color ?? ROLE_COLORS[fallbackAgent.role] ?? "#4fc1ff";
    return ROLE_COLORS[identity?.role ?? "advisor"] ?? "#4fc1ff";
  }

  function agentHeader(identity?: AgentIdentity, fallbackName?: string | null) {
    if (identity?.provider && identity.model) {
      return `${roleLabel(identity.role)} (${getProviderPreset(identity.provider).label}: ${normalizeProviderModel(identity.provider, identity.model)})`;
    }
    return fallbackName ?? roleLabel(identity?.role ?? "agent");
  }

  function messageHeader(message: WorkspaceMessage) {
    if (message.agentName === "System" || message.senderType === "system") return locale === "ru" ? "Система" : "System";
    if (message.senderType === "user" || message.agentName === "User" || message.agentName === "Пользователь") {
      return locale === "ru" ? "Пользователь" : "User";
    }

    const storedIdentity = message.metadata?.identity;
    if (storedIdentity) return agentHeader(storedIdentity, message.agentName);

    const agent = data?.agents.find((candidate) => candidate.name === message.agentName);
    if (agent) {
      const draft = agentDrafts[agent.id];
      return agentHeader(
        {
          agentId: agent.id,
          displayName: agent.name,
          role: draft?.role ?? agent.role,
          provider: draft?.provider ?? agent.provider,
          model: draft?.model ?? agent.model,
        },
        agent.name,
      );
    }

    return agentHeader(undefined, message.agentName);
  }

  function messageColor(message: WorkspaceMessage) {
    if (message.senderType === "user") return "#4fc1ff";
    const storedIdentity = message.metadata?.identity;
    if (storedIdentity) return agentColorForIdentity(storedIdentity);
    const agent = data?.agents.find((candidate) => candidate.name === message.agentName);
    if (agent) return agent.color ?? ROLE_COLORS[agent.role] ?? "#4fc1ff";
    return "#4fc1ff";
  }

  function toDrafts(agents: Agent[]) {
    return Object.fromEntries(
      agents?.map((agent) => [
        agent.id,
        {
          name: agent.name,
          provider: agent.provider,
          baseUrl: agent.baseUrl,
          model: agent.model,
          role: agent.role,
          description: agent.description,
          skill: agent.skill,
          systemPrompt: agent.systemPrompt,
          color: agent.color ?? ROLE_COLORS[agent.role] ?? "#4fc1ff",
          reasoningEffort: (agent as { reasoningEffort?: string }).reasoningEffort ?? "auto",
          manualModel: false,
        },
      ]),
    );
  }

  async function selectWorkspaceFile(file: WorkspaceTreeEntry) {
    if (file.kind !== "file") return;
    const indexedFile = data?.files.find((candidate) => candidate.path === file.path);
    if (!indexedFile) return;
    // Add to tabs if not already open
    setOpenTabs((prev) => {
      if (prev.some((t) => t.id === indexedFile.id)) return prev;
      return [...prev, { id: indexedFile.id, path: indexedFile.path, content: indexedFile.content }];
    });
    setSelectedFileId(indexedFile.id);
    try {
      const response = await fetch(`/api/workspace/file?path=${encodeURIComponent(file.path)}`, { cache: "no-store" });
      const payload = response.ok ? (await response.json()) as { content?: string } : null;
      const content = typeof payload?.content === "string" ? payload.content : indexedFile.content;
      setEditorText(content);
      setOpenTabs((prev) => prev.map((t) => t.id === indexedFile.id ? { ...t, content } : t));
      setData((previous) => previous ? { ...previous, files: previous.files.map((candidate) => candidate.id === indexedFile.id ? { ...candidate, content } : candidate) } : previous);
      setFileStatuses((previous) => ({ ...previous, [file.path]: "saved" }));
    } catch {
      setEditorText(indexedFile.content);
    }
  }

  function closeTab(tabId: number) {
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId);
      if (selectedFileId === tabId && next.length > 0) {
        const tab = next[next.length - 1];
        setSelectedFileId(tab.id);
        setEditorText(tab.content);
      } else if (next.length === 0) {
        setSelectedFileId(null);
        setEditorText("");
      }
      return next;
    });
  }

  async function searchFiles() {
    if (!searchQuery.trim()) { setSearchResults([]); return; }
    try {
      const res = await fetch("/api/workspace/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: searchQuery, maxResults: 20 }),
      });
      if (!res.ok) {
        // Audit H1: a failed search must be visible, not a silent empty list.
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        setStatus(payload?.error ?? "Search failed");
        setSearchResults([]);
        return;
      }
      const payload = (await res.json()) as { matches?: Array<{ path: string; line: number; text: string }> };
      setSearchResults((payload.matches ?? []).map((match) => ({ path: match.path, line: match.line, content: match.text })));
    } catch {
      setSearchResults([]);
    }
  }


  useEffect(() => {
    const timer = window.setTimeout(() => { if (searchQuery) searchFiles(); }, 200);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery]);

  function quickCommand(cmd: string, channel: ChatChannel) {
    const target = channel === "lead" ? leadMessage : groupMessage;
    const setter = channel === "lead" ? setLeadMessage : setGroupMessage;
    setter(target + cmd + " ");
  }

  function handleMentionInput(channel: ChatChannel, value: string, cursor = value.length) {
    const setter = channel === "lead" ? setLeadMessage : setGroupMessage;
    setter(value);
    const beforeCursor = value.slice(0, cursor);
    const match = beforeCursor.match(/(^|\s)@([^\s@]*)$/);
    if (!match) {
      setMentionState(null);
      return;
    }
    setMentionState({ channel, query: match[2], start: cursor - match[2].length - 1, cursor });
  }

  function selectMentionFile(file: WorkspaceTreeEntry) {
    if (!mentionState) return;
    const current = mentionState.channel === "lead" ? leadMessage : groupMessage;
    const setter = mentionState.channel === "lead" ? setLeadMessage : setGroupMessage;
    const next = `${current.slice(0, mentionState.start)}@${file.path} ${current.slice(mentionState.cursor)}`;
    const nextCursor = mentionState.start + file.path.length + 2;
    setter(next);
    setMentionState(null);
    window.setTimeout(() => {
      const input = Array.from(document.querySelectorAll<HTMLTextAreaElement>("textarea[data-chat-channel]")).find((candidate) => candidate.dataset.chatChannel === mentionState.channel);
      input?.focus();
      input?.setSelectionRange(nextCursor, nextCursor);
    }, 0);
  }

  function applyTaskTemplate(channel: ChatChannel, prompt: string) {
    const setter = channel === "lead" ? setLeadMessage : setGroupMessage;
    setter(prompt);
    setTemplateMenu(null);
    setMentionState(null);
  }

  function mentionSuggestions(channel: ChatChannel) {
    if (!mentionState || mentionState.channel !== channel) return [];
    const query = mentionState.query.toLowerCase();
    return workspaceTreeEntries
      .filter((entry) => entry.kind === "file" && entry.path.toLowerCase().includes(query))
      .slice(0, 8);
  }

  function renderMentionSuggestions(channel: ChatChannel) {
    const suggestions = mentionSuggestions(channel);
    if (suggestions.length === 0) return null;
    return (
      <div className="absolute bottom-full left-0 z-50 mb-1 max-h-48 w-full overflow-y-auto rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-xl">
        {suggestions.map((file) => (
          <button key={file.path} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => selectMentionFile(file)} className="block w-full truncate rounded px-2 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
            📄 {file.path}
          </button>
        ))}
      </div>
    );
  }

  function renderTaskTemplates(channel: ChatChannel) {
    if (templateMenu !== channel) return null;
    return (
      <div className="absolute right-0 top-full z-50 mt-1 w-56 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-xl">
        {TASK_TEMPLATES.map((template) => (
          <button key={template.id} type="button" onClick={() => applyTaskTemplate(channel, template.prompt)} className="block w-full rounded px-2 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
            {template.label}
          </button>
        ))}
      </div>
    );
  }

  function exportAgents() {
    if (!data?.agents) return;
    const settings = data.settings;
    const payload = {
      format: "multi-agent-code-studio-settings",
      version: 1,
      exportedAt: new Date().toISOString(),
      // Deliberately exclude API keys, GitHub tokens, Telegram tokens and mobile access tokens.
      settings: {
        projectRoot: workspaceRootDraft || settings.projectRoot,
        githubRepo: githubRepoDraft || settings.githubRepo,
        githubAutoPush: githubAutoPushDraft,
        autoApprove: autoApproveDraft,
        teamMode: teamModeDraft,
        perProjectAgents: perProjectAgentsDraft,
        decisionMode: decisionModeDraft,
        localtunnelEnabled: localtunnelEnabledDraft,
        fallbackModels: fallbackModelsDraft.split(/\r?\n|,/).map((value) => value.trim()).filter(Boolean),
        previewCommand: previewCommandDraft,
        previewPort: previewPortDraft,
        projectTemplate: settings.projectTemplate,
        projectTemplatePrompt: settings.projectTemplatePrompt,
      },
      agents: data.agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        provider: agent.provider,
        baseUrl: agent.baseUrl,
        model: agent.model,
        role: agent.role,
        description: agent.description,
        skill: agent.skill,
        systemPrompt: agent.systemPrompt,
        color: agent.color ?? ROLE_COLORS[agent.role] ?? "#4fc1ff",
      })),
    };
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "multi-agent-settings.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function importAgentsFromFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as
        | { settings?: Record<string, unknown>; agents?: Array<Record<string, unknown>> }
        | Array<Record<string, unknown>>;
      const importedSettings = Array.isArray(parsed) ? {} : parsed.settings ?? {};
      const importedAgents = Array.isArray(parsed) ? parsed : parsed.agents ?? [];
      if (!importedSettings || typeof importedSettings !== "object") throw new Error("Invalid settings payload");

      const settingsPayload: Record<string, unknown> = {};
      const stringSettings = ["projectRoot", "githubRepo", "previewCommand", "projectTemplate", "projectTemplatePrompt"] as const;
      for (const key of stringSettings) {
        if (typeof importedSettings[key] === "string") settingsPayload[key] = importedSettings[key];
      }
      const booleanSettings = ["githubAutoPush", "autoApprove", "localtunnelEnabled"] as const;
      for (const key of booleanSettings) {
        if (typeof importedSettings[key] === "boolean") settingsPayload[key] = importedSettings[key];
      }
      if (Array.isArray(importedSettings.fallbackModels)) settingsPayload.fallbackModels = importedSettings.fallbackModels.filter((value): value is string => typeof value === "string");
      if (typeof importedSettings.previewPort === "number") settingsPayload.previewPort = importedSettings.previewPort;

      if (Object.keys(settingsPayload).length > 0) {
        const settingsResponse = await fetch("/api/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(settingsPayload),
        });
        if (!settingsResponse.ok) {
          const payload = (await settingsResponse.json().catch(() => null)) as { error?: string } | null;
          throw new Error(payload?.error ?? "Settings import failed");
        }
      }

      let importedCount = 0;
      for (const importedAgent of importedAgents) {
        if (typeof importedAgent.name !== "string" || typeof importedAgent.provider !== "string") continue;
        const current = data?.agents.find((agent) =>
          (typeof importedAgent.id === "number" && agent.id === importedAgent.id) || agent.name === importedAgent.name,
        );
        const agentPayload = {
          provider: importedAgent.provider,
          baseUrl: typeof importedAgent.baseUrl === "string" ? importedAgent.baseUrl : undefined,
          model: typeof importedAgent.model === "string" ? importedAgent.model : undefined,
          role: typeof importedAgent.role === "string" ? importedAgent.role : undefined,
          description: typeof importedAgent.description === "string" ? importedAgent.description : undefined,
          skill: typeof importedAgent.skill === "string" ? importedAgent.skill : "",
          systemPrompt: typeof importedAgent.systemPrompt === "string" ? importedAgent.systemPrompt : "",
          color: typeof importedAgent.color === "string" ? importedAgent.color : undefined,
          locale,
        };
        const response = await fetch(current ? `/api/agents/${current.id}` : "/api/agents", {
          method: current ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(current ? agentPayload : { ...agentPayload, name: importedAgent.name }),
        });
        if (!response.ok) {
          const payload = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(payload?.error ?? "Agent import failed");
        }
        importedCount += 1;
      }

      await loadWorkspace(selectedFileId, locale);
      setStatus(locale === "ru" ? `Импортировано профилей: ${importedCount}` : `Imported profiles: ${importedCount}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : (locale === "ru" ? "Не удалось импортировать настройки" : "Failed to import settings"));
    }
  }

  async function clearAgentMemoryCache() {
    try {
      const response = await fetch("/api/settings", { method: "DELETE" });
      if (!response.ok) throw new Error("Cache clear failed");
      setModelOptions({});
      setModelSearch({});
      setStreamingMessages({});
      setOptimisticMessages([]);
      setRetryRequest(null);
      setStatus(locale === "ru" ? "Временный кэш памяти агентов очищен. Ключи сохранены." : "Temporary agent memory cache cleared. Keys were preserved.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Cache clear failed");
    }
  }

  async function fetchModels(providerId: string, baseUrl?: string, apiKey?: string, force = false) {
    const preset = getProviderPreset(providerId);

    // Custom registry providers: the model list comes from the constructor,
    // not from a live /models request.
    if (providerId.startsWith("custom:")) {
      const cp = data?.customProviders.find((provider) => `custom:${provider.id}` === providerId);
      setModelOptions((prev) => ({ ...prev, [providerId]: cp?.models?.length ? cp.models.map((model) => model.id) : [] }));
      return;
    }

    if (!force && modelOptions[providerId]?.length) return;

    setModelsLoading((prev) => ({ ...prev, [providerId]: true }));
    try {
      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: providerId, baseUrl: baseUrl ?? preset.baseUrl, apiKey, force }),
      });

      const payload = (await res.json()) as { models?: string[]; source?: string; error?: string };
      const live = Array.isArray(payload.models) ? payload.models : [];
      const models = live.length ? live : preset.fallbackModels;
      setModelOptions((prev) => ({ ...prev, [providerId]: models }));
      setStatus(
        live.length
          ? (locale === "ru" ? `Модели ${preset.label}: получено ${live.length}` : `${preset.label}: ${live.length} models loaded`)
          : (locale === "ru" ? `Список не пришёл — показан резерв. ${payload.error ?? ""}` : `No live list — fallback shown. ${payload.error ?? ""}`),
      );
    } catch (error) {
      setModelOptions((prev) => ({ ...prev, [providerId]: preset.fallbackModels }));
      setStatus(locale === "ru" ? `Не удалось обновить модели: ${error instanceof Error ? error.message : "ошибка сети"}` : `Model refresh failed`);
    } finally {
      setModelsLoading((prev) => ({ ...prev, [providerId]: false }));
    }
  }

  async function loadWorkspace(nextFileId?: number | null, activeLocale?: UiLocale, options?: { clearSelection?: boolean }) {
    const l = activeLocale ?? locale;
    const [workspaceResponse, treeResponse] = await Promise.all([
      fetch("/api/workspace", { cache: "no-store" }),
      fetch("/api/workspace/tree", { cache: "no-store" }),
    ]);
    if (!workspaceResponse.ok) throw new Error(dict[l].errLoad);

    const payload = (await workspaceResponse.json()) as WorkspaceData;
    const treePayload = treeResponse.ok ? (await treeResponse.json()) as { entries?: WorkspaceTreeEntry[]; root?: string } : null;
    const nextTreeEntries = treePayload?.entries ?? payload.files.map((file) => ({ path: file.path, language: file.language, size: file.content.length, updatedAt: file.updatedAt, kind: "file" as const }));
    setWorkspaceTreeEntries(nextTreeEntries);
    setWorkspaceTreeRoot(treePayload?.root ?? "");
    setSelectedDirectory((previous) => previous && nextTreeEntries.some((entry) => entry.kind === "directory" && entry.path === previous) ? previous : "");
    setData(payload);
    if (payload.settings?.perProjectAgents && payload.agents.length === 0) setTeamWizardOpen(true);
    setWorkspaceRootDraft(payload.settings?.projectRoot ?? "");
    setApiKeysDraft(payload.settings?.apiKeys ?? {});
    setApiKeysToRemove({});
    setGithubTokenDraft(payload.settings?.githubToken ?? "");
    setRemoveGithubToken(false);
    setGithubRepoDraft(payload.settings?.githubRepo ?? "");
    setGithubAutoPushDraft(Boolean(payload.settings.githubAutoPush));
    setAutoApproveDraft(Boolean(payload.settings.autoApprove));
    setTeamModeDraft(Boolean(payload.settings?.teamMode));
    setPerProjectAgentsDraft(Boolean(payload.settings?.perProjectAgents));
    setDecisionModeDraft(payload.settings?.decisionMode === "vote" ? "vote" : "lead");
    setMobileTokenDraft(payload.settings.mobileAuthToken ?? "");
    // Audit M2: the access token is no longer written into a JS-readable
    // cookie. The server issues it as an HttpOnly cookie (/api/workspace,
    // /api/localtunnel), so page scripts can never read it.
    setPreviewUrl(payload.settings.previewUrl ?? "");
    setPreviewCommandDraft(payload.settings.previewCommand ?? "npm run dev");
    setPreviewPortDraft(payload.settings.previewPort ?? 4173);
    setTelegramTokenDraft("");
    setRemoveTelegramToken(false);
    setTelegramChatIdDraft(payload.settings.telegramChatId ?? "");
    setFallbackModelsDraft((payload.settings.fallbackModels ?? []).join("\n"));
    setLocaltunnelEnabledDraft(Boolean(payload.settings.localtunnelEnabled));
    setLocaltunnelUrl(payload.settings.localtunnelUrl ?? "");
    setAgentDrafts(toDrafts(payload.agents));

    const requestedTarget = options?.clearSelection ? null : nextFileId ?? selectedFileId;
    const target = requestedTarget != null && payload.files.some((file) => file.id === requestedTarget)
      ? requestedTarget
      : options?.clearSelection ? null : payload.files[0]?.id ?? null;
    setSelectedFileId(target);
    const validFileIds = new Set(payload.files.map((file) => file.id));
    setOpenTabs((previous) => previous.filter((tab) => validFileIds.has(tab.id)));
    if (target != null) localStorage.setItem("ui-selected-file", String(target));
    const file = payload.files.find((f) => f.id === target) ?? payload.files[0];
    // H8 fix: incoming agent/chat-driven refreshes must not wipe unsaved code
    // the user is currently typing in the editor buffer.
    const keepsUnsavedBuffer = Boolean(
      file
      && file.id === selectedFileId
      && (fileStatuses[file.path] === "modified" || fileStatuses[file.path] === "new"),
    );
    if (!keepsUnsavedBuffer) setEditorText(file?.content ?? "");
    setFileStatuses((previous) => Object.fromEntries(payload.files.map((item) => [item.path, previous[item.path] === "modified" || previous[item.path] === "new" ? previous[item.path] : "saved"])));
    setStatus(dict[l].synced);

    void fetchModels("openrouter", getProviderPreset("openrouter").baseUrl, payload.settings?.apiKeys?.openrouter);
  }

  useEffect(() => {
    const saved = localStorage.getItem("ui-locale");
    const l: UiLocale = saved === "en" ? "en" : "ru";
    const savedFile = Number(localStorage.getItem("ui-selected-file"));
    const timer = window.setTimeout(() => {
      void refreshProjects();
      void refreshSessions();
      void loadWorkspace(Number.isFinite(savedFile) && savedFile > 0 ? savedFile : undefined, l)
        .then(async () => {
          const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
          const recovered = await bridge?.wasRecoveredFromCrash?.().catch(() => false);
          if (recovered) setStatus(dict[l].recovered);
        })
        .catch((e) => setStatus(e instanceof Error ? e.message : dict[l].errLoad));
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchModels(newAgent.provider, newAgent.baseUrl, apiKeysDraft[newAgent.provider]);
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newAgent.provider]);

  // --- Resize handlers ---

  const topResizeRef = useRef<{ index: number; startX: number; startProps: number[] } | null>(null);

  const startTopResize = useCallback((index: number, event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const containerWidth = event.currentTarget.parentElement?.getBoundingClientRect().width ?? window.innerWidth;
    const proportionSum = topProportions.reduce((sum, value) => sum + value, 0) || 1;
    const startProps = topProportions.map((value) => (value / proportionSum) * containerWidth);
    topResizeRef.current = { index, startX: event.clientX, startProps };
    const onMove = (e: PointerEvent) => {
      if (!topResizeRef.current) return;
      const delta = e.clientX - topResizeRef.current.startX;
      const next = [...topResizeRef.current.startProps];
      const minWidth = index === 0 ? 160 : 220;
      const leftStart = topResizeRef.current.startProps[index];
      const rightStart = topResizeRef.current.startProps[index + 1];
      const safeDelta = Math.max(minWidth - leftStart, Math.min(rightStart - minWidth, delta));
      next[index] = leftStart + safeDelta;
      next[index + 1] = rightStart - safeDelta;
      const sum = next.reduce((a, b) => a + b, 0) || 1;
      setTopProportions(next.map((v) => v / sum));
    };
    const onUp = () => {
      topResizeRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  }, [topProportions]);

  // --- Panel controls ---

  function toggleCollapse(name: PanelName) {
    if (fullscreenPanel === name) setFullscreenPanel(null);
    // Нижний док — одна сущность: терминал и логи сворачиваются вместе,
    // иначе один из них остаётся полоской во всю высоту.
    if (name === "terminal" || name === "logs") {
      toggleBottomDock();
      return;
    }
    setCollapsedPanels((prev) => ({ ...prev, [name]: !prev[name] }));
  }

  function toggleFullscreen(name: string) {
    setFullscreenPanel((current) => current === name ? null : name);
    if (collapsedPanels[name as PanelName]) {
      setCollapsedPanels((prev) => ({ ...prev, [name]: false }));
    }
  }

  function panelClass(name: string) {
    // Release fix: the fullscreen panel needs position:fixed to cover the app.
    // The columns hardcode Tailwind's `relative`, and in the generated CSS
    // `.relative` comes after `.fixed`, so it silently won — the fullscreen
    // button appeared to do nothing. Positioning is now controlled solely by
    // this helper: relative in the normal layout, fixed when fullscreen.
    if (!fullscreenPanel) return "relative";
    if (fullscreenPanel !== name) return "hidden";
    return "fixed inset-0 z-50 flex flex-col shadow-2xl" + (typeof window !== "undefined" && document.documentElement.getAttribute("data-theme") === "light" ? " bg-white" : " bg-[var(--bg-app)]");
  }

  // --- Collapse-aware flex proportions ---

  function topFlexGrow(index: number) {
    const panelNames: PanelName[] = ["explorer", "editor", "lead", "group"];
    const name = panelNames[index];
    // Только одна чат-колонка существует в разметке: Главный или Общий.
    const chatPanel: PanelName = teamTab === "group" ? "group" : "lead";
    const mounted = panelNames.filter((n) => n === "explorer" || n === "editor" || n === chatPanel);
    if (!mounted.includes(name)) return 0;
    if (collapsedPanels[name]) return 0;
    const visible = mounted.filter((n) => !collapsedPanels[n]);
    if (visible.length === 0) return 1;
    const idx = visible.indexOf(name);
    const weights = visible.map((n) => topProportions[panelNames.indexOf(n)]);
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    // Умножаем на число видимых панелей: иначе сумма flex-grow < 1 и
    // справа остаётся пустая полоса (ровно то, что видел пользователь).
    return (weights[idx] / total) * visible.length;
  }

  function bottomFlexGrow(index: number) {
    const panelNames: PanelName[] = ["terminal", "logs"];
    const name = panelNames[index];
    if (collapsedPanels[name]) return 0;
    const active = panelNames.filter((n) => !collapsedPanels[n]);
    if (active.length === 0) return 1;
    const idx = active.indexOf(name);
    if (idx < 0) return 0;
    const activeProps = active.map((n) => bottomProportions[panelNames.indexOf(n)]);
    const sum = activeProps.reduce((a, b) => a + b, 0) || 1;
    return (activeProps[idx] / sum) * active.length;
  }

  // --- File tree operations ---

  function renderWorkspaceTreeNode(node: WorkspaceTreeNode, depth: number): React.ReactNode {
    const file = node.kind === "file" ? data?.files.find((candidate) => candidate.path === node.path) : null;
    const fileStatus = fileStatuses[node.path];
    const isSelected = selectedFileId === file?.id;
    const isSelectedDirectory = selectedDirectory === node.path;
    const isExpanded = node.kind === "directory" && expandedDirectories.includes(node.path);
    const isCreatingHere = createEntryDraft?.parentPath === node.path;

    return (
      <div key={`${node.kind}-${node.path}`}>
        <div className="group mb-0.5 flex items-center gap-0.5">
          {node.kind === "directory" ? (
            <button
              type="button"
              onClick={() => setExpandedDirectories((previous) => isExpanded ? previous.filter((path) => path !== node.path) : [...previous, node.path])}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              title={isExpanded ? "Свернуть папку" : "Развернуть папку"}
            >
              {isExpanded ? "▾" : "▸"}
            </button>
          ) : <span className="h-6 w-6 shrink-0" />}
          <button
            type="button"
            onClick={() => {
              if (node.kind === "directory") {
                setSelectedDirectory(node.path);
                setStatus(locale === "ru" ? `Папка выбрана для создания: ${node.path}` : `Folder selected for creation: ${node.path}`);
              } else {
                void selectWorkspaceFile(node);
              }
            }}
            onContextMenu={(event) => handleTreeContextMenu(event, node)}
            style={{ paddingLeft: `${Math.max(0, depth) * 10 + 4}px` }}
            className={`block min-w-0 flex-1 truncate rounded px-2 py-1 text-left text-sm ${node.kind === "directory" ? isSelectedDirectory ? "bg-[var(--bg-selection)] text-white" : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]" : isSelected ? "bg-[#37373d] text-white" : "hover:bg-[var(--bg-hover)]"}`}
            title={node.path}
          >
            <span className="mr-1 text-[var(--text-accent)]">{node.kind === "directory" ? "📁" : "◆"}</span>
            <span className="truncate">{node.path.split("/").pop() || node.path}</span>
            {node.kind === "file" && fileStatus && fileStatus !== "saved" ? (
              <span className={`ml-1 text-[10px] ${fileStatus === "modified" ? "text-amber-300" : "text-[var(--text-accent)]"}`}>
                {fileStatus === "modified" ? "●" : "＋"}
              </span>
            ) : null}
          </button>
        </div>
        {node.kind === "directory" && isExpanded ? (
          <div>
            {isCreatingHere ? (
              <div className="mb-1 flex items-center gap-1 rounded border border-blue-400/60 bg-blue-500/10 px-2 py-1" style={{ marginLeft: `${(depth + 1) * 10 + 26}px` }}>
                <span className="text-[var(--text-accent)]">{createEntryDraft.kind === "directory" ? "📁" : "📄"}</span>
                <input
                  autoFocus
                  value={createEntryName}
                  onChange={(event) => setCreateEntryName(event.target.value)}
                  onKeyDown={handleCreateInputKeyDown}
                  placeholder={createEntryDraft.kind === "directory" ? "Имя новой папки" : "Имя нового файла"}
                  className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                />
                <button type="button" onClick={() => void submitCreateEntry()} className="text-emerald-300" title={t.create}>✓</button>
                <button type="button" onClick={cancelCreateEntry} className="text-red-300" title={t.close}>✕</button>
              </div>
            ) : null}
            {node.children.map((child) => renderWorkspaceTreeNode(child, depth + 1))}
          </div>
        ) : null}
      </div>
    );
  }

  function handleTreeContextMenu(e: React.MouseEvent, entry: WorkspaceTreeEntry) {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, entry });
  }

  function beginCreateEntry(kind: "file" | "directory", parentPath = selectedDirectory) {
    if (!mainAgent) {
      setStatus(locale === "ru" ? "Сначала должен быть назначен Главный агент" : "Assign a Lead Agent first");
      return;
    }
    if (busy) return;
    if (parentPath) {
      setExpandedDirectories((previous) => previous.includes(parentPath) ? previous : [...previous, parentPath]);
      setSelectedDirectory(parentPath);
    }
    setCreateEntryDraft({ kind, parentPath });
    setCreateEntryName(kind === "file" ? "" : "");
    setContextMenu(null);
    setStatus(locale === "ru" ? `Введите имя ${kind === "file" ? "файла" : "папки"}` : `Enter ${kind === "file" ? "file" : "folder"} name`);
  }

  function cancelCreateEntry() {
    setCreateEntryDraft(null);
    setCreateEntryName("");
  }

  async function submitCreateEntry() {
    if (!createEntryDraft || !mainAgent) return;
    const rawName = createEntryName.trim();
    if (!rawName) {
      setStatus(locale === "ru" ? "Введите имя" : "Enter a name");
      return;
    }
    if (/[\\\\/:*?"<>|]/.test(rawName) || rawName === "." || rawName === "..") {
      setStatus(locale === "ru" ? "Недопустимое имя файла или папки" : "Invalid file or folder name");
      return;
    }

    const name = rawName;
    const path = createEntryDraft.parentPath ? `${createEntryDraft.parentPath}/${name}` : name;
    if (workspaceTreeEntries.some((entry) => entry.path === path)) {
      setStatus(locale === "ru" ? "Файл или папка с таким именем уже существуют" : "An entry with this name already exists");
      return;
    }

    setBusy(true);
    try {
      const response = await fetch("/api/workspace/entry", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await studioHeaders()) },
        body: JSON.stringify({ actorAgentId: mainAgent.id, path, kind: createEntryDraft.kind }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "File operation failed");

      const createdKind = createEntryDraft.kind;
      const createdParent = createEntryDraft.parentPath;
      cancelCreateEntry();
      await loadWorkspace(selectedFileId, locale);
      if (createdKind === "file") setFileStatuses((previous) => ({ ...previous, [path]: "new" }));
      setStatus(locale === "ru" ? `${createdKind === "file" ? "Файл" : "Папка"} создан: ${path}` : `${createdKind === "file" ? "File" : "Folder"} created: ${path}`);
      if (createdParent) setExpandedDirectories((previous) => previous.includes(createdParent) ? previous : [...previous, createdParent]);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "File operation failed");
    } finally {
      setBusy(false);
    }
  }

  function handleCreateInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      void submitCreateEntry();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelCreateEntry();
    }
  }

  async function renameTreeEntry(filePath: string) {
    if (!mainAgent) {
      setStatus(locale === "ru" ? "Сначала должен быть назначен Главный агент" : "Assign a Lead Agent first");
      return;
    }
    const nextPath = window.prompt(locale === "ru" ? "Новое имя или путь" : "New name or path", filePath);
    if (!nextPath?.trim() || nextPath.trim() === filePath) return;
    setBusy(true);
    try {
      const response = await fetch("/api/workspace/entry", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(await studioHeaders()) },
        body: JSON.stringify({ actorAgentId: mainAgent.id, path: filePath, nextPath: nextPath.trim() }),
      });
      if (!response.ok) {
        setStatus(((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? "Rename failed");
        return;
      }
      await loadWorkspace(null, locale, { clearSelection: true });
      setStatus(locale === "ru" ? `Переименовано: ${nextPath.trim()}` : `Renamed: ${nextPath.trim()}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Rename failed");
    } finally {
      setBusy(false);
    }
  }

  async function deleteTreeEntry(filePath: string) {
    if (!mainAgent) {
      setStatus(locale === "ru" ? "Сначала должен быть назначен Главный агент" : "Assign a Lead Agent first");
      return;
    }
    if (!window.confirm(`${locale === "ru" ? "Удалить" : "Delete"} ${filePath}?`)) return;
    setBusy(true);
    try {
      const response = await fetch("/api/workspace/entry", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", ...(await studioHeaders()) },
        body: JSON.stringify({ actorAgentId: mainAgent.id, path: filePath }),
      });
      if (!response.ok) {
        setStatus(((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? "Delete failed");
        return;
      }
      await loadWorkspace(null, locale, { clearSelection: true });
      setStatus(locale === "ru" ? `Удалено: ${filePath}` : `Deleted: ${filePath}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  function switchLocale(next: UiLocale) {
    setLocale(next);
    localStorage.setItem("ui-locale", next);
    setStatus(dict[next].synced);
  }

  /** Мастер ролей: создаёт команду активного проекта из выбранных ролей. */
  async function bootstrapTeam() {
    if (!teamWizardRoles.includes("main")) {
      setStatus(locale === "ru" ? "Нужен Главный агент" : "The Lead agent is required");
      return;
    }
    setTeamWizardBusy(true);
    try {
      const response = await fetch("/api/agents/bootstrap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roles: teamWizardRoles }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Не удалось создать команду");
      setTeamWizardOpen(false);
      await loadWorkspace(null, locale, { clearSelection: true });
      setStatus(locale === "ru" ? "Команда проекта создана" : "Project team created");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Не удалось создать команду");
    } finally {
      setTeamWizardBusy(false);
    }
  }

  /** Открывает внешнюю ссылку: в Electron — в системном браузере. */
  function openExternalUrl(url: string) {
    const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
    if (bridge?.openExternal) void bridge.openExternal(url);
    else window.open(url, "_blank", "noreferrer");
  }

  async function pickWorkspaceFolder() {    const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
    if (!bridge) {
      setStatus(t.connectFolder);
      return;
    }
    const directory = await bridge.selectDirectory();
    if (directory) {
      setWorkspaceRootDraft(directory);
      await connectWorkspaceFolder(directory);
    }
  }

  async function connectWorkspaceFolder(selectedDirectory?: string) {
    const directory = (selectedDirectory ?? workspaceRootDraft).trim();
    if (!directory) return;
    setBusy(true);
    try {
      const res = await fetch("/api/workspace/root", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ directory }),
      });
      const payload = (await res.json().catch(() => null)) as { error?: string; root?: string; imported?: number } | null;
      if (!res.ok) throw new Error(payload?.error ?? "Failed to connect folder");
      const connectedRoot = payload?.root ?? directory;
      setWorkspaceRootDraft(connectedRoot);
      setRecentProjects((previous) => {
        const next = [connectedRoot, ...previous.filter((item) => item !== connectedRoot)].slice(0, 5);
        try { window.localStorage.setItem("ma-recent-projects", JSON.stringify(next)); } catch { /* ignore */ }
        return next;
      });
      setStatus(`${t.folderConnected}: ${payload?.imported ?? 0} files`);
      setOpenTabs([]);
      setSelectedFileId(null);
      setEditorText("");
      setExpandedDirectories([]);
      expandedDirectoriesInitializedRef.current = false;
      setStreamingMessages({});
      setOptimisticMessages([]);
      await loadWorkspace(null, locale, { clearSelection: true });
      void refreshProjects();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Failed to connect folder");
    } finally {
      setBusy(false);
    }
  }

  /** Подтягивает реестр проектов с сервера. */
  async function refreshProjects() {
    try {
      const response = await fetch("/api/projects", { cache: "no-store" });
      if (!response.ok) return;
      const payload = (await response.json()) as {
        projects?: Array<{ id: number; name: string; root: string; template: string; lastOpenedAt: number }>;
        activeProjectId?: number | null;
      };
      setProjects(payload.projects ?? []);
      setActiveProjectId(payload.activeProjectId ?? null);
    } catch {
      /* список проектов не критичен для работы */
    }
  }

  /** Сбрасывает состояние редактора и загружает данные уже другого проекта. */
  async function applyProjectSwitch(root: string) {
    setWorkspaceRootDraft(root);
    setOpenTabs([]);
    setSelectedFileId(null);
    setEditorText("");
    setExpandedDirectories([]);
    expandedDirectoriesInitializedRef.current = false;
    setStreamingMessages({});
    setOptimisticMessages([]);
    await loadWorkspace(null, locale, { clearSelection: true });
    await Promise.all([refreshProjects(), refreshSessions()]);
  }

  /** Подтягивает сессии активного проекта. */
  async function refreshSessions() {
    try {
      const response = await fetch("/api/sessions", { cache: "no-store" });
      if (!response.ok) return;
      const payload = (await response.json()) as {
        sessions?: Array<{ id: number; projectId: number; title: string; updatedAt: number }>;
        activeSessionId?: number | null;
      };
      setSessions(payload.sessions ?? []);
      setActiveSessionId(payload.activeSessionId ?? null);
    } catch {
      /* сессии не критичны для работы редактора */
    }
  }

  async function applySessionSwitch() {
    setStreamingMessages({});
    setOptimisticMessages([]);
    await loadWorkspace(null, locale, { clearSelection: true });
    await refreshSessions();
  }

  async function createNewSession() {
    setSessionBusy(true);
    try {
      const response = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create" }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Не удалось создать сессию");
      setSessionMenuOpen(false);
      await applySessionSwitch();
      setStatus(locale === "ru" ? "Сессия создана" : "Session created");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Не удалось создать сессию");
    } finally {
      setSessionBusy(false);
    }
  }

  async function selectSessionById(sessionId: number) {
    setSessionBusy(true);
    try {
      const response = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "select", id: sessionId }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Не удалось открыть сессию");
      setSessionMenuOpen(false);
      await applySessionSwitch();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Не удалось открыть сессию");
    } finally {
      setSessionBusy(false);
    }
  }

  async function renameSessionById(sessionId: number, currentTitle: string) {
    const next = window.prompt(locale === "ru" ? "Название сессии" : "Session title", currentTitle);
    if (!next?.trim()) return;
    try {
      const response = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rename", id: sessionId, title: next }),
      });
      if (!response.ok) throw new Error("Не удалось переименовать");
      await refreshSessions();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Не удалось переименовать");
    }
  }

  async function removeSessionById(sessionId: number) {
    if (!window.confirm(locale === "ru" ? "Удалить сессию вместе с перепиской?" : "Delete this session with its messages?")) return;
    setSessionBusy(true);
    try {
      const response = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove", id: sessionId }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Не удалось удалить сессию");
      await applySessionSwitch();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Не удалось удалить сессию");
    } finally {
      setSessionBusy(false);
    }
  }

  async function openProject(projectId: number) {
    setBusy(true);
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "open", id: projectId }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string; root?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Не удалось открыть проект");
      await applyProjectSwitch(payload?.root ?? "");
      setStatus(locale === "ru" ? "Проект открыт" : "Project opened");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Не удалось открыть проект");
    } finally {
      setBusy(false);
    }
  }

  async function createProjectFromDialog() {
    const name = newProjectName.trim();
    const parentDir = newProjectParent.trim();
    if (!name || !parentDir) {
      setStatus(locale === "ru" ? "Укажи папку и имя проекта" : "Set the folder and project name");
      return;
    }
    setProjectBusy(true);
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", parentDir, name, template: newProjectTemplate }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string; project?: { root: string } } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Не удалось создать проект");
      setProjectDialogOpen(false);
      setNewProjectName("");
      await applyProjectSwitch(payload?.project?.root ?? "");
      setStatus(locale === "ru" ? "Проект создан" : "Project created");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Не удалось создать проект");
    } finally {
      setProjectBusy(false);
    }
  }

  async function loadMemory(rebuild = false) {
    setMemoryBusy(true);
    try {
      const response = await fetch("/api/memory", rebuild ? { method: "POST" } : { cache: "no-store" });
      const payload = (await response.json().catch(() => null)) as {
        ready?: boolean;
        snapshot?: { files?: unknown[]; stack?: unknown[]; dependencies?: unknown[]; updatedAt?: string; stats?: { savedTokens?: number } };
      } | null;
      const snapshot = payload?.snapshot;
      setMemory({
        ready: Boolean(payload?.ready && snapshot),
        files: snapshot?.files?.length ?? 0,
        stack: snapshot?.stack?.length ?? 0,
        dependencies: snapshot?.dependencies?.length ?? 0,
        savedTokens: snapshot?.stats?.savedTokens ?? 0,
        updatedAt: snapshot?.updatedAt ?? null,
      });
    } catch {
      /* memory is optional: the UI simply stays empty */
    } finally {
      setMemoryBusy(false);
    }
  }

  async function checkProviders() {
    const ids = ["openrouter", "openai", "anthropic", "google", "deepseek", "groq", "ollama"];
    for (const id of ids) {
      const configured = Boolean(data?.settings.apiKeysConfigured?.[id]) || id === "ollama";
      if (!configured) { setProviderHealth((prev) => ({ ...prev, [id]: "fail" })); continue; }
      setProviderHealth((prev) => ({ ...prev, [id]: "checking" }));
      try {
        const response = await fetch("/api/models", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: id, baseUrl: getProviderPreset(id).baseUrl, force: true }),
        });
        const payload = (await response.json().catch(() => null)) as { source?: string } | null;
        const ok = payload?.source === "provider";
        setProviderHealth((prev) => ({ ...prev, [id]: ok ? "ok" : "fail" }));
      } catch {
        setProviderHealth((prev) => ({ ...prev, [id]: "fail" }));
      }
    }
  }

  // «Вставил ключ — и всё работает»: after a save we pull the live model list
  // of every configured provider and quietly fix agents whose model vanished
  // (renamed or retired by the provider). Only missing keys / limits remain.
  async function autoSyncModels() {
    const configured = Object.entries(data?.settings.apiKeysConfigured ?? {})
      .filter(([, value]) => value)
      .map(([id]) => id);
    const ids = [...new Set(["ollama", ...configured])];
    let healed = 0;
    let pulled = 0;
    for (const id of ids) {
      try {
        const response = await fetch("/api/models", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: id, baseUrl: getProviderPreset(id).baseUrl, force: true }),
        });
        const payload = (await response.json().catch(() => null)) as { models?: string[]; source?: string } | null;
        const models = Array.isArray(payload?.models) ? payload.models : [];
        if (models.length === 0) continue;
        pulled += 1;
        setModelOptions((prev) => ({ ...prev, [id]: models }));
        setProviderHealth((prev) => ({ ...prev, [id]: payload?.source === "provider" ? "ok" : "fail" }));

        for (const agent of data?.agents ?? []) {
          if (agent.provider !== id || models.includes(agent.model)) continue;
          if (!needsReplacement(agent.model, models)) continue;
          const nextModel = pickReplacementModel(models, getProviderPreset(id).defaultModel);
          if (!nextModel) continue;
          try {
            const saved = await fetch(`/api/agents/${agent.id}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                provider: agent.provider,
                baseUrl: agent.baseUrl,
                model: nextModel,
                role: agent.role,
                description: agent.description,
                skill: agent.skill ?? "",
                systemPrompt: agent.systemPrompt ?? "",
                color: agent.color,
                locale,
              }),
            });
            if (saved.ok) healed += 1;
          } catch {
            /* a single agent is not worth failing the whole sync */
          }
        }
      } catch {
        /* provider offline: the chip already shows it */
      }
    }
    if (healed > 0) {
      await loadWorkspace(selectedFileId, locale);
      setStatus(locale === "ru" ? `Модели обновлены автоматически: ${healed} агент(ов) переключено на актуальную модель` : `Models refreshed: ${healed} agent(s) moved to a live model`);
    } else if (pulled > 0) {
      setStatus(locale === "ru" ? `Модели подтянуты: ${pulled} провайдер(ов)` : `Models pulled for ${pulled} provider(s)`);
    }
  }

  // Нижний док сворачивается целиком: две панели в ряд не могут висеть
  // полосками по 32px — раньше они превращались в узкие колонки во всю высоту.
  function toggleBottomDock() {
    setCollapsedPanels((prev) => {
      const next = !(prev.terminal && prev.logs);
      return { ...prev, terminal: next, logs: next };
    });
  }

  async function toggleTunnel() {
    setLocaltunnelLoading(true);
    try {
      const response = await fetch("/api/localtunnel", {
        method: localtunnelUrl ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ port: appPort }),
      });
      const payload = (await response.json().catch(() => null)) as { url?: string; error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Tunnel failed");
      setLocaltunnelUrl(payload?.url ?? "");
      setStatus(localtunnelUrl ? (locale === "ru" ? "Туннель остановлен" : "Tunnel stopped") : (locale === "ru" ? `Туннель: ${payload?.url}` : `Tunnel: ${payload?.url}`));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Tunnel failed");
    } finally {
      setLocaltunnelLoading(false);
    }
  }

  async function saveApiKeys() {
    if (!settingsDirty) {
      setStatus(locale === "ru" ? "Нет изменений для сохранения" : "No settings changes to save");
      return;
    }
    setBusy(true);
    try {
      let apiKeysPayload = apiKeysDraft;
      let githubTokenPayload = githubTokenDraft;
      let telegramTokenPayload = telegramTokenDraft;
      const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
      if (bridge?.safeStorage?.isAvailable && data?.settings?.vaultAvailable) {
        try {
          const available = await bridge.safeStorage.isAvailable();
          if (available) {
            const encrypted: Record<string, string> = {};
            for (const [provider, value] of Object.entries(apiKeysDraft)) {
              if (value && value.trim()) {
                encrypted[provider] = await bridge.safeStorage.encryptString(value);
              }
            }
            apiKeysPayload = encrypted;
            if (githubTokenDraft.trim()) {
              githubTokenPayload = await bridge.safeStorage.encryptString(githubTokenDraft);
            }
            if (telegramTokenDraft.trim()) {
              telegramTokenPayload = await bridge.safeStorage.encryptString(telegramTokenDraft);
            }
          }
        } catch {
          // Fall back to plaintext storage when encryption is unavailable.
        }
      }

      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKeys: apiKeysPayload,
          githubToken: githubTokenPayload,
          githubRepo: githubRepoDraft,
          githubAutoPush: githubAutoPushDraft,
          autoApprove: autoApproveDraft,
          teamMode: teamModeDraft,
          perProjectAgents: perProjectAgentsDraft,
          decisionMode: decisionModeDraft,
          mobileAuthToken: mobileTokenDraft,
          localtunnelEnabled: localtunnelEnabledDraft,
          localtunnelUrl,
          telegramToken: telegramTokenPayload,
          telegramChatId: telegramChatIdDraft,
          fallbackModels: fallbackModelsDraft.split(/\r?\n|,/).map((value) => value.trim()).filter(Boolean),
          removeApiKeys: Object.entries(apiKeysToRemove).filter(([, remove]) => remove).map(([provider]) => provider),
          removeGithubToken,
          removeTelegramToken,
          previewCommand: previewCommandDraft,
          previewPort: previewPortDraft,
          previewUrl,
        }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Settings update failed");
      }
      await loadWorkspace(selectedFileId, locale);
      void autoSyncModels();
      setApiKeysDraft({});
      setApiKeysToRemove({});
      setGithubTokenDraft("");
      setRemoveGithubToken(false);
      setTelegramTokenDraft("");
      setRemoveTelegramToken(false);
      setStatus(locale === "ru" ? "Настройки сохранены" : "Settings saved");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Settings update failed");
    } finally {
      setBusy(false);
    }
  }

  async function saveCustomProvider() {
    if (!customProviderForm) return;
    setBusy(true);
    try {
      const payload = {
        providerId: customProviderForm.providerId,
        name: customProviderForm.name,
        baseUrl: customProviderForm.baseUrl,
        models: customProviderForm.models.filter((model) => model.id.trim()),
        headers: customProviderForm.headers.filter((header) => header.name.trim()),
        ...(customProviderForm.apiKey.trim() ? { apiKey: customProviderForm.apiKey.trim() } : {}),
      };
      const res = await fetch(customProviderForm.id ? `/api/custom-providers/${customProviderForm.id}` : "/api/custom-providers", {
        method: customProviderForm.id ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errPayload?.error ?? "Failed to save custom provider");
      }
      setCustomProviderForm(null);
      await loadWorkspace(selectedFileId, locale);
      setStatus(locale === "ru" ? "Кастомный провайдер сохранён" : "Custom provider saved");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Failed to save custom provider");
    } finally {
      setBusy(false);
    }
  }

  async function removeCustomProvider(id: number) {
    if (!window.confirm(locale === "ru" ? "Удалить кастомного провайдера?" : "Delete this custom provider?")) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/custom-providers/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errPayload?.error ?? "Failed to delete custom provider");
      }
      await loadWorkspace(selectedFileId, locale);
      setStatus(locale === "ru" ? "Провайдер удалён" : "Provider deleted");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Failed to delete custom provider");
    } finally {
      setBusy(false);
    }
  }

  function editCustomProvider(id: number) {
    const cp = data?.customProviders.find((provider) => provider.id === id);
    if (!cp) return;
    setCustomProviderForm({
      id: cp.id,
      providerId: cp.providerId,
      name: cp.name,
      baseUrl: cp.baseUrl,
      apiKey: "",
      models: (cp.models ?? []).map((model) => ({ ...model })),
      headers: (cp.headers ?? []).map((header) => ({ ...header })),
    });
  }

  // Custom registry providers carry their own baseUrl/model list; built-in
  // presets keep using their preset defaults.
  function providerSelection(value: string) {
    const cp = value.startsWith("custom:") ? data?.customProviders.find((provider) => `custom:${provider.id}` === value) : null;
    return {
      provider: value,
      baseUrl: cp?.baseUrl ?? getProviderPreset(value).baseUrl,
      model: cp?.models?.length ? cp.models[0].id : getProviderPreset(value).defaultModel,
      manualModel: false,
    };
  }

  // Собственный ключ агента имеет приоритет над ключом провайдера и часто
  // остаётся старым после смены общего ключа — даём сбросить его одной кнопкой.
  async function testProviderKey(providerId: string) {
    const preset = getProviderPreset(providerId);
    const draftKey = (apiKeysDraft[providerId] ?? "").trim();
    setKeyChecks((prev) => ({ ...prev, [providerId]: { status: "checking", message: "" } }));
    try {
      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: providerId, baseUrl: preset.baseUrl, apiKey: draftKey || undefined, force: true }),
      });
      const payload = (await res.json().catch(() => ({}))) as { models?: string[]; source?: string; error?: string };
      const models = Array.isArray(payload.models) ? payload.models : [];
      if (res.ok && payload.source === "provider" && models.length) {
        setModelOptions((prev) => ({ ...prev, [providerId]: models }));
        setKeyChecks((prev) => ({ ...prev, [providerId]: { status: "ok", message: locale === "ru" ? "ключ принят · моделей " + models.length : "key accepted · " + models.length + " models" } }));
      } else {
        const detail = payload.error || (locale === "ru" ? "провайдер отклонил ключ" : "provider rejected the key");
        setKeyChecks((prev) => ({ ...prev, [providerId]: { status: "fail", message: detail } }));
      }
    } catch (e) {
      setKeyChecks((prev) => ({ ...prev, [providerId]: { status: "fail", message: e instanceof Error ? e.message : "network error" } }));
    }
  }

  async function resetAgentKey(agentId: number) {
    setBusy(true);
    try {
      const res = await fetch("/api/agents/" + agentId, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ removeApiKey: true, locale }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "error");
      }
      setAgentKeyDrafts((prev) => {
        const next = { ...prev };
        delete next[agentId];
        return next;
      });
      setStatus(locale === "ru" ? "Свой ключ агента удалён — используется ключ провайдера" : "Agent key removed — using the provider key");
      await loadWorkspace(selectedFileId, locale);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  async function saveAgentProfile(agentId: number) {
    const draft = agentDrafts[agentId];
    if (!draft) return;

    setBusy(true);
    try {
      const agentKey = agentKeyDrafts[agentId]?.trim();
      const res = await fetch(`/api/agents/${agentId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...draft, ...(agentKey ? { apiKey: agentKey } : {}), locale }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "error");
      }
      setAgentKeyDrafts((prev) => {
        const next = { ...prev };
        delete next[agentId];
        return next;
      });
      await loadWorkspace(selectedFileId, locale);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  async function createAgent() {
    if (!newAgent.name.trim()) {
      setStatus(locale === "ru" ? "Введите имя агента" : "Enter an agent name");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...newAgent, ...(newAgentApiKey.trim() ? { apiKey: newAgentApiKey.trim() } : {}), locale }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Agent creation failed");
      }
      setNewAgent(emptyNewAgent({}, (data?.agents ?? []).map((a) => a.color ?? ROLE_COLORS[a.role] ?? "")));
      setNewAgentApiKey("");
      await loadWorkspace(selectedFileId, locale);
      setShowAddAgent(false);
      setStatus(locale === "ru" ? "Агент создан" : "Agent created");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Agent creation failed");
    } finally {
      setBusy(false);
    }
  }

  async function setMainCoder(agentId: number) {
    setBusy(true);
    try {
      const response = await fetch("/api/agents/main", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId, locale }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Failed to set Lead agent");
      }
      await loadWorkspace(selectedFileId, locale);
      setStatus(locale === "ru" ? "Главный агент назначен" : "Lead agent assigned");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Failed to set Lead agent");
    } finally {
      setBusy(false);
    }
  }

  const saveFileRef = useRef<() => void>(() => {});
  async function saveFile() {
    if (!selectedFile || !mainAgent) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/files/${selectedFile.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...(await studioHeaders()) },
        body: JSON.stringify({ content: editorText, actorAgentId: mainAgent.id, locale }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "save error");
      }
      await loadWorkspace(selectedFile.id, locale);
      setFileStatuses((previous) => ({ ...previous, [selectedFile.path]: "saved" }));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy(false);
    }
  }
  saveFileRef.current = saveFile;

  async function rollbackFile() {
    if (!selectedFile || !mainAgent) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/files/${selectedFile.id}/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await studioHeaders()) },
        body: JSON.stringify({ actorAgentId: mainAgent.id, locale }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "rollback error");
      }
      await loadWorkspace(selectedFile.id, locale);
      setFileStatuses((previous) => ({ ...previous, [selectedFile.path]: "saved" }));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  async function pushToGithub(credentials?: { token?: string; repo?: string }) {
    if (!credentials && (!data?.settings.githubTokenConfigured || !data.settings.githubRepo)) {
      setGithubPushToken("");
      setGithubPushRepo(data?.settings.githubRepo ?? "");
      setGithubModalOpen(true);
      return;
    }

    setBusy(true);
    setGithubPushLoading(true);
    try {
      const res = await fetch("/api/github/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locale, ...credentials }),
      });
      const payload = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
      if (!res.ok) {
        if (payload?.code === "GITHUB_CREDENTIALS_REQUIRED") {
          setGithubPushToken("");
          setGithubPushRepo(data?.settings.githubRepo ?? "");
          setGithubModalOpen(true);
          return;
        }
        throw new Error(payload?.error ?? "github push error");
      }
      setGithubModalOpen(false);
      await loadWorkspace(selectedFileId, locale);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Error");
    } finally {
      setGithubPushLoading(false);
      setBusy(false);
    }
  }

  async function clearHistory(channel: ChatChannel) {
    if (!window.confirm(locale === "ru" ? "Очистить историю этого чата?" : "Clear this chat history?")) return;
    // Clearing history ends any running stream for this session — otherwise
    // the input could stay locked while the old stream is still draining.
    if (chatAbortRef.current) {
      chatAbortRef.current.abort();
      chatAbortRef.current = null;
      setChatRunning(false);
      setBusy(false);
    }
    try {
      const response = await fetch(`/api/chat/history?channel=${channel}`, { method: "DELETE" });
      if (!response.ok) throw new Error("History clear failed");
      await loadWorkspace(selectedFileId, locale);
      setStatus(locale === "ru" ? "История очищена" : "History cleared");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "History clear failed");
    }
  }

  // Bridge button: push a Lead's spec (or any message) to the Orchestrator as
  // an explicit task. The chat contour itself never executes anything.
  const [pushingToOrchestrator, setPushingToOrchestrator] = useState(false);
  // Task rollback (P0-3): baseline history id taken right before a run, and
  // the files the run changed since then.
  const [taskBaseline, setTaskBaseline] = useState<number | null>(null);
  const [taskChanges, setTaskChanges] = useState<string[]>([]);
  const [taskChangesOpen, setTaskChangesOpen] = useState(false);
  const [meetingOpen, setMeetingOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState("keys");
  // Right column tabs: Главный / Общий / Состояние.
  const [teamTab, setTeamTab] = useState<"lead" | "group" | "world" | "state">("lead");
  const [quickStartOpen, setQuickStartOpen] = useState(false);
  useEffect(() => {
    if (teamTab !== "state") return;
    const timer = window.setTimeout(() => void loadMemory(false), 0);
    return () => window.clearTimeout(timer);
  }, [teamTab]);
  async function captureTaskBaseline() {
    try {
      const response = await fetch("/api/workspace/task-rollback?sinceId=0&files=meta", { cache: "no-store" });
      if (!response.ok) return;
      const payload = (await response.json()) as { latestId?: number };
      setTaskBaseline(typeof payload.latestId === "number" ? payload.latestId : null);
      setTaskChanges([]);
    } catch {
      /* baseline is best-effort: without it the rollback button stays hidden */
    }
  }

  async function refreshTaskChanges() {
    if (taskBaseline === null) return;
    try {
      const response = await fetch(`/api/workspace/task-rollback?sinceId=${taskBaseline}`, { cache: "no-store" });
      if (!response.ok) return;
      const payload = (await response.json()) as { files?: string[] };
      setTaskChanges(Array.isArray(payload.files) ? payload.files : []);
    } catch {
      /* keep the previous list */
    }
  }

  // Renaming from the world panel: the name is the agent's real name, so the
  // chat, the roster and the room stay in sync.
  async function renameAgent(agentId: number, name: string) {
    const agent = data?.agents.find((item) => item.id === agentId);
    if (!agent || !name.trim() || name.trim() === agent.name) return;
    try {
      const response = await fetch(`/api/agents/${agentId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          provider: agent.provider,
          baseUrl: agent.baseUrl,
          model: agent.model,
          role: agent.role,
          description: agent.description,
          skill: agent.skill ?? "",
          systemPrompt: agent.systemPrompt ?? "",
          color: agent.color,
          locale,
        }),
      });
      if (!response.ok) throw new Error("Rename failed");
      setStatus(locale === "ru" ? `Агент теперь ${name.trim()}` : `Agent renamed to ${name.trim()}`);
      await loadWorkspace(selectedFileId, locale);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Rename failed");
    }
  }

  async function rollbackTask() {
    if (taskBaseline === null || taskChanges.length === 0 || !mainAgent) return;
    if (!window.confirm(locale === "ru" ? `Вернуть как было ${taskChanges.length} файл(ов) этой задачи?` : `Restore ${taskChanges.length} file(s) changed by this task?`)) return;
    try {
      const response = await fetch("/api/workspace/task-rollback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actorAgentId: mainAgent.id, sinceId: taskBaseline }),
      });
      const payload = (await response.json().catch(() => null)) as { restored?: string[]; skipped?: string[]; error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Rollback failed");
      setTaskChanges([]);
      setTaskChangesOpen(false);
      setStatus(locale === "ru" ? `Откатено файлов: ${payload?.restored?.length ?? 0}${payload?.skipped?.length ? `, не удалось: ${payload.skipped.length}` : ""}` : `Restored ${payload?.restored?.length ?? 0} file(s)${payload?.skipped?.length ? `, failed: ${payload.skipped.length}` : ""}`);
      const snapshot = await fetch("/api/workspace?files=meta", { cache: "no-store" });
      if (snapshot.ok) {
        const snapshotPayload = (await snapshot.json()) as WorkspaceData;
        setData((previous) => mergeSnapshot(previous, snapshotPayload));
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Rollback failed");
    }
  }

  async function sendToOrchestrator(content: string) {
    if (pushingToOrchestrator || !content.trim()) return;
    if (!window.confirm(locale === "ru" ? "Отправить это ТЗ в Оркестратор на исполнение?" : "Push this spec to the Orchestrator for execution?")) return;
    setPushingToOrchestrator(true);
    try {
      await captureTaskBaseline();
      const response = await fetch("/api/orchestrate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ task: content, locale, projectContext: { activeFilePath: selectedFile?.path, activeFileContent: editorText } }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Orchestrator launch failed");
      }
      // Consume the stream in the background; live statuses are mirrored to
      // the group chat and the orchestrator panel polls /state.
      const reader = response.body?.getReader();
      void (async () => {
        try { while (reader && !(await reader.read()).done) { /* drain */ } } catch { /* ignore */ }
      })();
      await loadWorkspace(selectedFileId, locale);
      window.setTimeout(() => void refreshTaskChanges(), 3000);
      setStatus(locale === "ru" ? "🚀 ТЗ отправлено в Оркестратор" : "🚀 Spec pushed to the Orchestrator");
      setOrchestratorOpen(true);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Orchestrator launch failed");
    } finally {
      setPushingToOrchestrator(false);
    }
  }

  // Visual builder: the collected element edits become a real orchestrator task.
  async function sendVisualBrief(brief: string) {
    if (!brief.trim()) return;
    try {
      await captureTaskBaseline();
      const response = await fetch("/api/orchestrate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ task: brief, locale, projectContext: { activeFilePath: selectedFile?.path, activeFileContent: editorText } }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Orchestrator launch failed");
      }
      const reader = response.body?.getReader();
      void (async () => {
        try { while (reader && !(await reader.read()).done) { /* drain */ } } catch { /* ignore */ }
      })();
      setOrchestratorOpen(true);
      setStatus(locale === "ru" ? "🚀 Визуальные правки ушли в оркестратор" : "🚀 Visual edits sent to the orchestrator");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Orchestrator launch failed");
    }
  }

  // Clarifying questions: the Lead's spec message may end with machine-readable
  // question blocks ([ВОПРОС id] ... [ТИП:один|много] [ВАРИАНТЫ] a | b [/ВОПРОС]).
  // They are rendered as radios/checkboxes; the user's picks go back to the chat.
  type ClarifyQuestion = { id: string; text: string; multi: boolean; options: string[] };
  const clarifyByMessage = useMemo(() => {
    const map = new Map<number | string, ClarifyQuestion[]>();
    for (const msg of [...(data?.messages ?? [])].reverse()) {
      if (msg.senderType !== "main" || map.has(msg.id)) continue;
      const questions: ClarifyQuestion[] = [];
      const re = /\[ВОПРОС\s+([^\]]+)\]([^[]*?)\[ТИП:(один|много)\]\s*\[ВАРИАНТЫ\]\s*([^[]*?)\[\/ВОПРОС\]/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(msg.content)) !== null) {
        const options = match[4].split("|").map((o) => o.trim()).filter(Boolean);
        if (match[2].trim() && options.length >= 2) {
          questions.push({ id: match[1].trim(), text: match[2].trim(), multi: match[3] === "много", options });
        }
      }
      if (questions.length > 0) map.set(msg.id, questions);
    }
    return map;
  }, [data?.messages]);
  const [clarifyPicks, setClarifyPicks] = useState<Record<string, string[]>>({});
  const [clarifySent, setClarifySent] = useState<Set<number | string>>(new Set());

  function toggleClarifyPick(messageId: number | string, questionId: string, option: string, multi: boolean) {
    setClarifyPicks((prev) => {
      const key = `${messageId}:${questionId}`;
      const current = prev[key] ?? [];
      if (multi) {
        return { ...prev, [key]: current.includes(option) ? current.filter((o) => o !== option) : [...current, option] };
      }
      return { ...prev, [key]: [option] };
    });
  }

  function sendClarifyAnswers(messageId: number | string, channel: ChatChannel, questions: ClarifyQuestion[]) {
    const lines = questions.map((q) => {
      const picks = clarifyPicks[`${messageId}:${q.id}`] ?? [];
      return `${q.text} → ${picks.length > 0 ? picks.join(", ") : "(не выбрано)"}`;
    });
    void sendChat(channel, `Мои ответы на уточняющие вопросы:\n${lines.join("\n")}\n\nОформи итоговое ТЗ с учётом этих ответов.`);
    setClarifySent((prev) => new Set(prev).add(messageId));
  }


  async function sendChat(channel: ChatChannel, message: string, duplicate = false, attachmentsOverride?: ChatAttachment[]) {
    const outgoingAttachments = attachmentsOverride ?? pendingAttachments;
    if (chatAbortRef.current || (!message.trim() && outgoingAttachments.length === 0)) return;

    const controller = new AbortController();
    chatAbortRef.current = controller;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const optimisticContent = message.trim() || (locale === "ru" ? "[прикреплены материалы]" : "[materials attached]");
    const optimisticMetadata = outgoingAttachments.length > 0 ? { attachments: outgoingAttachments } : {};
    const optimisticIds: number[] = [];
    const addOptimisticMessage = (chatChannel: ChatChannel) => {
      const id = optimisticMessageIdRef.current;
      optimisticMessageIdRef.current -= 1;
      optimisticIds.push(id);
      return {
        id,
        chatChannel,
        senderType: "user",
        agentName: locale === "ru" ? "Пользователь" : "User",
        content: optimisticContent,
        metadata: optimisticMetadata,
        createdAt: new Date().toISOString(),
      } satisfies WorkspaceMessage;
    };

    const optimisticMessagesToAdd = [
      addOptimisticMessage(channel),
      ...(channel === "group" && duplicate ? [addOptimisticMessage("lead")] : []),
    ];
    setOptimisticMessages((previous) => [...previous, ...optimisticMessagesToAdd]);
    setRetryRequest(null);
    setChatRunning(true);
    setBusy(true);
    setStatus(t.sending);
    setStreamingMessages({});
    setPendingAttachments([]);
    setAttachmentLink("");
    if (channel === "lead") setLeadMessage("");
    if (channel === "group") setGroupMessage("");

    try {
      // Hang fix: the fetch itself (connect + first byte) needs a hard
      // deadline too. Without it a stuck server leaves chatRunning=true
      // forever and the input stays frozen.
      const connectWatchdog = setTimeout(() => controller.abort(), 30_000);
      const res = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({
          message,
          locale,
          channel,
          duplicateToLead: duplicate,
          attachments: outgoingAttachments,
          projectContext: {
            activeFilePath: selectedFile?.path,
            activeFileContent: editorText,
          },
        }),
        signal: controller.signal,
      });
      // The connect watchdog only guards until the response headers arrive —
      // from here on the per-chunk read watchdog (below) takes over.
      clearTimeout(connectWatchdog);

      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Chat error");
      }
      if (!res.body) throw new Error("Chat stream is unavailable");

      reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let streamError: Error | null = null;

      // Hotfix (hang guard): if the SSE stream stalls with no data, this
      // watchdog rejects the pending read, the request errors out and the
      // Stop/Остановить button state resets automatically in the finally block.
      const READ_IDLE_TIMEOUT_MS = 180_000;
      let readTimer: ReturnType<typeof setTimeout> | null = null;
      const readChunk = () => new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
        if (readTimer) clearTimeout(readTimer);
        readTimer = setTimeout(() => reject(new Error(locale === "ru" ? "Таймаут: поток ответа не отвечает" : "Timeout: response stream stalled")), READ_IDLE_TIMEOUT_MS);
        reader?.read().then(
          (result) => { if (readTimer) clearTimeout(readTimer); resolve(result); },
          (error) => { if (readTimer) clearTimeout(readTimer); reject(error); },
        );
      });

      const consumeBlock = (block: string) => {
        if (!hasSseData(block)) return;

        const event = parseSseJson<ChatStreamEvent>(block);
        if (!event) {
          streamError ??= new Error(locale === "ru" ? "Получено некорректное событие от LLM" : "Received an invalid LLM stream event");
          return;
        }

        if (event.type === "error") {
          streamError = new Error(event.message ?? "Chat error");
          return;
        }
        if (event.type === "agent_start" && event.channel && event.identity) {
          const identity = event.identity;
          // Dedupe fix: stable temporary id for this streaming card.
          const tempId = `stream-${identity.agentId}-${Date.now()}`;
          setStreamingMessages((previous) => ({
            ...previous,
            [identity.agentId]: {
              channel: event.channel as ChatChannel,
              identity,
              content: "",
              status: "streaming",
              startedAt: new Date().toISOString(),
              tempId,
            },
          }));
          return;
        }
        if (event.type === "delta" && event.channel && event.identity && typeof event.text === "string" && event.text) {
          const eventText = event.text;
          const eventChannel = event.channel as ChatChannel;
          const identity = event.identity;
          setStreamingMessages((previous) => {
            const current = previous[identity.agentId];
            return {
              ...previous,
              [identity.agentId]: appendStreamDelta(current, eventChannel, identity, eventText),
            };
          });
          return;
        }
        if (event.type === "agent_done" && event.identity) {
          const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
          void bridge?.notify?.({
            title: locale === "ru" ? `✅ ${event.identity.displayName} завершил задачу` : `✅ ${event.identity.displayName} completed the task`,
            body: sanitizeChatContent(event.content, locale).slice(0, 120),
          });
          const identity = event.identity;
          const savedMessageId = typeof event.messageId === "number" ? event.messageId : undefined;
          setStreamingMessages((previous) => {
            const current = previous[identity.agentId];
            return {
              ...previous,
              [identity.agentId]: finishStream(current, event.channel as ChatChannel, identity, event.content, "done", undefined, new Date().toISOString(), false, savedMessageId),
            };
          });
          return;
        }
        if (event.type === "agent_error" && event.identity) {
          const identity = event.identity;
          const httpStatus = event.status === 403 || event.status === 429 ? event.status : undefined;
          const accessError = httpStatus !== undefined
            ? `Ошибка доступа к модели (HTTP ${httpStatus}). Смените модель в Настройках на qwen/qwen-2.5-coder-32b-instruct:free или google/gemini-2.0-flash-lite-001:free`
            : undefined;
          setStreamingMessages((previous) => {
            const current = previous[identity.agentId];
            return {
              ...previous,
              [identity.agentId]: finishStream(current, event.channel as ChatChannel, identity, "", "error", accessError ?? event.message, new Date().toISOString(), httpStatus === 429),
            };
          });
        }
      };

      while (true) {
        const { done, value } = await readChunk();
        buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });

        let separator = buffer.search(/\r?\n\r?\n/);
        while (separator >= 0) {
          const block = buffer.slice(0, separator);
          buffer = buffer.slice(separator).replace(/^\r?\n\r?\n/, "");
          consumeBlock(block);
          separator = buffer.search(/\r?\n\r?\n/);
        }

        if (done) break;
      }

      if (buffer.trim()) consumeBlock(buffer);
      if (streamError) throw streamError;

      await loadWorkspace(selectedFileId, locale);
      setOptimisticMessages((previous) => previous.filter((message) => !optimisticIds.includes(message.id)));
    } catch (error) {
      const cancelled = controller.signal.aborted;
      const messageText = cancelled ? t.cancelled : error instanceof Error ? error.message : "Chat error";
      setOptimisticMessages((previous) => previous.map((chatMessage) => optimisticIds.includes(chatMessage.id) ? { ...chatMessage, status: cancelled ? "cancelled" : "error" } : chatMessage));
      setStreamingMessages((previous) => Object.fromEntries(Object.entries(previous).map(([id, streamMessage]) => [id,
        finishStream(streamMessage, streamMessage.channel, streamMessage.identity, "", cancelled ? "cancelled" : "error", cancelled ? undefined : messageText),
      ])));
      setRetryRequest({ channel, message, duplicate, attachments: outgoingAttachments, optimisticIds });
      // Details are available in the Logs / System Events panel.
    } finally {
      if (chatAbortRef.current === controller) chatAbortRef.current = null;
      setChatRunning(false);
      setBusy(false);
      if (reader) void reader.cancel().catch(() => undefined);
    }
  }

  function stopChat() {
    chatAbortRef.current?.abort();
  }

  async function startPreview() {
    setPreviewLoading(true);
    try {
      const response = await fetch("/api/preview", { method: "POST" });
      const payload = (await response.json().catch(() => null)) as { url?: string; error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Preview failed");
      setPreviewUrl(payload?.url ?? "");
      await loadWorkspace(selectedFileId, locale);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Preview failed");
    } finally {
      setPreviewLoading(false);
    }
  }

  async function reloadPreview() {
    if (!previewUrl) return startPreview();
    await startPreview();
  }

  async function sendPreviewFeedback(value: string) {
    try {
      const response = await fetch("/api/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feedback: value }),
      });
      if (!response.ok) throw new Error("Preview feedback failed");
      setStatus(locale === "ru" ? "Комментарий отправлен Дизайнеру" : "Feedback sent to the Designer");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Preview feedback failed");
    }
  }

  async function testTelegram() {
    setTelegramTesting(true);
    try {
      await saveApiKeys();
      const response = await fetch("/api/telegram/test", { method: "POST" });
      const payload = (await response.json().catch(() => null)) as { error?: string; username?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Telegram connection failed");
      await fetch("/api/telegram/poll", { method: "POST" });
      setStatus(locale === "ru" ? `Telegram подключён${payload?.username ? `: @${payload.username}` : ""}` : `Telegram connected${payload?.username ? `: @${payload.username}` : ""}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Telegram connection failed");
    } finally {
      setTelegramTesting(false);
    }
  }

  async function createProjectFolder() {
    const parent = workspaceRootDraft.trim();
    const name = newProjectName.trim();
    if (!parent || !name) return;
    setBusy(true);
    try {
      const response = await fetch("/api/workspace/create-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await studioHeaders()) },
        body: JSON.stringify({ directory: parent, name }),
      });
      const payload = (await response.json().catch(() => null)) as { directory?: string; error?: string } | null;
      if (!response.ok || !payload?.directory) throw new Error(payload?.error ?? "Не удалось создать папку");
      setWorkspaceRootDraft(payload.directory);
      await connectWorkspaceFolder(payload.directory);
      setNewProjectName("");
      setStatus(locale === "ru" ? `Проект создан: ${payload.directory}` : `Project created: ${payload.directory}`);
      setTemplateOpen(false);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "create failed");
    } finally {
      setBusy(false);
    }
  }

  async function generateTemplate() {
    const directory = workspaceRootDraft.trim();
    if (!directory) {
      setStatus(locale === "ru" ? "Сначала выберите папку проекта" : "Choose a project folder first");
      return false;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ template: templateId, directory }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string; files?: string[] } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Template generation failed");
      setTemplateOpen(false);
      await loadWorkspace(null, locale);
      setStatus(locale === "ru" ? `Пресет создан: ${payload?.files?.length ?? 0} файлов` : `Preset created: ${payload?.files?.length ?? 0} files`);
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Template generation failed");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function runTerminal(event: FormEvent) {
    event.preventDefault();
    const submitted = terminalCommand.trim();
    if (!submitted) return;
    setBusy(true);
    try {
      const response = await fetch("/api/terminal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: submitted, locale }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Terminal command failed");
      }
      const payload = (await response.json().catch(() => null)) as { output?: string; status?: string } | null;
      setTerminalCommand("");
      // Multi-terminal: the output lands in the tab that ran the command.
      const lineId = terminalLineIdRef.current++;
      setTerminalTabs((prev) => prev.map((tab) => tab.id === activeTerminalTab
        ? { ...tab, lines: [...tab.lines, { id: lineId, command: submitted, output: payload?.output ?? "", status: payload?.status ?? "success", createdAt: new Date().toISOString() }] }
        : tab));
      setStatus(locale === "ru" ? "Команда выполнена" : "Command completed");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Terminal command failed");
    } finally {
      setBusy(false);
    }
  }

  async function importOwnFiles() {
    if (importFiles.length === 0) {
      setStatus(locale === "ru" ? "Выберите файлы для импорта" : "Choose files to import");
      return;
    }
    setBusy(true);
    try {
      const filesPayload: Array<{ path: string; content: string }> = [];
      for (const file of importFiles) {
        const text = await file.text();
        filesPayload.push({ path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name, content: text });
      }

      const res = await fetch("/api/files/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ files: filesPayload, locale }),
      });

      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Import failed");
      }
      setImportFiles([]);
      await loadWorkspace(selectedFileId, locale);
      setStatus(locale === "ru" ? `Импортировано файлов: ${filesPayload.length}` : `Imported files: ${filesPayload.length}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Import failed");
    } finally {
      setBusy(false);
    }
  }

  function onPickImportFiles(event: ChangeEvent<HTMLInputElement>) {
    setImportFiles(Array.from(event.target.files ?? []));
  }

  function addLinkAttachment() {
    const url = attachmentLink.trim();
    if (!url) return;
    setPendingAttachments((prev) => [...prev, { type: "link", url }]);
    setAttachmentLink("");
  }

  function onPickImageAttachment(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : "";
      if (!url) return;
      setPendingAttachments((prev) => [...prev, { type: "image", url, name: file.name }]);
    };
    reader.readAsDataURL(file);
  }

  function renderAttachments(list: ChatAttachment[] | undefined) {
    if (!list || list.length === 0) return null;
    return (
      <div className="mt-2 space-y-2">
        {list?.map((att, index) =>
          att.type === "image" ? (
            <div key={`img-${index}`} className="rounded border border-[var(--border-default)] p-2">
              {att.name ? <p className="mb-1 text-[11px] text-[var(--text-secondary)]">{att.name}</p> : null}
              {att.url ? (
                // eslint-disable-next-line @next/next/no-img-element -- user-uploaded data URLs
                <img src={att.url} alt={att.name ?? "attachment"} className="max-h-44 rounded object-contain" />
              ) : null}
            </div>
          ) : (
            <div key={`link-${index}`} className="rounded border border-[var(--border-default)] bg-[var(--bg-app)] p-2 text-xs">
              {att.url ? (
                <a href={att.url} target="_blank" rel="noreferrer" className="text-[var(--text-accent)] underline">
                  {att.title || att.url}
                </a>
              ) : null}
              {att.previewText ? <p className="mt-1 text-[#c6ced8]">{att.previewText}</p> : null}
            </div>
          ),
        )}
      </div>
    );
  }

  function statusLabel(messageStatus: ChatMessageStatus | ChatStreamState["status"]) {
    if (messageStatus === "sending") return t.sending;
    if (messageStatus === "streaming") return t.streaming;
    if (messageStatus === "sent" || messageStatus === "done") return t.sent;
    if (messageStatus === "cancelled") return t.cancelled;
    return t.errorStatus;
  }

  function statusClass(messageStatus: ChatMessageStatus | ChatStreamState["status"]) {
    if (messageStatus === "error") return "text-red-300";
    if (messageStatus === "cancelled") return "text-amber-200";
    if (messageStatus === "sending" || messageStatus === "streaming") return "text-blue-300";
    return "text-emerald-300";
  }

  function eventTone(level: string) {
    if (level === "error") return { border: "border-red-500/30", background: "bg-red-500/10", text: "text-red-200", dot: "bg-red-400" };
    if (level === "warning") return { border: "border-amber-500/30", background: "bg-amber-500/10", text: "text-amber-200", dot: "bg-amber-400" };
    if (level === "success") return { border: "border-emerald-500/30", background: "bg-emerald-500/10", text: "text-emerald-200", dot: "bg-emerald-400" };
    return { border: "border-slate-700", background: "bg-slate-900/60", text: "text-slate-200", dot: "bg-blue-400" };
  }

  async function toggleAutoApprove(enabled: boolean) {
    setAutoApproveDraft(enabled);
    setBusy(true);
    try {
      const response = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoApprove: enabled }),
      });
      if (!response.ok) throw new Error(((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? "Auto mode update failed");
      await loadWorkspace(selectedFileId, locale);
      setStatus(locale === "ru" ? `AUTO ${enabled ? "включён" : "выключен"}` : `AUTO ${enabled ? "enabled" : "disabled"}`);
    } catch (error) {
      setAutoApproveDraft(!enabled);
      setStatus(error instanceof Error ? error.message : "Auto mode update failed");
    } finally {
      setBusy(false);
    }
  }

  async function generateSystemReport() {
    let events = data?.systemEvents ?? [];
    try {
      const response = await fetch("/api/system-events?limit=100", { cache: "no-store" });
      if (response.ok) {
        const payload = (await response.json()) as { events?: WorkspaceData["systemEvents"] };
        events = payload.events ?? events;
      }
    } catch {
      // Use the already loaded snapshot if the report refresh is unavailable.
    }
    const lines = events.slice(0, 100).reverse().map((event) => `- **${event.level.toUpperCase()}** ${event.source} — ${event.message} _( ${new Date(event.createdAt).toLocaleString(locale)} )_`);
    const markdown = `# Multi-Agent Code Studio — системный отчёт

Сформирован: ${new Date().toISOString()}

${lines.length > 0 ? lines.join("\n") : "_Системных событий нет._"}`;
    setReportText(markdown);
    setReportOpen(true);
  }

  // Hotfix: safe clipboard chain — modern Clipboard API → Electron IPC via
  // desktopBridge → hidden-textarea execCommand fallback. Never surfaces an
  // error popup; returns whether the copy succeeded.
  async function copyTextToClipboard(content: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(content);
        return true;
      }
    } catch {
      // Fall through to the Electron IPC path.
    }
    try {
      const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
      if (bridge?.writeClipboard) {
        await bridge.writeClipboard(content);
        return true;
      }
    } catch {
      // Fall through to the legacy execCommand path.
    }
    try {
      const textarea = document.createElement("textarea");
      textarea.value = content;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  }

  async function copyReport() {
    const ok = await copyTextToClipboard(reportText);
    if (ok) setStatus(locale === "ru" ? "Отчёт скопирован" : "Report copied");
  }

  async function clearSystemEvents() {
    setBusy(true);
    try {
      const response = await fetch("/api/system-events", { method: "DELETE" });
      if (!response.ok) throw new Error("System events clear failed");
      setData((previous) => previous ? { ...previous, systemEvents: [], findings: previous.findings } : previous);
      setStatus(locale === "ru" ? "Логи очищены" : "Logs cleared");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "System events clear failed");
    } finally {
      setBusy(false);
    }
  }

  async function clearTerminal() {
    setBusy(true);
    try {
      const response = await fetch("/api/terminal", { method: "DELETE" });
      if (!response.ok) throw new Error(((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? "Terminal clear failed");
      // Multi-terminal: clear the active tab's local buffer along with the DB.
      setTerminalTabs((prev) => prev.map((tab) => tab.id === activeTerminalTab ? { ...tab, lines: [] } : tab));
      await loadWorkspace(selectedFileId, locale);
      setStatus(locale === "ru" ? "Терминал очищен" : "Terminal cleared");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Terminal clear failed");
    } finally {
      setBusy(false);
    }
  }

  async function copyMessage(messageId: number | string, content: string) {
    const ok = await copyTextToClipboard(content);
    if (!ok) return;
    setCopiedMessageId(messageId);
    window.setTimeout(() => setCopiedMessageId((current) => current === messageId ? null : current), 1500);
  }

  function renderMessageActions(messageId: number | string, content: string, canRetry = false, showCopy = true) {
    return (
      <div className="mt-2 flex items-center gap-2 text-[11px]">
        {showCopy ? (
          <button type="button" onClick={() => void copyMessage(messageId, content)} className="rounded bg-[#3a3d41] px-2 py-0.5 text-[#c6ced8] hover:bg-[#4b4e54]">
            {copiedMessageId === messageId ? t.copied : t.copy}
          </button>
        ) : null}
        {canRetry ? (
          <button
            type="button"
            onClick={() => {
              if (!retryRequest) return;
              const request = retryRequest;
              setOptimisticMessages((previous) => previous.filter((message) => !request.optimisticIds.includes(message.id)));
              void sendChat(request.channel, request.message, request.duplicate, request.attachments);
            }}
            className="rounded bg-[#5a3c2b] px-2 py-0.5 text-[#f4c7a1] hover:bg-[#704936]"
          >
            {t.retry}
          </button>
        ) : null}
      </div>
    );
  }

  function renderStreamingMessages(channel: ChatChannel) {
    return liveMessages
      .filter((message) => message.channel === channel)
      .map((message) => (
        <article key={message.tempId ?? `stream-${message.identity.agentId}`} className="mr-auto w-fit max-w-[92%] rounded border border-[#007acc] bg-[var(--bg-panel)] p-2 text-sm">
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1 text-[11px] text-[var(--text-accent)]"><span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: agentColorForIdentity(message.identity) }} />{agentHeader(message.identity, message.identity.displayName)}</p>
            <span className={`text-[10px] ${statusClass(message.status)}`}>{statusLabel(message.status)}</span>
          </div>
          <p className="mt-1 whitespace-pre-wrap">{sanitizeChatContent(message.content, locale) || "…"}</p>
          {message.status === "error" ? (
            // UX fix (log routing): raw provider errors stay out of chat — a
            // compact status chip is shown instead; full details are recorded
            // in the Logs / System events panel by the backend.
            <p className="mt-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-300">
              ⚠️ {locale === "ru"
                ? "Агент не ответил: ошибка провайдера, лимит запросов или пустой ответ модели. Подробности — в панели «Логи / Системные события»."
                : "The agent did not answer: provider error, rate limit or an empty model reply. Details are in the Logs / System events panel."}
            </p>
          ) : null}
          {renderMessageActions(`stream-${message.tempId ?? message.identity.agentId}`, message.content, false)}
        </article>
      ));
  }

  // "Заседание команды": the last group-chat replies become a drawn scene.
  const meetingLines = useMemo<MeetingLine[]>(() => {
    const roleColors: Record<string, string> = {
      main: "#8b5cf6", advisor: "#0ea5e9", architect: "#f59e0b", reviewer: "#22c55e",
      tester: "#14b8a6", uiux: "#ec4899", security: "#ef4444", skeptic: "#e11d48",
      observer: "#64748b", auto: "#a855f7",
    };
    const result: MeetingLine[] = [];
    for (const message of data?.messages ?? []) {
      if (message.chatChannel !== "group" || message.senderType !== "agent") continue;
      const identity = message.metadata?.identity;
      if (!identity) continue;
      const stanceMatch = /\[STANCE:\s*(approve|change|blocker)\s*\]/i.exec(message.content);
      const stance: MeetingStance = stanceMatch ? (stanceMatch[1].toLowerCase() as MeetingStance) : "none";
      const agent = data?.agents.find((item) => item.id === identity.agentId);
      result.push({
        id: `meeting-${message.id}`,
        agentId: identity.agentId,
        name: identity.displayName,
        role: identity.role,
        color: agent?.color ?? roleColors[identity.role] ?? "#4fc1ff",
        text: message.content.replace(/\[STANCE:\s*(?:approve|change|blocker)\s*\]/gi, "").trim(),
        stance,
      });
    }
    return result.slice(-24);
  }, [data?.messages, data?.agents]);
  const paletteActions = [
    { id: "preview", icon: "▶", label: locale === "ru" ? "Запустить предпросмотр" : "Start preview", hint: "", run: () => setPreviewOpen(true) },
    { id: "orchestrator", icon: "⚡", label: locale === "ru" ? "Открыть оркестратор" : "Open orchestrator", hint: "", run: () => setOrchestratorOpen(true) },
    { id: "open-folder", icon: "📂", label: locale === "ru" ? "Открыть папку проекта" : "Open project folder", hint: "", run: () => void pickWorkspaceFolder() },
    { id: "new-project", icon: "✨", label: locale === "ru" ? "Новый проект из пресета" : "New project from preset", hint: "", run: () => setTemplateOpen(true) },
    { id: "settings", icon: "⚙", label: locale === "ru" ? "Настройки" : "Settings", hint: "", run: () => setSettingsOpen(true) },
    { id: "report", icon: "📊", label: locale === "ru" ? "Сформировать отчёт" : "Generate report", hint: "", run: () => void generateSystemReport() },
    { id: "github", icon: "🐙", label: locale === "ru" ? "Отправить в GitHub" : "Push to GitHub", hint: "", run: () => void pushToGithub() },
    { id: "stop-chat", icon: "⏹", label: locale === "ru" ? "Остановить ответ агентов" : "Stop the agents", hint: "", run: () => stopChat() },
    { id: "clear-terminal", icon: "🧹", label: locale === "ru" ? "Очистить терминал" : "Clear terminal", hint: "", run: () => void clearTerminal() },
    { id: "widget", icon: "📌", label: locale === "ru" ? "Виджет поверх окон" : "Overlay widget", hint: "", run: () => { const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge; bridge?.toggleOverlay?.(); } },
  ].filter((action) => action.label.toLowerCase().includes(paletteQuery.trim().toLowerCase()));

  const activeSessionTitle =
    sessions.find((session) => session.id === activeSessionId)?.title
    || (locale === "ru" ? "Основная" : "Main");

  const activeProjectName =
    (projects.find((project) => project.id === activeProjectId)?.name)
    || (workspaceTreeRoot ? workspaceTreeRoot.split(/[\\/]/).filter(Boolean).pop() : "")
    || data?.settings.workspaceName
    || (locale === "ru" ? "Проект" : "Project");

  // --- Collapsed panel strip ---

  function collapsedStrip(name: PanelName, label: string, vertical = true) {
    const collapsed = collapsedPanels[name];
    if (!collapsed) return null;
    const accent = PANEL_ACCENTS[name] ?? "#4fc1ff";
    const icon = PANEL_ICONS[name] ?? "▦";
    // UX fix (color indication): a bright accent badge with the panel name
    // stays visible while collapsed, so any panel can be restored in 1 click.
    const badgeStyle: React.CSSProperties = {
      background: `color-mix(in srgb, ${accent} 22%, var(--bg-panel))`,
      border: `1px solid color-mix(in srgb, ${accent} 55%, transparent)`,
      boxShadow: `inset ${vertical ? "3px" : "0"} 0 0 0 ${accent}`,
    };
    if (vertical) {
      return (
        <div className="flex flex-col items-center justify-center gap-1 py-1" style={{ ...badgeStyle, width: COLLAPSED_SIDE, minHeight: 32 }}>
          <button type="button" onClick={() => toggleCollapse(name)} title={`${t.expand}: ${label}`} className="flex h-7 w-7 items-center justify-center rounded text-xs hover:bg-white/10" style={{ color: accent }}>
            {icon}
          </button>
          <button type="button" onClick={() => toggleCollapse(name)} title={t.expand} className="max-w-full flex-1 select-none px-0.5 text-[9px] font-semibold uppercase tracking-wide hover:bg-white/5" style={{ color: accent, writingMode: "vertical-rl" }}>
            {label}
          </button>
        </div>
      );
    }
    return (
      <div className="flex items-center justify-center gap-2 px-2" style={{ ...badgeStyle, height: COLLAPSED_BOTTOM, minHeight: 32 }}>
        <button type="button" onClick={() => toggleCollapse(name)} title={`${t.expand}: ${label}`} className="flex h-7 w-7 items-center justify-center rounded text-sm hover:bg-white/10" style={{ color: accent }}>
          {icon}
        </button>
        <button type="button" onClick={() => toggleCollapse(name)} title={t.expand} className="select-none whitespace-nowrap text-[11px] font-semibold hover:bg-white/5" style={{ color: accent }}>
          {label}
        </button>
        <button type="button" onClick={() => toggleCollapse(name)} title={t.expand} className="text-xs" style={{ color: accent }}>▸</button>
        {/* Unread indicator: a pulsing dot while new group messages arrive that
            the user cannot see because the panel is collapsed. */}
        {name === "group" && groupMessages.length > 0 ? (
          <span
            className="ml-1 h-2 w-2 animate-pulse rounded-full bg-emerald-400"
            title={locale === "ru" ? "В общем чате есть сообщения" : "The group chat has messages"}
          />
        ) : null}
      </div>
    );
  }

  // Computed top flex grow values
  const topGrows = [topFlexGrow(0), topFlexGrow(1), topFlexGrow(2), topFlexGrow(3)];
  const bottomGrows = [bottomFlexGrow(0), bottomFlexGrow(1)];

  return (
    <main className="app-container h-screen w-screen overflow-hidden relative" style={{ background: "var(--bg-app)", color: "var(--text-primary)" }}>
      {/* Auto-update banner */}
      {updateVersion && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "6px 16px",
            background: updateDownloaded ? "linear-gradient(135deg, #1a3a1a, #0d2818)" : "linear-gradient(135deg, #1a2a4a, #0d1a30)",
            borderBottom: updateDownloaded ? "1px solid #2ea04360" : "1px solid #1f6feb60",
            color: "#e6edf3",
            fontSize: 12,
          }}
        >
          <span style={{ fontSize: 16 }}>{updateDownloaded ? "✅" : "🔄"}</span>
          <span style={{ flex: 1 }}>
            {updateDownloaded
              ? locale === "ru" ? `Обновление v${updateVersion} загружено и готово к установке.` : `Update v${updateVersion} downloaded and ready to install.`
              : locale === "ru" ? `Доступна новая версия v${updateVersion}` : `New version v${updateVersion} available`}
          </span>
          <button
            type="button"
            onClick={() => {
              const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
              void bridge?.installUpdate?.();
            }}
            style={{
              background: updateDownloaded ? "#238636" : "#1f6feb",
              border: "none",
              borderRadius: 4,
              color: "#fff",
              padding: "4px 14px",
              fontSize: 11,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {locale === "ru" ? "Перезапустить для обновления" : "Restart to update"}
          </button>
        </div>
      )}
            <header className="app-header flex items-center gap-2 border-b px-3" style={{ borderColor: "var(--border-default)", background: "var(--bg-panel)" }}>
        <div className="flex shrink-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center" title="Multi-Agent Code Studio">
            <BrandMark className="h-7 w-7" />
          </span>
          <span className="hidden text-[13px] font-bold sm:block">Multi-Agent Code Studio</span>
        </div>

        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setProjectMenuOpen((value) => !value)}
            className="flex items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 text-xs hover:border-blue-400"
            title={locale === "ru" ? "Открыть папку проекта или создать новый" : "Open a project folder or create a new one"}
          >
            <span>📂</span>
            <span className="max-w-[150px] truncate">{activeProjectName}</span>
            <span className="text-[9px] opacity-60">▾</span>
          </button>
          {projectMenuOpen ? (
            <>
              <button type="button" aria-label="close" onClick={() => setProjectMenuOpen(false)} className="fixed inset-0 z-40 cursor-default" />
              <div className="absolute left-0 z-50 mt-1 w-72 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 shadow-2xl">
                <p className="mb-2 truncate text-[10px] text-[var(--text-secondary)]" title={workspaceRootDraft || data?.settings.projectRoot}>
                  {workspaceRootDraft || data?.settings.projectRoot || (locale === "ru" ? "Папка не выбрана" : "No folder selected")}
                </p>
                {projects.length > 0 ? (
                  <div className="mb-1">
                    <p className="mb-1 text-[9px] uppercase tracking-wide text-[var(--text-secondary)]">{locale === "ru" ? "Проекты" : "Projects"}</p>
                    {projects.map((project) => (
                      <button
                        key={project.id}
                        type="button"
                        onClick={() => { setProjectMenuOpen(false); void openProject(project.id); }}
                        className={"mb-0.5 flex w-full items-center gap-1 rounded px-1 py-1 text-left text-[10px] hover:bg-[var(--bg-hover)] " + (project.id === activeProjectId ? "text-blue-300" : "")}
                        title={project.root}
                      >
                        <span className="shrink-0">{project.id === activeProjectId ? "●" : "○"}</span>
                        <span className="truncate">{project.name}</span>
                      </button>
                    ))}
                  </div>
                ) : recentProjects.length > 0 ? (
                  <div className="mb-1">
                    <p className="mb-1 text-[9px] uppercase tracking-wide text-[var(--text-secondary)]">{locale === "ru" ? "Недавние" : "Recent"}</p>
                    {recentProjects.map((projectPath) => (
                      <button key={projectPath} type="button" onClick={() => { setProjectMenuOpen(false); void connectWorkspaceFolder(projectPath); }} className="mb-0.5 w-full truncate rounded px-1 py-1 text-left text-[10px] hover:bg-[var(--bg-hover)]" title={projectPath}>
                        {projectPath.split(/[\\/]/).filter(Boolean).pop() ?? projectPath}
                      </button>
                    ))}
                  </div>
                ) : null}
                <button type="button" onClick={() => { setProjectMenuOpen(false); setProjectDialogOpen(true); }} className="mb-1 w-full rounded bg-[#1d4ed8] px-2 py-2 text-left text-xs text-white">
                  ➕ {locale === "ru" ? "Создать проект…" : "Create project…"}
                </button>
                <button type="button" onClick={() => { setProjectMenuOpen(false); void pickWorkspaceFolder(); }} className="mb-1 w-full rounded bg-[var(--bg-panel-alt)] px-2 py-2 text-left text-xs">
                  📂 {locale === "ru" ? "Открыть существующую папку…" : "Open existing folder…"}
                </button>
                <button type="button" onClick={() => { setProjectMenuOpen(false); setTemplateOpen(true); }} className="mb-1 w-full rounded bg-[var(--bg-panel-alt)] px-2 py-2 text-left text-xs">
                  ✨ {locale === "ru" ? "Новый проект из пресета…" : "New project from preset…"}
                </button>
                <button type="button" onClick={() => { setProjectMenuOpen(false); setSettingsOpen(true); }} className="w-full rounded bg-[var(--bg-panel-alt)] px-2 py-2 text-left text-xs">
                  ⚙️ {locale === "ru" ? "Путь вручную в настройках" : "Set the path manually"}
                </button>
              </div>
            </>
          ) : null}
        </div>

        {projectDialogOpen ? (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true">
            <div className="w-full max-w-md rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] p-4 shadow-2xl">
              <p className="mb-3 text-sm font-semibold">{locale === "ru" ? "Новый проект" : "New project"}</p>

              <label className="mb-1 block text-[10px] uppercase tracking-wide text-[var(--text-secondary)]">{locale === "ru" ? "Где создать (родительская папка)" : "Parent folder"}</label>
              <input
                value={newProjectParent}
                onChange={(event) => setNewProjectParent(event.target.value)}
                placeholder="C:\\TsarProjects"
                className="mb-3 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1.5 text-xs outline-none focus:border-blue-400"
              />

              <label className="mb-1 block text-[10px] uppercase tracking-wide text-[var(--text-secondary)]">{locale === "ru" ? "Имя папки проекта" : "Project folder name"}</label>
              <input
                value={newProjectName}
                onChange={(event) => setNewProjectName(event.target.value)}
                placeholder={locale === "ru" ? "например, tsar-podpiski" : "e.g. my-app"}
                className="mb-3 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1.5 text-xs outline-none focus:border-blue-400"
                onKeyDown={(event) => { if (event.key === "Enter") void createProjectFromDialog(); }}
              />

              <label className="mb-1 block text-[10px] uppercase tracking-wide text-[var(--text-secondary)]">{locale === "ru" ? "Шаблон" : "Template"}</label>
              <select
                value={newProjectTemplate}
                onChange={(event) => setNewProjectTemplate(event.target.value)}
                className="mb-4 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1.5 text-xs outline-none focus:border-blue-400"
              >
                <option value="empty">{locale === "ru" ? "Пустая папка" : "Empty folder"}</option>
                <option value="web">Web — React / Vite</option>
                <option value="telegram">Telegram-бот / Backend API</option>
                <option value="desktop">Desktop — Electron</option>
                <option value="mobile">Mobile — Capacitor</option>
                <option value="all">Web + APK + EXE</option>
              </select>

              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => setProjectDialogOpen(false)} className="rounded border border-[var(--border-default)] px-3 py-1.5 text-xs">
                  {locale === "ru" ? "Отмена" : "Cancel"}
                </button>
                <button
                  type="button"
                  onClick={() => void createProjectFromDialog()}
                  disabled={projectBusy}
                  className="rounded bg-[#1d4ed8] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                >
                  {projectBusy ? (locale === "ru" ? "Создаю…" : "Creating…") : (locale === "ru" ? "Создать проект" : "Create project")}
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {teamWizardOpen ? (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
            <div className="w-full max-w-md rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] p-4 shadow-2xl">
              <p className="mb-1 text-sm font-semibold">{locale === "ru" ? "Команда для этого проекта" : "Team for this project"}</p>
              <p className="mb-3 text-[11px] text-[var(--text-muted)]">
                {locale === "ru"
                  ? "У проекта ещё нет своей команды. Отметь роли — агенты создадутся из твоих настроенных (провайдер, модель, ключ), потом их можно менять."
                  : "This project has no team yet. Pick the roles — agents will be copied from your configured ones (provider, model, key)."}
              </p>
              <div className="mb-3 space-y-1">
                {[
                  { id: "main", ru: "Главный агент (обязательно)", en: "Lead agent (required)" },
                  { id: "architect", ru: "Архитектор", en: "Architect" },
                  { id: "reviewer", ru: "Ревьюер", en: "Reviewer" },
                  { id: "tester", ru: "Тестировщик", en: "Tester" },
                  { id: "uiux", ru: "Дизайнер UI/UX", en: "UI/UX designer" },
                  { id: "advisor", ru: "Советник", en: "Advisor" },
                  { id: "security", ru: "Секьюрити", en: "Security" },
                  { id: "skeptic", ru: "Фома неверующий", en: "Skeptic" },
                  { id: "observer", ru: "Наблюдатель", en: "Observer" },
                ].map((role) => (
                  <label key={role.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-[var(--bg-hover)]">
                    <input
                      type="checkbox"
                      checked={teamWizardRoles.includes(role.id)}
                      disabled={role.id === "main"}
                      onChange={(event) => {
                        setTeamWizardRoles((previous) => event.target.checked
                          ? [...previous, role.id]
                          : previous.filter((item) => item !== role.id));
                      }}
                    />
                    <span>{locale === "ru" ? role.ru : role.en}</span>
                  </label>
                ))}
              </div>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setTeamWizardOpen(false)}
                  className="text-[10px] text-[var(--text-secondary)] underline"
                >
                  {locale === "ru" ? "Позже (работать будет не с кем)" : "Later (no agents will work)"}
                </button>
                <button
                  type="button"
                  onClick={() => void bootstrapTeam()}
                  disabled={teamWizardBusy}
                  className="rounded bg-[#1d4ed8] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                >
                  {teamWizardBusy ? (locale === "ru" ? "Создаю…" : "Creating…") : (locale === "ru" ? "Создать команду" : "Create team")}
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <span className={"hidden rounded-full border px-2.5 py-1 text-[10px] lg:inline-flex " + (busy ? "border-amber-500/40 bg-amber-500/10 text-amber-300" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300")}>
          {busy ? (locale === "ru" ? "🟡 Выполняется" : "🟡 Running") : (locale === "ru" ? "🟢 Синхронизировано" : "🟢 Synced")}
        </span>
        <span className="hidden rounded-full border border-[var(--border-default)] px-2.5 py-1 text-[10px] text-[var(--text-secondary)] xl:inline-flex">
          {(data?.files.length ?? 0)} {(locale === "ru" ? "файлов" : "files")}
        </span>

        <div className="flex-1" />

        <button type="button" onClick={() => setPreviewOpen(true)} className="shrink-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2.5 py-1.5 text-xs hover:border-blue-400">
          ▶ {locale === "ru" ? "Предпросмотр" : "Preview"}
        </button>
        <button type="button" onClick={() => setOrchestratorOpen(true)} className="shrink-0 rounded-lg bg-[#1d4ed8] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#2563eb]">
          ⚡ {locale === "ru" ? "Оркестратор" : "Orchestrator"}
        </button>
        <button type="button" onClick={() => void generateSystemReport()} className="hidden shrink-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2.5 py-1.5 text-xs hover:border-blue-400 sm:block">
          📊 {locale === "ru" ? "Отчёт" : "Report"}
        </button>
        <button type="button" onClick={() => setSupportOpen(true)} className="shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20">
          ❤️ {locale === "ru" ? "Поддержать" : "Support"}
        </button>

        <div className="relative shrink-0">
          <button type="button" onClick={() => setMoreMenuOpen((value) => !value)} className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2 py-1.5 text-xs hover:border-blue-400" title={locale === "ru" ? "Ещё" : "More"}>⋯</button>
          {moreMenuOpen ? (
            <>
              <button type="button" aria-label="close" onClick={() => setMoreMenuOpen(false)} className="fixed inset-0 z-40 cursor-default" />
              <div className="absolute right-0 z-50 mt-1 w-60 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 shadow-2xl">
                <button type="button" onClick={() => { setMoreMenuOpen(false); void pushToGithub(); }} disabled={busy} className="mb-1 w-full rounded bg-[var(--bg-panel-alt)] px-2 py-2 text-left text-xs disabled:opacity-50">🐙 {t.pushGithub}</button>
                <button type="button" onClick={() => { const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge; bridge?.toggleOverlay?.(); }} className="mb-1 w-full rounded bg-[var(--bg-panel-alt)] px-2 py-2 text-left text-xs">📌 {overlayActive ? (locale === "ru" ? "Виджет активен" : "Widget active") : (locale === "ru" ? "Виджет" : "Widget")}</button>
                <div className="flex items-center justify-between rounded bg-[var(--bg-panel-alt)] px-2 py-2 text-xs"><span>🎨 {locale === "ru" ? "Тема" : "Theme"}</span><span className="text-[10px] text-[var(--text-muted)]">{locale === "ru" ? "тёмная (одна на всю студию)" : "dark (single)"}</span></div>
              </div>
            </>
          ) : null}
        </div>

        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setLangMenuOpen((value) => !value)}
            className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2 py-1.5 text-sm leading-none hover:border-blue-400"
            title={locale === "ru" ? "Язык интерфейса" : "Interface language"}
          >
            {LANGUAGE_OPTIONS.find((item) => item.id === locale)?.flag ?? "🇷🇺"}
          </button>
          {langMenuOpen ? (
            <>
              <button type="button" aria-label="close" onClick={() => setLangMenuOpen(false)} className="fixed inset-0 z-40 cursor-default" />
              <div className="absolute right-0 z-50 mt-1 w-52 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-2xl">
                {LANGUAGE_OPTIONS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    disabled={!item.ready}
                    onClick={() => { setLangMenuOpen(false); if (item.ready) switchLocale(item.id as UiLocale); }}
                    className={"flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs " + (item.ready ? "hover:bg-[var(--bg-hover)]" : "cursor-not-allowed opacity-45") + (item.id === locale ? " bg-[var(--bg-selection)] text-white" : "")}
                  >
                    <span className="text-base leading-none">{item.flag}</span>
                    <span className="flex-1">{item.label}</span>
                    {item.ready ? (item.id === locale ? <span className="text-[10px]">✓</span> : null) : <span className="text-[9px] opacity-70">{locale === "ru" ? "скоро" : "soon"}</span>}
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
        <ThemeToggle />
        <button type="button" onClick={() => setQuickStartOpen(true)} className="shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-200 hover:border-amber-400" title="Как начать">🎓</button>
        <button type="button" onClick={() => setSettingsOpen(true)} className="shrink-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2.5 py-1.5 text-xs hover:border-blue-400" title={t.settings}>⚙</button>
      </header>

      {/* Main content area: flex column, top flex area + resizer + bottom area */}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Full-height side panels with a central editor/terminal work area. */}
        <div className="workspace-top-row relative flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden">
          {teamTab === "world" ? (
            <div className="absolute inset-0 z-30 overflow-hidden bg-[var(--bg-app)] p-3">
              <PixelOffice
                locale={locale === "en" ? "en" : "ru"}
                agents={(data?.agents ?? []).map((agent) => ({ id: agent.id, name: agent.name, role: agent.role, color: agent.color ?? "#38bdf8", isActive: agent.isActive, apiKeyConfigured: agent.apiKeyConfigured }))}
                running={chatRunning || pushingToOrchestrator}
                task={[...(data?.messages ?? [])].reverse().find((message) => message.senderType === "user")?.content ?? null}
                onOpenChat={() => setTeamTab("lead")}
                onQuickStart={() => setQuickStartOpen(true)}
              />
            </div>
          ) : null}
          {/* Explorer / File Tree */}
          <div className={`workspace-column ${collapsedPanels.explorer ? "workspace-column-collapsed" : ""} panel-accent-explorer ${panelClass("explorer")}`} style={{ flex: collapsedPanels.explorer ? `0 0 ${COLLAPSED_SIDE}px` : `${topGrows[0]} 1 0%` }}>
            {collapsedStrip("explorer", t.explorer)}
            {!collapsedPanels.explorer && (
              <section className="panel h-full border-r" style={{ borderColor: "var(--border-default)" }}>
                <div className="panel-header flex items-center justify-between">
                  <span className="truncate" title={workspaceTreeRoot || (data?.settings.workspaceName ?? "")}>
                    {workspaceTreeRoot ? workspaceTreeRoot.split(/[\\/]/).filter(Boolean).pop() || t.explorer : data?.settings.workspaceName || t.explorer}
                  </span>
                  <div className="flex items-center gap-0.5">
                    <button type="button" onClick={() => beginCreateEntry("file")} title={selectedDirectory ? `${t.newFile}: ${selectedDirectory}` : t.newFile} className="rounded px-1.5 py-0.5 text-xs hover:bg-[#3a3d41]">📄</button>
                    <button type="button" onClick={() => beginCreateEntry("directory")} title={selectedDirectory ? `${t.newFolder}: ${selectedDirectory}` : t.newFolder} className="rounded px-1.5 py-0.5 text-xs hover:bg-[#3a3d41]">📁</button>
                    {renderCollapseButton("explorer")}
                    {renderExpandButton("explorer")}
                  </div>
                </div>
                <div className="border-b border-[var(--border-default)] p-2">
                  <div className="relative">
                    <input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t.searchPlaceholder}
                      className="w-full rounded-md border border-[var(--border-input)] bg-[var(--bg-app)] px-2 py-1.5 text-[10px] outline-none focus:border-blue-400"
                    />
                    {searchQuery && searchResults.length > 0 ? (
                      <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-[260px] overflow-y-auto rounded-md border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-xl">
                        {searchResults.map((r, i) => (
                          <button key={`${r.path}:${r.line}:${i}`} type="button" onClick={() => { const entry = workspaceTreeEntries.find((e) => e.path === r.path); if (entry) { void selectWorkspaceFile(entry); setSearchQuery(""); setSearchResults([]); } }} className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-[10px] hover:bg-[var(--bg-hover)]">
                            <span className="truncate text-emerald-300">{r.path}</span><span className="text-slate-500">:{r.line}</span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-1">
                  {createEntryDraft?.parentPath === "" ? (
                    <div className="mb-1 flex items-center gap-1 rounded border border-blue-400/60 bg-blue-500/10 px-2 py-1">
                      <span className="text-[var(--text-accent)]">{createEntryDraft.kind === "directory" ? "📁" : "📄"}</span>
                      <input autoFocus value={createEntryName} onChange={(event) => setCreateEntryName(event.target.value)} onKeyDown={handleCreateInputKeyDown} placeholder={createEntryDraft.kind === "directory" ? t.newFolder : t.newFile} className="min-w-0 flex-1 bg-transparent text-xs outline-none" />
                      <button type="button" onClick={() => void submitCreateEntry()} className="text-emerald-300" title={t.create}>✓</button>
                      <button type="button" onClick={cancelCreateEntry} className="text-red-300" title={t.close}>✕</button>
                    </div>
                  ) : null}
                  {workspaceTree.length === 0 ? (
                    <div className="flex flex-col gap-2 px-2 py-3">
                      <p className="text-[10px] leading-relaxed text-[var(--text-secondary)]">
                        {workspaceTreeRoot
                          ? (locale === "ru" ? "Папка пуста — создайте первый файл." : "The folder is empty — create the first file.")
                          : (locale === "ru" ? "Проект не подключён. Откройте папку или создайте новый проект." : "No project connected. Open a folder or create a new project.")}
                      </p>
                      {!workspaceTreeRoot ? (
                        <>
                          <button type="button" onClick={() => void pickWorkspaceFolder()} className="w-full rounded bg-[#0e639c] px-2 py-2 text-[11px] font-semibold text-white">📂 {locale === "ru" ? "Открыть папку проекта" : "Open project folder"}</button>
                          <button type="button" onClick={() => setTemplateOpen(true)} className="w-full rounded border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2 py-2 text-[11px]">✨ {locale === "ru" ? "Новый проект из пресета" : "New project from preset"}</button>
                        </>
                      ) : null}
                    </div>
                  ) : workspaceTree.map((node) => renderWorkspaceTreeNode(node, 0))}
                </div>
              </section>
            )}
          </div>

          {/* Column resizer 0->1 */}
          {!collapsedPanels.explorer && !collapsedPanels.editor && (
            <div className="z-10 w-1 cursor-col-resize bg-transparent hover:bg-[#007acc]" onPointerDown={(e) => startTopResize(0, e)} />
          )}

          {/* Editor */}
          <div className={`workspace-column ${collapsedPanels.editor ? "workspace-column-collapsed" : ""} panel-accent-editor ${panelClass("editor")}`} style={{ flex: collapsedPanels.editor ? `0 0 ${COLLAPSED_SIDE}px` : `${topGrows[1]} 1 0%` }}>
            {collapsedStrip("editor", t.editor)}
            {!collapsedPanels.editor && (
              <section className="panel h-full border-r" style={{ borderColor: "var(--border-default)" }}>
                <div className="panel-header flex items-center justify-between">
                  <span className="truncate">{t.editor} — {selectedFile?.path ?? t.noFile}</span>
                  <div className="flex items-center gap-0.5">
                    <button type="button" onClick={rollbackFile} disabled={!selectedFile || !mainAgent || busy} className="rounded bg-[#5a3c2b] px-2 py-1 text-xs text-white disabled:opacity-60">
                      {t.rollback}
                    </button>
                    <button type="button" onClick={saveFile} disabled={!selectedFile || !mainAgent || busy || fileStatuses[selectedFile?.path ?? ""] !== "modified"} className="rounded bg-[#0e639c] px-2 py-1 text-xs text-white disabled:bg-[#3a3d41] disabled:text-[#777]">
                      {t.saveMain}
                    </button>
                    {renderCollapseButton("editor")}
                    {renderExpandButton("editor")}
                  </div>
                </div>
                {/* Tab bar */}
                <div className="flex items-center overflow-x-auto border-b border-[var(--border-default)] bg-[var(--bg-app)]">
                  {openTabs.map((tab) => (
                    <div
                      key={tab.id}
                      onClick={() => { setSelectedFileId(tab.id); setEditorText(tab.content); }}
                      className={`flex shrink-0 cursor-pointer items-center gap-1 border-r px-3 py-1 text-[11px] ${tab.id === selectedFileId ? "bg-[var(--bg-selection)] text-white" : "hover:bg-[var(--bg-hover)]"}`}
                      style={{ borderColor: "var(--border-default)", color: tab.id === selectedFileId ? undefined : "var(--text-secondary)" }}
                    >
                      <span className="max-w-[120px] truncate">{tab.path.split("/").pop() || tab.path}</span>
                      <button type="button" onClick={(e) => { e.stopPropagation(); closeTab(tab.id); }} className="ml-1 rounded-full px-1 text-[10px] hover:bg-slate-700">✕</button>
                    </div>
                  ))}
                  <button type="button" onClick={() => beginCreateEntry("file")} disabled={busy || !mainAgent} title={selectedDirectory ? `${t.newFile}: ${selectedDirectory}` : t.newFile} className="shrink-0 px-3 py-1 text-[11px] text-[var(--text-secondary)] hover:text-white disabled:opacity-50">＋ Новый файл</button>
                </div>
                {selectedFile ? (
                  <Suspense fallback={<div className="flex min-h-0 flex-1 items-center justify-center bg-[var(--bg-app)] text-xs text-[var(--text-secondary)]">Loading editor...</div>}>
                    <CodeEditor
                      filePath={selectedFile.path}
                      value={editorText}
                      onChange={(v) => {
                        setEditorText(v);
                        if (selectedFile) setFileStatuses((previous) => ({ ...previous, [selectedFile.path]: v === selectedFile.content ? "saved" : "modified" }));
                        setOpenTabs((prev) => prev.map((t) => t.id === selectedFile.id ? { ...t, content: v } : t));
                      }}
                      onSave={saveFile}
                    />
                  </Suspense>
                ) : (
                  <div className="flex min-h-0 flex-1 items-center justify-center bg-[var(--bg-app)] text-xs text-[var(--text-secondary)]">{t.noFile}</div>
                )}
              </section>
            )}
          </div>

          {/* Column resizer 1->2 */}
          {!collapsedPanels.editor && !collapsedPanels.lead && (
            <div className="z-10 w-1 cursor-col-resize bg-transparent hover:bg-[#007acc]" onPointerDown={(e) => startTopResize(1, e)} />
          )}

          {/* Lead Chat */}
          {teamTab !== "group" ? (
          <div className={`workspace-column ${collapsedPanels.lead ? "workspace-column-collapsed" : ""} panel-accent-lead ${panelClass("lead")}`} style={{ position: "relative", flex: collapsedPanels.lead ? `0 0 ${COLLAPSED_SIDE}px` : `${topGrows[2]} 1 0%` }}>
            {collapsedStrip("lead", t.leadChat)}
            {!collapsedPanels.lead && (
              <section className="panel h-full border-r" style={{ borderColor: "var(--border-default)" }}>
            {teamTab === "state" ? (
              <div className="absolute inset-0 z-20 overflow-y-auto bg-[var(--bg-app)] p-3">
                <TeamState
                  locale={locale === "en" ? "en" : "ru"}
                  agents={(data?.agents ?? []).map((agent) => ({ id: agent.id, name: agent.name, role: agent.role, provider: agent.provider, model: agent.model, color: agent.color, isActive: agent.isActive }))}
                  offlineNames={(data?.agents ?? []).filter((agent) => agentRecentlyFailed(agent.name, data?.systemEvents)).map((agent) => agent.name)}
                  decisionMode={data?.settings.decisionMode ?? "lead"}
                  teamMode={Boolean(data?.settings.teamMode)}
                  autoApprove={Boolean(data?.settings.autoApprove)}
                  changedFiles={taskChanges}
                  blockers={meetingLines.filter((line) => line.stance === "blocker").length}
                  lastCheck={data?.systemEvents?.find((event) => /release.?ready|проверк|check/i.test(event.message) && !/(HTTP [45]\d\d|ENOENT|ошибк|error|failed|не прошли)/i.test(event.message))?.message ?? null}
                  lastUsage={data?.systemEvents?.find((event) => event.source === "tokens")?.message ?? null}
                  telegramReady={Boolean(data?.settings.telegramTokenConfigured && data?.settings.telegramChatId)}
                  onOpenSettings={() => { setTeamTab("lead"); setSettingsOpen(true); }}
                  onRollback={() => void rollbackTask()}
                  onMeeting={() => setMeetingOpen(true)}
                  memory={memory}
                  memoryBusy={memoryBusy}
                  onRebuildMemory={() => void loadMemory(true)}
                />
              </div>
            ) : null}
                  <div className="team-tabs flex items-center gap-1 border-b border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2 py-1">
                    {([
                      ["lead", locale === "ru" ? "Главный" : "Lead"],
                      ["group", locale === "ru" ? "Общий" : "Team"],
                      ["world", locale === "ru" ? "Мир" : "World"],
                      ["state", locale === "ru" ? "Состояние" : "State"],
                    ] as const).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => { setTeamTab(id); if (id === "lead" || id === "group") setCollapsedPanels((prev) => ({ ...prev, [id]: false })); }}
                        className={"rounded-full px-2.5 py-1 text-[11px] " + (teamTab === id ? "bg-[#1b2c4a] text-white" : "text-[var(--text-secondary)] hover:text-white")}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                <div className="panel-header chat-panel-header">
                  <div className="chat-panel-title relative">
                    <button
                      type="button"
                      onClick={() => setSessionMenuOpen((value) => !value)}
                      className="flex max-w-[190px] items-center gap-1 truncate rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-1.5 py-0.5 text-[10px] hover:border-blue-400"
                      title={locale === "ru" ? "Сессии проекта: несколько диалогов на одну папку" : "Project sessions"}
                    >
                      <span className="shrink-0">🧵</span>
                      <span className="truncate">{activeSessionTitle}</span>
                      <span className="shrink-0 text-[8px] opacity-60">▾</span>
                    </button>
                    {sessionMenuOpen ? (
                      <>
                        <button type="button" aria-label="close" onClick={() => setSessionMenuOpen(false)} className="fixed inset-0 z-40 cursor-default" />
                        <div className="absolute left-0 top-7 z-50 w-64 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 shadow-2xl">
                          <p className="mb-1 text-[9px] uppercase tracking-wide text-[var(--text-secondary)]">{locale === "ru" ? "Сессии проекта" : "Project sessions"}</p>
                          {sessions.map((session) => (
                            <div key={session.id} className={"mb-0.5 flex items-center gap-1 rounded px-1 " + (session.id === activeSessionId ? "bg-[var(--bg-hover)] text-blue-300" : "")}>
                              <button
                                type="button"
                                onClick={() => void selectSessionById(session.id)}
                                className="flex-1 truncate py-1 text-left text-[10px]"
                                title={session.title}
                              >
                                {session.id === activeSessionId ? "● " : "○ "}{session.title}
                              </button>
                              <button type="button" onClick={() => void renameSessionById(session.id, session.title)} title={locale === "ru" ? "Переименовать" : "Rename"} className="px-1 text-[10px] opacity-70 hover:opacity-100">✏️</button>
                              <button type="button" onClick={() => void removeSessionById(session.id)} title={locale === "ru" ? "Удалить" : "Delete"} className="px-1 text-[10px] opacity-70 hover:opacity-100">🗑️</button>
                            </div>
                          ))}
                          <button
                            type="button"
                            onClick={() => void createNewSession()}
                            disabled={sessionBusy}
                            className="mt-1 w-full rounded bg-[#1d4ed8] px-2 py-1.5 text-left text-[10px] font-semibold text-white disabled:opacity-60"
                          >
                            ➕ {locale === "ru" ? "Новая сессия" : "New session"}
                          </button>
                        </div>
                      </>
                    ) : null}
                    <span className={`shrink-0 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[9px] ${contextStats.compressed ? "border-amber-500/40 bg-amber-500/10 text-amber-300" : "border-slate-600 text-slate-400"}`}>Память: {contextStats.percent}%{contextStats.compressed ? " | Сжато" : ""}</span>
                  </div>
                  <div className="chat-panel-actions relative">
                    <span className="text-[10px] text-[var(--text-secondary)]">Агентов: {data?.agents.length ?? 0} · Активны: {data?.agents.filter((agent) => agent.isActive && !agentRecentlyFailed(agent.name, data?.systemEvents)).length ?? 0}</span>
                    <button type="button" onClick={() => setTemplateMenu((current) => current === "lead" ? null : "lead")} className="rounded border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2 py-1 text-[10px] hover:border-blue-400">📚 Шаблоны задач</button>
                    {renderTaskTemplates("lead")}
                    <button type="button" onClick={() => changeChatFont(-0.1)} title={locale === "ru" ? "Меньше шрифт" : "Smaller font"} className="rounded border border-[var(--border-default)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)] hover:border-blue-400">A−</button>
                    <button type="button" onClick={() => changeChatFont(0.1)} title={locale === "ru" ? "Больше шрифт" : "Larger font"} className="rounded border border-[var(--border-default)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)] hover:border-blue-400">A+</button>
                    <button
                      type="button"
                      onClick={() => {
                        const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
                        if (bridge?.openChatPopout) void bridge.openChatPopout("lead");
                        else window.open(`/popout?channel=lead`, "_blank", "width=480,height=640");
                      }}
                      title={locale === "ru" ? "Вынести чат в отдельное окно" : "Pop chat out to its own window"}
                      className={`rounded border px-1.5 py-1 text-[10px] ${chatWindowOpen ? "border-[#3fb950] bg-[#23863633] text-white" : "border-[var(--border-default)] text-[var(--text-secondary)] hover:border-blue-400"}`}
                    >⧉</button>
                    <button type="button" onClick={() => void clearHistory("lead")} title={locale === "ru" ? "Очистить историю" : "Clear history"} className="rounded px-1.5 py-1 text-xs hover:bg-[#3a3d41]">🗑️</button>
                    {renderCollapseButton("lead")}
                    {renderExpandButton("lead")}
                  </div>
                </div>
                <div className="chat-no-overflow min-h-0 flex-1 space-y-2 overflow-y-auto p-3" style={{ zoom: chatFontScale }}>
                  {leadMessages?.map((msg) => (
                    <article key={msg.id} className={`w-fit max-w-[92%] rounded border p-2 text-sm ${msg.senderType === "user" ? "ml-auto border-[#007acc] bg-[#0e639c] text-white" : "mr-auto border-[var(--border-default)] bg-[var(--bg-panel)]"}`}>
                      <div className="flex items-center justify-between gap-2">
                        <p className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)]"><span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: messageColor(msg) }} />{messageHeader(msg)} · {new Date(msg.createdAt).toLocaleTimeString(locale)}</p>
                        {msg.status ? <span className={`text-[10px] ${statusClass(msg.status)}`}>{statusLabel(msg.status)}</span> : null}
                      </div>
                      <p className="mt-1 whitespace-pre-wrap">{sanitizeChatContent(msg.content, locale)}</p>
                      {renderAttachments(msg.metadata?.attachments)}
                      {msg.senderType !== "user" && msg.senderType !== "system" ? renderMessageActions(msg.id, msg.content) : null}
                      {msg.senderType === "main" && msg.content.trim() ? (
                        <button
                          type="button"
                          onClick={() => void sendToOrchestrator(msg.content)}
                          disabled={pushingToOrchestrator}
                          title={locale === "ru" ? "Отправить как ТЗ Оркестратору" : "Push as a spec to the Orchestrator"}
                          className="mt-1 rounded bg-[#238636] px-2 py-1 text-[10px] font-semibold text-white disabled:opacity-50"
                        >
                          {pushingToOrchestrator ? "…" : `🔨 ${locale === "ru" ? "В работу" : "To work"}`}
                        </button>
                      ) : null}
                      {clarifyByMessage.get(msg.id) && !clarifySent.has(msg.id) ? (
                        <div className="mt-2 rounded border border-[#007acc]/60 bg-[#0d1117] p-2">
                          <p className="mb-1 text-[10px] font-semibold text-[#58a6ff]">{locale === "ru" ? "Уточняющие вопросы — выбери и отправь:" : "Clarifying questions — pick and send:"}</p>
                          {clarifyByMessage.get(msg.id)!.map((q) => (
                            <div key={q.id} className="mb-2">
                              <p className="text-[11px] text-white">{q.text}</p>
                              {q.options.map((option) => {
                                const picked = (clarifyPicks[`${msg.id}:${q.id}`] ?? []).includes(option);
                                return (
                                  <button
                                    key={option}
                                    type="button"
                                    onClick={() => toggleClarifyPick(msg.id, q.id, option, q.multi)}
                                    className={`mr-1 mt-1 rounded border px-2 py-0.5 text-[10px] ${picked ? "border-[#3fb950] bg-[#23863633] text-white" : "border-[var(--border-default)] text-[var(--text-secondary)] hover:border-blue-400"}`}
                                  >
                                    {picked ? "☑" : "☐"} {option}
                                  </button>
                                );
                              })}
                            </div>
                          ))}
                          <button
                            type="button"
                            onClick={() => sendClarifyAnswers(msg.id, "lead", clarifyByMessage.get(msg.id)!)}
                            className="mt-1 rounded bg-[#0e639c] px-2 py-1 text-[10px] text-white"
                          >
                            {locale === "ru" ? "Ответить" : "Answer"}
                          </button>
                        </div>
                      ) : null}
                      {msg.status === "error" && retryRequest?.optimisticIds.includes(msg.id) ? renderMessageActions(`retry-${msg.id}`, "", true, false) : null}
                    </article>
                  ))}
                  {renderStreamingMessages("lead")}
                  <div ref={leadChatEndRef} aria-hidden="true" />
                {taskChanges.length > 0 ? (
                  <div className="border-t border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-amber-200">
                        {locale === "ru" ? `Агенты изменили файлов: ${taskChanges.length}` : `Agents changed ${taskChanges.length} file(s)`}
                      </span>
                      <button type="button" onClick={() => setTaskChangesOpen((open) => !open)} className="rounded border border-[var(--border-default)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-blue-400">
                        {taskChangesOpen ? (locale === "ru" ? "Скрыть" : "Hide") : (locale === "ru" ? "Показать файлы" : "Show files")}
                      </button>
                      <button type="button" onClick={() => void rollbackTask()} className="rounded border border-red-400/50 px-2 py-0.5 text-[10px] text-red-200 hover:border-red-300">
                        {locale === "ru" ? "↩ Откатить задачу" : "↩ Roll back task"}
                      </button>
                    </div>
                    {taskChangesOpen ? (
                      <ul className="mt-1 space-y-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                        {taskChanges.map((filePath) => (
                          <li key={`task-change-${filePath}`} className="truncate">± {filePath}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
                </div>
                <form onSubmit={(e) => { e.preventDefault(); void sendChat("lead", leadMessage); }} className="border-t border-[#2d2d30] p-3">
                  <div className="mb-1 flex flex-wrap gap-1">
                    {["/fix", "/explain", "/test", "/refactor", "/docs"].map((cmd) => (
                      <button key={cmd} type="button" onClick={() => quickCommand(`${cmd} `, "lead")} className="rounded bg-[var(--bg-panel-alt)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[#3a3d41]">{cmd}</button>
                    ))}
                    {sortAgents(data?.agents ?? []).map((agent) => (
                      <button key={`@-lead-${agent.id}`} type="button" onClick={() => quickCommand(`@${agent.name} `, "lead")} className="rounded px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-panel-alt)]" style={{ color: agent.color ?? ROLE_COLORS[agent.role] ?? "#4fc1ff" }}>@{agent.name}</button>
                    ))}
                  </div>
                  <div className="relative flex gap-2">
                    {renderMentionSuggestions("lead")}
                    <textarea data-chat-channel="lead" value={leadMessage} onChange={(e) => handleMentionInput("lead", e.target.value, e.target.selectionStart ?? e.target.value.length)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (!chatRunning) e.currentTarget.form?.requestSubmit(); } }} rows={2} className="w-full resize-y rounded border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2 text-sm outline-none" placeholder={chatRunning ? "Агенты отвечают — можно печатать следующий вопрос…" : undefined} />
                    {voiceLead.supported ? (
                      <button type="button" {...voiceButtonProps(voiceLead)} title={locale === "ru" ? (voiceLead.listening ? "Остановить диктовку" : "Голосовой ввод") : (voiceLead.listening ? "Stop dictation" : "Voice input")} className={`shrink-0 rounded border px-2 text-sm ${voiceLead.listening ? "animate-pulse border-red-500 text-red-400" : "border-[var(--border-default)] text-[var(--text-secondary)] hover:border-blue-400"}`}>🎤</button>
                    ) : null}
                    {voiceLead.supported ? <VoiceSettings prefs={voicePrefs} onChange={updateVoicePrefs} /> : null}
                    <button className="rounded bg-[#0e639c] px-3 py-2 text-sm text-white disabled:opacity-60" type="submit" disabled={chatRunning || (!leadMessage.trim() && pendingAttachments.length === 0)}>{t.send}</button>
                    {chatRunning ? <button className="rounded bg-[#a12828] px-3 py-2 text-sm text-white" type="button" onClick={stopChat}>{t.stop}</button> : null}
                  </div>
                </form>
              </section>
            )}
          </div>

          ) : null}
          {/* Column resizer 2->3 */}
          {!collapsedPanels.lead && !collapsedPanels.group && (
            <div className="z-10 w-1 cursor-col-resize bg-transparent hover:bg-[#007acc]" onPointerDown={(e) => startTopResize(2, e)} />
          )}

          {/* Group Chat */}
          {teamTab === "group" ? (
          <div className={`workspace-column ${collapsedPanels.group ? "workspace-column-collapsed" : ""} panel-accent-group ${panelClass("group")}`} style={{ flex: collapsedPanels.group ? `0 0 ${COLLAPSED_SIDE}px` : `${topGrows[3]} 1 0%` }}>
            {collapsedStrip("group", t.allChat)}
            {!collapsedPanels.group && (
              <section className="panel h-full">
                  <div className="team-tabs flex items-center gap-1 border-b border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2 py-1">
                    {([
                      ["lead", locale === "ru" ? "Главный" : "Lead"],
                      ["group", locale === "ru" ? "Общий" : "Team"],
                      ["world", locale === "ru" ? "Мир" : "World"],
                      ["state", locale === "ru" ? "Состояние" : "State"],
                    ] as const).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => { setTeamTab(id); if (id === "lead" || id === "group") setCollapsedPanels((prev) => ({ ...prev, [id]: false })); }}
                        className={"rounded-full px-2.5 py-1 text-[11px] " + (teamTab === id ? "bg-[#1b2c4a] text-white" : "text-[var(--text-secondary)] hover:text-white")}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                <div className="panel-header chat-panel-header">
                  <div className="chat-panel-title">
                    <span className="truncate text-[10px] font-normal text-[var(--text-muted)]">{locale === "ru" ? "обсуждение команды" : "team discussion"}</span>
                    <span className={`shrink-0 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[9px] ${contextStats.compressed ? "border-amber-500/40 bg-amber-500/10 text-amber-300" : "border-slate-600 text-slate-400"}`}>Память: {contextStats.percent}%{contextStats.compressed ? " | Сжато" : ""}</span>
                  </div>
                  <div className="chat-panel-actions relative">
                    <span className="text-[10px] text-[var(--text-secondary)]">Агентов: {data?.agents.length ?? 0} · Активны: {data?.agents.filter((agent) => agent.isActive && !agentRecentlyFailed(agent.name, data?.systemEvents)).length ?? 0}</span>
                    <button type="button" onClick={() => setMeetingOpen(true)} title={locale === "ru" ? "Показать заседание команды картинкой" : "Show the team meeting as a drawing"} className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200 hover:border-amber-400">🎬 Заседание</button>
                    <button type="button" onClick={() => setTemplateMenu((current) => current === "group" ? null : "group")} className="rounded border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2 py-1 text-[10px] hover:border-blue-400">📚 Шаблоны задач</button>
                    {renderTaskTemplates("group")}
                    <details className="relative">
                      <summary className="cursor-pointer list-none rounded border border-[var(--border-default)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:border-blue-400" title={locale === "ru" ? "Ещё: фильтры, AUTO, шрифт, отдельное окно" : "More: filters, AUTO, font, pop-out"}>⋯</summary>
                        <div className="absolute right-0 z-20 mt-1 flex w-max max-w-[520px] flex-wrap items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 shadow-xl">
                    {(["all", "tester", "uiux", "architect"] as GroupRoleFilter[]).map((filter) => (
                      <button key={filter} type="button" onClick={() => setGroupRoleFilter(filter)} className={`rounded-full border px-1.5 py-0.5 text-[9px] ${groupRoleFilter === filter ? "border-blue-400 bg-blue-500/20 text-blue-200" : "border-[var(--border-default)] text-[var(--text-muted)] hover:text-white"}`}>
                        {filter === "all" ? "Все" : filter === "tester" ? "QA" : filter === "uiux" ? "UI/UX" : "Архитектор"}
                      </button>
                    ))}
                    <label className="flex items-center gap-1 rounded border border-[var(--border-default)] px-1.5 py-1 text-[9px] text-[var(--text-muted)]" title="Автоматически утверждать цикл">
                      <span>AUTO</span>
                      <input type="checkbox" checked={autoApproveDraft} onChange={(event) => void toggleAutoApprove(event.target.checked)} disabled={busy} />
                    </label>
                    <button type="button" onClick={() => changeChatFont(-0.1)} title={locale === "ru" ? "Меньше шрифт" : "Smaller font"} className="rounded border border-[var(--border-default)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)] hover:border-blue-400">A−</button>
                    <button type="button" onClick={() => changeChatFont(0.1)} title={locale === "ru" ? "Больше шрифт" : "Larger font"} className="rounded border border-[var(--border-default)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)] hover:border-blue-400">A+</button>
                    <button
                      type="button"
                      onClick={() => {
                        const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
                        if (bridge?.openChatPopout) void bridge.openChatPopout("group");
                        else window.open(`/popout?channel=group`, "_blank", "width=520,height=680");
                      }}
                      title={locale === "ru" ? "Вынести общий чат в отдельное окно" : "Pop the group chat out to its own window"}
                      className={`rounded border px-1.5 py-1 text-[10px] ${chatWindowOpen ? "border-[#3fb950] bg-[#23863633] text-white" : "border-[var(--border-default)] text-[var(--text-secondary)] hover:border-blue-400"}`}
                    >⧉</button>
                    </div></details>
                    <button type="button" onClick={() => void clearHistory("group")} title={locale === "ru" ? "Очистить историю" : "Clear history"} className="rounded px-1.5 py-1 text-xs hover:bg-[var(--bg-panel-alt)]">🗑️</button>
                    {renderCollapseButton("group")}
                    {renderExpandButton("group")}
                  </div>
                </div>
                <div className="chat-no-overflow min-h-0 flex-1 space-y-2 overflow-y-auto p-3" style={{ zoom: chatFontScale }}>
                  {groupMessages?.map((msg) => (
                    <article key={msg.id} className={`w-fit max-w-[92%] rounded border p-2 text-sm ${msg.senderType === "user" ? "ml-auto border-[#007acc] bg-[#0e639c] text-white" : "mr-auto border-[var(--border-default)] bg-[var(--bg-panel)]"}`}>
                      <div className="flex items-center justify-between gap-2">
                        <p className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)]"><span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: messageColor(msg) }} />{messageHeader(msg)} · {new Date(msg.createdAt).toLocaleTimeString(locale)}</p>
                        {msg.status ? <span className={`text-[10px] ${statusClass(msg.status)}`}>{statusLabel(msg.status)}</span> : null}
                      </div>
                      <p className="mt-1 whitespace-pre-wrap">{sanitizeChatContent(msg.content, locale)}</p>
                      {renderAttachments(msg.metadata?.attachments)}
                      {msg.senderType !== "user" && msg.senderType !== "system" ? renderMessageActions(msg.id, msg.content) : null}
                      {msg.senderType === "main" && msg.content.trim() ? (
                        <button
                          type="button"
                          onClick={() => void sendToOrchestrator(msg.content)}
                          disabled={pushingToOrchestrator}
                          title={locale === "ru" ? "Отправить как ТЗ Оркестратору" : "Push as a spec to the Orchestrator"}
                          className="mt-1 rounded bg-[#238636] px-2 py-1 text-[10px] font-semibold text-white disabled:opacity-50"
                        >
                          {pushingToOrchestrator ? "…" : `🔨 ${locale === "ru" ? "В работу" : "To work"}`}
                        </button>
                      ) : null}
                      {clarifyByMessage.get(msg.id) && !clarifySent.has(msg.id) ? (
                        <div className="mt-2 rounded border border-[#007acc]/60 bg-[#0d1117] p-2">
                          <p className="mb-1 text-[10px] font-semibold text-[#58a6ff]">{locale === "ru" ? "Уточняющие вопросы — выбери и отправь:" : "Clarifying questions — pick and send:"}</p>
                          {clarifyByMessage.get(msg.id)!.map((q) => (
                            <div key={q.id} className="mb-2">
                              <p className="text-[11px] text-white">{q.text}</p>
                              {q.options.map((option) => {
                                const picked = (clarifyPicks[`${msg.id}:${q.id}`] ?? []).includes(option);
                                return (
                                  <button
                                    key={option}
                                    type="button"
                                    onClick={() => toggleClarifyPick(msg.id, q.id, option, q.multi)}
                                    className={`mr-1 mt-1 rounded border px-2 py-0.5 text-[10px] ${picked ? "border-[#3fb950] bg-[#23863633] text-white" : "border-[var(--border-default)] text-[var(--text-secondary)] hover:border-blue-400"}`}
                                  >
                                    {picked ? "☑" : "☐"} {option}
                                  </button>
                                );
                              })}
                            </div>
                          ))}
                          <button
                            type="button"
                            onClick={() => sendClarifyAnswers(msg.id, "group", clarifyByMessage.get(msg.id)!)}
                            className="mt-1 rounded bg-[#0e639c] px-2 py-1 text-[10px] text-white"
                          >
                            {locale === "ru" ? "Ответить" : "Answer"}
                          </button>
                        </div>
                      ) : null}
                      {msg.status === "error" && retryRequest?.optimisticIds.includes(msg.id) ? renderMessageActions(`retry-${msg.id}`, "", true, false) : null}
                    </article>
                  ))}
                  {renderStreamingMessages("group")}
                  <div ref={groupChatEndRef} aria-hidden="true" />
                </div>
                <form onSubmit={(e) => { e.preventDefault(); void sendChat("group", groupMessage, duplicateToLead); }} className="border-t border-[#2d2d30] p-3">
                              <div className="mb-2 flex items-center gap-2 text-xs">
                    <input id="dup" type="checkbox" checked={duplicateToLead} onChange={(e) => setDuplicateToLead(e.target.checked)} />
                    <label htmlFor="dup">{t.duplicate}</label>
                    {duplicateToLead ? <span className="text-[10px]" style={{ color: "var(--text-muted)" }}>⚠️ {locale === "ru" ? "Только Главный агент виден в чате с Главным" : "Only Lead Agent visible in Lead Chat"}</span> : null}
                  </div>
                  <div className="mb-2 flex gap-2">
                    <input value={attachmentLink} onChange={(e) => setAttachmentLink(e.target.value)} placeholder={t.attachLink} className="w-full rounded border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-xs" />
                    <button type="button" onClick={addLinkAttachment} className="rounded bg-[#3a3d41] px-2 py-1 text-xs">{t.addLink}</button>
                    <label className="cursor-pointer rounded bg-[#3a3d41] px-2 py-1 text-xs">
                      {t.attachImage}
                      <input type="file" accept="image/*" className="hidden" onChange={onPickImageAttachment} />
                    </label>
                  </div>
                  {pendingAttachments.some((att) => att.type === "image") ? (
                    <p className="mb-1 text-[10px] text-emerald-300">
                      {locale === "ru" ? "Картинку увидит модель — можно приложить скриншот и написать «сделай как здесь»." : "The model will see the picture — attach a screenshot and ask \"make it like this\"."}
                    </p>
                  ) : null}
                  {pendingAttachments.length > 0 ? (
                    <div className="mb-2 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-xs">
                      {pendingAttachments?.map((att, i) => (
                        <div key={`${att.type}-${i}`}>{att.type === "link" ? att.url : att.name || "image"}</div>
                      ))}
                      <button type="button" className="mt-2 rounded bg-[#4b2f2f] px-2 py-1" onClick={() => setPendingAttachments([])}>
                        {t.clearAttach}
                      </button>
                    </div>
                  ) : null}
                  <div className="mb-1 flex flex-wrap gap-1">
                    {["/fix", "/explain", "/test", "/refactor", "/docs"].map((cmd) => (
                      <button key={cmd} type="button" onClick={() => quickCommand(`${cmd} `, "group")} className="rounded bg-[var(--bg-panel-alt)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[#3a3d41]">{cmd}</button>
                    ))}
                    {sortAgents(data?.agents ?? []).map((agent) => (
                      <button key={`@${agent.id}`} type="button" onClick={() => quickCommand(`@${agent.name} `, "group")} className="rounded px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-panel-alt)]" style={{ color: agent.color ?? ROLE_COLORS[agent.role] ?? "#4fc1ff" }}>@{agent.name}</button>
                    ))}
                  </div>
                  <div className="relative flex gap-2">
                    {renderMentionSuggestions("group")}
                    <textarea data-chat-channel="group" value={groupMessage} onChange={(e) => handleMentionInput("group", e.target.value, e.target.selectionStart ?? e.target.value.length)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (!chatRunning) e.currentTarget.form?.requestSubmit(); } }} rows={2} className="w-full resize-y rounded border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2 text-sm outline-none" placeholder={chatRunning ? "Агенты отвечают — можно печатать следующий вопрос…" : undefined} />
                    {voiceGroup.supported ? (
                      <button type="button" {...voiceButtonProps(voiceGroup)} title={locale === "ru" ? (voiceGroup.listening ? "Остановить диктовку" : "Голосовой ввод") : (voiceGroup.listening ? "Stop dictation" : "Voice input")} className={`shrink-0 rounded border px-2 text-sm ${voiceGroup.listening ? "animate-pulse border-red-500 text-red-400" : "border-[var(--border-default)] text-[var(--text-secondary)] hover:border-blue-400"}`}>🎤</button>
                    ) : null}
                    <button className="rounded bg-[#0e639c] px-3 py-2 text-sm text-white disabled:opacity-60" type="submit" disabled={chatRunning || (!groupMessage.trim() && pendingAttachments.length === 0)}>{t.send}</button>
                    {chatRunning ? <button className="rounded bg-[#a12828] px-3 py-2 text-sm text-white" type="button" onClick={stopChat}>{t.stop}</button> : null}
                  </div>
                </form>
              </section>
            )}
          </div>
          ) : null}
        </div>

        {/* Bottom panel stays in the flex flow, so collapsing it cannot overlap the workspace. */}
        <div className="logs-panel w-full shrink-0 overflow-y-auto relative z-10 flex border-t border-[var(--border-default)] bg-slate-950 shadow-[0_-12px_30px_rgba(0,0,0,0.24)]" style={{ height: collapsedPanels.terminal && collapsedPanels.logs ? COLLAPSED_BOTTOM : 200 }}>
          {/* Terminal */}
          <div className={`workspace-column ${collapsedPanels.terminal ? "workspace-column-collapsed" : ""} panel-accent-terminal ${panelClass("terminal")}`} style={{ flex: collapsedPanels.terminal ? "1 1 0%" : `${bottomGrows[0]} 1 0%` }}>
            {collapsedStrip("terminal", t.terminal, false)}
            {!collapsedPanels.terminal && (
              <section className="panel h-full border-r" style={{ borderColor: "var(--border-default)" }}>
                <div className="panel-header flex items-center justify-between">
                  <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                    {terminalTabs.map((tab) => (
                      <div
                        key={tab.id}
                        onClick={() => setActiveTerminalTab(tab.id)}
                        className={`flex shrink-0 cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[10px] ${tab.id === activeTerminalTab ? "bg-[var(--bg-selection)] text-white" : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"}`}
                      >
                        <span>{tab.name}</span>
                        {terminalTabs.length > 1 ? (
                          <button type="button" onClick={(e) => { e.stopPropagation(); closeTerminalTab(tab.id); }} className="rounded-full px-1 text-[9px] hover:bg-slate-700" title={locale === "ru" ? "Закрыть вкладку" : "Close tab"}>✕</button>
                        ) : null}
                      </div>
                    ))}
                    <button type="button" onClick={addTerminalTab} title={locale === "ru" ? "Новая вкладка терминала" : "New terminal tab"} aria-label={locale === "ru" ? "Новая вкладка терминала" : "New terminal tab"} className="shrink-0 rounded px-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">＋</button>
                  </div>
                  <div className="flex items-center gap-0.5">
                    <button type="button" onClick={() => void clearTerminal()} disabled={busy} title={locale === "ru" ? "Очистить историю терминала" : "Clear terminal history"} className="rounded border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2 py-0.5 text-[10px] text-slate-300 hover:border-blue-400 disabled:opacity-50">🧹 {locale === "ru" ? "Очистить" : "Clear"}</button>
                    {renderCollapseButton("terminal")}
                    {renderExpandButton("terminal")}
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-terminal)] p-2 font-mono text-[10px]">
                  {(terminalTabs.find((tab) => tab.id === activeTerminalTab)?.lines ?? []).map((entry) => (
                    <div key={entry.id} className="mb-2 grid grid-cols-[auto_1fr] gap-2">
                      <span className="text-slate-600">{new Date(entry.createdAt).toLocaleTimeString(locale)}</span>
                      <div>
                        <div className={entry.status === "success" ? "text-emerald-400" : entry.status === "timeout" ? "text-amber-300" : "text-red-300"}>$ {entry.command}</div>
                        <pre className="whitespace-pre-wrap text-slate-300">{entry.output}</pre>
                      </div>
                    </div>
                  ))}
                </div>
                <form onSubmit={runTerminal} className="flex items-center gap-2 border-t border-[var(--border-default)] bg-[var(--bg-terminal)] p-2">
                  <span className="font-mono text-emerald-400">$</span>
                  <input value={terminalCommand} onChange={(e) => setTerminalCommand(e.target.value)} placeholder={locale === "ru" ? "Введите команду..." : "Enter command..."} className="min-w-0 flex-1 bg-transparent font-mono text-xs outline-none placeholder:text-slate-600" />
                </form>
              </section>
            )}
          </div>

          {/* Logs / System Events */}
          <div className={`workspace-column ${collapsedPanels.logs ? "workspace-column-collapsed" : ""} panel-accent-logs ${panelClass("logs")}`} style={{ flex: collapsedPanels.logs ? "1 1 0%" : `${bottomGrows[1]} 1 0%` }}>
            {collapsedStrip("logs", t.logsTitle, false)}
            {!collapsedPanels.logs && (
              <section className="panel h-full">
                <div className="panel-header flex items-center justify-between">
                  <span className="truncate">{t.logsTitle}</span>
                  <div className="flex items-center gap-0.5">
                    <input
                      value={logQuery}
                      onChange={(event) => setLogQuery(event.target.value)}
                      placeholder={locale === "ru" ? "поиск по логам…" : "search logs…"}
                      className="w-28 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-1.5 py-0.5 text-[10px] outline-none focus:border-blue-400"
                    />
                    <button
                      type="button"
                      onClick={() => setLogOnlyProblems((value) => !value)}
                      title={locale === "ru" ? "Только ошибки и предупреждения" : "Errors and warnings only"}
                      className={`rounded px-1.5 py-1 text-[11px] ${logOnlyProblems ? "bg-amber-500/25 text-amber-200" : "hover:bg-[#3a3d41]"}`}
                    >⚠️</button>
                    <button type="button" onClick={() => toggleFullscreen("logs")} title={t.expand} className="rounded px-1.5 py-1 text-[11px] hover:bg-[#3a3d41]">⤢</button>
                    <button type="button" onClick={() => toggleCollapse("logs")} title={t.collapse} className="rounded px-1.5 py-1 text-[11px] hover:bg-[#3a3d41]">«</button>
                    <button type="button" onClick={() => void clearSystemEvents()} disabled={busy} title={locale === "ru" ? "Очистить логи" : "Clear logs"} className="rounded px-1.5 py-1 text-[11px] hover:bg-[#3a3d41] disabled:opacity-50">🧹</button>
                  </div>
                </div>
                <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3 text-xs">
                  {/* Хронологический порядок: старые сверху, новые снизу; список сам
                      прокручивается к новому событию (systemEventsEndRef). */}
                  {[...(data?.systemEvents ?? [])]
                    .reverse()
                    .filter((event) => !logOnlyProblems || event.level === "error" || event.level === "warning")
                    .filter((event) => {
                      const query = logQuery.trim().toLowerCase();
                      if (!query) return true;
                      return `${event.source} ${event.message} ${event.details}`.toLowerCase().includes(query);
                    })
                    .map((event) => (
                    <article key={`event-${event.id}`} className={`rounded border p-2 ${eventTone(event.level).border} ${eventTone(event.level).background}`}>
                      <p className="flex items-center gap-1 text-[10px] text-slate-500">
                        <span className={`inline-block h-1.5 w-1.5 rounded-full ${eventTone(event.level).dot}`} />
                        <span className="shrink-0 tabular-nums text-slate-400">
                          {new Date(event.createdAt).toLocaleString(locale === "ru" ? "ru-RU" : "en-US", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                        </span>
                        <span className="truncate">· {event.source}</span>
                      </p>
                      <p className={`mt-0.5 ${eventTone(event.level).text}`}>{event.message}</p>
                      {event.details ? (
                        <details className="mt-1">
                          <summary className="cursor-pointer text-[10px] text-slate-400 hover:text-slate-200">{locale === "ru" ? "подробности" : "details"}</summary>
                          <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap text-[10px] text-slate-400">{event.details}</pre>
                        </details>
                      ) : null}
                    </article>
                  ))}
                  {data?.findings?.map((finding) => (
                    <article key={finding.id} className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
                      <p className="text-amber-300">[{finding.severity.toUpperCase()}] {finding.filePath}{finding.line ? `:${finding.line}` : ""}</p>
                      <p className="mt-0.5 text-amber-100">{finding.message}</p>
                    </article>
                  ))}
                  <div ref={systemEventsEndRef} aria-hidden="true" />
                </div>
              </section>
            )}
          </div>
        </div>
      </div>

      {/* Context menu for file tree */}
      {contextMenu ? (
        <div
          className="context-menu fixed z-50 min-w-[160px] rounded border border-[var(--border-default)] bg-[var(--bg-panel)] py-1 shadow-[0_8px_24px_rgba(0,0,0,0.6)]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-[#c6ced8] hover:bg-[#37373d]"
            onClick={() => beginCreateEntry("file", contextMenu.entry.kind === "directory" ? contextMenu.entry.path : contextMenu.entry.path.split("/").slice(0, -1).join("/"))}
          >
            📄 {t.newFile}
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-[#c6ced8] hover:bg-[#37373d]"
            onClick={() => beginCreateEntry("directory", contextMenu.entry.kind === "directory" ? contextMenu.entry.path : contextMenu.entry.path.split("/").slice(0, -1).join("/"))}
          >
            📁 {t.newFolder}
          </button>
          <div className="my-1 border-t border-[var(--border-default)]" />
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-[#c6ced8] hover:bg-[#37373d]"
            onClick={() => { renameTreeEntry(contextMenu.entry.path); setContextMenu(null); }}
          >
            ✏️ {t.rename}
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-[#f48771] hover:bg-[#37373d]"
            onClick={() => { deleteTreeEntry(contextMenu.entry.path); setContextMenu(null); }}
          >
            🗑️ {t.delete}
          </button>
        </div>
      ) : null}

      {/* Settings drawer */}
      {settingsOpen ? (
        <button
          type="button"
          aria-label={t.close}
          onClick={() => setSettingsOpen(false)}
          className="fixed inset-0 z-40 cursor-default bg-black/40"
        />
      ) : null}
      {settingsOpen ? (
        <aside
          aria-label={t.settings}
          className="settings-drawer flex min-h-0 max-w-[calc(100vw-16px)] flex-col overflow-hidden"
          style={{
            borderColor: "var(--border-default)",
            background: "var(--bg-panel)",
          }}
        >
        <div className="panel-header flex items-center justify-between">
          <span className="flex items-center gap-2">{t.settings} <span className="text-[9px] font-normal text-[var(--text-muted)]">v1.6.0</span>{Object.entries(agentDrafts).some(([agentId, draft]) => {
            const agent = data?.agents.find((candidate) => candidate.id === Number(agentId));
            return agent ? isAgentDraftDirty(agent, draft) : false;
          }) ? <span className="text-[10px] text-amber-300">{t.unsaved}</span> : null}</span>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => void checkProviders()} disabled={busy} className="rounded border border-[var(--border-default)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:border-blue-400 disabled:opacity-50">
              {locale === "ru" ? "Проверить всё" : "Check all"}
            </button>
            <button type="button" onClick={() => setSettingsOpen(false)} className="rounded bg-[#3a3d41] px-2 py-1 text-xs">{t.close}</button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1">
          <nav className="settings-nav w-[190px] shrink-0 overflow-y-auto border-r border-[var(--border-default)] bg-[var(--bg-panel-alt)] p-2">
            <button
              key="keys"
              type="button"
              onClick={() => setSettingsSection("keys")}
              className={"mb-1 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[11px] " + (settingsSection === "keys" ? "bg-[#1b2c4a] text-white" : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]")}
            >
              <span className="text-sm leading-none">🔑</span>
              <span className="leading-tight">{locale === "ru" ? "Модели и ключи" : "Models & keys"}</span>
              <span className="ml-auto rounded-full bg-[#1d4ed8] px-1.5 text-[9px] text-white">{Object.values(data?.settings.apiKeysConfigured ?? {}).filter(Boolean).length}</span>
            </button>
            <button
              key="project"
              type="button"
              onClick={() => setSettingsSection("project")}
              className={"mb-1 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[11px] " + (settingsSection === "project" ? "bg-[#1b2c4a] text-white" : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]")}
            >
              <span className="text-sm leading-none">📁</span>
              <span className="leading-tight">Проект</span>
            </button>
            <button
              key="agents"
              type="button"
              onClick={() => setSettingsSection("agents")}
              className={"mb-1 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[11px] " + (settingsSection === "agents" ? "bg-[#1b2c4a] text-white" : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]")}
            >
              <span className="text-sm leading-none">🤖</span>
              <span className="leading-tight">Агенты</span>
            </button>
            <button
              key="github"
              type="button"
              onClick={() => setSettingsSection("github")}
              className={"mb-1 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[11px] " + (settingsSection === "github" ? "bg-[#1b2c4a] text-white" : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]")}
            >
              <span className="text-sm leading-none">🐙</span>
              <span className="leading-tight">Сеть и доступ</span>
            </button>
            <button
              key="behavior"
              type="button"
              onClick={() => setSettingsSection("behavior")}
              className={"mb-1 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[11px] " + (settingsSection === "behavior" ? "bg-[#1b2c4a] text-white" : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]")}
            >
              <span className="text-sm leading-none">⚙</span>
              <span className="leading-tight">{locale === "ru" ? "Поведение" : "Behaviour"}</span>
            </button>
            <button
              key="about"
              type="button"
              onClick={() => setSettingsSection("about")}
              className={"mb-1 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[11px] " + (settingsSection === "about" ? "bg-[#1b2c4a] text-white" : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]")}
            >
              <span className="text-sm leading-none">ℹ</span>
              <span className="leading-tight">{locale === "ru" ? "О программе" : "About"}</span>
            </button>
          </nav>

<div className="min-h-0 flex-1 overflow-y-auto p-3 pb-10">
          <section id="settings-project" style={{ display: settingsSection === "project" ? undefined : "none" }} className="mb-5 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
            <h3 className="mb-2 text-xs uppercase text-[var(--text-secondary)]">{t.projectFolder}</h3>
            <input
              value={workspaceRootDraft}
              onChange={(e) => setWorkspaceRootDraft(e.target.value)}
              placeholder={t.folderPath}
              className="mb-2 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
            />
            <div className="flex gap-2">
              <button type="button" onClick={() => void connectWorkspaceFolder()} disabled={busy} className="rounded bg-[#0e639c] px-3 py-1 text-xs text-white disabled:opacity-60">
                {t.connectFolder}
              </button>
              <button type="button" onClick={() => void pickWorkspaceFolder()} disabled={busy} className="rounded bg-[#3a3d41] px-3 py-1 text-xs disabled:opacity-60">
                {t.browseFolder}
              </button>
            </div>
            <p className="mt-2 text-[11px] text-[var(--text-secondary)]">{workspaceRootDraft || t.noFile}</p>
          </section>

          <section id="settings-lang" style={{ display: settingsSection === "project" ? undefined : "none" }} className="mb-5">
            <h3 className="mb-2 text-xs uppercase text-[var(--text-secondary)]">{t.lang}</h3>
            <div className="flex gap-2">
              <button type="button" onClick={() => switchLocale("ru")} className={`rounded px-2 py-1 text-sm ${locale === "ru" ? "bg-[#007acc]" : "bg-[var(--bg-panel-alt)]"}`}>🇷🇺</button>
              <button type="button" onClick={() => switchLocale("en")} className={`rounded px-2 py-1 text-sm ${locale === "en" ? "bg-[#007acc]" : "bg-[var(--bg-panel-alt)]"}`}>🇺🇸</button>
            </div>
          </section>

          <section id="settings-import" style={{ display: settingsSection === "project" ? undefined : "none" }} className="mb-5">
            <h3 className="mb-2 text-xs uppercase text-[var(--text-secondary)]">{t.importCode}</h3>
            <p className="mb-2 text-xs text-[var(--text-secondary)]">{t.importHint}</p>
            <input type="file" multiple onChange={onPickImportFiles} className="mb-2 block w-full text-xs" />
            <button type="button" onClick={importOwnFiles} className="rounded bg-[#0e639c] px-3 py-1 text-xs text-white">{t.importBtn}</button>
          </section>

          <section id="settings-keys" style={{ display: settingsSection === "keys" ? undefined : "none" }} className="mb-5">
            <button type="button" onClick={() => setProvidersOpen((open) => !open)} className="mb-2 flex w-full items-center justify-between text-left text-xs uppercase text-[var(--text-secondary)]"><span>{t?.apiKeys}</span><span className="text-sm">{providersOpen ? "▼" : "▶"}</span></button>
            {providersOpen ? <>
            <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer" className="mb-2 inline-block text-xs text-[var(--text-accent)] underline">
              {t.freeOpenRouter}
            </a>
            <p className="mb-2 text-[10px] text-[var(--text-secondary)]">
              {locale === "ru" ? "Ключи сохранены: " : "Keys saved: "}
              <b className="text-emerald-300">
                {PROVIDER_PRESETS.filter((preset) => !["mock", "ollama", "lmstudio", "vllm", "custom"].includes(preset.id) && data?.settings.apiKeysConfigured?.[preset.id]).length}
              </b>{" "}
              / {PROVIDER_PRESETS.filter((preset) => !["mock", "ollama", "lmstudio", "vllm", "custom"].includes(preset.id)).length}
              {" · "}
              {locale === "ru" ? "провайдеров без ключа агенты не смогут ответить." : "agents on providers without a key cannot answer."}
            </p>
            <div className="space-y-3">
              {PROVIDER_PRESETS.filter((p) => p.id !== "mock")?.map((provider) => (
                <div key={provider.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
                  <div className="w-[140px] shrink-0">
                    <p className="text-xs font-semibold text-white">{provider.label}</p>
                    <p className="text-[9px] text-[var(--text-muted)]">{provider.id === "ollama" ? (locale === "ru" ? "локально" : "local") : (locale === "ru" ? "основной" : "primary")}</p>
                    {provider.apiKeyUrl ? (
                      <button
                        type="button"
                        onClick={() => openExternalUrl(provider.apiKeyUrl as string)}
                        className="mt-0.5 text-[9px] text-[var(--text-accent)] underline hover:text-white"
                        title={locale === "ru" ? `Открыть страницу ключей ${provider.label}` : `Open ${provider.label} key page`}
                      >
                        🔑 {locale === "ru" ? "получить ключ" : "get key"}
                      </button>
                    ) : null}
                  </div>
                  <div className="min-w-[160px] flex-1">
                    {provider.id === "ollama" ? (
                      <button type="button" onClick={() => void fetchModels("ollama", provider.baseUrl, undefined, true)} className="rounded border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2 py-1 text-[10px] hover:border-blue-400">
                        {locale === "ru" ? "Проверить Ollama" : "Check Ollama"}{modelOptions["ollama"]?.length ? ` · ${modelOptions["ollama"].length}` : ""}
                      </button>
                    ) : (
                      <input
                        value={apiKeysDraft[provider.id] ?? ""}
                        onChange={(e) => {
                          const value = e.target.value;
                          setApiKeysDraft((prev) => ({ ...prev, [provider.id]: value }));
                          if (value.trim()) setApiKeysToRemove((prev) => ({ ...prev, [provider.id]: false }));
                        }}
                        type="password"
                        autoComplete="off"
                        className="w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                        placeholder={data?.settings.apiKeysConfigured?.[provider.id] ? "••••••••••••••••" : (locale === "ru" ? "Вставьте ключ…" : "Paste key…")}
                      />
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {["ollama", "lmstudio", "vllm"].includes(provider.id) ? (
                      <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[9px] text-emerald-300">{locale === "ru" ? "локально, без ключа" : "local, no key"}</span>
                    ) : (data?.settings.apiKeysConfigured?.[provider.id] || ((apiKeysDraft[provider.id] ?? "").trim() && !apiKeysToRemove[provider.id])) ? (
                      <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[9px] text-emerald-300">🔑 {locale === "ru" ? "ключ есть" : "key present"}</span>
                    ) : (
                      <span className="rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[9px] text-rose-300">🔑 {locale === "ru" ? "нет ключа" : "no key"}</span>
                    )}
                    {providerHealth[provider.id] === "ok" ? (
                      <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[9px] text-emerald-300">{locale === "ru" ? "работает" : "online"}</span>
                    ) : providerHealth[provider.id] === "fail" ? (
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[9px] text-amber-300">{locale === "ru" ? "нет связи" : "unreachable"}</span>
                    ) : providerHealth[provider.id] === "checking" ? (
                      <span className="rounded-full border border-[var(--border-default)] px-2 py-0.5 text-[9px] text-[var(--text-muted)]">{locale === "ru" ? "проверяю…" : "checking…"}</span>
                    ) : null}
                    {provider.id === "deepseek" && (apiKeysDraft[provider.id] ?? "").trim() && !(apiKeysDraft[provider.id] ?? "").trim().startsWith("sk-") ? (
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[9px] text-amber-300">{locale === "ru" ? "ключ DeepSeek начинается с sk-" : "DeepSeek keys start with sk-"}</span>
                    ) : null}
                    {keyChecks[provider.id]?.status === "checking" ? (
                      <span className="rounded-full border border-[var(--border-default)] px-2 py-0.5 text-[9px] text-[var(--text-muted)]">{locale === "ru" ? "проверяю…" : "testing…"}</span>
                    ) : keyChecks[provider.id]?.status === "ok" ? (
                      <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[9px] text-emerald-300">{keyChecks[provider.id].message}</span>
                    ) : keyChecks[provider.id]?.status === "fail" ? (
                      <span className="max-w-[240px] truncate rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[9px] text-rose-300" title={keyChecks[provider.id].message}>{keyChecks[provider.id].message}</span>
                    ) : null}
                    {data?.settings.apiKeysConfigured?.[provider.id] || (apiKeysDraft[provider.id] ?? "").trim() ? (
                      <button
                        type="button"
                        onClick={() => void testProviderKey(provider.id)}
                        disabled={keyChecks[provider.id]?.status === "checking"}
                        className="rounded border border-[var(--border-default)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:border-blue-400 disabled:opacity-50"
                      >
                        {locale === "ru" ? "Проверить" : "Test"}
                      </button>
                    ) : null}
                    {data?.settings.apiKeysConfigured?.[provider.id] ? (
                      <button type="button" onClick={() => { setApiKeysDraft((prev) => ({ ...prev, [provider.id]: "" })); setApiKeysToRemove((prev) => ({ ...prev, [provider.id]: true })); }} className="rounded border border-[var(--border-default)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:border-blue-400">
                        {locale === "ru" ? "Заменить" : "Replace"}
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-3 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
              <p className="mb-2 text-xs font-semibold text-white">{t.github}</p>
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                {t?.githubToken}
                <input
                  value={githubTokenDraft}
                  onChange={(e) => {
                    setGithubTokenDraft(e.target.value);
                    if (e.target.value.trim()) setRemoveGithubToken(false);
                  }}
                  type="password"
                  autoComplete="off"
                  placeholder={data?.settings.githubTokenConfigured ? "GitHub token сохранён локально" : ""}
                  className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                />
              </label>
              {data?.settings.githubTokenConfigured ? (
                <button type="button" onClick={() => { setGithubTokenDraft(""); setRemoveGithubToken(true); }} className="mb-1 rounded border border-red-500/40 px-2 py-1 text-[10px] text-red-300 hover:border-red-400">
                  {locale === "ru" ? "Удалить сохранённый GitHub-токен" : "Remove saved GitHub token"}
                </button>
              ) : null}
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                {t?.githubRepo}
                <input
                  value={githubRepoDraft}
                  onChange={(e) => setGithubRepoDraft(e.target.value)}
                  className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                  placeholder="username/repository"
                />
              </label>
              <label className="mt-2 flex items-center gap-2 text-xs text-[#c6ced8]">
                <input
                  type="checkbox"
                  checked={githubAutoPushDraft}
                  onChange={(e) => setGithubAutoPushDraft(e.target.checked)}
                />
                {t.githubAutoPush}
              </label>



              <div className="mt-2">
                <p className="text-xs text-[var(--text-secondary)]">{locale === "ru" ? "Мобильный доступ (токен)" : "Mobile access token"}</p>
                <div className="flex gap-2 mt-1">
                  <input value={mobileTokenDraft} onChange={(e) => setMobileTokenDraft(e.target.value)} placeholder={locale === "ru" ? "Оставьте пустым чтобы отключить" : "Leave empty to disable"} className="flex-1 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
                {mobileTokenDraft ? <span className="text-[10px] self-center truncate max-w-[240px]" style={{ color: "var(--text-accent)" }}>🌐 http://IP-ПК:{appPort}/mobile?token={mobileTokenDraft}</span> : null}
              </div>
              <div className="mt-3 border-t border-[#2d2d30] pt-3">
                <div>
                  <button
                    type="button"
                    onClick={() => void toggleTunnel()}
                    disabled={localtunnelLoading}
                    className="rounded border border-[var(--border-default)] px-2 py-1 text-[11px] hover:border-blue-400 disabled:opacity-50"
                  >
                    {localtunnelLoading ? (locale === "ru" ? "Поднимаю…" : "Starting…") : localtunnelUrl ? (locale === "ru" ? "Выключить туннель" : "Stop tunnel") : (locale === "ru" ? "Включить внешний доступ" : "Start tunnel")}
                  </button>
                  {localtunnelUrl ? (
                    <p className="mt-1 break-all text-[10px] text-emerald-300">{localtunnelUrl}</p>
                  ) : (
                    <p className="mt-1 text-[10px] text-[var(--text-muted)]">{locale === "ru" ? "Открывает доступ из интернета через localtunnel. Каждый API-запрос требует токен доступа." : "Exposes the app through localtunnel. Every API call requires the access token."}</p>
                  )}
                </div>
                {localtunnelUrl ? (() => {
                  const mobileUrl = `${localtunnelUrl}/mobile${mobileTokenDraft ? `?token=${encodeURIComponent(mobileTokenDraft)}` : ""}`;
                  return (
                    <div className="mt-2">
                      <div className="flex items-center gap-2 rounded bg-[#1e3323] p-2 text-xs">
                        <span className="text-[#6a9955]">🟢 {locale === "ru" ? "Активен" : "Active"}</span>
                        <a href={mobileUrl} target="_blank" rel="noopener noreferrer" className="truncate text-[var(--text-accent)] underline">{mobileUrl}</a>
                        <button type="button" onClick={() => { void copyTextToClipboard(mobileUrl).then((ok) => { if (ok) setStatus(locale === "ru" ? "Ссылка скопирована" : "Link copied"); }); }} className="whitespace-nowrap text-[10px] text-[var(--text-secondary)] hover:text-white">{locale === "ru" ? "Копировать" : "Copy"}</button>
                      </div>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/qrcode?url=${encodeURIComponent(mobileUrl)}`} alt="QR code" className="mt-2 h-[140px] w-[140px] rounded border border-[#2d2d30]" />
                    </div>
                  );
                })() : <p className="mt-2 text-[10px] text-[var(--text-secondary)]">{locale === "ru" ? "Без регистрации, токенов и VPN." : "No registration, tokens, or VPN required."}</p>}
              </div>
              </div>
            </div>

            <div className="mt-3 rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                {locale === "ru" ? "Резервные модели (fallback)" : "Fallback models"}
              </p>
              <div className="mb-1 flex flex-wrap gap-1">
                {(fallbackModelsDraft.trim() ? fallbackModelsDraft.split(/[\r?\n,]/).map((value) => value.trim()).filter(Boolean) : ["openai/gpt-4o-mini", "anthropic/claude-3.5-haiku"]).map((model) => (
                  <span key={model} className="flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2 py-0.5 text-[10px]">
                    {model}
                    {fallbackModelsDraft.length > 0 ? (
                      <button type="button" onClick={() => setFallbackModelsDraft(fallbackModelsDraft.split(/[\r?\n,]/).map((value) => value.trim()).filter((value) => value && value !== model).join("\n"))} className="text-[var(--text-muted)] hover:text-rose-300" title={locale === "ru" ? "Убрать" : "Remove"}>✕</button>
                    ) : null}
                  </span>
                ))}
              </div>
              <div className="flex gap-1">
                <input
                  value={fallbackModelInput}
                  onChange={(event) => setFallbackModelInput(event.target.value)}
                  placeholder={locale === "ru" ? "например, google/gemini-2.0-flash" : "e.g. google/gemini-2.0-flash"}
                  className="min-w-0 flex-1 rounded border border-[var(--border-input)] bg-[var(--bg-app)] px-2 py-1 text-[11px]"
                />
                <button
                  type="button"
                  onClick={() => {
                    const value = fallbackModelInput.trim();
                    if (!value) return;
                    setFallbackModelsDraft(fallbackModelsDraft.trim() ? `${fallbackModelsDraft.trim()}\n${value}` : value);
                    setFallbackModelInput("");
                  }}
                  className="rounded border border-[var(--border-default)] px-2 py-1 text-[10px] hover:border-blue-400"
                >
                  {locale === "ru" ? "+ добавить" : "+ add"}
                </button>
              </div>
              <p className="mt-1 text-[10px] text-[var(--text-muted)]">
                {locale === "ru" ? "Включается при 403, 404, 429, 5xx и таймауте — пайплайн не встаёт." : "Kicks in on 403, 404, 429, 5xx and timeouts, so the pipeline never stalls."}
              </p>
            </div>

            <button type="button" onClick={saveApiKeys} disabled={busy || !settingsDirty} className="mt-2 rounded bg-[#0e639c] px-3 py-1 text-xs text-white disabled:bg-[#3a3d41] disabled:text-[#777]">{t.saveKeys}</button>
            </> : null}
          </section>

          <section id="settings-behavior" style={{ display: (settingsSection === "behavior" || settingsSection === "keys") ? undefined : "none" }} className="mb-5">
            <h3 className="mb-2 text-[10px] uppercase tracking-wide text-[var(--text-muted)]">
              {locale === "ru" ? "Поведение пайплайна" : "Pipeline behaviour"}
            </h3>
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] px-3">
              <div key="auto" className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] py-2 last:border-0">
                <div>
                  <p className="text-[12px] text-[var(--text-primary)]">{locale === "ru" ? "AUTO-режим" : "AUTO mode"}</p>
                  <p className="text-[10px] text-[var(--text-muted)]">{locale === "ru" ? "Оркестратор применяет патчи и запускает проверки сам" : "The orchestrator applies patches and runs checks on its own"}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setAutoApproveDraft(!autoApproveDraft)}
                  className={"relative h-6 w-11 shrink-0 rounded-full transition " + (autoApproveDraft ? "bg-[#2563eb]" : "bg-[#334155]")}
                  aria-pressed={autoApproveDraft}
                >
                  <span className={"absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all " + (autoApproveDraft ? "left-[22px]" : "left-0.5")} />
                </button>
              </div>
              <div key="team" className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] py-2 last:border-0">
                <div>
                  <p className="text-[12px] text-[var(--text-primary)]">{locale === "ru" ? "Team mode" : "Team mode"}</p>
                  <p className="text-[10px] text-[var(--text-muted)]">{locale === "ru" ? "Агенты пишут в своих зонах: UI/UX — компоненты, архитектор — api/lib, тестер — тесты" : "Each agent writes in its own zone: UI/UX components, architect api/lib, tester tests"}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setTeamModeDraft(!teamModeDraft)}
                  className={"relative h-6 w-11 shrink-0 rounded-full transition " + (teamModeDraft ? "bg-[#2563eb]" : "bg-[#334155]")}
                  aria-pressed={teamModeDraft}
                >
                  <span className={"absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all " + (teamModeDraft ? "left-[22px]" : "left-0.5")} />
                </button>
              </div>
              <div key="per-project-agents" className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] py-2 last:border-0">
                <div>
                  <p className="text-[12px] text-[var(--text-primary)]">{locale === "ru" ? "Команда агентов на проект" : "Per-project agent team"}</p>
                  <p className="text-[10px] text-[var(--text-muted)]">{locale === "ru" ? "У каждого проекта своя команда ролей и моделей. Новый проект спросит, кого назначить. Выкл — одна общая команда на все проекты." : "Each project has its own team of roles and models. A new project asks whom to assign. Off — one shared team for all projects."}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setPerProjectAgentsDraft(!perProjectAgentsDraft)}
                  className={"relative h-6 w-11 shrink-0 rounded-full transition " + (perProjectAgentsDraft ? "bg-[#2563eb]" : "bg-[#334155]")}
                  aria-pressed={perProjectAgentsDraft}
                >
                  <span className={"absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all " + (perProjectAgentsDraft ? "left-[22px]" : "left-0.5")} />
                </button>
              </div>
            </div>
            <h3 className="mb-2 mt-4 text-[10px] uppercase tracking-wide text-[var(--text-muted)]">
              {locale === "ru" ? "Решение" : "Decision"}
            </h3>
            <div className="flex gap-1">
              <button type="button" onClick={() => setDecisionModeDraft("lead")} className={"rounded-full px-3 py-1 text-[11px] " + (decisionModeDraft === "lead" ? "bg-[#1d4ed8] text-white" : "border border-[var(--border-default)] text-[var(--text-secondary)]")}>
                {locale === "ru" ? "Решает Главный" : "The Lead decides"}
              </button>
              <button type="button" onClick={() => setDecisionModeDraft("vote")} className={"rounded-full px-3 py-1 text-[11px] " + (decisionModeDraft === "vote" ? "bg-[#1d4ed8] text-white" : "border border-[var(--border-default)] text-[var(--text-secondary)]")}>
                {locale === "ru" ? "Голосование команды" : "Team vote"}
              </button>
            </div>
            <p className="mt-1 text-[10px] text-[var(--text-muted)]">
              {locale === "ru" ? "При голосовании Фома может поставить блокер — Главный обязан ответить по пунктам." : "In a vote the skeptic can block, and the Lead must answer each point."}
            </p>
          </section>

          <section id="settings-about" style={{ display: settingsSection === "about" ? undefined : "none" }} className="mb-5">
            <h3 className="mb-2 text-[10px] uppercase tracking-wide text-[var(--text-muted)]">
              {locale === "ru" ? "О программе" : "About"}
            </h3>
            <div className="space-y-1 rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-[11px] text-[var(--text-secondary)]">
              <p className="text-[13px] font-semibold text-white">Multi-Agent Code Studio <span className="text-[10px] font-normal text-[var(--text-muted)]">v1.6.0</span></p>
              <p>{locale === "ru" ? "Мультиагентная мини-IDE: команда агентов обсуждает задачу, оркестратор пишет код и прогоняет проверки." : "A multi-agent mini IDE: the team discusses the task, the orchestrator writes code and runs checks."}</p>
              <p>{locale === "ru" ? "Ключи провайдеров хранятся только на этом компьютере, в зашифрованном виде (AES-256-GCM). Наружу уходят только запросы к выбранному провайдеру." : "Provider keys stay on this machine, encrypted (AES-256-GCM). Only requests to the provider you chose leave the app."}</p>
              <p className="pt-1 text-[10px] text-[var(--text-muted)]">{locale === "ru" ? "Палитра команд — Ctrl+K · Как начать — 🎓 в шапке" : "Command palette — Ctrl+K · Getting started — 🎓 in the header"}</p>
            </div>
          </section>

          <section id="settings-github" style={{ display: settingsSection === "github" ? undefined : "none" }} className="mb-5 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold">{locale === "ru" ? "Live Preview проекта" : "Project Live Preview"}</p>
                <p className="text-[10px] text-[var(--text-secondary)]">{previewUrl || `${previewCommandDraft} · :${previewPortDraft}`}</p>
              </div>
              <button type="button" onClick={() => setPreviewOpen(true)} className="rounded bg-[#3a3d41] px-2 py-1 text-xs">👁️ {locale === "ru" ? "Открыть" : "Open"}</button>
            </div>
            <div className="mt-2 flex gap-2">
              <input value={previewCommandDraft} onChange={(e) => setPreviewCommandDraft(e.target.value)} className="min-w-0 flex-1 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" placeholder="npm run dev" />
              <input type="number" min={1} max={65535} value={previewPortDraft} onChange={(e) => setPreviewPortDraft(Number(e.target.value) || 4173)} className="w-20 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
            </div>
          </section>

          <section id="settings-mobile" style={{ display: settingsSection === "github" ? undefined : "none" }} className="mb-5 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold">{locale === "ru" ? "Пресет проекта" : "Project preset"}</p>
                <p className="text-[10px] text-[var(--text-secondary)]">{data?.settings.projectTemplate || (locale === "ru" ? "Не выбран" : "Not selected")}</p>
              </div>
              <button type="button" onClick={() => setTemplateOpen(true)} className="rounded bg-[#0e639c] px-2 py-1 text-xs text-white">⚡ {locale === "ru" ? "Выбрать" : "Choose"}</button>
            </div>
          </section>

          <section id="settings-preview" style={{ display: settingsSection === "github" ? undefined : "none" }} className="mb-5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs uppercase text-[var(--text-secondary)]">{locale === "ru" ? "Кастомные провайдеры" : "Custom providers"}</span>
              <button type="button" onClick={() => setCustomProviderForm({ id: null, providerId: "", name: "", baseUrl: "", apiKey: "", models: [{ id: "", name: "" }], headers: [] })} className="rounded bg-[#0e639c] px-2 py-1 text-[10px] text-white">
                {locale === "ru" ? "+ Добавить провайдер" : "+ Add provider"}
              </button>
            </div>
            <p className="mb-2 text-[10px] text-[var(--text-secondary)]">
              {locale === "ru"
                ? "Любой OpenAI-совместимый сервис (/v1): свой Base URL, ключ, модели и заголовки. Модели появятся в селекторах агентов."
                : "Any OpenAI-compatible service (/v1): your Base URL, key, models and headers. Models appear in the agent selectors."}
            </p>
            <div className="space-y-1">
              {(data?.customProviders ?? []).map((cp) => (
                <div key={cp.id} className="flex items-center justify-between gap-2 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-white">{cp.name}{cp.apiKeyConfigured ? "" : " ⚠️"}</p>
                    <p className="truncate text-[10px] text-[var(--text-secondary)]">
                      {cp.providerId} · {cp.baseUrl} · {(cp.models ?? []).length} мод. · {(cp.headers ?? []).length} заголовков
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button type="button" onClick={() => editCustomProvider(cp.id)} className="rounded bg-[#3a3d41] px-2 py-1 text-[10px] text-white">{locale === "ru" ? "Изменить" : "Edit"}</button>
                    <button type="button" onClick={() => void removeCustomProvider(cp.id)} className="rounded border border-red-500/40 px-2 py-1 text-[10px] text-red-300 hover:border-red-400">{locale === "ru" ? "Удалить" : "Delete"}</button>
                  </div>
                </div>
              ))}
              {(data?.customProviders ?? []).length === 0 ? (
                <p className="text-[10px] text-[var(--text-secondary)]">{locale === "ru" ? "Пока нет ни одного кастомного провайдера." : "No custom providers yet."}</p>
              ) : null}
            </div>
          </section>

          {customProviderForm ? (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setCustomProviderForm(null)}>
              <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">
                    {customProviderForm.id ? (locale === "ru" ? "Изменить провайдера" : "Edit provider") : (locale === "ru" ? "Новый кастомный провайдер" : "New custom provider")}
                  </h3>
                  <button type="button" onClick={() => setCustomProviderForm(null)} className="rounded px-2 text-sm text-[var(--text-secondary)] hover:text-white">✕</button>
                </div>

                <label className="mb-2 block text-[11px] text-[var(--text-secondary)]">
                  ID провайдера
                  <input
                    value={customProviderForm.providerId}
                    onChange={(e) => setCustomProviderForm({ ...customProviderForm, providerId: e.target.value })}
                    placeholder="myprovider"
                    className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                  />
                  <span className="mt-0.5 block text-[10px]">{locale === "ru" ? "Строчные буквы, цифры, дефисы или подчёркивания" : "Lowercase letters, digits, hyphens or underscores"}</span>
                </label>

                <label className="mb-2 block text-[11px] text-[var(--text-secondary)]">
                  {locale === "ru" ? "Отображаемое имя" : "Display name"}
                  <input
                    value={customProviderForm.name}
                    onChange={(e) => setCustomProviderForm({ ...customProviderForm, name: e.target.value })}
                    placeholder={locale === "ru" ? "Мой ИИ-провайдер" : "My AI provider"}
                    className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                  />
                </label>

                <label className="mb-2 block text-[11px] text-[var(--text-secondary)]">
                  {locale === "ru" ? "Базовый URL" : "Base URL"}
                  <input
                    value={customProviderForm.baseUrl}
                    onChange={(e) => setCustomProviderForm({ ...customProviderForm, baseUrl: e.target.value })}
                    placeholder="https://api.myprovider.com/v1"
                    className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                  />
                </label>

                <label className="mb-2 block text-[11px] text-[var(--text-secondary)]">
                  {locale === "ru" ? "Ключ API" : "API key"}
                  <input
                    type="password"
                    autoComplete="off"
                    value={customProviderForm.apiKey}
                    onChange={(e) => setCustomProviderForm({ ...customProviderForm, apiKey: e.target.value })}
                    placeholder={customProviderForm.id ? (locale === "ru" ? "Ключ сохранён (введите новый для замены)" : "Key saved (type a new one to replace)") : "sk-..."}
                    className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                  />
                  <span className="mt-0.5 block text-[10px]">{locale === "ru" ? "Необязательно. Оставьте пустым, если управляете авторизацией через заголовки" : "Optional. Leave empty if you manage auth via headers"}</span>
                </label>

                <div className="mb-2">
                  <p className="mb-1 text-[11px] text-[var(--text-secondary)]">{locale === "ru" ? "Модели" : "Models"}</p>
                  {customProviderForm.models.map((model, index) => (
                    <div key={`cp-model-${index}`} className="mb-1 flex items-center gap-1">
                      <input
                        value={model.id}
                        onChange={(e) => setCustomProviderForm({ ...customProviderForm, models: customProviderForm.models.map((m, i) => i === index ? { ...m, id: e.target.value } : m) })}
                        placeholder="glm-5.2:free"
                        className="min-w-0 flex-1 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                      />
                      <input
                        value={model.name}
                        onChange={(e) => setCustomProviderForm({ ...customProviderForm, models: customProviderForm.models.map((m, i) => i === index ? { ...m, name: e.target.value } : m) })}
                        placeholder={locale === "ru" ? "Отображаемое имя" : "Display name"}
                        className="min-w-0 flex-1 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                      />
                      <button type="button" onClick={() => setCustomProviderForm({ ...customProviderForm, models: customProviderForm.models.filter((_, i) => i !== index) })} className="rounded px-1.5 py-1 text-xs text-red-300 hover:bg-red-500/10" title={locale === "ru" ? "Удалить модель" : "Remove model"}>🗑</button>
                    </div>
                  ))}
                  <button type="button" onClick={() => setCustomProviderForm({ ...customProviderForm, models: [...customProviderForm.models, { id: "", name: "" }] })} className="rounded border border-[var(--border-default)] px-2 py-1 text-[10px] hover:border-blue-400">
                    {locale === "ru" ? "+ Добавить модель" : "+ Add model"}
                  </button>
                </div>

                <div className="mb-3">
                  <p className="mb-1 text-[11px] text-[var(--text-secondary)]">{locale === "ru" ? "Заголовки" : "Headers"}</p>
                  {customProviderForm.headers.map((header, index) => (
                    <div key={`cp-header-${index}`} className="mb-1 flex items-center gap-1">
                      <input
                        value={header.name}
                        onChange={(e) => setCustomProviderForm({ ...customProviderForm, headers: customProviderForm.headers.map((h, i) => i === index ? { ...h, name: e.target.value } : h) })}
                        placeholder="Header-Name"
                        className="min-w-0 flex-1 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                      />
                      <input
                        value={header.value}
                        onChange={(e) => setCustomProviderForm({ ...customProviderForm, headers: customProviderForm.headers.map((h, i) => i === index ? { ...h, value: e.target.value } : h) })}
                        placeholder={locale === "ru" ? "значение" : "value"}
                        className="min-w-0 flex-1 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                      />
                      <button type="button" onClick={() => setCustomProviderForm({ ...customProviderForm, headers: customProviderForm.headers.filter((_, i) => i !== index) })} className="rounded px-1.5 py-1 text-xs text-red-300 hover:bg-red-500/10" title={locale === "ru" ? "Удалить заголовок" : "Remove header"}>🗑</button>
                    </div>
                  ))}
                  <button type="button" onClick={() => setCustomProviderForm({ ...customProviderForm, headers: [...customProviderForm.headers, { name: "", value: "" }] })} className="rounded border border-[var(--border-default)] px-2 py-1 text-[10px] hover:border-blue-400">
                    {locale === "ru" ? "+ Добавить заголовок" : "+ Add header"}
                  </button>
                </div>

                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setCustomProviderForm(null)} className="rounded border border-[var(--border-default)] px-3 py-1.5 text-xs">{locale === "ru" ? "Отмена" : "Cancel"}</button>
                  <button
                    type="button"
                    onClick={() => void saveCustomProvider()}
                    disabled={busy || !customProviderForm.name.trim() || !customProviderForm.baseUrl.trim()}
                    className="rounded bg-[#0e639c] px-3 py-1.5 text-xs text-white disabled:bg-[#3a3d41] disabled:text-[#777]"
                  >
                    {locale === "ru" ? "Отправить" : "Submit"}
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          <section id="settings-telegram" style={{ display: settingsSection === "github" ? undefined : "none" }} className="mb-5 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
            <p className="mb-2 text-xs font-semibold">Telegram</p>
            <label className="mb-2 block text-[11px] text-[var(--text-secondary)]">Telegram Bot Token
              <input value={telegramTokenDraft} onChange={(e) => { setTelegramTokenDraft(e.target.value); if (e.target.value.trim()) setRemoveTelegramToken(false); }} type="password" autoComplete="off" placeholder={data?.settings.telegramTokenConfigured ? "Telegram token сохранён локально" : "123456:ABC..."} className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
            </label>
            {data?.settings.telegramTokenConfigured ? (
              <button type="button" onClick={() => { setTelegramTokenDraft(""); setRemoveTelegramToken(true); }} className="mb-2 rounded border border-red-500/40 px-2 py-1 text-[10px] text-red-300 hover:border-red-400">
                {locale === "ru" ? "Удалить сохранённый Telegram-токен" : "Remove saved Telegram token"}
              </button>
            ) : null}
            <label className="mb-2 block text-[11px] text-[var(--text-secondary)]">Telegram Chat ID
              <input value={telegramChatIdDraft} onChange={(e) => setTelegramChatIdDraft(e.target.value)} placeholder="-100..." className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
            </label>
            <button type="button" onClick={() => void testTelegram()} disabled={telegramTesting || !telegramChatIdDraft.trim()} className="rounded bg-[#229ed9] px-3 py-1 text-xs text-white disabled:opacity-50">{telegramTesting ? "..." : (locale === "ru" ? "Проверить связь" : "Test connection")}</button>
            <p className="mt-2 text-[10px] text-[var(--text-secondary)]">{locale === "ru" ? "1) @BotFather → /newbot → скопируйте токен. 2) Напишите боту /start — он пришлёт chat id. 3) Сохраните настройки и нажмите «Проверить связь». Команды с телефона: /status, /task <текст>, /stop, /log." : "1) @BotFather → /newbot → copy the token. 2) Send /start to the bot — it replies with your chat id. 3) Save settings and press Test connection. Phone commands: /status, /task <text>, /stop, /log."}</p>
          </section>

          <section id="settings-fallback" style={{ display: (settingsSection === "behavior" || settingsSection === "keys") ? undefined : "none" }} className="mb-5 rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
            <p className="mb-2 text-xs font-semibold">{locale === "ru" ? "Fallback Chain моделей" : "Fallback model chain"}</p>
            <textarea value={fallbackModelsDraft} onChange={(e) => setFallbackModelsDraft(e.target.value)} placeholder={locale === "ru" ? "По одной модели на строку\nнапример: gpt-4o-mini\nclaude-3-5-haiku" : "One model per line\ne.g. gpt-4o-mini\nclaude-3-5-haiku"} className="min-h-16 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
            <p className="mt-1 text-[10px] text-[var(--text-secondary)]">{locale === "ru" ? "Используется при 403, 429, 5xx и timeout." : "Used for 403, 429, 5xx and timeouts."}</p>
          </section>

          <section id="settings-agents" style={{ display: settingsSection === "agents" ? undefined : "none" }} className="mb-5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs uppercase text-[var(--text-secondary)]">{locale === "ru" ? "ЭКСПОРТ / ИМПОРТ" : "EXPORT / IMPORT"}</span>
              <div className="flex gap-2">
                <button type="button" onClick={exportAgents} className="rounded bg-[#3a3d41] px-2 py-1 text-xs text-white">{t.exportAgents}</button>
                <label className="cursor-pointer rounded bg-[#3a3d41] px-2 py-1 text-xs text-white">
                  {t.importAgents}
                  <input type="file" accept=".json" className="hidden" onChange={importAgentsFromFile} />
                </label>
              </div>
            </div>
            <p className="text-[10px] text-[var(--text-secondary)]">{t.importAgentsDesc}</p>
            <button type="button" onClick={() => void clearAgentMemoryCache()} disabled={busy} className="mt-2 rounded border border-[var(--border-default)] bg-[var(--bg-panel-alt)] px-2 py-1 text-xs text-amber-200 hover:border-amber-400 disabled:opacity-50">
              {locale === "ru" ? "Очистить кэш памяти агентов" : "Clear agent memory cache"}
            </button>
          </section>

          <section>
            <button type="button" onClick={() => setAgentsOpen((open) => !open)} className="mb-2 flex w-full items-center justify-between text-left text-xs uppercase text-[var(--text-secondary)]"><span>{t.agents}</span><span className="text-sm">{agentsOpen ? "▼" : "▶"}</span></button>
            {agentsOpen ? <div className="space-y-2">
              {sortAgents(data?.agents ?? [])?.map((agent) => {
                const draft =
                  agentDrafts[agent.id] ??
                  ({
                    name: agent.name,
                    provider: agent.provider,
                    baseUrl: agent.baseUrl,
                    model: agent.model,
                    role: agent.role,
                    description: agent.description,
                    skill: agent.skill,
                    systemPrompt: agent.systemPrompt,
                    color: agent.color ?? ROLE_COLORS[agent.role] ?? "#4fc1ff",
                    manualModel: false,
                  } as AgentDraft);

                const isMain = agent.role === "main";
                const draftDirty = isAgentDraftDirty(agent, draft);

                return (
                  <article key={agent.id} className="rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                    <div className="mb-1 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="inline-block h-3 w-3 shrink-0 rounded-full border border-[#555]" style={{ backgroundColor: draft.color || ROLE_COLORS[agent.role] || "#4fc1ff" }} />
                        <div>
                          <span className="text-sm">{draft.name || agent.name}</span>
                          <p className="text-[10px] text-[var(--text-accent)]">{providerModelLabel(draft.provider, draft.model)}</p>
                        </div>
                      </div>
                      <span className="text-[10px] text-[var(--text-secondary)]">{draftDirty ? t.unsaved : roleLabel(agent.role)}</span>
                    </div>

                    <select
                      value={draft.provider}
                      onChange={(e) => {
                        const selection = providerSelection(e.target.value);
                        setAgentDrafts((prev) => ({
                          ...prev,
                          [agent.id]: { ...draft, ...selection },
                        }));
                        void fetchModels(selection.provider, selection.baseUrl, apiKeysDraft[selection.provider]);
                      }}
                      className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                    >
                      {PROVIDER_PRESETS?.map((preset) => (
                        <option key={preset.id} value={preset.id}>{preset.label}{!["mock", "ollama", "lmstudio", "vllm"].includes(preset.id) && !data?.settings.apiKeysConfigured?.[preset.id] ? (locale === "ru" ? " — нет ключа" : " — no key") : ""}</option>
                      ))}
                      {(data?.customProviders ?? []).length > 0 && (
                        <optgroup label={locale === "ru" ? "Кастомные" : "Custom"}>
                          {(data?.customProviders ?? []).map((cp) => (
                            <option key={`custom:${cp.id}`} value={`custom:${cp.id}`}>{cp.name}</option>
                          ))}
                        </optgroup>
                      )}
                    </select>

                    {getProviderPreset(draft.provider).apiKeyUrl ? (
                      <button type="button" onClick={() => openExternalUrl(getProviderPreset(draft.provider).apiKeyUrl as string)} className="mb-1 text-[9px] text-[var(--text-accent)] underline hover:text-white">
                        🔑 {locale === "ru" ? `получить ключ ${getProviderPreset(draft.provider).label}` : `get ${getProviderPreset(draft.provider).label} key`}
                      </button>
                    ) : null}
                    <input value={draft.baseUrl} onChange={(e) => setAgentDrafts((prev) => ({ ...prev, [agent.id]: { ...draft, baseUrl: e.target.value } }))} placeholder={t.baseUrl} className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />

                    <input
                      type="password"
                      autoComplete="off"
                      value={agentKeyDrafts[agent.id] ?? ""}
                      onChange={(e) => setAgentKeyDrafts((prev) => ({ ...prev, [agent.id]: e.target.value }))}
                      placeholder={agent.apiKeyConfigured ? (locale === "ru" ? "Ключ агента сохранён (введите новый для замены)" : "Agent key saved (type a new one to replace)") : (locale === "ru" ? "Используется глобальный ключ провайдера" : "Using the provider's global key")}
                      className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                    />

                    {agent.apiKeyConfigured ? (
                      <div className="mb-1 flex items-center gap-1">
                        <span
                          className="rounded bg-[#a12828] px-1.5 py-0.5 text-[9px] font-semibold text-white"
                          title={locale === "ru" ? "Собственный ключ агента перекрывает ключ провайдера. Ошибка 401 чаще всего из-за него." : "The agent key overrides the provider key. A 401 is usually caused by it."}
                        >
                          {locale === "ru" ? "свой ключ" : "own key"}
                        </span>
                        <button
                          type="button"
                          onClick={() => void resetAgentKey(agent.id)}
                          className="rounded border border-[var(--border-default)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          title={locale === "ru" ? "Удалить собственный ключ и использовать ключ провайдера" : "Remove the agent key and use the provider key"}
                        >
                          {locale === "ru" ? "↩ использовать ключ провайдера" : "↩ use provider key"}
                        </button>
                      </div>
                    ) : null}

                    <div className="mb-1 grid grid-cols-[1fr_1fr_auto] gap-1">
                      <select
                        value={draft.manualModel ? "__manual__" : draft.model}
                        onChange={(e) => {
                          if (e.target.value === "__manual__") {
                            setAgentDrafts((prev) => ({ ...prev, [agent.id]: { ...draft, manualModel: true } }));
                          } else {
                            setAgentDrafts((prev) => ({ ...prev, [agent.id]: { ...draft, model: e.target.value, manualModel: false, reasoningEffort: supportsReasoning(e.target.value) ? draft.reasoningEffort ?? "auto" : "auto" } }));
                          }
                        }}
                        className="min-w-0 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                        title={locale === "ru" ? "Список моделей провайдера" : "Provider model list"}
                      >
                        {draft.provider.startsWith("custom:")
                          ? (data?.customProviders.find((cp) => `custom:${cp.id}` === draft.provider)?.models ?? [])
                              .filter((m) => `${m.name} ${m.id}`.toLowerCase().includes((modelSearch[`agent-${agent.id}`] ?? "").toLowerCase()))
                              .map((m) => (
                                <option key={m.id} value={m.id}>{m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id}</option>
                              ))
                          : (modelOptions[draft.provider] ?? getProviderPreset(draft.provider).fallbackModels).filter((model) => model.toLowerCase().includes((modelSearch[`agent-${agent.id}`] ?? "").toLowerCase())).map((model) => (
                              <option key={model} value={model}>{model}</option>
                            ))}
                        {draft.model && !(modelOptions[draft.provider] ?? []).includes(draft.model) && !(draft.provider.startsWith("custom:") && (data?.customProviders.find((cp) => `custom:${cp.id}` === draft.provider)?.models ?? []).some((m) => m.id === draft.model)) ? <option value={draft.model}>{draft.model}</option> : null}
                        <option value="__manual__">{t.manualModel}</option>
                      </select>
                      <input
                        value={draft.manualModel ? draft.model : ""}
                        onChange={(e) => setAgentDrafts((prev) => ({ ...prev, [agent.id]: { ...draft, model: e.target.value, manualModel: true, reasoningEffort: supportsReasoning(e.target.value) ? draft.reasoningEffort ?? "auto" : "auto" } }))}
                        placeholder={locale === "ru" ? "своя модель" : "custom model"}
                        className="min-w-0 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                        title={locale === "ru" ? "Ввести название вручную" : "Type the model name"}
                      />
                      <button
                        type="button"
                        onClick={() => void fetchModels(draft.provider, draft.baseUrl, apiKeysDraft[draft.provider], true)}
                        disabled={Boolean(modelsLoading[draft.provider])}
                        className="whitespace-nowrap rounded border border-[#2d6cdf] bg-[#1d4ed8] px-2 py-1 text-xs text-white hover:bg-[#2563eb] disabled:opacity-60"
                      >
                        {modelsLoading[draft.provider] ? (locale === "ru" ? "Обновляю…" : "Loading…") : (locale === "ru" ? "⟳ Обновить" : "⟳ Refresh")}
                      </button>
                    </div>
                    <input value={modelSearch[`agent-${agent.id}`] ?? ""} onChange={(e) => setModelSearch((prev) => ({ ...prev, [`agent-${agent.id}`]: e.target.value }))} placeholder={locale === "ru" ? "Фильтр по названию: free, coder, qwen…" : "Filter models: free, coder, qwen…"} className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-[10px]" />
                    <div className="mb-1 flex items-center gap-1">
                      <span className="text-[10px] text-[var(--text-secondary)]">{locale === "ru" ? "Усилие:" : "Effort:"}</span>
                      <select
                        value={normalizeEffort(draft.reasoningEffort)}
                        onChange={(e) => setAgentDrafts((prev) => ({ ...prev, [agent.id]: { ...draft, reasoningEffort: e.target.value } }))}
                        disabled={!supportsReasoning(draft.model)}
                        title={supportsReasoning(draft.model)
                          ? (locale === "ru" ? "Глубина рассуждений модели" : "Model reasoning depth")
                          : (locale === "ru" ? "Модель не поддерживает рассуждения — только авто" : "This model has no reasoning mode")}
                        className="rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-[10px] disabled:opacity-50"
                      >
                        {REASONING_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>{locale === "ru" ? option.ru : option.en}</option>
                        ))}
                      </select>
                      <span className="text-[10px] text-[var(--text-muted)]">
                        {supportsReasoning(draft.model)
                          ? (effortForRequest(normalizeEffort(draft.reasoningEffort), draft.model) ? "→ " + effortForRequest(normalizeEffort(draft.reasoningEffort), draft.model) : (locale === "ru" ? "по умолчанию провайдера" : "provider default"))
                          : (locale === "ru" ? "недоступно для этой модели" : "not available")}
                      </span>
                    </div>

                    <select value={draft.role} onChange={(e) => {
                      setAgentDrafts((prev) => ({ ...prev, [agent.id]: { ...draft, ...rolePresetPatch(e.target.value) } }));
                    }} className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs">
                      {roleOptions?.map((role) => <option key={role} value={role}>{roleLabel(role)} ({role})</option>)}
                    </select>

                    <div className="mb-1 flex items-center gap-2">
                      <span className="text-[10px] text-[var(--text-secondary)]">Цвет:</span>
                      <input type="color" value={draft.color} onChange={(e) => setAgentDrafts((prev) => ({ ...prev, [agent.id]: { ...draft, color: e.target.value } }))} className="h-6 w-8 cursor-pointer rounded border border-[var(--border-default)] bg-[var(--bg-app)]" />
                    </div>

                    <input value={draft.description} onChange={(e) => setAgentDrafts((prev) => ({ ...prev, [agent.id]: { ...draft, description: e.target.value } }))} placeholder={t.profile} className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
                    <textarea value={draft.skill} onChange={(e) => setAgentDrafts((prev) => ({ ...prev, [agent.id]: { ...draft, skill: e.target.value } }))} placeholder={t.skill} className="mb-1 min-h-10 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
                    <textarea value={draft.systemPrompt} onChange={(e) => setAgentDrafts((prev) => ({ ...prev, [agent.id]: { ...draft, systemPrompt: e.target.value } }))} placeholder={t.prompt} className="mb-1 min-h-10 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
                    <div className="flex gap-2">
                      {!isMain ? <button type="button" onClick={() => setMainCoder(agent.id)} className="rounded bg-[#3a3d41] px-2 py-1 text-xs">{t.setMain}</button> : null}
                      <button type="button" onClick={() => saveAgentProfile(agent.id)} disabled={busy || !draftDirty} className="rounded bg-[#0e639c] px-2 py-1 text-xs text-white disabled:bg-[#3a3d41] disabled:text-[#777]">{t.saveProfile}</button>
                    </div>
                  </article>
                );
              })}

              {/* Add agent button / form */}
              {!showAddAgent ? (
                <button type="button" onClick={() => { setShowAddAgent(true); setAddAgentMode(null); setNewAgent(emptyNewAgent({}, (data?.agents ?? []).map((a) => a.color ?? ROLE_COLORS[a.role] ?? ""))); }} className="flex w-full items-center justify-center gap-1 rounded border border-dashed border-[var(--border-default)] bg-[var(--bg-app)] px-3 py-2 text-xs text-[var(--text-secondary)] hover:border-[#4fc1ff] hover:text-white">
                  + {locale === "ru" ? "Добавить агента" : "Add agent"}
                </button>
              ) : (
                <article className="rounded border border-[#007acc] bg-[#1b1b1c] p-2">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs text-[var(--text-secondary)]">{addAgentMode === "template" ? (locale === "ru" ? "Новый агент (шаблон)" : "New agent (template)") : addAgentMode === "custom" ? (locale === "ru" ? "Новый агент (свой)" : "New agent (custom)") : locale === "ru" ? "Выберите вариант" : "Choose option"}</span>
                    <button type="button" onClick={() => setShowAddAgent(false)} className="rounded px-1 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[#3a3d41]">✕</button>
                  </div>

                  {addAgentMode === null ? (
                    <div className="space-y-1">
                      <p className="mb-2 text-[10px] text-[var(--text-secondary)]">{locale === "ru" ? "Быстрый старт — готовые роли агентов:" : "Quick start — preset agent roles:"}</p>
                      {roleOptions.map((role) => (
                        <button
                          key={role}
                          type="button"
                          onClick={() => {
                            setNewAgent(emptyNewAgent({ role }, (data?.agents ?? []).map((a) => a.color ?? ROLE_COLORS[a.role] ?? "")));
                            setAddAgentMode("template");
                          }}
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-[#c6ced8] hover:bg-[#37373d]"
                        >
                          <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: ROLE_COLORS[role] ?? "#4fc1ff" }} />
                          <span className="font-medium">{roleLabel(role)}</span>
                          <span className="text-[10px] text-[var(--text-secondary)]">({role})</span>
                        </button>
                      ))}
                      <div className="border-t border-[var(--border-default)] pt-1">
                        <button
                          type="button"
                          onClick={() => { setNewAgent(emptyNewAgent({}, (data?.agents ?? []).map((a) => a.color ?? ROLE_COLORS[a.role] ?? ""))); setAddAgentMode("custom"); }}
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-[#c6ced8] hover:bg-[#37373d]"
                        >
                          ✨ {locale === "ru" ? "Создать с нуля" : "Create from scratch"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <input value={newAgent.name} onChange={(e) => setNewAgent((p) => ({ ...p, name: e.target.value }))} placeholder={t.name} className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                        {t.provider}
                        <select
                          value={newAgent.provider}
                          onChange={(e) => {
                            const selection = providerSelection(e.target.value);
                            setNewAgent((p) => ({ ...p, ...selection }));
                            void fetchModels(selection.provider, selection.baseUrl, apiKeysDraft[selection.provider]);
                          }}
                          className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                        >
                          {PROVIDER_PRESETS?.map((preset) => (
                            <option key={preset.id} value={preset.id}>{preset.label}{!["mock", "ollama", "lmstudio", "vllm"].includes(preset.id) && !data?.settings.apiKeysConfigured?.[preset.id] ? (locale === "ru" ? " — нет ключа" : " — no key") : ""}</option>
                          ))}
                          {(data?.customProviders ?? []).length > 0 && (
                            <optgroup label={locale === "ru" ? "Кастомные" : "Custom"}>
                              {(data?.customProviders ?? []).map((cp) => (
                                <option key={`custom:${cp.id}`} value={`custom:${cp.id}`}>{cp.name}</option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      </label>
                      {getProviderPreset(newAgent.provider).apiKeyUrl ? (
                        <button type="button" onClick={() => openExternalUrl(getProviderPreset(newAgent.provider).apiKeyUrl as string)} className="mb-1 text-[9px] text-[var(--text-accent)] underline hover:text-white">
                          🔑 {locale === "ru" ? `получить ключ ${getProviderPreset(newAgent.provider).label}` : `get ${getProviderPreset(newAgent.provider).label} key`}
                        </button>
                      ) : null}
                      <input value={newAgent.baseUrl} onChange={(e) => setNewAgent((p) => ({ ...p, baseUrl: e.target.value }))} placeholder={t.baseUrl} className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
                      <div className="mb-1 grid grid-cols-[1fr_1fr_auto] gap-1">
                        <select
                          value={newAgent.manualModel ? "__manual__" : newAgent.model}
                          onChange={(e) => {
                            if (e.target.value === "__manual__") {
                              setNewAgent((p) => ({ ...p, manualModel: true }));
                            } else {
                              setNewAgent((p) => ({ ...p, model: e.target.value, manualModel: false, reasoningEffort: supportsReasoning(e.target.value) ? p.reasoningEffort ?? "auto" : "auto" }));
                            }
                          }}
                          className="min-w-0 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                          title={locale === "ru" ? "Список моделей провайдера" : "Provider model list"}
                        >
                          {newAgent.provider.startsWith("custom:")
                            ? (data?.customProviders.find((cp) => `custom:${cp.id}` === newAgent.provider)?.models ?? [])
                                .filter((m) => `${m.name} ${m.id}`.toLowerCase().includes((modelSearch.new ?? "").toLowerCase()))
                                .map((m) => (
                                  <option key={m.id} value={m.id}>{m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id}</option>
                                ))
                            : (modelOptions[newAgent.provider] ?? getProviderPreset(newAgent.provider).fallbackModels).filter((model) => model.toLowerCase().includes((modelSearch.new ?? "").toLowerCase())).map((model) => (
                                <option key={model} value={model}>{model}</option>
                              ))}
                          {newAgent.model && !(modelOptions[newAgent.provider] ?? []).includes(newAgent.model) ? <option value={newAgent.model}>{newAgent.model}</option> : null}
                          <option value="__manual__">{t.manualModel}</option>
                        </select>
                        <input
                          value={newAgent.manualModel ? newAgent.model : ""}
                          onChange={(e) => setNewAgent((p) => ({ ...p, model: e.target.value, manualModel: true, reasoningEffort: supportsReasoning(e.target.value) ? p.reasoningEffort ?? "auto" : "auto" }))}
                          placeholder={locale === "ru" ? "своя модель" : "custom model"}
                          className="min-w-0 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => void fetchModels(newAgent.provider, newAgent.baseUrl, newAgentApiKey, true)}
                          disabled={Boolean(modelsLoading[newAgent.provider])}
                          className="whitespace-nowrap rounded border border-[#2d6cdf] bg-[#1d4ed8] px-2 py-1 text-xs text-white hover:bg-[#2563eb] disabled:opacity-60"
                        >
                          {modelsLoading[newAgent.provider] ? (locale === "ru" ? "Обновляю…" : "Loading…") : (locale === "ru" ? "⟳ Обновить" : "⟳ Refresh")}
                        </button>
                      </div>
                      <input value={modelSearch.new ?? ""} onChange={(e) => setModelSearch((prev) => ({ ...prev, new: e.target.value }))} placeholder={locale === "ru" ? "Фильтр по названию: free, coder, qwen…" : "Filter models"} className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-[10px]" />
                      <div className="mb-1 flex items-center gap-1">
                        <span className="text-[10px] text-[var(--text-secondary)]">{locale === "ru" ? "Усилие:" : "Effort:"}</span>
                        <select
                          value={normalizeEffort((newAgent as { reasoningEffort?: string }).reasoningEffort)}
                          onChange={(e) => setNewAgent((p) => ({ ...p, reasoningEffort: e.target.value }))}
                          disabled={!supportsReasoning(newAgent.model)}
                          className="rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-[10px] disabled:opacity-50"
                        >
                          {REASONING_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>{locale === "ru" ? option.ru : option.en}</option>
                          ))}
                        </select>
                        <span className="text-[10px] text-[var(--text-muted)]">
                          {supportsReasoning(newAgent.model) ? (locale === "ru" ? "глубина рассуждений" : "reasoning depth") : (locale === "ru" ? "недоступно для этой модели" : "not available")}
                        </span>
                      </div>
                      <input
                        type="password"
                        autoComplete="off"
                        value={newAgentApiKey}
                        onChange={(e) => setNewAgentApiKey(e.target.value)}
                        placeholder={locale === "ru" ? "Используется глобальный ключ провайдера" : "Using the provider's global key"}
                        className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs"
                      />
                      <select value={newAgent.role} onChange={(e) => {
                        setNewAgent((p) => ({ ...p, ...rolePresetPatch(e.target.value) }));
                      }} className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs">
                        {roleOptions?.map((role) => <option key={role} value={role}>{roleLabel(role)} ({role})</option>)}
                      </select>
                      <div className="mb-1 flex items-center gap-2">
                        <span className="text-[10px] text-[var(--text-secondary)]">Цвет:</span>
                        <input type="color" value={newAgent.color} onChange={(e) => setNewAgent((p) => ({ ...p, color: e.target.value }))} className="h-6 w-8 cursor-pointer rounded border border-[var(--border-default)] bg-[var(--bg-app)]" />
                      </div>
                      <input value={newAgent.description} onChange={(e) => setNewAgent((p) => ({ ...p, description: e.target.value }))} placeholder={t.profile} className="mb-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
                      <textarea value={newAgent.skill} onChange={(e) => setNewAgent((p) => ({ ...p, skill: e.target.value }))} placeholder={t.skill} className="mb-1 min-h-10 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
                      <textarea value={newAgent.systemPrompt} onChange={(e) => setNewAgent((p) => ({ ...p, systemPrompt: e.target.value }))} placeholder={t.prompt} className="mb-1 min-h-10 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
                      <button type="button" onClick={createAgent} disabled={busy || !newAgentDirty} className="rounded bg-[#0e639c] px-3 py-1 text-xs text-white disabled:bg-[#3a3d41] disabled:text-[#777]">{t.createAgent}</button>
                    </>
                  )}
                </article>
              )}
            </div> : null}
          </section>
        </div>
        </div>
        <div className="sticky bottom-0 z-10 flex items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
          <span className={"text-[10px] " + (settingsDirty ? "text-amber-300" : "text-emerald-300")}>
            {settingsDirty
              ? (locale === "ru" ? "• Есть несохранённые изменения" : "• Unsaved changes")
              : (locale === "ru" ? "✓ Всё сохранено" : "✓ All saved")}
          </span>
          <div className="flex gap-1">
            <button type="button" onClick={() => setSettingsOpen(false)} className="rounded-lg border border-[var(--border-default)] px-3 py-1.5 text-[11px] text-[var(--text-secondary)] hover:border-blue-400">
              {locale === "ru" ? "Отмена" : "Cancel"}
            </button>
            <button type="button" onClick={() => void saveApiKeys()} disabled={busy || !settingsDirty} className="rounded-lg bg-[#1d4ed8] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#2563eb] disabled:opacity-40">
              {locale === "ru" ? "Сохранить" : "Save"}
            </button>
          </div>
        </div>
      </aside>
      ) : null}

      {githubModalOpen ? (
        <div className="absolute inset-0 z-50 flex items-center justify-center">
          <button type="button" onClick={() => setGithubModalOpen(false)} className="absolute inset-0 bg-black/60" aria-label={t.close} />
          <form onSubmit={(event) => { event.preventDefault(); void pushToGithub({ token: githubPushToken, repo: githubPushRepo }); }} className="relative z-10 w-[92%] max-w-[460px] rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-4 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-sm font-semibold">{locale === "ru" ? "Пуш в GitHub" : "Push to GitHub"}</h2>
              <button type="button" onClick={() => setGithubModalOpen(false)} className="rounded bg-[#3a3d41] px-2 py-1 text-xs">{t.close}</button>
            </div>
            <label className="mb-3 block text-xs text-[var(--text-secondary)]">
              GitHub Personal Access Token (PAT)
              <input value={githubPushToken} onChange={(event) => setGithubPushToken(event.target.value)} type="password" required className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-2 text-xs" autoComplete="off" />
            </label>
            <label className="mb-4 block text-xs text-[var(--text-secondary)]">
              {locale === "ru" ? "Репозиторий (owner/repo)" : "Repository (owner/repo)"}
              <input value={githubPushRepo} onChange={(event) => setGithubPushRepo(event.target.value)} placeholder="owner/repo" required className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-2 text-xs" />
            </label>
            <button type="submit" disabled={githubPushLoading || !githubPushToken.trim() || !githubPushRepo.trim()} className="w-full rounded bg-[#0e639c] px-3 py-2 text-xs text-white disabled:opacity-50">
              {githubPushLoading ? (locale === "ru" ? "Пуш выполняется..." : "Pushing...") : (locale === "ru" ? "Инициализировать и пушнуть" : "Initialize and push")}
            </button>
          </form>
        </div>
      ) : null}

      {templateOpen ? (
        <div className="fixed inset-0 z-[55] flex items-center justify-center bg-black/60 p-3">
          <section className="w-[92vw] max-w-[620px] rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-4 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">{locale === "ru" ? "Выбор пресета проекта" : "Choose project preset"}</h2>
              <button type="button" onClick={() => setTemplateOpen(false)} className="rounded bg-[#3a3d41] px-2 py-1 text-xs">{t.close}</button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {[
                ["web", "🌐 Web-сайт / Веб-приложение", "React / Vite / HTML-CSS"],
                ["mobile", "📱 Мобильное приложение", "Capacitor / Android APK / iOS"],
                ["desktop", "💻 Десктоп-приложение", ".exe / Electron"],
                ["all", "⚡ Все в одном", "Web + APK + EXE"],
                ["telegram", "🤖 Telegram-бот / Backend API", "Node.js / Express"],
              ].map(([id, label, description]) => (
                <button key={id} type="button" onClick={() => setTemplateId(id)} className={`rounded border p-3 text-left ${templateId === id ? "border-[#007acc] bg-[#264f78]" : "border-[var(--border-default)] bg-[var(--bg-app)]"}`}>
                  <p className="text-xs font-semibold">{label}</p>
                  <p className="mt-1 text-[10px] text-[var(--text-secondary)]">{description}</p>
                </button>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              <p className="min-w-0 flex-1 truncate text-[10px] text-[var(--text-secondary)]" title={workspaceRootDraft}>{workspaceRootDraft || (locale === "ru" ? "Папка проекта не подключена" : "Project folder is not connected")}</p>
              <button type="button" onClick={() => void pickWorkspaceFolder()} disabled={busy} className="shrink-0 rounded bg-[#3a3d41] px-2 py-1 text-[10px] disabled:opacity-60">📂 {locale === "ru" ? "Выбрать папку" : "Choose folder"}</button>
            </div>
            <div className="mt-3 rounded border border-[var(--border-default)] p-2">
              <p className="text-[10px] text-[var(--text-secondary)]">{locale === "ru" ? "…или создайте новую папку проекта внутри выбранной" : "…or create a new project folder inside the selected one"}</p>
              <div className="mt-1 flex gap-2">
                <input value={newProjectName} onChange={(e) => setNewProjectName(e.target.value)} placeholder="my-new-app" className="min-w-0 flex-1 rounded border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-xs" />
                <button type="button" onClick={() => void createProjectFolder()} disabled={busy || !newProjectName.trim() || !workspaceRootDraft.trim()} className="rounded bg-[#0e639c] px-2 py-1 text-[10px] text-white disabled:opacity-50">{locale === "ru" ? "Создать" : "Create"}</button>
              </div>
            </div>
            <button type="button" onClick={() => void generateTemplate()} disabled={busy || !workspaceRootDraft.trim()} className="mt-3 w-full rounded bg-[#0e639c] px-3 py-2 text-xs text-white disabled:opacity-50">{locale === "ru" ? "Создать структуру проекта" : "Generate project structure"}</button>
          </section>
        </div>
      ) : null}

      {supportOpen ? (
        <div className="absolute inset-0 z-40 flex items-center justify-center">
          <button type="button" onClick={() => setSupportOpen(false)} className="absolute inset-0 bg-black/60 backdrop-blur-sm" aria-label={t.close} />
          <article className="relative z-10 w-[92%] max-w-[460px] rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-5 shadow-[0_20px_60px_rgba(0,0,0,0.6)]">
            <header className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">{t.supportTitle}</h2>
              <button type="button" onClick={() => setSupportOpen(false)} className="rounded bg-[#3a3d41] px-2 py-1 text-xs hover:bg-[#4b4e54]">
                {t.close}
              </button>
            </header>

            <div className="space-y-4">
              <section className="rounded-lg border border-amber-500/30 bg-gradient-to-br from-amber-500/10 to-yellow-500/10 p-4">
                <h3 className="mb-1 text-sm font-semibold text-amber-300">{t.supportDonateTitle}</h3>
                <p className="mb-3 text-xs leading-relaxed text-[#c6ced8]">{t.supportDonateDesc}</p>
                <button
                  type="button"
                  onClick={() => {
                    const bridge = (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
                    const url = "https://tbank.ru/cf/3TLJMeGjBSC";
                    if (bridge?.openExternal) void bridge.openExternal(url);
                    else window.open(url, "_blank", "noreferrer");
                  }}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-amber-400 to-yellow-400 px-4 py-2.5 text-sm font-bold text-black shadow-[0_0_18px_rgba(251,191,36,0.6)] transition hover:from-amber-300 hover:to-yellow-300 hover:shadow-[0_0_26px_rgba(251,191,36,0.9)]"
                >
                  ❤️ {t.supportProjectBtn}
                </button>
                <p className="mt-2 text-[10px] leading-relaxed text-[var(--text-secondary)]">
                  ℹ️ {locale === "ru"
                    ? "Перевод является добровольным безвозмездным дарением (ст. 572 ГК РФ), не предоставляет встречных услуг и производится на стороне внешнего платежного сервиса."
                    : "The transfer is a voluntary gratuitous donation (Art. 572 of the Civil Code RF), provides no counter-services and is processed by an external payment service."}{" "}
                  <a
                    href="/donate"
                    onClick={(e) => { e.preventDefault(); window.open("/donate", "_blank", "width=760,height=820"); }}
                    className="underline hover:text-amber-300"
                  >
                    {locale === "ru" ? "Условия поддержки" : "Donation terms"}
                  </a>
                </p>
              </section>

              <section className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-app)] p-4">
                <h3 className="mb-1 text-sm font-semibold text-white">{t.emailTitle}</h3>
                <p className="mb-2 text-xs text-[var(--text-secondary)]">{t.emailDesc}</p>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-[var(--text-secondary)]">{t.emailLabel}:</span>
                  <a href="mailto:help@tsarskiy-soft.ru" className="rounded bg-[var(--bg-panel-alt)] px-2 py-1 text-xs font-medium text-[var(--text-accent)] hover:underline">
                    help@tsarskiy-soft.ru
                  </a>
                </div>
              </section>

              <p className="text-center text-[11px] text-[var(--text-secondary)]">{t.supportThanks}</p>
            </div>
          </article>
        </div>
      ) : null}

      {reportOpen ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-3">
          <section className="flex max-h-[85vh] w-[92vw] max-w-[720px] flex-col rounded border border-[var(--border-default)] bg-[var(--bg-panel)] p-4 shadow-xl">
            <div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">{locale === "ru" ? "Системный Markdown-отчёт" : "System Markdown report"}</h2><button type="button" onClick={() => setReportOpen(false)} className="rounded bg-[#3a3d41] px-2 py-1 text-xs">{t.close}</button></div>
            <textarea readOnly value={reportText} className="min-h-[320px] flex-1 resize-none rounded border border-[var(--border-default)] bg-[var(--bg-app)] p-3 font-mono text-xs text-[var(--text-primary)] outline-none" />
            <button type="button" onClick={() => void copyReport()} className="mt-3 rounded bg-[#0e639c] px-3 py-2 text-xs text-white">{locale === "ru" ? "Скопировать" : "Copy"}</button>
          </section>
        </div>
      ) : null}

      <PreviewModal open={previewOpen} url={previewUrl} loading={previewLoading} locale={locale} onClose={() => setPreviewOpen(false)} onReload={() => void reloadPreview()} onStart={() => void startPreview()} onFeedback={(value) => void sendPreviewFeedback(value)} onSendToAgents={(brief) => void sendVisualBrief(brief)} />

      <OrchestratorPanel open={orchestratorOpen} onClose={() => setOrchestratorOpen(false)} locale={locale} activeFilePath={selectedFile?.path} activeFileContent={editorText} />

      <div className="status-bar">
        <span>{status}</span>
        <span>{busy ? t.busy : t.ready}</span>
      </div>
    
      <footer className="flex h-7 shrink-0 items-center gap-3 border-t px-3 text-[10.5px] text-[var(--text-secondary)]" style={{ borderColor: "var(--border-default)", background: "var(--bg-app)" }}>
        <span className="text-emerald-300">● {locale === "ru" ? "Подключено" : "Connected"}</span>
        <span className="max-w-[200px] truncate" title={workspaceTreeRoot || undefined}>{activeProjectName}</span>
        {data?.settings.previewUrl ? (
          <span className="max-w-[170px] truncate">{data.settings.previewUrl.replace("http://127.0.0.1", "")}</span>
        ) : null}
        <span>AUTO: <b className={autoApproveDraft ? "text-emerald-300" : ""}>{autoApproveDraft ? (locale === "ru" ? "вкл" : "on") : (locale === "ru" ? "выкл" : "off")}</b></span>
        <span>Team: <b className={teamModeDraft ? "text-emerald-300" : ""}>{teamModeDraft ? (locale === "ru" ? "вкл" : "on") : (locale === "ru" ? "выкл" : "off")}</b></span>
        <span>{locale === "ru" ? "Решение" : "Decision"}: <b>{decisionModeDraft === "vote" ? (locale === "ru" ? "голосование" : "vote") : (locale === "ru" ? "Главный" : "Lead")}</b></span>
        <span>{locale === "ru" ? "Агентов" : "Agents"}: {data?.agents.length ?? 0}</span>
        <span className="flex-1" />
        {!data?.settings.telegramTokenConfigured ? (
          <span className="text-amber-300">⚠ Telegram {locale === "ru" ? "не настроен" : "not configured"}</span>
        ) : null}
      </footer>

      {quickStartOpen ? (
        <div className="fixed inset-0 z-[75] flex items-start justify-center overflow-y-auto bg-black/80 p-4" onClick={() => setQuickStartOpen(false)}>
          <div className="w-full max-w-2xl" onClick={(event) => event.stopPropagation()}>
            <QuickStart
              locale={locale === "en" ? "en" : "ru"}
              hasKey={Object.values(data?.settings.apiKeysConfigured ?? {}).some(Boolean)}
              hasFolder={Boolean(data?.settings.projectRoot)}
              hasFiles={(data?.files.length ?? 0) > 0}
              onOpenSettings={() => { setQuickStartOpen(false); setSettingsSection("keys"); setSettingsOpen(true); }}
              onPickFolder={() => { setQuickStartOpen(false); void pickWorkspaceFolder(); }}
              onOpenPreset={() => { setQuickStartOpen(false); setTemplateOpen(true); }}
              onAskAgents={() => { setQuickStartOpen(false); setTeamTab("lead"); }}
            />
            <div className="mt-2 text-center">
              <button type="button" onClick={() => setQuickStartOpen(false)} className="rounded-lg border border-[var(--border-default)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:border-blue-400">
                {locale === "ru" ? "Закрыть" : "Close"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {meetingOpen ? (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/80 p-3" onClick={() => setMeetingOpen(false)}>
          <div className="w-full max-w-3xl overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[#171310] p-4" onClick={(event) => event.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-white">{locale === "ru" ? "🎬 Заседание команды" : "🎬 Team meeting"}</h2>
                <p className="text-[10px] text-[var(--text-secondary)]">{locale === "ru" ? "Кто что сказал — нарисованное заседание по последним репликам." : "Who said what — a drawn session built from the latest replies."}</p>
              </div>
              <button type="button" onClick={() => setMeetingOpen(false)} className="rounded border border-[var(--border-default)] px-2 py-1 text-xs text-[var(--text-secondary)] hover:border-blue-400">✕</button>
            </div>
            <TeamMeeting lines={meetingLines} locale={locale === "en" ? "en" : "ru"} title={locale === "ru" ? "Заседание команды" : "Team meeting"} />
          </div>
        </div>
      ) : null}
      {onboardingOpen ? (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <section className="w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-2xl">
            <div className="flex items-center gap-3 border-b border-[var(--border-default)] px-5 py-4">
              <BrandMark className="h-9 w-9" />
              <div>
                <h2 className="text-base font-bold">{locale === "ru" ? "Что строим?" : "What are we building?"}</h2>
                <p className="text-[11px] text-[var(--text-secondary)]">{locale === "ru" ? "Опишите идею — команда агентов соберёт проект и запустит превью." : "Describe the idea — the agents will scaffold the project and open a preview."}</p>
              </div>
            </div>
            <div className="space-y-4 px-5 py-4">
              <textarea
                autoFocus
                value={onboardingIdea}
                onChange={(event) => setOnboardingIdea(event.target.value)}
                placeholder={locale === "ru" ? "Например: дневник калорий с поиском продуктов, графиком за неделю и тёмной темой" : "e.g. a calorie diary with food search, a weekly chart and a dark theme"}
                className="min-h-[96px] w-full resize-none rounded-xl border border-[var(--border-input)] bg-[var(--bg-app)] px-3 py-2 text-sm outline-none focus:border-blue-400"
              />
              <div className="grid gap-2 sm:grid-cols-3">
                {([
                  ["web", "🌐 " + (locale === "ru" ? "Веб" : "Web")],
                  ["mobile", "📱 " + (locale === "ru" ? "Мобильное" : "Mobile")],
                  ["desktop", "💻 " + (locale === "ru" ? "Десктоп" : "Desktop")],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setOnboardingTemplate(id)}
                    className={"rounded-xl border px-3 py-2 text-xs " + (onboardingTemplate === id ? "border-blue-400 bg-[#1b2c4a] text-white" : "border-[var(--border-default)] bg-[var(--bg-app)] text-[var(--text-secondary)]")}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-[var(--text-secondary)]">
                {workspaceRootDraft || (locale === "ru" ? "Папка ещё не выбрана — спросим при создании." : "No folder yet — we will ask when creating.")}
              </p>
              <p
                className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[10px] text-amber-200"
              >
                {locale === "ru" ? "Ключи провайдеров — только ваши и хранятся локально. Приложение никуда их не отправляет, кроме запросов к выбранному провайдеру." : "Provider keys are yours and stay local. The app sends them nowhere except to the provider you chose."}
              </p>
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-default)] px-5 py-3">
              <button type="button" onClick={skipOnboarding} className="rounded-lg px-3 py-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                {locale === "ru" ? "Пропустить" : "Skip"}
              </button>
              <button type="button" onClick={() => void startOnboarding()} disabled={busy} className="rounded-lg bg-[#1d4ed8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2563eb] disabled:opacity-50">
                {busy ? (locale === "ru" ? "Создаю…" : "Creating…") : (locale === "ru" ? "Создать и запустить" : "Create and run")}
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {paletteOpen ? (
        <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/60 p-4 pt-[12vh]" onClick={() => setPaletteOpen(false)}>
          <div className="w-full max-w-xl overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <input
              autoFocus
              value={paletteQuery}
              onChange={(event) => { setPaletteQuery(event.target.value); setPaletteIndex(0); }}
              onKeyDown={(event) => {
                const list = paletteActions;
                if (event.key === "ArrowDown") { event.preventDefault(); setPaletteIndex((index) => Math.min(index + 1, list.length - 1)); }
                if (event.key === "ArrowUp") { event.preventDefault(); setPaletteIndex((index) => Math.max(index - 1, 0)); }
                if (event.key === "Enter" && list[paletteIndex]) { event.preventDefault(); setPaletteOpen(false); list[paletteIndex].run(); }
              }}
              placeholder={locale === "ru" ? "Что сделать? Например: превью, оркестратор, откат…" : "What to do? e.g. preview, orchestrator, rollback…"}
              className="w-full border-b border-[var(--border-default)] bg-transparent px-4 py-3 text-sm outline-none"
            />
            <div className="max-h-[50vh] overflow-y-auto p-1">
              {paletteActions.length === 0 ? (
                <p className="px-3 py-4 text-xs text-[var(--text-secondary)]">{locale === "ru" ? "Ничего не найдено" : "Nothing found"}</p>
              ) : paletteActions.map((action, index) => (
                <button
                  key={action.id}
                  type="button"
                  onMouseEnter={() => setPaletteIndex(index)}
                  onClick={() => { setPaletteOpen(false); action.run(); }}
                  className={"flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-xs " + (index === paletteIndex ? "bg-[var(--bg-selection)] text-white" : "text-[var(--text-secondary)]")}
                >
                  <span className="text-sm">{action.icon}</span>
                  <span className="flex-1">{action.label}</span>
                  {action.hint ? <span className="text-[10px] opacity-60">{action.hint}</span> : null}
                </button>
              ))}
            </div>
            <div className="border-t border-[var(--border-default)] px-3 py-2 text-[10px] text-[var(--text-secondary)]">
              ↑↓ — выбор · Enter — выполнить · Esc — закрыть
            </div>
          </div>
        </div>
      ) : null}
</main>
  );
}