import { describe, expect, test, vi } from "vitest";

const { callToolMock } = vi.hoisted(() => ({ callToolMock: vi.fn() }));
vi.mock("./handlers", () => ({ callTool: callToolMock }));

import type { ActionCtx } from "../_generated/server";
import { DocumentBusyError } from "../lib/collaboration/sync";
import { dispatch } from "./router";

// handler.test.ts runs tools on convex-test, which never raises a write conflict.
describe("dispatch tools/call", () => {
  test("returns a busy document as a retryable tool error, not invalid params (OS-2938)", async () => {
    callToolMock.mockRejectedValueOnce(new DocumentBusyError());

    const response = await dispatch({} as ActionCtx, "sk_test", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "replace_in_task_artifact", arguments: {} },
    }, undefined);

    expect(response).not.toHaveProperty("error");
    const result = (response as { result: { isError: boolean; content: { text: string }[] } }).result;
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toMatchObject({ ok: false, code: "document_busy", message: expect.stringMatching(/^Document busy/) });
  });
});
