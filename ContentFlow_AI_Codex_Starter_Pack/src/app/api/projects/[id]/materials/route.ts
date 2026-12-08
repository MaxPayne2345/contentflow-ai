import { getDatabase } from "@/db/client";
import { auth } from "@/lib/auth";
import { handleProjectMaterials } from "@/lib/materials-api";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  return handleProjectMaterials(request, id, auth, getDatabase());
}

export async function POST(request: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  return handleProjectMaterials(request, id, auth, getDatabase());
}
