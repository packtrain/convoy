export const deployment = process.env.NEXT_PUBLIC_CONVEX_URL;
export const installCommand = "npm install -g @useconvoy/cli";

/** `--url` skips the login prompt's HTTPS check, so a local http backend still connects (onboarding.md#connect-your-machine). */
export function setupCommand(tui: boolean, url = process.env.NEXT_PUBLIC_CONVEX_URL) {
  if (tui) return "convoy tui";
  return url && !url.startsWith("https://") ? `convoy login --url ${url}` : "convoy login";
}
