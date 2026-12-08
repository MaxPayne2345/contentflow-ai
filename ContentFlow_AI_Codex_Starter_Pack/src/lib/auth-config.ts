import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import { sendAuthEmail } from "@/lib/email";
import { hashPassword, verifyPassword } from "@/lib/password";

type AuthDatabase = PostgresJsDatabase<typeof schema>;

const appUrl = process.env.APP_URL ?? "http://localhost:3000";
const isProduction = process.env.NODE_ENV === "production";
const hasEmailDelivery = Boolean(
  process.env.SMTP_HOST && process.env.SMTP_PORT && process.env.SMTP_FROM,
);
const trustedProxies = (process.env.AUTH_TRUSTED_PROXIES ?? "")
  .split(",")
  .map((address) => address.trim())
  .filter(Boolean);

export function createAuth(database: AuthDatabase) {
  return betterAuth({
    appName: "ContentFlow AI",
    baseURL: appUrl,
    trustedOrigins: [appUrl],
    database: drizzleAdapter(database, {
      provider: "pg",
      schema: {
        ...schema,
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
        rateLimit: schema.auth_rate_limits,
      },
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      requireEmailVerification: isProduction,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      password: {
        hash: hashPassword,
        verify: verifyPassword,
      },
      sendResetPassword: hasEmailDelivery
        ? async ({ user, url }) => {
            void sendAuthEmail({
              to: user.email,
              subject: "Сброс пароля ContentFlow AI",
              text: `Чтобы задать новый пароль, откройте ссылку: ${url}`,
            }).catch(() => undefined);
          }
        : undefined,
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "auth_rate_limits",
      window: 60,
      max: 100,
      customRules: {
        "/sign-up/email": { window: 3600, max: isProduction ? 5 : 50 },
        "/sign-in/email": { window: 600, max: isProduction ? 10 : 50 },
      },
    },
    user: { modelName: "users" },
    session: {
      modelName: "sessions",
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: false },
    },
    account: { modelName: "accounts" },
    verification: { modelName: "verifications" },
    advanced: {
      ipAddress: trustedProxies.length
        ? { ipAddressHeaders: ["x-forwarded-for"], trustedProxies }
        : { ipAddressHeaders: [] },
      useSecureCookies: isProduction,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        path: "/",
      },
    },
    emailVerification: {
      sendOnSignUp: isProduction && hasEmailDelivery,
      sendVerificationEmail: hasEmailDelivery
        ? async ({ user, url }) => {
            void sendAuthEmail({
              to: user.email,
              subject: "Подтверждение email ContentFlow AI",
              text: `Чтобы подтвердить адрес, откройте ссылку: ${url}`,
            }).catch(() => undefined);
          }
        : undefined,
    },
  });
}

export const productionSignupEnabled =
  !isProduction || (process.env.AUTH_SIGNUP_ENABLED === "true" && hasEmailDelivery);