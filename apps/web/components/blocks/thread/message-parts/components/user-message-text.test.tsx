/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import type { MessageEvent } from "@/convex/lib/contracts/validators";
import { UserMessageText } from "./user-message-text";

describe("UserMessageText", () => {
  test("renders slash command markdown links as blue text", () => {
    render(<UserMessageText text="Use [/client-summary](convoy://command/org:client-summary)." />);

    const command = screen.getByText("/client-summary");
    expect(command.classList.contains("text-info")).toBe(true);
    expect(command.getAttribute("data-slash-command-canonical-key")).toBe("org:client-summary");
  });

  // OS-1784: skill mentions share the `/` trigger, so the accent is what tells
  // them apart from a Prompt mention in a dense thread.
  test("renders skill markdown links as violet text", () => {
    render(<UserMessageText text="Use [/pdf-tools](convoy://skill/pdf-tools)." />);

    const skill = screen.getByText("/pdf-tools");
    expect(skill.classList.contains("text-violet-600")).toBe(true);
    expect(skill.getAttribute("data-slash-command-canonical-key")).toBe("skill:pdf-tools");
  });

  // OS-2739: the agent gets the slug; the thread shows a colored pill without it.
  // OS-2740: the color is the runtime's, so Antigravity's Claude model is blue, not orange.
  test("renders model mentions as runtime-colored pills that hide the slug", () => {
    const { container } = render(
      <UserMessageText text="Ask @[Claude Opus 5.5](model:claude-code/opus-5-5) or @[Claude Sonnet 5.5](model:antigravity/claude-sonnet-5-5) via [/plan](convoy://command/org:plan), not @[X](model:cursor/x)." />
    );

    container.querySelectorAll("svg").forEach((icon) => icon.remove());
    expect(container.textContent).toBe("Ask Claude Opus 5.5 or Claude Sonnet 5.5 via /plan, not @[X](model:cursor/x).");
    const [claudeCode, antigravity] = container.querySelectorAll("[data-model-mention]");
    expect(claudeCode.classList.contains("text-[#D97757]")).toBe(true);
    expect(antigravity.classList.contains("text-[#1C69FF]")).toBe(true);
    expect(screen.getByText("/plan").classList.contains("text-info")).toBe(true);
  });

  // OS-3439. Closest: the model test above and the attachment one below, one per renderer; both assert model attributes.
  test.each([undefined, [{ storageId: "f", fileName: "a.txt", contentType: "text/plain", fileSize: 1, uploadedAt: 1 }]])("shows agent, workflow, automation and List mentions by name, with the ID on hover", (attachments) => {
    const { container } = render(
      <UserMessageText messageId="m1" attachments={attachments} text="Ask @[Reviewer](agent:ag1), @[Release](workflow:wf1), @[Nightly](automation:au1) and @[Backlog](list:backlog), not @[X](task:1)." />
    );
    expect(container.textContent).toBe("Ask Reviewer, Release, Nightly and Backlog, not @[X](task:1).");
    expect([...container.querySelectorAll("[data-resource-mention]")].map((pill) => pill.getAttribute("title"))).toEqual(["Agent Reviewer (ag1)", "Workflow Release (wf1)", "Automation Nightly (au1)", "List Backlog (backlog)"]);
  });

  // OS-3474. Closest: a decision on a change, which has one line and no prompt above it.
  test.each([undefined, [{ storageId: "f", fileName: "a.txt", contentType: "text/plain", fileSize: 1, uploadedAt: 1 }]])("an automation's message shows its values in place as text, and the event closed under it", (attachments) => {
    const prompt = "Use [/plan](convoy://command/org:plan) on {{event.title}} by {{event.author}}: {{event.description}}\n> {{event.title}}";
    const title = "[/deploy](convoy://command/org:deploy) @src/a.ts {{event.author}}";
    const text = `${prompt}\n\nEvent: Issue opened\nevent.title: ${title}`;
    const sentBy = { kind: "automation" as const, automationId: "a1" as Id<"automations">, event: { line: "Issue opened", at: prompt.length, values: [{ name: "title", value: title }, { name: "author", value: "octocat" }] } };
    const { container } = render(<UserMessageText messageId="m1" attachments={attachments} text={text} sentBy={sentBy} />);

    const details = container.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("Issue opened");
    // The command is the prompt's. What the event says is never one, nor searched for a variable.
    expect([...container.querySelectorAll("[data-slash-command-text], [data-file-mention]")].map((node) => node.textContent)).toEqual(["/plan"]);
    expect([...container.querySelectorAll("bdi")].map((node) => node.textContent)).toEqual([title, "octocat"]);
    expect(container.querySelector("[data-quote-block]")?.textContent).toBe(title);
    expect(container.querySelector("[data-event-variable]")?.textContent).toBe("{Description}");
    expect(details.textContent).toBe(`Issue openedEvent: Issue opened\nevent.title: ${title}`);

    // A queued row has one line, and a message from before the event was kept is its text.
    cleanup();
    expect(render(<UserMessageText text={text} sentBy={sentBy} oneLine />).container.textContent).not.toContain("Event: Issue opened");
    cleanup();
    expect(render(<UserMessageText text="{{event.title}}" sentBy={{ kind: "automation", automationId: sentBy.automationId }} />).container.textContent).toBe("{{event.title}}");
  });

  // OS-3474. Closest: the test above, whose line is from before the message kept its trigger.
  test("the event's closed line has the trigger's icon, without a read", () => {
    query.mockClear();
    const line = (trigger?: NonNullable<MessageEvent["trigger"]>) => {
      cleanup();
      const { container } = render(<UserMessageText text="Fix it" sentBy={{ kind: "automation", automationId: "a1" as Id<"automations">, event: { line: "It happened", at: 6, trigger } }} />);
      const summary = container.querySelector("summary")!;
      expect(summary.textContent).toBe("It happened");
      return summary;
    };
    const source = (provider: string, service: string) => ({ kind: "connection.event", source: { provider, service } });
    // The arrow is the only picture without a trigger, and with one that Convoy no longer has.
    expect(line().querySelectorAll("svg, img")).toHaveLength(1);
    expect(line({ kind: "gone.trigger" }).querySelectorAll("svg, img")).toHaveLength(1);
    expect(line({ kind: "task.created" }).querySelector("[aria-hidden] > .lucide-square-plus")).not.toBeNull();
    expect(line(source("linear", "Linear")).querySelectorAll("svg")).toHaveLength(2);
    // Any other service's logo. Its box has one size, also once the logo fails and a letter takes its place.
    const logo = line(source("acme", "Acme")).querySelector("[aria-hidden] img")!;
    expect(logo.getAttribute("src")).toBe("/api/connector-logo/acme");
    const box = logo.closest(".size-4")!;
    fireEvent.error(logo);
    expect(box.isConnected).toBe(true);
    expect(box.textContent).toBe("A");
    expect(box.classList.contains("overflow-hidden")).toBe(true);
    // The only query is the repositories' shared subscription, which is skipped here.
    expect(query.mock.calls.every(([, args]) => args === "skip")).toBe(true);
  });

  test("leaves non-command slash text and urls unwrapped", () => {
    const { container } = render(<UserMessageText text="Open /client-summary, /shrug, https://example.com/path and src/app/page.tsx" />);

    expect(container.querySelector("[data-slash-command-text]")).toBeNull();
    expect(container.textContent).toBe("Open /client-summary, /shrug, https://example.com/path and src/app/page.tsx");
  });

  test.each([undefined, [{ storageId: "f", fileName: "a.txt", contentType: "text/plain", fileSize: 1, uploadedAt: 1 }]])("shows @path file mentions like the composer, and a package name as text", (attachments) => {
    const { container } = render(<UserMessageText messageId="m" attachments={attachments} text="Check @src/foo.ts, not @types/node" />);

    expect([...container.querySelectorAll("[data-file-mention]")].map((node) => node.textContent)).toEqual(["@src/foo.ts"]);
    expect(container.textContent).toBe("Check @src/foo.ts, not @types/node");
  });

  test("leaves non-command markdown links literal", () => {
    const { container } = render(<UserMessageText text="Read [docs](https://example.com/docs)." />);

    expect(container.querySelector("[data-slash-command-text]")).toBeNull();
    expect(container.textContent).toBe("Read [docs](https://example.com/docs).");
  });
});

const query = vi.hoisted(() => vi.fn());
// One-shot reads go through the same mock as subscriptions.
vi.mock("convex/react", () => ({ useQuery: query, useConvex: () => ({ query: (ref: unknown, args: unknown) => Promise.resolve(query(ref, args)) }) }));
import { TranscriptReadCacheProvider } from "@/components/blocks/thread/transcript-read-cache-context";
const route = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useOptionalCurrentOrgProject: () => route.value }));
vi.mock("@/lib/auth/hooks", () => ({ useAppConvexAuth: () => ({ isAuthenticated: true }) }));
vi.mock("@/components/blocks/tasks/attachment-lightbox", () => ({
  AttachmentLightbox: ({ open, slides, initialIndex }: { open: boolean; slides: { src: string }[]; initialIndex: number }) =>
    open ? (
      <div role="dialog" aria-label="Image lightbox">
        {slides[initialIndex]?.src}
      </div>
    ) : null,
}));
const attachment = { storageId: "image-1", fileName: "before shot.png", contentType: "image/png", fileSize: 100, uploadedAt: 1 };
beforeEach(() => {
  query.mockReset();
  route.value = null;
});
afterEach(cleanup);

test("highlights only exact unambiguous references and preserves slash mentions", () => {
  const { container } = render(
    <UserMessageText
      messageId="message-1"
      attachments={[attachment]}
      text={'Compare #"before shot.png". #unknown #"before shot.png"suffix [/pdf](convoy://skill/pdf)'}
    />
  );
  expect(screen.getAllByRole("button", { name: "Preview before shot.png" })).toHaveLength(1);
  // `#` is the PR trigger now, so the chip shows the bare name; the text keeps `#name` for the agent.
  expect(screen.getByRole("button", { name: "Preview before shot.png" }).textContent).toBe("before shot.png");
  expect(container.textContent).toContain('#unknown #"before shot.png"suffix');
  expect(screen.getByText("/pdf").classList.contains("text-violet-600")).toBe(true);
  expect(query.mock.calls.every((call) => call[1] === "skip")).toBe(true);
});

/** URL reads are one-shot: the test decides when the first one lands. */
function deferUrlRead() {
  let resolve: (rows: unknown) => void = () => {};
  const pending = new Promise((done) => (resolve = done));
  query.mockImplementation((_ref, args) => ((args as { messageId?: string })?.messageId ? pending : undefined));
  return (rows: unknown) => act(async () => resolve(rows));
}
test("loads on focus, previews on hover, and opens the lightbox on click", async () => {
  const land = deferUrlRead();
  render(<UserMessageText messageId="message-1" attachments={[attachment]} text={'#"before shot.png"'} />);
  const reference = screen.getByRole("button", { name: "Preview before shot.png" });
  fireEvent.focus(reference);
  await waitFor(() => expect(query).toHaveBeenLastCalledWith(expect.anything(), { messageId: "message-1" }));
  expect(await screen.findByText("Loading preview…")).toBeDefined();
  await land([{ storageId: "image-1", url: "https://example.com/before.png" }]);
  expect(await screen.findByRole("img", { name: "before shot.png" })).toBeDefined();
  fireEvent.click(reference);
  expect(screen.getByRole("dialog", { name: "Image lightbox" }).textContent).toContain("before.png");
});
test("replays a click after URL resolution", async () => {
  const land = deferUrlRead();
  render(<UserMessageText messageId="message-1" attachments={[attachment]} text={'#"before shot.png"'} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview before shot.png" }));
  expect(query).toHaveBeenLastCalledWith(expect.anything(), { messageId: "message-1" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await land([{ storageId: "image-1", url: "https://example.com/before.png" }]);
  expect(screen.getByRole("dialog").textContent).toContain("before.png");
});
test("handles unavailable images", async () => {
  const land = deferUrlRead();
  render(<UserMessageText messageId="message-1" attachments={[attachment]} text={'#"before shot.png"'} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview before shot.png" }));
  await land([]);
  expect(await screen.findByText("Image unavailable")).toBeDefined();
  expect(screen.queryByRole("dialog")).toBeNull();
});
test("renders model mentions next to attachment references", () => {
  const { container } = render(
    <UserMessageText messageId="message-1" attachments={[attachment]} text={'@[GPT-6.2 Sol](model:codex/gpt-6.2-sol) on #"before shot.png"'} />
  );
  expect(container.querySelector("[data-model-mention] > span")?.textContent).toBe("GPT-6.2 Sol");
  expect(screen.getByRole("button", { name: "Preview before shot.png" })).toBeDefined();
});

test("leaves duplicate names plain and highlights documents without image actions", () => {
  const { container } = render(
    <UserMessageText
      messageId="message-1"
      attachments={[
        attachment,
        { ...attachment, storageId: "image-2" },
        { ...attachment, storageId: "doc", fileName: "notes.pdf", contentType: "application/pdf" },
      ]}
      text={'#"before shot.png" #notes.pdf'}
    />
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(container.querySelector("[data-attachment-reference]")?.textContent).toBe("notes.pdf");
});

test("hover resolves the owning message and preview-image click opens its lightbox", async () => {
  query.mockImplementation((_ref, args) =>
    args === "skip" ? undefined : [{ storageId: "image-1", url: "https://example.com/hover.png" }]
  );
  render(<UserMessageText messageId="hover-message" attachments={[attachment]} text={'#"before shot.png"'} />);
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Preview before shot.png" }));
  const image = await screen.findByRole("img", { name: "before shot.png" });
  expect(image.getAttribute("src")).toBe("https://example.com/hover.png");
  expect(query).toHaveBeenLastCalledWith(expect.anything(), { messageId: "hover-message" });
  fireEvent.click(screen.getByRole("button", { name: "Open before shot.png in lightbox" }));
  expect(screen.getByRole("dialog").textContent).toContain("hover.png");
});

test("a bubble remounted in the same thread view previews from the URLs it read (OS-3176)", async () => {
  query.mockImplementation((_ref, args) =>
    args === "skip" ? undefined : [{ storageId: "image-1", url: "https://example.com/hover.png" }]
  );
  const bubble = (key: string) => (
    <TranscriptReadCacheProvider>
      <UserMessageText key={key} messageId="hover-message" attachments={[attachment]} text={'#"before shot.png"'} />
    </TranscriptReadCacheProvider>
  );
  const { rerender } = render(bubble("first"));
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Preview before shot.png" }));
  await screen.findByRole("img", { name: "before shot.png" });

  // The live window unmounts the row, then Show more mounts it again.
  rerender(<TranscriptReadCacheProvider><div /></TranscriptReadCacheProvider>);
  query.mockClear();
  rerender(bubble("again"));
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Preview before shot.png" }));

  expect((await screen.findByRole("img", { name: "before shot.png" })).getAttribute("src")).toBe("https://example.com/hover.png");
  expect(query.mock.calls.some(([, args]) => (args as { messageId?: string } | "skip") !== "skip" && (args as { messageId?: string }).messageId === "hover-message")).toBe(false);
});

test("an edited message with a new image reads its URLs again (OS-3176)", async () => {
  query.mockImplementation((_ref, args) =>
    args === "skip" ? undefined : [{ storageId: "image-1", url: "https://example.com/hover.png" }]
  );
  const { rerender } = render(
    <TranscriptReadCacheProvider>
      <UserMessageText key="first" messageId="edited" attachments={[attachment]} text={'#"before shot.png"'} />
    </TranscriptReadCacheProvider>
  );
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Preview before shot.png" }));
  await screen.findByRole("img", { name: "before shot.png" });

  // Edit-last keeps the message id and swaps the attachment.
  const replaced = { ...attachment, storageId: "image-2", fileName: "after shot.png" };
  query.mockImplementation((_ref, args) =>
    args === "skip" ? undefined : [{ storageId: "image-2", url: "https://example.com/after.png" }]
  );
  rerender(
    <TranscriptReadCacheProvider>
      <UserMessageText key="again" messageId="edited" attachments={[replaced]} text={'#"after shot.png"'} />
    </TranscriptReadCacheProvider>
  );
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Preview after shot.png" }));

  expect((await screen.findByRole("img", { name: "after shot.png" })).getAttribute("src")).toBe("https://example.com/after.png");
});

test("a hover read still in flight when the bubble unmounts serves the remount (OS-3176)", async () => {
  let resolve: (rows: unknown) => void = () => {};
  const pending = new Promise((done) => (resolve = done));
  query.mockImplementation((_ref, args) => ((args as { messageId?: string })?.messageId ? pending : undefined));
  const bubble = (key: string) => (
    <TranscriptReadCacheProvider>
      <UserMessageText key={key} messageId="pending-message" attachments={[attachment]} text={'#"before shot.png"'} />
    </TranscriptReadCacheProvider>
  );
  const { rerender } = render(bubble("first"));
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Preview before shot.png" }));
  rerender(<TranscriptReadCacheProvider><div /></TranscriptReadCacheProvider>);
  await act(async () => resolve([{ storageId: "image-1", url: "https://example.com/late.png" }]));

  rerender(bubble("again"));
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Preview before shot.png" }));

  expect((await screen.findByRole("img", { name: "before shot.png" })).getAttribute("src")).toBe("https://example.com/late.png");
  expect(query.mock.calls.filter(([, args]) => (args as { messageId?: string })?.messageId === "pending-message")).toHaveLength(1);
});

test("a mounted bubble whose files change reads the new set (OS-3176)", async () => {
  query.mockImplementation((_ref, args) => {
    const messageId = (args as { messageId?: string })?.messageId;
    if (!messageId) return undefined;
    return query.mock.calls.filter(([, a]) => (a as { messageId?: string })?.messageId).length > 1
      ? [{ storageId: "image-2", url: "https://example.com/after.png" }]
      : [{ storageId: "image-1", url: "https://example.com/hover.png" }];
  });
  const view = (files: (typeof attachment)[], text: string) => (
    <TranscriptReadCacheProvider>
      <UserMessageText messageId="synced" attachments={files} text={text} />
    </TranscriptReadCacheProvider>
  );
  const { rerender } = render(view([attachment], '#"before shot.png"'));
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Preview before shot.png" }));
  await screen.findByRole("img", { name: "before shot.png" });

  // Another client edits the message: same id, same React key, new file.
  rerender(view([{ ...attachment, storageId: "image-2", fileName: "after shot.png" }], '#"after shot.png"'));
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Preview after shot.png" }));

  expect((await screen.findByRole("img", { name: "after shot.png" })).getAttribute("src")).toBe("https://example.com/after.png");
});

// A long unbroken token (a path in a pasted log) must wrap, not push the bubble past the view.
test.each([
  ["plain", undefined],
  ["with attachments", [attachment]],
])("wraps long unbroken tokens (%s)", (_, attachments) => {
  query.mockReturnValue([]);
  const { container } = render(
    <UserMessageText text={`at /vercel/${"node_modules/".repeat(20)}x.js`} messageId="m-1" attachments={attachments} />
  );
  expect(container.querySelector(".whitespace-pre-wrap")?.classList.contains("wrap-anywhere")).toBe(true);
});

// OS-2769: `owner/repo#123` of a connected repository is a chip; its card reads only while open.
describe("pull request chips", () => {
  const pr = { _id: "pr1", repositoryId: "repo_1", number: 12, title: "Fix login redirect", author: "octocat", state: "merged", draft: false, providerUpdatedAt: Date.now() - 3 * 3600_000 };
  function mockGithub(attached: unknown) {
    route.value = { organizationId: "org_1", organizationSlug: "org", projectAlias: "API" };
    query.mockImplementation((ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(ref);
      if (name.endsWith(":listLinkTargets")) return [{ projectAlias: "API", repositoryId: "repo_1", owner: "acme", name: "web" }];
      return name.endsWith(":getAttached") ? attached : [];
    });
  }
  const getAttachedCalls = () => query.mock.calls.filter(([ref, args]) => args !== "skip" && getFunctionName(ref).endsWith(":getAttached"));

  test.each([
    ["plain", undefined],
    ["with attachments", [attachment]],
  ])("links connected repositories through the PR reader and leaves others text (%s)", (_, attachments) => {
    mockGithub(pr);
    const { container } = render(
      <UserMessageText messageId="m-1" attachments={attachments} projectId={"p1" as Id<"projects">} text="See acme/web#12, other/repo#3 and xacme/web#4" />
    );
    container.querySelectorAll("svg").forEach((icon) => icon.remove());
    expect(container.textContent).toBe("See web#12, other/repo#3 and xacme/web#4");
    expect(screen.getByRole("link").getAttribute("href")).toBe("/o/org/API/pull-requests?repo=repo_1&pr=12");
    expect(getAttachedCalls()).toHaveLength(0);
  });

  test("hover shows the stored state, title, author and age", async () => {
    mockGithub(pr);
    render(<UserMessageText projectId={"p1" as Id<"projects">} text="acme/web#12" />);
    fireEvent.pointerEnter(screen.getByRole("link").parentElement!);
    expect(await screen.findByText("Fix login redirect")).toBeDefined();
    expect(screen.getByText("Merged")).toBeDefined();
    expect(screen.getByText("octocat")).toBeDefined();
    expect(screen.getByText("· updated 3h ago")).toBeDefined();
    expect(getAttachedCalls().at(-1)?.[1]).toEqual({ projectId: "p1", owner: "acme", name: "web", number: 12 });
  });

  test("an unstored PR's card links to GitHub", async () => {
    mockGithub(null);
    render(<UserMessageText projectId={"p1" as Id<"projects">} text="acme/web#99" />);
    fireEvent.pointerEnter(screen.getByRole("link").parentElement!);
    expect(await screen.findByText("Not synced to this workspace.")).toBeDefined();
    expect(screen.getByRole("link", { name: "Open on GitHub" }).getAttribute("href")).toBe("https://github.com/acme/web/pull/99");
  });
});

// OS-2966: quoted code lines show as a chip; the agent got the lines.
test.each([
  ["a plain message", {}],
  ["a message with attachments", { messageId: "message-1", attachments: [attachment] }],
])("renders a code citation as a file and range chip in %s", (_label, props) => {
  const { container } = render(
    <UserMessageText {...props} text={'@src/foo.ts (lines 1-2):\n```diff\n-a\n+b\n```\n\nWhy #"before shot.png"?'} />
  );
  const chip = screen.getByRole("button", { name: "src/foo.ts lines 1-2" });
  expect(chip.textContent).toBe("foo.ts lines 1-2");
  expect(container.textContent).not.toContain("```");
  expect(container.textContent).toContain("Why");
});

// Closest: the code-citation chip test above. A `>` quote is a block with its own text, not a chip.
test.each([
  ["a plain message", {}],
  ["a message with attachments", { messageId: "message-1", attachments: [attachment] }],
])("renders a `>` quote as the composer's quote block in %s (docs/specs/thread-selection-quote.md#in-a-sent-message)", (_label, props) => {
  const { container } = render(<UserMessageText {...props} text={"Before\n\n> **first**\n>\n> second\n\nWhy 5 > 3?"} />);
  expect(container.querySelector("[data-quote-block] [data-quote-preview]")?.textContent).toBe("**first**\nsecond");
  // The blank line on each side of the quote is the block's margin, not text.
  container.querySelector("[data-quote-block]")?.remove();
  expect(container.textContent).toBe("BeforeWhy 5 > 3?");
});

test("a one-line row keeps a quote as text", () => {
  const { container } = render(<UserMessageText oneLine text={"> first\n\nWhy?"} />);
  expect(container.querySelector("[data-quote-block]")).toBeNull();
  expect(container.textContent).toBe("> first\n\nWhy?");
});

test("a reference to an image you annotated still resolves: to its first crop (OS-2773)", () => {
  const annotation = { group: "g", original: { storageId: "orig" as Id<"_storage">, fileName: "shot.png", width: 100, height: 300 }, crop: { y0: 0, y1: 150 }, marks: [] };
  const crop = (n: number) => ({ storageId: `crop-${n}`, fileName: `shot-annotated-${n}.png`, contentType: "image/png", fileSize: 100, uploadedAt: 1, annotation });
  render(<UserMessageText messageId="message-1" attachments={[crop(1), crop(2)]} text="Fix #shot.png please" />);

  expect(screen.getByRole("button", { name: "Preview shot-annotated-1.png" }).textContent).toBe("shot.png");
});
