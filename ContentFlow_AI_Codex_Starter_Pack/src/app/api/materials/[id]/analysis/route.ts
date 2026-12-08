import { getDatabase } from "@/db/client";
import { auth } from "@/lib/auth";
import { handleMaterialAnalysis } from "@/lib/material-processing-api";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  return handleMaterialAnalysis(request, id, auth, getDatabase());
}
