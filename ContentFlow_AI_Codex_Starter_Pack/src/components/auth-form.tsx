"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { authClient } from "@/lib/auth-client";

type AuthMode = "sign-in" | "sign-up";

const emailSchema = z.string().trim().email("Введите корректный email.").max(320);
const passwordSchema = z.string().min(12, "Пароль должен содержать минимум 12 символов.").max(128);
const registrationSchema = z
  .object({
    name: z.string().trim().min(2, "Имя должно содержать минимум 2 символа.").max(80),
    email: emailSchema,
    password: passwordSchema,
    passwordConfirmation: z.string(),
  })
  .refine((value) => value.password === value.passwordConfirmation, {
    path: ["passwordConfirmation"],
    message: "Пароли не совпадают.",
  });

export function AuthForm({ mode, registered = false }: { mode: AuthMode; registered?: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [fieldError, setFieldError] = useState("");
  const isSignUp = mode === "sign-up";

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    setFieldError("");

    const formData = new FormData(event.currentTarget);
    const values = Object.fromEntries(formData.entries());
    const parsed = isSignUp
      ? registrationSchema.safeParse(values)
      : z.object({ email: emailSchema, password: passwordSchema }).safeParse(values);

    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? "Проверьте введённые данные.");
      return;
    }

    setPending(true);
    try {
      if (isSignUp) {
        const registration = parsed.data as z.infer<typeof registrationSchema>;
        const result = await authClient.signUp.email({
          name: registration.name,
          email: registration.email,
          password: registration.password,
          callbackURL: "/",
        });

        if (result.error) {
          setMessage("Не удалось завершить регистрацию. Проверьте данные или попробуйте войти.");
          return;
        }

        router.replace("/sign-in?registered=1");
        return;
      }

      const login = parsed.data as { email: string; password: string };
      const result = await authClient.signIn.email({
        email: login.email,
        password: login.password,
        rememberMe: true,
      });

      if (result.error) {
        setMessage("Не удалось войти. Проверьте email и пароль.");
        return;
      }

      router.replace("/");
      router.refresh();
    } catch {
      setMessage("Сервис временно недоступен. Попробуйте позже.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-panel" aria-labelledby="auth-title">
        <Link className="brand auth-brand" href="/sign-in" aria-label="ContentFlow AI">
          <span className="brand-mark" aria-hidden="true">cf</span>
          <span className="brand-name">contentflow<span>ai</span></span>
        </Link>
        <p className="eyebrow">РАБОЧЕЕ ПРОСТРАНСТВО ДЛЯ КОНТЕНТА</p>
        <h1 id="auth-title">{isSignUp ? "Создать аккаунт" : "С возвращением"}</h1>
        <p className="auth-intro">
          {isSignUp ? "Начните собирать идеи и материалы в одном месте." : "Войдите, чтобы продолжить работу над проектами."}
        </p>

        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          {isSignUp && (
            <label className="form-field">
              <span>Имя</span>
              <input autoComplete="name" maxLength={80} name="name" required />
            </label>
          )}
          <label className="form-field">
            <span>Email</span>
            <input autoComplete="email" inputMode="email" maxLength={320} name="email" required type="email" />
          </label>
          <label className="form-field">
            <span>Пароль</span>
            <input autoComplete={isSignUp ? "new-password" : "current-password"} maxLength={128} minLength={12} name="password" required type="password" />
          </label>
          {isSignUp && (
            <label className="form-field">
              <span>Повторите пароль</span>
              <input autoComplete="new-password" maxLength={128} minLength={12} name="passwordConfirmation" required type="password" />
            </label>
          )}

          {fieldError && <p className="form-error" role="alert">{fieldError}</p>}
          {registered && !message && <p className="form-message" role="status">Аккаунт создан. Теперь войдите.</p>}
          {message && <p className="form-message" role="status">{message}</p>}

          <button className="auth-submit" disabled={pending} type="submit">
            {pending ? "Подождите…" : isSignUp ? "Зарегистрироваться" : "Войти"}
          </button>
        </form>

        <p className="auth-switch">
          {isSignUp ? "Уже есть аккаунт?" : "Впервые в ContentFlow?"}{" "}
          <Link href={isSignUp ? "/sign-in" : "/sign-up"}>{isSignUp ? "Войти" : "Создать аккаунт"}</Link>
        </p>
      </section>
    </main>
  );
}