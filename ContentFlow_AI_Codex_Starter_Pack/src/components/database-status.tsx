"use client";

import { useEffect, useState } from "react";
import { CircleCheck, CircleX, LoaderCircle, RefreshCw } from "lucide-react";

type DatabaseHealth = {
  status: "ok" | "error";
  database: "connected" | "unavailable";
};

export function DatabaseStatus() {
  const [health, setHealth] = useState<DatabaseHealth | null>(null);
  const [checking, setChecking] = useState(true);

  async function loadHealth(signal?: AbortSignal): Promise<DatabaseHealth> {
    const response = await fetch("/api/health", { cache: "no-store", signal });
    return (await response.json()) as DatabaseHealth;
  }

  function checkHealth() {
    setChecking(true);
    void loadHealth()
      .then(setHealth)
      .catch(() => setHealth({ status: "error", database: "unavailable" }))
      .finally(() => setChecking(false));
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadHealth(controller.signal)
      .then(setHealth)
      .catch(() => {
        if (!controller.signal.aborted) {
          setHealth({ status: "error", database: "unavailable" });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setChecking(false);
        }
      });
    return () => controller.abort();
  }, []);

  const connected = health?.status === "ok";

  return (
    <div className={`db-status${connected ? " is-connected" : " is-unavailable"}`} role="status" aria-live="polite">
      {checking ? (
        <LoaderCircle className="spin" size={16} aria-hidden="true" />
      ) : connected ? (
        <CircleCheck size={16} aria-hidden="true" />
      ) : (
        <CircleX size={16} aria-hidden="true" />
      )}
      <span>{checking ? "Проверяем базу" : connected ? "База данных подключена" : "База данных недоступна"}</span>
      {!checking && !connected && (
          <button className="status-retry" onClick={checkHealth} type="button" aria-label="Проверить подключение ещё раз">
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}