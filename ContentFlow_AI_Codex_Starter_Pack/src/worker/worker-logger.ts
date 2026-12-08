export type WorkerLogger = (
  event: string,
  fields?: Record<string, string | number | boolean | null>,
) => void;

export const consoleWorkerLogger: WorkerLogger = (event, fields = {}) => {
  console.info(JSON.stringify({
    timestamp: new Date().toISOString(),
    event,
    ...fields,
  }));
};
