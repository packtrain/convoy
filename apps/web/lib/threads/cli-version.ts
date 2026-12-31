/** First @useconvoy/cli that reads a message's `pr(github):` line (docs/specs/github-integration.md). */
export const ATTACHED_PULL_REQUEST_MIN_CLI_VERSION = "0.142.0";
/** First @useconvoy/cli that reads a message's `issue(github):` line (docs/specs/github-issues.md#attached-issues). */
export const ATTACHED_ISSUE_MIN_CLI_VERSION = "0.228.0";
/** First @useconvoy/cli that writes an annotated image's notes next to it (docs/specs/cli-thread-image-annotations.md#cli-delivery). */
export const ANNOTATED_IMAGE_MIN_CLI_VERSION = "0.239.0";
/** First @useconvoy/cli that reads a message's `artifact(convoy):` lines (docs/specs/task-artifacts.md, OS-3036). */
export const MESSAGE_ARTIFACTS_MIN_CLI_VERSION = "0.240.0";
/** First @useconvoy/cli that answers Antigravity's `/usage`; older ones send it as a prompt (docs/specs/cli-antigravity-runtime.md#account-usage). */
export const ANTIGRAVITY_USAGE_MIN_CLI_VERSION = "0.292.0";

function parts(version: string): number[] {
  return version.split(".").map((part) => Number.parseInt(part, 10) || 0);
}

/** False for CLIs older than `min`, including ones too old to report a version. */
export function isCliVersionAtLeast(appVersion: string | undefined, min: string): boolean {
  if (!appVersion) {
    return false;
  }
  const have = parts(appVersion);
  const need = parts(min);
  for (let i = 0; i < need.length; i++) {
    if ((have[i] ?? 0) !== need[i]) {
      return (have[i] ?? 0) > need[i];
    }
  }
  return true;
}

export function supportsAttachedPullRequest(appVersion: string | undefined): boolean {
  return isCliVersionAtLeast(appVersion, ATTACHED_PULL_REQUEST_MIN_CLI_VERSION);
}

export function supportsAttachedIssue(appVersion: string | undefined): boolean {
  return isCliVersionAtLeast(appVersion, ATTACHED_ISSUE_MIN_CLI_VERSION);
}

export function supportsAnnotatedImages(appVersion: string | undefined): boolean {
  return isCliVersionAtLeast(appVersion, ANNOTATED_IMAGE_MIN_CLI_VERSION);
}

export function supportsMessageArtifacts(appVersion: string | undefined): boolean {
  return isCliVersionAtLeast(appVersion, MESSAGE_ARTIFACTS_MIN_CLI_VERSION);
}
