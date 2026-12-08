import { getDatabase } from "@/db/client";
import { auth } from "@/lib/auth";
import { handleMaterialById } from "@/lib/materials-api";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  return handleMaterialById(request, id, auth, getDatabase());
}

export async function DELETE(request: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  return handleMaterialById(request, id, auth, getDatabase());
}
