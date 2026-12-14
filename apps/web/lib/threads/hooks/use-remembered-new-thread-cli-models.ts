"use client";

import { useCallback, useEffect, useState } from "react";
import type { CliModel, CliTypeSlug } from "@/lib/threads/types";
import {
  loadRememberedNewThreadCliSelection,
  rememberNewThreadCliModel,
  subscribeRememberedNewThreadCliSelection,
  type RememberedNewThreadCliSelection,
} from "@/lib/threads/remembered-new-thread-cli-models";

export function useRememberedNewThreadCliModels() {
  const [selection, setSelection] = useState<RememberedNewThreadCliSelection>(
    () => loadRememberedNewThreadCliSelection(),
  );

  useEffect(
    () => subscribeRememberedNewThreadCliSelection(() => setSelection(loadRememberedNewThreadCliSelection())),
    [],
  );

  // The subscription above picks up the write.
  const rememberCliModel = useCallback(
    (cliType: CliTypeSlug, cliModel: CliModel | undefined, cliEffort?: string | undefined) => {
      rememberNewThreadCliModel(cliType, cliModel, cliEffort);
    },
    [],
  );

  return {
    rememberedCliModels: selection.modelsByCliType,
    rememberedCliEfforts: selection.effortsByCliType,
    rememberedCliType: selection.lastCliType,
    rememberCliModel,
  };
}
