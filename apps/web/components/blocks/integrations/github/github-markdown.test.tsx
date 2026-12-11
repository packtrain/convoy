/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { GithubMarkdown, GithubReferencesContext } from "./github-markdown";

afterEach(cleanup);

// A row of Vercel's deployment comment, as GitHub serves it.
const vercelRow = [
  "| Project | Deployment |",
  "| :--- | :----- |",
  '| <a href="https://vercel.com/p"><sup><img src="https://vercel.com/avatar.png" width="16" height="16" align="middle" alt="avatar" /></sup></a> [convoy-docs](https://vercel.com/p) | ![Ready](https://vercel.com/static/status/ready.svg) [Ready](https://vercel.com/d) |',
].join("\n");

describe("GithubMarkdown (OS-2403)", () => {
  test("images sit inline with their text, without Streamdown's image wrapper", () => {
    const { container } = render(<GithubMarkdown>{vercelRow}</GithubMarkdown>);

    expect(container.querySelector('[data-streamdown="image-wrapper"]')).toBeNull();
    expect(screen.getByAltText("Ready").className).toContain("align-middle");
  });

  test("a superscript holding only an image is dropped, so it doesn't lift the image", () => {
    render(<GithubMarkdown>{vercelRow}</GithubMarkdown>);

    expect(screen.getByAltText("avatar").closest("sup")).toBeNull();
  });

  test("a superscript with text stays a superscript", () => {
    render(<GithubMarkdown>{"x<sup>2</sup>"}</GithubMarkdown>);

    expect(screen.getByText("2").tagName).toBe("SUP");
  });

  test("an @mention is bold, as on GitHub; an email, code, and a link aren't", () => {
    const { container } = render(<GithubMarkdown>{"cc @octo-cat, (@sam) me@example.com `@code` [@link](https://x.dev)"}</GithubMarkdown>);

    expect([...container.querySelectorAll('[data-streamdown="strong"]')].map((strong) => strong.textContent)).toEqual(["@octo-cat", "@sam"]);
  });

  test("#n opens the issue reader and the project's task refs open the Task; code, links and lookalikes stay text (OS-2820)", () => {
    const body = [
      "see #12 and OS-123. Not `#3` or `OS-4`, a#7, #8x, AB-1, UTF-8, [#9 OS-9](https://x.dev), @OS-5, acme/web#6,",
      '<code>#13 OS-13</code> <a href="https://x.dev">#14 OS-14</a>',
      "\n```\n#10 OS-11\n```",
    ].join("\n");
    const { container } = render(
      <GithubReferencesContext.Provider value={{ organizationSlug: "acme", projectAlias: "OS", repositoryId: "repo_1" }}>
        <GithubMarkdown>{body}</GithubMarkdown>
      </GithubReferencesContext.Provider>
    );

    expect([...container.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["#12", "/o/acme/OS/issues?repo=repo_1&issue=12"],
      ["OS-123", "/o/acme/OS/tasks/OS-123"],
    ]);
    // The task ref is the app's task chip, as in thread messages.
    expect(screen.getByTestId("task-link-chip").textContent).toBe("OS-123");
  });

  test("without a reader around it, #n stays text", () => {
    const { container } = render(<GithubMarkdown>{"see #12"}</GithubMarkdown>);

    expect(container.querySelector("a")).toBeNull();
  });
});
