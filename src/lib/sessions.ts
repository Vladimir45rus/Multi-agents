import "server-only";

import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { chatMessages, chatSessions, workspaceSettings } from "@/db/schema";

/**
 * Сессии внутри проекта.
 *
 * Проект = папка на диске. Сессия = отдельный диалог внутри проекта: можно
 * вести «Основную», рядом «Ветку про авторизацию» и переключаться, не теряя
 * контекст. Сообщения привязаны к сессии (`chat_messages.session_id`).
 */

export type SessionSummary = {
  id: number;
  projectId: number;
  title: string;
  updatedAt: number;
};

function toSummary(row: typeof chatSessions.$inferSelect): SessionSummary {
  return { id: row.id, projectId: row.projectId, title: row.title, updatedAt: row.updatedAt.getTime() };
}

async function readSettings() {
  const [row] = await db.select().from(workspaceSettings).limit(1);
  return row ?? null;
}

export async function listSessions(projectId: number): Promise<SessionSummary[]> {
  const rows = await db
    .select()
    .from(chatSessions)
    .where(eq(chatSessions.projectId, projectId))
    .orderBy(desc(chatSessions.updatedAt));
  return rows.map(toSummary);
}

/** Гарантирует, что у проекта есть хотя бы одна сессия, и делает её активной. */
export async function ensureSessionBootstrap(projectId: number | null): Promise<number | null> {
  if (!projectId || projectId < 0) return null;
  const settings = await readSettings();
  const existing = await db
    .select()
    .from(chatSessions)
    .where(eq(chatSessions.projectId, projectId))
    .orderBy(desc(chatSessions.updatedAt));

  if (existing.length === 0) {
    const [created] = await db
      .insert(chatSessions)
      .values({ projectId, title: "Основная", createdAt: new Date(), updatedAt: new Date() })
      .returning({ id: chatSessions.id });
    await db.update(workspaceSettings).set({ activeSessionId: created.id, updatedAt: new Date() });
    // Legacy-сообщения проекта (без сессии) попадают в «Основную».
    await db
      .update(chatMessages)
      .set({ sessionId: created.id })
      .where(and(eq(chatMessages.projectId, projectId), isNull(chatMessages.sessionId)));
    return created.id;
  }

  const active = existing.find((row) => row.id === settings?.activeSessionId);
  if (active) return active.id;

  await db.update(workspaceSettings).set({ activeSessionId: existing[0].id, updatedAt: new Date() });
  return existing[0].id;
}

export async function getActiveSession(projectId: number | null): Promise<SessionSummary | null> {
  const id = await ensureSessionBootstrap(projectId);
  if (!id) return null;
  const [row] = await db.select().from(chatSessions).where(eq(chatSessions.id, id)).limit(1);
  return row ? toSummary(row) : null;
}

export async function createSession(projectId: number, title?: string): Promise<SessionSummary> {
  const clean = (title ?? "").trim().slice(0, 80) || "Новая сессия";
  const [created] = await db
    .insert(chatSessions)
    .values({ projectId, title: clean, createdAt: new Date(), updatedAt: new Date() })
    .returning();
  await db.update(workspaceSettings).set({ activeSessionId: created.id, updatedAt: new Date() });
  return toSummary(created);
}

export async function selectSession(projectId: number, sessionId: number): Promise<SessionSummary> {
  const [row] = await db.select().from(chatSessions).where(eq(chatSessions.id, sessionId)).limit(1);
  if (!row || row.projectId !== projectId) throw new Error("Сессия не найдена в этом проекте");
  await db.update(workspaceSettings).set({ activeSessionId: row.id, updatedAt: new Date() });
  return toSummary(row);
}

export async function renameSession(projectId: number, sessionId: number, title: string): Promise<void> {  const clean = title.trim().slice(0, 80);
  if (!clean) throw new Error("Укажи название сессии");
  await db
    .update(chatSessions)
    .set({ title: clean, updatedAt: new Date() })
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.projectId, projectId)));
}

/** Удаляет сессию вместе с её перепиской. Последнюю сессию проекта удалять нельзя. */
export async function removeSession(projectId: number, sessionId: number): Promise<void> {
  const all = await listSessions(projectId);
  if (all.length <= 1) throw new Error("Нельзя удалить единственную сессию проекта");
  await db.delete(chatMessages).where(eq(chatMessages.sessionId, sessionId));
  await db.delete(chatSessions).where(and(eq(chatSessions.id, sessionId), eq(chatSessions.projectId, projectId)));
  const settings = await readSettings();
  if (settings?.activeSessionId === sessionId) {
    const next = all.find((row) => row.id !== sessionId);
    await db.update(workspaceSettings).set({ activeSessionId: next?.id ?? null, updatedAt: new Date() });
  }
}

const DEFAULT_TITLES = new Set(["Основная", "Новая сессия"]);

/** Первая реплика пользователя даёт сессии осмысленное имя. */
export async function maybeAutoTitleSession(sessionId: number, text: string): Promise<void> {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return;
  const [row] = await db.select().from(chatSessions).where(eq(chatSessions.id, sessionId)).limit(1);
  if (!row || !DEFAULT_TITLES.has(row.title)) return;
  const title = (clean.slice(0, 40) + (clean.length > 40 ? "…" : "")).trim();
  await db.update(chatSessions).set({ title, updatedAt: new Date() }).where(eq(chatSessions.id, sessionId));
}