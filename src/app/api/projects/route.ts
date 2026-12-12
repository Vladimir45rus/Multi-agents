import { NextResponse } from "next/server";
import { mobileAccessError } from "@/lib/mobile-auth";
import { writeAccessError } from "@/lib/studio-session";
import { recordApiError } from "@/lib/api-errors";
import { recordSystemEvent } from "@/lib/system-events";
import {
  createProject,
  getActiveProject,
  listProjects,
  openProjectById,
  openProjectByRoot,
  removeProject,
  renameProject,
} from "@/lib/projects";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Список проектов + активный проект (по нему UI строит переключатель). */
export async function GET(request: Request) {
  const accessError = await mobileAccessError(request);
  if (accessError) return accessError;
  try {
    const [projects, active] = await Promise.all([listProjects(), getActiveProject()]);
    return NextResponse.json({ projects, activeProjectId: active?.id ?? null });
  } catch (error) {
    const message = await recordApiError("projects.list", 400, error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

type Body = {
  action?: "create" | "open" | "open-root" | "remove" | "rename";
  id?: number;
  root?: string;
  name?: string;
  parentDir?: string;
  template?: string;
};

export async function POST(request: Request) {
  const mobileError = await mobileAccessError(request);
  if (mobileError) return mobileError;
  const sessionError = await writeAccessError(request);
  if (sessionError) return sessionError;

  try {
    const body = (await request.json()) as Body;

    if (body.action === "create") {
      if (!body.parentDir?.trim() || !body.name?.trim()) {
        return NextResponse.json({ error: "parentDir и name обязательны" }, { status: 400 });
      }
      const project = await createProject({
        parentDir: body.parentDir,
        name: body.name,
        template: body.template,
      });
      await recordSystemEvent("success", "projects", `Project created: ${project.name} (${project.root})`);
      return NextResponse.json({ ok: true, project, projects: await listProjects() });
    }

    if (body.action === "open") {
      if (!body.id) return NextResponse.json({ error: "id обязателен" }, { status: 400 });
      const project = await openProjectById(body.id);
      await recordSystemEvent("info", "projects", `Project opened: ${project.name}`);
      return NextResponse.json({ ok: true, project, root: project.root });
    }

    if (body.action === "open-root") {
      if (!body.root?.trim()) return NextResponse.json({ error: "root обязателен" }, { status: 400 });
      const project = await openProjectByRoot(body.root, body.name);
      return NextResponse.json({ ok: true, project, root: project.root });
    }

    if (body.action === "remove") {
      if (!body.id) return NextResponse.json({ error: "id обязателен" }, { status: 400 });
      await removeProject(body.id);
      return NextResponse.json({ ok: true, projects: await listProjects(), activeProject: await getActiveProject() });
    }

    if (body.action === "rename") {
      if (!body.id || !body.name?.trim()) return NextResponse.json({ error: "id и name обязательны" }, { status: 400 });
      await renameProject(body.id, body.name);
      return NextResponse.json({ ok: true, projects: await listProjects() });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    const message = await recordApiError("projects.mutate", 400, error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
