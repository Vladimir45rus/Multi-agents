import { NextResponse } from "next/server";
import { mobileAccessError } from "@/lib/mobile-auth";
import { writeAccessError } from "@/lib/studio-session";
import { recordApiError } from "@/lib/api-errors";
import { activeProjectId } from "@/lib/projects";
import {
  createSession,
  getActiveSession,
  listSessions,
  removeSession,
  renameSession,
  selectSession,
} from "@/lib/sessions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Сессии активного проекта + активная сессия. */
export async function GET(request: Request) {
  const accessError = await mobileAccessError(request);
  if (accessError) return accessError;
  try {
    const projectId = await activeProjectId();
    if (!projectId) return NextResponse.json({ sessions: [], activeSessionId: null, projectId: null });
    const [sessions, active] = await Promise.all([listSessions(projectId), getActiveSession(projectId)]);
    return NextResponse.json({ sessions, activeSessionId: active?.id ?? null, projectId });
  } catch (error) {
    const message = await recordApiError("sessions.list", 400, error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

type Body = { action?: "create" | "select" | "rename" | "remove"; id?: number; title?: string };

export async function POST(request: Request) {
  const mobileError = await mobileAccessError(request);
  if (mobileError) return mobileError;
  const sessionError = await writeAccessError(request);
  if (sessionError) return sessionError;

  try {
    const body = (await request.json()) as Body;
    const projectId = await activeProjectId();
    if (!projectId) return NextResponse.json({ error: "Сначала открой проект" }, { status: 400 });

    if (body.action === "create") {
      const session = await createSession(projectId, body.title);
      return NextResponse.json({ ok: true, session, sessions: await listSessions(projectId) });
    }

    if (body.action === "select") {
      if (!body.id) return NextResponse.json({ error: "id обязателен" }, { status: 400 });
      const session = await selectSession(projectId, body.id);
      return NextResponse.json({ ok: true, session });
    }

    if (body.action === "rename") {
      if (!body.id || !body.title?.trim()) return NextResponse.json({ error: "id и title обязательны" }, { status: 400 });
      await renameSession(projectId, body.id, body.title);
      return NextResponse.json({ ok: true, sessions: await listSessions(projectId) });
    }

    if (body.action === "remove") {
      if (!body.id) return NextResponse.json({ error: "id обязателен" }, { status: 400 });
      await removeSession(projectId, body.id);
      const sessions = await listSessions(projectId);
      const active = await getActiveSession(projectId);
      return NextResponse.json({ ok: true, sessions, activeSessionId: active?.id ?? null });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    const message = await recordApiError("sessions.mutate", 400, error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
