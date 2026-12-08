"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";

export function SignOutPanel() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function signOut() {
    setPending(true);
    setError("");

    try {
      const result = await authClient.signOut();
      if (result.error) {
        setError("Не удалось завершить сеанс. Попробуйте ещё раз.");
        return;
      }

      router.replace("/sign-in");
      router.refresh();
    } catch {
      setError("Сервис временно недоступен. Попробуйте позже.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-panel signout-panel" aria-labelledby="signout-title">
        <p className="eyebrow">ЗАВЕРШЕНИЕ СЕАНСА</p>
        <h1 id="signout-title">Выйти из аккаунта?</h1>
        <p className="auth-intro">Текущий сеанс будет отозван на этом устройстве.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="auth-submit" disabled={pending} onClick={signOut} type="button">
          {pending ? "Завершаем сеанс…" : "Выйти"}
        </button>
      </section>
    </main>
  );
}