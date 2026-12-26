/** Normalize the client origin. Desktop discovers the other origins during login. */
export function deploymentUrl(value: string): string | null {
  const input = value.trim();
  const explicit = /^https?:\/\//i.test(input);
  const address = explicit ? input : `https://${input}`;
  if (!/^https?:\/\/[^/?#@\\\s]+\/*$/i.test(address)) return null;
  try {
    const { origin, hostname } = new URL(address);
    if (!explicit && !hostname.includes(".")) return null;
    if (hostname.endsWith(".convex.site") || hostname === "dashboard.convex.dev") return null;
    return origin;
  } catch {
    return null;
  }
}

export function fallbackSiteUrl(url: string): string | null {
  const fallback = new URL(url);
  if (fallback.hostname.endsWith(".convex.cloud")) {
    fallback.hostname = fallback.hostname.replace(/\.convex\.cloud$/, ".convex.site");
  } else if (fallback.port === "3210") {
    fallback.port = "3211";
  } else {
    return null;
  }
  return fallback.origin;
}
