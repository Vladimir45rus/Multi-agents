import "server-only";

import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { chatMessages, projects, workspaceSettings } from "@/db/schema";

/**
 * Реестр проектов.
 *
 * Раньше приложение знало ровно одну папку (`workspace_settings.project_root`),
 * поэтому при переключении проекта чат оставался от предыдущего: сообщения не
 * были ни к чему привязаны. Теперь каждый проект — строка в `projects`, а
 * `chat_messages.project_id` отделяет переписку одного проекта от другого.
 *
 * Циклический импорт: `workspace-files` уже импортирует `workspace`, поэтому
 * `connectWorkspaceDirectory` подгружается динамически внутри функций.
 */

export type ProjectSummary = {
  id: number;
  name: string;
  root: string;
  template: string;
  lastOpenedAt: number;
};

const INVALID_NAME = /[\\/:*?"<>|\u0000-\u001f]/;

function toSummary(row: typeof projects.$inferSelect): ProjectSummary {
  return {
    id: row.id,
    name: row.name,
    root: row.root,
    template: row.template,
    lastOpenedAt: row.lastOpenedAt.getTime(),
  };
}

async function readSettings() {
  const [row] = await db.select().from(workspaceSettings).limit(1);
  return row ?? null;
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const rows = await db.select().from(projects).orderBy(desc(projects.lastOpenedAt));
  return rows.map(toSummary);
}

/** Создаёт проект для уже подключённой папки, если реестр пуст. */
export async function ensureProjectsBootstrap(): Promise<number | null> {
  const settings = await readSettings();
  if (!settings) return null;

  const [existing] = await db.select().from(projects).limit(1);
  if (existing) {
    if (!settings.activeProjectId) {
      await db.update(workspaceSettings).set({ activeProjectId: existing.id, updatedAt: new Date() });
    }
    return settings.activeProjectId ?? existing.id;
  }

  const root = settings.projectRoot.trim();
  const name = root
    ? path.basename(root) || settings.workspaceName
    : settings.workspaceName || "Мой проект";
  const [created] = await db
    .insert(projects)
    .values({ name, root, template: settings.projectTemplate ?? "", createdAt: new Date(), lastOpenedAt: new Date() })
    .returning({ id: projects.id });

  await db.update(workspaceSettings).set({ activeProjectId: created.id, updatedAt: new Date() });
  // Legacy-переписка (до появления проектов) принадлежит первому проекту.
  await db.update(chatMessages).set({ projectId: created.id }).where(isNull(chatMessages.projectId));
  return created.id;
}

export async function getActiveProject(): Promise<ProjectSummary | null> {
  const activeId = await ensureProjectsBootstrap();
  if (!activeId) return null;
  const [row] = await db.select().from(projects).where(eq(projects.id, activeId)).limit(1);
  return row ? toSummary(row) : null;
}

export async function activeProjectId(): Promise<number | null> {
  return ensureProjectsBootstrap();
}

/** Открывает проект из реестра: переключает рабочую папку и активный чат. */
export async function openProjectById(id: number): Promise<ProjectSummary> {
  const [row] = await db.select().from(projects).where(eq(projects.id, id)).limit(1);
  if (!row) throw new Error("Проект не найден");
  if (!row.root.trim()) throw new Error("У проекта не указана папка");

  const { connectWorkspaceDirectory } = await import("@/lib/workspace-files");
  await connectWorkspaceDirectory(row.root);
  await db.update(projects).set({ lastOpenedAt: new Date() }).where(eq(projects.id, id));
  await db.update(workspaceSettings).set({ activeProjectId: id, updatedAt: new Date() });
  return toSummary({ ...row, lastOpenedAt: new Date() });
}

/**
 * Регистрирует папку как проект (или обновляет существующий) и делает активным.
 * Папку не сканирует — это делает вызывающая сторона.
 */
export async function registerProject(root: string, name?: string): Promise<ProjectSummary> {
  const resolved = await realpath(path.resolve(root));
  const [existing] = await db.select().from(projects).where(eq(projects.root, resolved)).limit(1);
  if (existing) {
    await db.update(projects).set({ lastOpenedAt: new Date() }).where(eq(projects.id, existing.id));
    await db.update(workspaceSettings).set({ activeProjectId: existing.id, updatedAt: new Date() });
    return toSummary({ ...existing, lastOpenedAt: new Date() });
  }
  const [created] = await db
    .insert(projects)
    .values({
      name: (name?.trim() || path.basename(resolved) || "Проект").slice(0, 120),
      root: resolved,
      template: "",
      createdAt: new Date(),
      lastOpenedAt: new Date(),
    })
    .returning({ id: projects.id });
  await db.update(workspaceSettings).set({ activeProjectId: created.id, updatedAt: new Date() });
  const [row] = await db.select().from(projects).where(eq(projects.id, created.id)).limit(1);
  return toSummary(row);
}

/** Регистрирует папку и переключает на неё рабочее пространство. */
export async function openProjectByRoot(root: string, name?: string): Promise<ProjectSummary> {
  const resolved = await realpath(path.resolve(root));
  const info = await stat(resolved);
  if (!info.isDirectory()) throw new Error("Это не папка");
  const project = await registerProject(resolved, name);
  const { connectWorkspaceDirectory } = await import("@/lib/workspace-files");
  await connectWorkspaceDirectory(resolved);
  return project;
}

export type CreateProjectInput = {
  parentDir: string;
  name: string;
  template?: string;
};

/** Создаёт папку проекта (и каркас из пресета) прямо из приложения. */
export async function createProject(input: CreateProjectInput): Promise<ProjectSummary> {
  const parentDir = input.parentDir.trim();
  const name = input.name.trim();
  if (!parentDir) throw new Error("Укажи родительскую папку");
  if (!name) throw new Error("Укажи имя проекта");
  if (name === "." || name === ".." || INVALID_NAME.test(name) || name.length > 80) {
    throw new Error("Недопустимое имя проекта");
  }

  const parentPath = path.resolve(parentDir);
  await mkdir(parentPath, { recursive: true });
  const target = path.join(parentPath, name);

  try {
    const info = await stat(target);
    if (info.isDirectory()) {
      const entries = await readdir(target);
      if (entries.length > 0) throw new Error("Папка уже существует и не пуста");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  await mkdir(target, { recursive: true });

  let templateId = "";
  if (input.template && input.template !== "empty") {
    const { generateProjectTemplate } = await import("@/lib/project-templates");
    const allowed = ["web", "mobile", "desktop", "all", "telegram"] as const;
    if ((allowed as readonly string[]).includes(input.template)) {
      const result = await generateProjectTemplate(input.template as (typeof allowed)[number], target);
      templateId = input.template;
      // generateProjectTemplate уже подключает папку; регистрируем её как проект.
      const [existing] = await db.select().from(projects).where(eq(projects.root, result.root)).limit(1);
      if (existing) {
        await db.update(projects).set({ name, template: templateId, lastOpenedAt: new Date() }).where(eq(projects.id, existing.id));
        await db.update(workspaceSettings).set({ activeProjectId: existing.id, updatedAt: new Date() });
        return toSummary({ ...existing, name, template: templateId, lastOpenedAt: new Date() });
      }
    }
  }

  const resolved = await realpath(target);
  const [created] = await db
    .insert(projects)
    .values({ name, root: resolved, template: templateId, createdAt: new Date(), lastOpenedAt: new Date() })
    .returning({ id: projects.id });

  return openProjectById(created.id);
}

/** Убирает проект из реестра. Файлы на диске не трогаем. */
export async function removeProject(id: number): Promise<void> {
  const settings = await readSettings();
  await db.delete(projects).where(eq(projects.id, id));
  await db.update(chatMessages).set({ projectId: null }).where(eq(chatMessages.projectId, id));
  if (settings?.activeProjectId === id) {
    const [next] = await db.select().from(projects).orderBy(desc(projects.lastOpenedAt)).limit(1);
    await db.update(workspaceSettings).set({ activeProjectId: next?.id ?? null, updatedAt: new Date() });
  }
}

export async function renameProject(id: number, name: string): Promise<void> {
  const clean = name.trim().slice(0, 120);
  if (!clean) throw new Error("Укажи имя проекта");
  await db.update(projects).set({ name: clean }).where(eq(projects.id, id));
}
