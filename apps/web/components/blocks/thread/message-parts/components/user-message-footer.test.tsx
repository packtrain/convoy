// @vitest-environment jsdom

import { afterEach, describe, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { UserMessageFooter } from "./user-message-footer";

// New file: the closest test, AssistantCliMessage's "names the key a Claude run used", renders the reply's run details, not this footer.
describe("UserMessageFooter", () => {
  afterEach(cleanup);

  test("names a keyed model's key in its own row (OS-2802)", () => {
    const { rerender } = render(<UserMessageFooter cliType="claude-code" cliModel="sonnet@work-bedrock" createdAt={0} />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("Model").parentElement?.textContent).toBe("ModelSonnet");
    expect(screen.getByText("Key").parentElement?.textContent).toBe("Keywork-bedrock");

    rerender(<UserMessageFooter cliType="claude-code" cliModel="sonnet" createdAt={0} />);
    expect(screen.queryByText("Key")).toBeNull();
  });
});
