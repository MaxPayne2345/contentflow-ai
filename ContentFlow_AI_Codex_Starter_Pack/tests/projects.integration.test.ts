import postgres, { type Sql } from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import { inArray } from "drizzle-orm";
import * as schema from "@/db/schema";
import { createAuth } from "@/lib/auth-config";
import { handleProjectById, handleProjectsCollection } from "@/lib/projects-api";
import type { Database } from "@/db/client";

const appUrl = process.env.APP_URL ?? "http://localhost:3000";
const testRateLimitIp = `198.51.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 254) + 1}`;
const testEmails: string[] = [];
let sqlClient: Sql | undefined;
let database: Database;
let testAuth: ReturnType<typeof createAuth>;

function makeRequest(
  path: string,
  options: { method?: string; body?: string; cookie?: string } = {},
): Request {
  const headers = new Headers({ Origin: appUrl, "x-forwarded-for": testRateLimitIp });
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (options.cookie) {
    headers.set("Cookie", options.cookie);
  }

  return new Request(new URL(path, appUrl), {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: options.body }),
  });
}

function cookiesFrom(response: Response): string {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies = headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""];
  return setCookies
    .map((cookie) => cookie.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

async function createSignedInUser(label: string): Promise<string> {
  const suffix = crypto.randomUUID();
  const email = `projects-${label}-${suffix}@example.com`;
  const password = `Projects-${suffix}-A1!`;
  testEmails.push(email);

  const signUp = await testAuth.handler(makeRequest("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ name: `Project ${label}`, email, password }),
  }));
  expect(signUp.status).toBe(200);

  const signIn = await testAuth.handler(makeRequest("/api/auth/sign-in/email", {
    method: "POST",
    body: JSON.stringify({ email, password, rememberMe: true }),
  }));
  expect(signIn.status).toBe(200);
  return cookiesFrom(signIn);
}

function callCollection(request: Request): Promise<Response> {
  return handleProjectsCollection(request, testAuth, database);
}

function callProject(request: Request, id: string): Promise<Response> {
  return handleProjectById(request, id, testAuth, database);
}

beforeAll(() => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for projects integration tests.");
  }

  sqlClient = postgres(databaseUrl, { max: 2, connect_timeout: 10 });
  database = drizzle({ client: sqlClient, schema });
  testAuth = createAuth(database);
});

afterEach(async () => {
  if (!testEmails.length) {
    return;
  }

  const users = await database
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(inArray(schema.users.email, testEmails));
  const userIds = users.map((user) => user.id);

  if (userIds.length) {
    await database.delete(schema.workspaces).where(inArray(schema.workspaces.userId, userIds));
    await database.delete(schema.users).where(inArray(schema.users.id, userIds));
  }

  testEmails.length = 0;
});

afterAll(async () => {
  await sqlClient?.end();
});

describe("Projects API PostgreSQL integration", () => {
  it("supports CRUD, validates inputs, requires a session, and isolates workspaces", async () => {
    const unauthenticated = await callCollection(makeRequest("/api/projects"));
    expect(unauthenticated.status).toBe(401);
    const unauthenticatedCreate = await callCollection(makeRequest("/api/projects", {
      method: "POST",
      body: JSON.stringify({ title: "Anonymous project" }),
    }));
    expect(unauthenticatedCreate.status).toBe(401);
    const anonymousProjectId = crypto.randomUUID();
    const unauthenticatedRead = await callProject(
      makeRequest(`/api/projects/${anonymousProjectId}`),
      anonymousProjectId,
    );
    expect(unauthenticatedRead.status).toBe(401);
    const unauthenticatedUpdate = await callProject(makeRequest(`/api/projects/${anonymousProjectId}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Anonymous update" }),
    }), anonymousProjectId);
    expect(unauthenticatedUpdate.status).toBe(401);
    const unauthenticatedDelete = await callProject(makeRequest(`/api/projects/${anonymousProjectId}`, {
      method: "DELETE",
    }), anonymousProjectId);
    expect(unauthenticatedDelete.status).toBe(401);

    const userACookie = await createSignedInUser("one");
    const userBCookie = await createSignedInUser("two");

    const invalidTitle = await callCollection(makeRequest("/api/projects", {
      method: "POST",
      cookie: userACookie,
      body: JSON.stringify({ title: "   " }),
    }));
    expect(invalidTitle.status).toBe(400);

    const untrustedWorkspace = await callCollection(makeRequest("/api/projects", {
      method: "POST",
      cookie: userACookie,
      body: JSON.stringify({ title: "Should not be accepted", workspaceId: crypto.randomUUID() }),
    }));
    expect(untrustedWorkspace.status).toBe(400);

    const malformedJson = await callCollection(makeRequest("/api/projects", {
      method: "POST",
      cookie: userACookie,
      body: "{",
    }));
    expect(malformedJson.status).toBe(400);

    const createdA = await callCollection(makeRequest("/api/projects", {
      method: "POST",
      cookie: userACookie,
      body: JSON.stringify({ title: "  User A project  ", description: "Initial description" }),
    }));
    expect(createdA.status).toBe(201);
    const projectA = (await createdA.json()).project as { id: string; title: string; description: string };
    expect(projectA.title).toBe("User A project");
    expect(projectA.description).toBe("Initial description");

    const createdB = await callCollection(makeRequest("/api/projects", {
      method: "POST",
      cookie: userBCookie,
      body: JSON.stringify({ title: "User B private project" }),
    }));
    expect(createdB.status).toBe(201);
    const projectB = (await createdB.json()).project as { id: string };

    const userAProjects = await callCollection(makeRequest("/api/projects", { cookie: userACookie }));
    const userAList = (await userAProjects.json()).projects as Array<{ id: string }>;
    expect(userAProjects.status).toBe(200);
    expect(userAList.map((project) => project.id)).toEqual([projectA.id]);

    const ownerRead = await callProject(makeRequest(`/api/projects/${projectA.id}`, { cookie: userACookie }), projectA.id);
    expect(ownerRead.status).toBe(200);

    const crossWorkspaceRead = await callProject(
      makeRequest(`/api/projects/${projectB.id}`, { cookie: userACookie }),
      projectB.id,
    );
    expect(crossWorkspaceRead.status).toBe(404);

    const crossWorkspaceUpdate = await callProject(makeRequest(`/api/projects/${projectB.id}`, {
      method: "PATCH",
      cookie: userACookie,
      body: JSON.stringify({ title: "Tampered by A" }),
    }), projectB.id);
    expect(crossWorkspaceUpdate.status).toBe(404);

    const invalidUpdate = await callProject(makeRequest(`/api/projects/${projectA.id}`, {
      method: "PATCH",
      cookie: userACookie,
      body: JSON.stringify({ title: "" }),
    }), projectA.id);
    expect(invalidUpdate.status).toBe(400);

    const updated = await callProject(makeRequest(`/api/projects/${projectA.id}`, {
      method: "PATCH",
      cookie: userACookie,
      body: JSON.stringify({ title: "Updated project", description: "Updated description" }),
    }), projectA.id);
    expect(updated.status).toBe(200);
    expect((await updated.json()).project).toMatchObject({
      id: projectA.id,
      title: "Updated project",
      description: "Updated description",
    });

    const crossWorkspaceDelete = await callProject(makeRequest(`/api/projects/${projectB.id}`, {
      method: "DELETE",
      cookie: userACookie,
    }), projectB.id);
    expect(crossWorkspaceDelete.status).toBe(404);
    const ownerStillHasProject = await callProject(
      makeRequest(`/api/projects/${projectB.id}`, { cookie: userBCookie }),
      projectB.id,
    );
    expect(ownerStillHasProject.status).toBe(200);

    const deleted = await callProject(makeRequest(`/api/projects/${projectA.id}`, {
      method: "DELETE",
      cookie: userACookie,
    }), projectA.id);
    expect(deleted.status).toBe(200);
    const readDeleted = await callProject(
      makeRequest(`/api/projects/${projectA.id}`, { cookie: userACookie }),
      projectA.id,
    );
    expect(readDeleted.status).toBe(404);
  }, 60_000);
});
