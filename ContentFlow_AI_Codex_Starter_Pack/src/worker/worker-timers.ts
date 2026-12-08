import { setTimeout as sleep } from "node:timers/promises";

export async function waitForWorkerDelay(
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  try {
    await sleep(delayMs, undefined, signal ? { signal } : undefined);
  } catch (error) {
    if (signal?.aborted) {
      return;
    }
    throw error;
  }
}

