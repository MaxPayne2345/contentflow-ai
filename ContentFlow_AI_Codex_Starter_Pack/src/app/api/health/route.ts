import { sql } from "drizzle-orm";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";

export async function GET(): Promise<Response> {
  try {
    await getDatabase().execute(sql`select 1`);

    return Response.json({ status: "ok", database: "connected" });
  } catch {
    return Response.json(
      {
        status: "error",
        database: "unavailable",
        message: "База данных недоступна или не настроена.",
      },
      { status: 503 },
    );
  }
}