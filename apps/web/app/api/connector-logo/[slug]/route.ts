// Serves a catalog service's logo, so a browser never asks Composio for it (docs/specs/connectors.md#icons-and-headers).

/** The largest logo in use is about 150 KB. */
const MAX_BYTES = 512_000;

const missing = () => new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=300" } });

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!/^[a-z0-9_-]{1,100}$/.test(slug)) return missing();
  try {
    const found = await fetch(`https://logos.composio.dev/api/${slug}`, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      // Next.js would read the whole file for its own copy, whatever its size.
      cache: "no-store",
    });
    const type = found.headers.get("content-type") ?? "";
    // The host answers 200 with a picture of its own for a service it doesn't know.
    const usable = found.ok && !found.headers.has("x-logo-fallback") && /^image\/(svg\+xml|png|jpeg|webp)\b/.test(type);
    if (!usable || !found.body) return missing();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    const reader = found.body.getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      size += part.value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return missing();
      }
      chunks.push(part.value);
    }
    if (size === 0) return missing();
    return new Response(new Blob(chunks), {
      headers: {
        "Content-Type": type,
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
        // An SVG opened on its own is a document on our origin: nothing in it may run or load.
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      },
    });
  } catch {
    return missing();
  }
}
