import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { projects, workspaces } from "@/db/schema";
import type { Database } from "@/db/client";
import type { createAuth } from "@/lib/auth-config";

type ProjectsAuth = ReturnType<typeof createAuth>;

const projectIdSchema = z.uuid();
const projectTitleSchema = z.string().trim().min(1, "Название обязательно.").max(120, "Название не должно превышать 120 символов.");
const projectDescriptionSchema = z.string().trim().max(5000, "Описание не должно превышать 5000 символов.");

const createProjectSchema = z
  .object({
    title: projectTitleSchema,
    description: projectDescriptionSchema.optional(),
  })
  .strict();

const updateProjectSchema = z
  .object({
    title: projectTitleSchema.optional(),
    description: projectDescriptionSchema.nullable().optional(),
  })
  .strict()
  .refine((value) => value.title !== undefined || value.description !== undefined, {
    message: "Укажите хотя бы одно поле для изменения.",
  });

function errorResponse(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

async function getWorkspaceId(
  request: Request,
  auth: ProjectsAuth,
  database: Database,
): Promise<string | Response> {
  const session = await auth.api.getSession({
    headers: request.headers,
    query: { disableCookieCache: true },
  });

  if (!session) {
    return errorResponse("Необходима авторизация.", 401);
  }

  const [workspace] = await database
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.userId, session.user.id))
    .limit(1);

  if (!workspace) {
    return errorResponse("Рабочее пространство не найдено.", 403);
  }

  return workspace.id;
}

async function readRequestBody(request: Request): Promise<unknown | Response> {
  if (!request.headers.get("content-type")?.includes("application/json")) {
    return errorResponse("Ожидается Content-Type: application/json.", 415);
  }

  try {
    return await request.json();
  } catch (error) {
    if (error instanceof SyntaxError) {
      return errorResponse("Некорректный JSON.", 400);
    }

    throw error;
  }
}

export async function handleProjectsCollection(
  request: Request,
  auth: ProjectsAuth,
  database: Database,
): Promise<Response> {
  const workspaceId = await getWorkspaceId(request, auth, database);
  if (workspaceId instanceof Response) {
    return workspaceId;
  }

  if (request.method === "GET") {
    const projectList = await database
      .select({
        id: projects.id,
        title: projects.title,
        description: projects.description,
        status: projects.status,
        createdAt: projects.createdAt,
        updatedAt: projects.updatedAt,
      })
      .from(projects)
      .where(eq(projects.workspaceId, workspaceId))
      .orderBy(desc(projects.createdAt));

    return Response.json({ projects: projectList });
  }

  const body = await readRequestBody(request);
  if (body instanceof Response) {
    return body;
  }

  const parsed = createProjectSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(parsed.error.issues[0]?.message ?? "Проверьте данные проекта.", 400);
  }

  const [project] = await database
    .insert(projects)
    .values({
      workspaceId,
      title: parsed.data.title,
      description: parsed.data.description ?? null,
    })
    .returning({
      id: projects.id,
      title: projects.title,
      description: projects.description,
      status: projects.status,
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt,
    });

  return Response.json({ project }, { status: 201 });
}

export async function handleProjectById(
  request: Request,
  projectId: string,
  auth: ProjectsAuth,
  database: Database,
): Promise<Response> {
  const workspaceId = await getWorkspaceId(request, auth, database);
  if (workspaceId instanceof Response) {
    return workspaceId;
  }

  const parsedId = projectIdSchema.safeParse(projectId);
  if (!parsedId.success) {
    return errorResponse("Некорректный идентификатор проекта.", 400);
  }

  const projectScope = and(
    eq(projects.id, parsedId.data),
    eq(projects.workspaceId, workspaceId),
  );

  if (request.method === "GET") {
    const [project] = await database
      .select({
        id: projects.id,
        title: projects.title,
        description: projects.description,
        status: projects.status,
        createdAt: projects.createdAt,
        updatedAt: projects.updatedAt,
      })
      .from(projects)
      .where(projectScope)
      .limit(1);

    return project
      ? Response.json({ project })
      : errorResponse("Проект не найден.", 404);
  }

  if (request.method === "PATCH") {
    const body = await readRequestBody(request);
    if (body instanceof Response) {
      return body;
    }

    const parsed = updateProjectSchema.safeParse(body);
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0]?.message ?? "Проверьте данные проекта.", 400);
    }

    const [project] = await database
      .update(projects)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(projectScope)
      .returning({
        id: projects.id,
        title: projects.title,
        description: projects.description,
        status: projects.status,
        createdAt: projects.createdAt,
        updatedAt: projects.updatedAt,
      });

    return project
      ? Response.json({ project })
      : errorResponse("Проект не найден.", 404);
  }

  const [project] = await database
    .delete(projects)
    .where(projectScope)
    .returning({ id: projects.id });

  return project
    ? Response.json({ message: "Проект удалён." })
    : errorResponse("Проект не найден.", 404);
}
