/** @vitest-environment jsdom */
import { render, cleanup } from "@testing-library/react";
import { ConvexReactClient } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "@/convex/_generated/api";

let client: ConvexReactClient;
vi.mock("@/lib/auth/hooks", () => ({
  AuthProvider: (props: { client: ConvexReactClient }) => {
    client = props.client;
    return null;
  },
}));
vi.mock("@/components/blocks/backend-version-gate", () => ({ BackendVersionGate: () => null }));

afterEach(async () => {
  cleanup();
  await client?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function blocksReload() {
  return !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
}

test("document bookkeeping does not block reload, but pending edits do", async () => {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://test.convex.cloud");
  let connect!: () => void;
  class Socket {
    onopen!: () => void;
    onclose!: () => void;
    constructor() {
      connect = () => this.onopen();
    }
    send() {}
    close() {
      this.onclose();
    }
  }
  vi.stubGlobal("WebSocket", Socket);
  const { ConvexClientProvider } = await import("./convex-client-provider");
  render(<ConvexClientProvider>{null}</ConvexClientProvider>);
  client.connectionState();
  connect();

  for (const sync of [api.tasks.sync, api.artifacts.artifactSync]) {
    void client.mutation(sync.open, { id: "doc" });
    void client.mutation(sync.heartbeat, { id: "doc", sessionId: "tab" });
    void client.mutation(sync.disconnect, { sessionToken: "session" });
  }
  expect(blocksReload()).toBe(false);
  vi.spyOn(ConvexReactClient.prototype, "mutation").mockResolvedValueOnce(null);
  const edit = client.mutation(api.tasks.sync.submitSteps, { id: "doc", version: 1, clientId: "tab", steps: ["edit"] });
  expect(blocksReload()).toBe(true);
  await edit;
  expect(blocksReload()).toBe(false);

  vi.spyOn(ConvexReactClient.prototype, "action").mockRejectedValueOnce(new Error("offline"));
  const action = client.action(makeFunctionReference<"action">("test:save"), {});
  expect(blocksReload()).toBe(true);
  await expect(action).rejects.toThrow("offline");
  expect(blocksReload()).toBe(false);
});
