"use client";

import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { Suspense, useEffect, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import { Centered } from "@/components/custom/centered";
import { Spinner } from "@/components/custom/spinner";
import { RouteErrorState } from "@/components/blocks/auth/route-error-state";
import { useAppAuthReadiness } from "@/lib/auth/use-app-auth-readiness";
import { AUTH_REDIRECT_PARAM, buildAuthPathWithRedirect, isAppEntryRedirect, sanitizeAuthRedirectUrl } from "@/lib/routing/auth-redirects";
import { appRoute, targetFromHref, useNavigation } from "@/lib/navigation";
import { USER_ERROR_CODES } from "@/convex/users/errors";

type OnboardingFailure = {
  error: Error;
  variant: "auth" | "generic";
};

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error("Failed to set up your account");
}

function isAuthenticationOnboardingError(error: unknown): boolean {
  if (!(error instanceof ConvexError)) return false;

  const data: unknown = error.data;
  return typeof data === "object" && data !== null && "code" in data && data.code === USER_ERROR_CODES.AUTH_NOT_AUTHENTICATED;
}

function AuthCallbackContent() {
  const { status: authStatus } = useAppAuthReadiness();
  const store = useMutation(api.users.core.store);
  const onboard = useMutation(api.users.core.onboard);
  const navigation = useNavigation();
  const [onboardingFailure, setOnboardingFailure] = useState<OnboardingFailure | null>(null);
  const hasProcessed = useRef(false);

  useEffect(() => {
    if (authStatus === "loading" || authStatus === "timed-out" || hasProcessed.current) {
      return;
    }

    // Not `navigation.location`: on first render that is still the previous page's, and this runs once.
    const searchParams = new URLSearchParams(window.location.search);

    if (authStatus === "signed-out") {
      navigation.replace(
        targetFromHref(buildAuthPathWithRedirect(appRoute.authSignIn().pathname, searchParams.get(AUTH_REDIRECT_PARAM), window.location.origin))
      );
      return;
    }

    hasProcessed.current = true;

    const redirectUrl = sanitizeAuthRedirectUrl(searchParams.get(AUTH_REDIRECT_PARAM), window.location.origin);
    const target = redirectUrl && new URL(redirectUrl, window.location.origin);
    const desktop = target && target.pathname === appRoute.cliLogin("").pathname &&
      target.searchParams.get("desktop") === "1" && target.searchParams.has("challenge");
    // Desktop creates the workspace after folder confirmation.
    const account = desktop ? store().then(() => null) : onboard();
    account
      .then((result) => {
        // A deep link wins over open setup (docs/specs/onboarding.md#who-sees-it).
        if (redirectUrl && !isAppEntryRedirect(redirectUrl)) {
          navigation.replace(targetFromHref(redirectUrl));
        } else if (result?.setupPending) {
          navigation.replace(appRoute.onboarding());
        } else if (redirectUrl) {
          navigation.replace(targetFromHref(redirectUrl));
        } else if (result) {
          navigation.replace(appRoute.organization(result.organizationSlug));
        }
      })
      .catch((error) => {
        console.error("Failed to onboard user:", error);
        setOnboardingFailure({
          error: toError(error),
          variant: isAuthenticationOnboardingError(error) ? "auth" : "generic",
        });
      });
  }, [authStatus, navigation, onboard, store]);

  if (onboardingFailure) {
    return <RouteErrorState error={onboardingFailure.error} variant={onboardingFailure.variant} />;
  }

  if (authStatus === "timed-out") {
    return <RouteErrorState variant="auth" />;
  }

  return (
    <Centered variant="screen">
      <Spinner size="large" text="Setting up your account" />
    </Centered>
  );
}

export default function AuthCallbackPage() {
  return (
    <Suspense
      fallback={
        <Centered variant="screen">
          <Spinner size="large" text="Loading…" />
        </Centered>
      }
    >
      <AuthCallbackContent />
    </Suspense>
  );
}
