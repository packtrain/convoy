"use client";

import { useEffect, useEffectEvent } from "react";

// A slide change can remount the annotator in the same React commit.
let pendingRelease: { url: string; id: string } | null = null;

export function useLightboxBack(active: boolean, onClose: () => void) {
  const requestClose = useEffectEvent(onClose);

  useEffect(() => {
    if (!active) return;

    const url = window.location.href;
    const reused = pendingRelease?.url === url && history.state?.lightboxId === pendingRelease.id
      ? pendingRelease.id
      : null;
    const id = reused ?? crypto.getRandomValues(new Uint32Array(4)).join("-");
    pendingRelease = null;
    if (!reused) history.pushState({ ...history.state, lightboxId: id }, "");

    function handleBack() {
      if (window.location.href !== url || history.state?.lightboxId === id) return;
      requestClose();
    }

    window.addEventListener("popstate", handleBack);
    return () => {
      window.removeEventListener("popstate", handleBack);
      const release = { url, id };
      pendingRelease = release;
      queueMicrotask(() => {
        if (pendingRelease !== release) return;
        pendingRelease = null;
        if (window.location.href === url && history.state?.lightboxId === id) history.back();
      });
    };
  }, [active]);
}
