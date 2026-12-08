import postgres, { type Sql } from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, inArray } from "drizzle-orm";
import * as schema from "@/db/schema";
import { createAuth } from "@/lib/auth-config";
import { createAuthRequestHandler } from "@/lib/auth-handler";
import type { Database } from "@/db/client";

const appUrl = process.env.APP_URL ?? "http://localhost:3000";
const testRateLimitIp = `198.51.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 254) + 1}`;
const testEmails: string[] = [];
let sqlClient: Sql | undefined;
let database: Database;
let testAuth: ReturnType<typeof createAuth>;
let authRequestHandler: ReturnType<typeof createAuthRequestHandler>;

function makeRequest(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    origin?: string;
  } = {},
): Request {
  const headers = new Headers({
    Origin: options.origin ?? appUrl,
    "x-forwarded-for": testRateLimitIp,
  });
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (options.cookie) {
    headers.set("Cookie", options.cookie);
  }

  return new Request(new URL(`/api/auth/${path}`, appUrl), {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

async function callAuth(
  path: string,
  options: Parameters<typeof makeRequest>[1] = {},
): Promise<Response> {
  return authRequestHandler(makeRequest(path, options));
}

function cookiesFrom(response: Response): string {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies = headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""];
  return setCookies
    .map((cookie) => cookie.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

beforeAll(() => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for auth integration tests.");
  }

  sqlClient = postgres(databaseUrl, { max: 2, connect_timeout: 10 });
  database = drizzle({ client: sqlClient, schema });
  testAuth = createAuth(database);
  authRequestHandler = createAuthRequestHandler(testAuth, {
    baseUrl: appUrl,
    signupEnabled: true,
  });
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

describe("Better Auth PostgreSQL integration", () => {
  it("registers users atomically, isolates sessions, revokes logout, and expires sessions", async () => {
    const suffix = crypto.randomUUID();
    const emailOne = `auth-one-${suffix}@example.com`;
    const emailTwo = `auth-two-${suffix}@example.com`;
    const blockedEmail = `blocked-${suffix}@example.com`;
    const shortPasswordEmail = `short-password-${suffix}@example.com`;
    const passwordOne = "Abc123!?";
    const passwordTwo = `LocalAuth-${suffix}-B2!`;
    testEmails.push(emailOne, emailTwo, blockedEmail, shortPasswordEmail);

    const crossOrigin = await callAuth("sign-up/email", {
      method: "POST",
      origin: "https://untrusted.example",
      body: { name: "Blocked User", email: blockedEmail, password: passwordOne },
    });
    expect(crossOrigin.status).not.toBe(200);

    const invalidSignUp = await callAuth("sign-up/email", {
      method: "POST",
      body: { name: "x", email: "not-an-email", password: "short" },
    });
    expect(invalidSignUp.status).toBe(400);

    const sevenCharacterPassword = await callAuth("sign-up/email", {
      method: "POST",
      body: { name: "Short Password", email: shortPasswordEmail, password: "Abc123!" },
    });
    expect(sevenCharacterPassword.status).toBe(400);

    const secondAuthInstance = createAuth(database);
    expect(testAuth.options.rateLimit?.storage).toBe("database");
    expect(secondAuthInstance.options.rateLimit?.storage).toBe("database");

    const signUpOne = await callAuth("sign-up/email", {
      method: "POST",
      body: { name: "Local Test One", email: emailOne, password: passwordOne },
    });
    const signUpTwo = await callAuth("sign-up/email", {
      method: "POST",
      body: { name: "Local Test Two", email: emailTwo, password: passwordTwo },
    });

    expect(signUpOne.status).toBe(200);
    expect(signUpTwo.status).toBe(200);

    const duplicateSignUp = await callAuth("sign-up/email", {
      method: "POST",
      body: { name: "Different Name", email: emailOne.toUpperCase(), password: passwordOne },
    });
    expect(duplicateSignUp.status).toBe(signUpOne.status);

    const createdUsers = await database
      .select({ id: schema.users.id, email: schema.users.email })
      .from(schema.users)
      .where(inArray(schema.users.email, [emailOne, emailTwo]));
    expect(createdUsers).toHaveLength(2);

    const workspaces = await database
      .select({ userId: schema.workspaces.userId })
      .from(schema.workspaces)
      .where(inArray(schema.workspaces.userId, createdUsers.map((user) => user.id)));
    expect(workspaces).toHaveLength(2);
    expect(new Set(workspaces.map((workspace) => workspace.userId)).size).toBe(2);

    const passwordAccounts = await database
      .select({ password: schema.accounts.password })
      .from(schema.accounts)
      .where(inArray(schema.accounts.userId, createdUsers.map((user) => user.id)));
    expect(passwordAccounts).toHaveLength(2);
    expect(passwordAccounts.every((account) => account.password?.startsWith("$argon2id$"))).toBe(true);
    expect(passwordAccounts.some((account) => account.password === passwordOne || account.password === passwordTwo)).toBe(false);

    const loginOne = await callAuth("sign-in/email", {
      method: "POST",
      body: { email: emailOne.toUpperCase(), password: passwordOne, rememberMe: true },
    });
    const loginTwo = await callAuth("sign-in/email", {
      method: "POST",
      body: { email: emailTwo, password: passwordTwo, rememberMe: true },
    });
    expect(loginOne.status).toBe(200);
    expect(loginTwo.status).toBe(200);

    const cookieOne = cookiesFrom(loginOne);
    const cookieTwo = cookiesFrom(loginTwo);
    const cookieAttributes = loginOne.headers.get("set-cookie") ?? "";
    expect(cookieAttributes).toMatch(/HttpOnly/i);
    expect(cookieAttributes).toMatch(/SameSite=Lax/i);
    expect(cookieOne).not.toBe("");
    expect(cookieTwo).not.toBe("");

    const sessionOneResponse = await callAuth("get-session?disableCookieCache=true", { cookie: cookieOne });
    const sessionTwoResponse = await callAuth("get-session?disableCookieCache=true", { cookie: cookieTwo });
    const sessionOne = await sessionOneResponse.json();
    const sessionTwo = await sessionTwoResponse.json();
    expect(sessionOne.user.email).toBe(emailOne);
    expect(sessionTwo.user.email).toBe(emailTwo);
    expect(sessionOne.user.id).not.toBe(sessionTwo.user.id);

    const logout = await callAuth("sign-out", {
      method: "POST",
      body: {},
      cookie: cookieOne,
    });
    expect(logout.status).toBe(200);

    const revokedSessionResponse = await callAuth("get-session?disableCookieCache=true", { cookie: cookieOne });
    expect(await revokedSessionResponse.json()).toBeNull();

    const survivingSessionResponse = await callAuth("get-session?disableCookieCache=true", { cookie: cookieTwo });
    expect((await survivingSessionResponse.json()).user.email).toBe(emailTwo);

    await database
      .update(schema.sessions)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(schema.sessions.id, sessionTwo.session.id));
    const expiredSessionResponse = await callAuth("get-session?disableCookieCache=true", { cookie: cookieTwo });
    expect(await expiredSessionResponse.json()).toBeNull();
  }, 30_000);
});
