import { getDatabase } from "@/db/client";
import { auth } from "@/lib/auth";
import { handleMaterialProcessingRetry } from "@/lib/material-processing-api";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  return handleMaterialProcessingRetry(request, id, auth, getDatabase());
}
