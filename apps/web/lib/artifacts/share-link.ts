import { toast } from "@/lib/toast";

/** Copies an artifact page's absolute URL and says whether it worked; never throws. */
export async function copyArtifactLink(path: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(`${window.location.origin}${path}`);
    toast.success("Link copied to clipboard");
  } catch {
    toast.error("Could not copy the link");
  }
}
