/**
 * Чистые правила для проектов и сессий — без БД, чтобы их можно было тестировать.
 */
const INVALID_NAME = /[\\/:*?"<>|\u0000-\u001f]/;

export function validateProjectName(raw: string): string {
  const name = raw.trim();
  if (!name) throw new Error("Укажи имя проекта");
  if (name === "." || name === ".." || INVALID_NAME.test(name) || name.length > 80) {
    throw new Error("Недопустимое имя проекта");
  }
  return name;
}

/** Имя проекта по умолчанию — имя папки, иначе название workspace. */
export function projectNameFromRoot(root: string, fallback: string): string {
  const base = root.trim().split(/[\\/]/).filter(Boolean).pop() ?? "";
  return (base || fallback || "Проект").slice(0, 120);
}

export const DEFAULT_SESSION_TITLES = new Set(["Основная", "Новая сессия"]);

export function isDefaultSessionTitle(title: string): boolean {
  return DEFAULT_SESSION_TITLES.has(title.trim());
}

/** Заголовок сессии из первой реплики: одна строка, до 40 символов. */
export function autoSessionTitle(text: string): string | null {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return null;
  return (clean.slice(0, 40) + (clean.length > 40 ? "…" : "")).trim();
}
