import { getDatabase } from "@/db/client";
import { auth } from "@/lib/auth";
import { handleMaterialProcessing } from "@/lib/material-processing-api";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  return handleMaterialProcessing(request, id, auth, getDatabase());
}

export async function POST(request: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  return handleMaterialProcessing(request, id, auth, getDatabase());
}
