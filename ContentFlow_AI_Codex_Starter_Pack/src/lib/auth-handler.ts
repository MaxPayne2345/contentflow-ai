import { signInSchema, signUpSchema } from "@/lib/auth-validation";

type AuthHandler = {
  handler: (request: Request) => Promise<Response>;
};

type AuthHandlerOptions = {
  baseUrl: string;
  signupEnabled: boolean;
};

export function createAuthRequestHandler(auth: AuthHandler, options: AuthHandlerOptions) {
  const trustedOrigin = new URL(options.baseUrl).origin;

  return async function handleAuthRequest(request: Request): Promise<Response> {
    const requestUrl = new URL(request.url);
    const isSignUp = request.method === "POST" && requestUrl.pathname.endsWith("/sign-up/email");
    const isSignIn = request.method === "POST" && requestUrl.pathname.endsWith("/sign-in/email");
    const isMutation = !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase());

    if (isMutation && request.headers.get("origin") !== trustedOrigin) {
      return Response.json(
        { error: { code: "UNTRUSTED_ORIGIN", message: "Запрос отклонён." } },
        { status: 403 },
      );
    }

    if (isSignUp && !options.signupEnabled) {
      return Response.json(
        { error: { code: "SIGNUP_DISABLED", message: "Регистрация временно недоступна." } },
        { status: 503 },
      );
    }

    if (isSignUp || isSignIn) {
      let body: unknown;
      try {
        body = await request.clone().json();
      } catch {
        return Response.json(
          { error: { code: "INVALID_INPUT", message: "Проверьте введённые данные." } },
          { status: 400 },
        );
      }

      const parsed = (isSignUp ? signUpSchema : signInSchema).safeParse(body);
      if (!parsed.success) {
        return Response.json(
          {
            error: {
              code: "INVALID_INPUT",
              message: "Проверьте введённые данные.",
              fields: parsed.error.issues.map((issue) => ({
                field: issue.path.join("."),
                code: issue.code,
              })),
            },
          },
          { status: 400 },
        );
      }

      const headers = new Headers(request.headers);
      headers.delete("content-length");
      const normalizedBody: Record<string, unknown> = {
        ...body as Record<string, unknown>,
        email: parsed.data.email.toLowerCase(),
        password: parsed.data.password,
      };
      if (isSignUp) {
        normalizedBody.name = signUpSchema.parse(body).name;
      }

      request = new Request(request.url, {
        method: request.method,
        headers,
        body: JSON.stringify(normalizedBody),
      });
    }

    return auth.handler(request);
  };
}