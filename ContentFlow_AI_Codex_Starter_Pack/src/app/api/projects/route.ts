import { getDatabase } from "@/db/client";
import { auth } from "@/lib/auth";
import { handleProjectsCollection } from "@/lib/projects-api";

export const runtime = "nodejs";

export function GET(request: Request): Promise<Response> {
  return handleProjectsCollection(request, auth, getDatabase());
}

export function POST(request: Request): Promise<Response> {
  return handleProjectsCollection(request, auth, getDatabase());
}
