import { auth, productionSignupEnabled } from "@/lib/auth";
import { createAuthRequestHandler } from "@/lib/auth-handler";

export const runtime = "nodejs";

const handleAuth = createAuthRequestHandler(auth, {
  baseUrl: process.env.APP_URL ?? "http://localhost:3000",
  signupEnabled: productionSignupEnabled,
});

export const GET = handleAuth;
export const POST = handleAuth;