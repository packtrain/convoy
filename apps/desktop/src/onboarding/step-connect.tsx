import { openUrl } from "@tauri-apps/plugin-opener";
import { deploymentUrl } from "../../../web/lib/onboarding/url";
import { appRoute } from "../../../web/lib/navigation/routes";
import { href } from "../../../web/lib/navigation/target";
import { desktopRequest, resolveSiteUrl, pollBrowserLogin, startBrowserLogin, type Enrollment } from "@/lib/backend";

export interface Account {
  enrollment: Enrollment;
  origin: string;
}

export async function approveComputer(
  address: string,
  signal: AbortSignal,
  checks: EventTarget,
  onBrowserOpen: () => void
): Promise<Account> {
  const url = deploymentUrl(address);
  if (!url) throw new Error("Enter a valid Convex deployment URL.");
  const { hostname } = await desktopRequest<{ hostname: string }>({ op: "check", url });
  signal.throwIfAborted();
  const siteUrl = await resolveSiteUrl(url);
  signal.throwIfAborted();
  const start = await startBrowserLogin(siteUrl, hostname);
  signal.throwIfAborted();
  const origin = new URL(start.loginUrl).origin;
  const challenge = href(appRoute.cliLogin(start.challengeId, true));
  const auth = appRoute.authSignIn(challenge);
  await openUrl(new URL(href(auth), origin).href);
  signal.throwIfAborted();
  onBrowserOpen();
  const result = await pollBrowserLogin(url, start, signal, checks);
  signal.throwIfAborted();
  if (result.status === "denied") throw new Error("Approval denied. Try again to connect this Mac.");
  if (result.status === "expired") throw new Error("Approval expired. Try again for a new link.");
  return { enrollment: result.enrollment, origin };
}
