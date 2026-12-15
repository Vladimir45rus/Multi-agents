import { NextResponse } from "next/server";
import { mobileAccessError } from "@/lib/mobile-auth";
import { writeAccessError } from "@/lib/studio-session";
import { recordApiError } from "@/lib/api-errors";
import { bootstrapProjectTeam } from "@/lib/workspace";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Мастер команды проекта: POST { roles: ["main","architect",...] }. */
export async function POST(request: Request) {
  const mobileError = await mobileAccessError(request);
  if (mobileError) return mobileError;
  const sessionError = await writeAccessError(request);
  if (sessionError) return sessionError;

  try {
    const body = (await request.json().catch(() => ({}))) as { roles?: string[]; locale?: "ru" | "en" };
    const roles = Array.isArray(body.roles) ? body.roles.filter((role) => typeof role === "string") : [];
    const created = await bootstrapProjectTeam(roles, body.locale);
    return NextResponse.json({ ok: true, created });
  } catch (error) {
    const message = await recordApiError("agents.bootstrap", 400, error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
