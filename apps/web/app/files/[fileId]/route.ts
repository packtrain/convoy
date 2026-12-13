import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";

export const dynamic = "force-dynamic";

/** A project file's stable link: redirects to the stored blob (docs/specs/project-files.md#links). */
export async function GET(_request: Request, { params }: { params: Promise<{ fileId: string }> }) {
  const { fileId } = await params;
  // Where this server reaches the backend, as in lib/auth/convex-auth-server.ts.
  const convexUrl = process.env.CONVEX_SERVER_URL || process.env.NEXT_PUBLIC_CONVEX_URL!;
  const url = await new ConvexHttpClient(convexUrl).query(api.projects.files.getProjectFileUrl, { fileId });
  if (!url) return new Response("File not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "private, max-age=3600" } });
}
