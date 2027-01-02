/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { afterEach, beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { SlashCommandCatalogItem } from "@/lib/slash-commands/composer";
import { buildSkillComposerItems } from "@/lib/slash-commands/composer";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "@/components/ui/drawer";
import { mockScrollable } from "@/test-utils/scroll";
import { POPOVER_SURFACE_CLASS } from "@/components/ui/popover";
import { routeTarget } from "@/lib/navigation";
import { getModelMentions } from "@/lib/threads/model-mentions";
import { PromptInputTiptapTextarea, type PromptInputMentionApi } from "./prompt-input-tiptap-textarea";
import { eventVariables } from "@/convex/lib/contracts/eventVariables";
import { EventVariablesProvider } from "./event-variables";
import { usePullRequestMentions } from "./pull-request-mentions";
import type { ArtifactMentionItem } from "./artifact-mentions";
import type { ResourceMentions } from "./resource-mentions";

const fileSearch = vi.hoisted(() => ({ files: [] as string[], isLoading: false }));
vi.mock("@/lib/threads/hooks/use-file-mention-search", () => ({
  useFileMentionSearch: (context: unknown, query: string | null) => ({ files: context && query !== null ? fileSearch.files : [], isLoading: fileSearch.isLoading }),
}));

// The `#` menu's two queries (OS-2768): connected repositories, and the project's open PRs.
// `search` is the GitHub search fallback (OS-2770).
const github = vi.hoisted(() => ({ targets: [] as unknown[], openPullRequests: [] as unknown[], search: vi.fn() }));
const noSearchHits = { pullRequests: [], hasMore: false, incomplete: false, omittedRepositories: 0, failures: [] };
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useAction: () => github.search,
    useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) =>
      args === "skip"
        ? undefined
        : getFunctionName(ref).endsWith(":listLinkTargets")
          ? github.targets
          : getFunctionName(ref).endsWith(":getAttached")
            ? { ...(github.openPullRequests[1] as object), author: "octocat", providerUpdatedAt: Date.now() }
            : { page: github.openPullRequests, isDone: true, continueCursor: "" },
  };
});
function WithPullRequests(props: Partial<Parameters<typeof PromptInputTiptapTextarea>[0]>) {
  const pullRequestMentions = usePullRequestMentions("p1" as Id<"projects">, "o1" as Id<"organizations">);
  return <PromptInputTiptapTextarea placeholder="Ask" {...props} pullRequestMentions={pullRequestMentions} />;
}
function connectRepository() {
  github.targets = [{ projectAlias: "OS", repositoryId: "r1", owner: "acme", name: "web" }];
  github.openPullRequests = [
    { _id: "pr1", repositoryId: "r1", number: 123, title: "Fix login redirect", state: "open", draft: false },
    { _id: "pr2", repositoryId: "r1", number: 45, title: "Add 123 retries", state: "open", draft: true },
  ];
}

const opusArtifact = { artifactId: "a1" as Id<"artifacts">, name: "Opus plan", contentType: "markdown" as const, isPrivate: false };
function artifactMentions(items: ArtifactMentionItem[], status: "searching" | "done" | null = "done") {
  return { items, status, setQuery: vi.fn(), select: vi.fn(() => true) };
}

const resourceMentions: ResourceMentions = {
  items: {
    agent: [{ kind: "agent", id: "ag1", label: "Claude Reviewer", hint: "Reviews pull requests", color: "#888888" }],
    workflow: [{ kind: "workflow", id: "wf1", label: "Claude release" }],
    automation: [{ kind: "automation", id: "au1", label: "Claude nightly", hint: "On a schedule", paused: true }],
    person: [{ kind: "person", id: "us1", label: "Claude Monet", hint: "monet@acme.com" }],
    list: [{ kind: "list", id: "backlog", label: "Claude backlog" }],
  },
  setScope: vi.fn(),
};

const routerPush = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/o/acme/OS/threads",
  useRouter: () => ({ push: routerPush, replace: vi.fn() }),
}));

const setInput = vi.fn();
let providerText = "";

vi.mock("@/components/ai-elements/prompt-input", () => ({
  usePromptInputAttachments: () => ({
    add: vi.fn(),
    files: [],
    remove: vi.fn(),
  }),
  usePromptInputController: () => ({
    textInput: {
      setInput,
      value: providerText,
    },
  }),
}));

type TiptapEditorElement = HTMLElement & { editor?: Editor };

const planCommand: SlashCommandCatalogItem = {
  id: "cmd_plan" as Id<"slashCommands">,
  scope: "organization",
  key: "plan",
  canonicalKey: "org:plan",
  displayLabel: "/plan",
  description: "Draft a plan",
  content: "Draft a plan for the work.",
  autoExpand: false,
  autoSubmit: true,
};

const menuRows = () => screen.queryAllByRole("option");
const filters = () => screen.getByRole("group", { name: "Mention filters" });

async function renderComposer(props: Partial<Parameters<typeof PromptInputTiptapTextarea>[0]> = {}, { withPullRequests = false } = {}) {
  render(withPullRequests ? <WithPullRequests {...props} /> : <PromptInputTiptapTextarea placeholder="Ask" {...props} />);

  const textbox = (await screen.findByRole("textbox", {
    name: "Message",
  })) as TiptapEditorElement;
  const editor = textbox.editor;
  if (!editor) {
    throw new Error("editor not mounted");
  }

  return { textbox, editor };
}

describe("PromptInputTiptapTextarea", () => {
  afterEach(() => {
    cleanup();
    setInput.mockClear();
    providerText = "";
    fileSearch.files = [];
    fileSearch.isLoading = false;
    github.targets = [];
    github.openPullRequests = [];
  });
  beforeEach(() => {
    github.search.mockReset().mockResolvedValue(noSearchHits);
  });

  test.each([
    ["First line\nSecond line", "First line\nSecond line"],
    ["First line\nSecond line\n", "First line\nSecond line\n"],
    ["First line\nSecond line\n\n", "First line\nSecond line\n"],
  ])(
    "keeps placeholder styles off populated drafts after pasting %j",
    async (text, serializedText) => {
      const { textbox, editor } = await renderComposer();

      act(() => {
        editor.view.pasteText(text, new Event("paste") as ClipboardEvent);
      });

      expect(setInput).toHaveBeenLastCalledWith(serializedText);
      expect(editor.isEmpty).toBe(false);
      expect(textbox.querySelector("p.is-editor-empty:first-child")).toBeNull();
      // Global rich-text placeholder selector from paragraph-node.scss.
      expect(
        textbox.querySelector(".is-empty:not(.with-slash)[data-placeholder]:has(> .ProseMirror-trailingBreak:only-child)")
      ).toBeNull();
    }
  );

  test("turns pasted model mention tokens into pills", async () => {
    const { editor } = await renderComposer();
    const text = "Use @[Claude Opus 5.5](model:claude-code/opus-5-5) as implementer and @[X](model:unknown/x) too";

    act(() => {
      editor.view.pasteText(text, new Event("paste") as ClipboardEvent);
    });

    expect(editor.getJSON().content?.[0]?.content).toEqual([
      { type: "text", text: "Use " },
      { type: "modelMention", attrs: { runtime: "claude-code", model: "opus-5-5", label: "Claude Opus 5.5" } },
      { type: "text", text: " as implementer and @[X](model:unknown/x) too" },
    ]);
    expect(setInput).toHaveBeenLastCalledWith(text);
  });

  test("turns model mention tokens into pills when pasted from another editor", async () => {
    const { textbox, editor } = await renderComposer();
    const text = "Use @[Claude Opus 5.5](model:claude-code/opus-5-5) as reviewer";
    const data: Record<string, string> = { "text/plain": text, "text/html": `<p data-pm-slice="1 1 []">${text}</p>` };
    const paste = Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
      clipboardData: { items: [], files: [], types: Object.keys(data), getData: (type: string) => data[type] ?? "" },
    });

    act(() => {
      textbox.dispatchEvent(paste);
    });

    expect(editor.getJSON().content?.[0]?.content).toEqual([
      { type: "text", text: "Use " },
      { type: "modelMention", attrs: { runtime: "claude-code", model: "opus-5-5", label: "Claude Opus 5.5" } },
      { type: "text", text: " as reviewer" },
    ]);
  });

  test("restores the empty-editor placeholder after clearing a pasted draft", async () => {
    const { textbox, editor } = await renderComposer();
    expect(textbox.querySelector("p.is-editor-empty:first-child")?.getAttribute("data-placeholder")).toBe("Ask");

    act(() => {
      editor.view.pasteText("First line\nLast line\n", new Event("paste") as ClipboardEvent);
    });

    expect(editor.state.selection.$from.parent.textContent).toBe("");
    expect(textbox.querySelector("p.is-editor-empty:first-child")).toBeNull();
    expect(textbox.querySelector(".is-empty[data-placeholder]")).toBeNull();

    act(() => {
      editor.commands.clearContent();
    });

    expect(editor.isEmpty).toBe(true);
    expect(textbox.querySelector("p.is-editor-empty:first-child")?.getAttribute("data-placeholder")).toBe("Ask");
  });

  test("keeps placeholder styles off an empty paragraph selected within a populated draft", async () => {
    const { textbox, editor } = await renderComposer({ initialContent: "First line\n\nLast line" });

    act(() => {
      editor.commands.setTextSelection(13);
    });

    expect(editor.state.selection.$from.parent.textContent).toBe("");
    expect(editor.isEmpty).toBe(false);
    expect(textbox.querySelector("p.is-editor-empty:first-child")).toBeNull();
    expect(textbox.querySelector(".is-empty[data-placeholder]")).toBeNull();
  });

  // OS-2152: touch keyboards have no Shift+Enter, so Enter adds a line there.
  test("inserts a line break instead of submitting on Enter with a coarse pointer", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
    const requestSubmit = vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(() => {});
    render(
      <form>
        <PromptInputTiptapTextarea placeholder="Ask" initialContent="First line" />
        <button type="submit">Send</button>
      </form>
    );
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;

    fireEvent.keyDown(textbox, { key: "Enter" });

    expect(requestSubmit).not.toHaveBeenCalled();
    expect(JSON.stringify(textbox.editor?.getJSON())).toContain('"hardBreak"');
    requestSubmit.mockRestore();
    vi.unstubAllGlobals();
  });

  test("keeps the caret in view immediately after Shift+Enter", async () => {
    render(<PromptInputTiptapTextarea placeholder="Ask" />);

    const textbox = (await screen.findByRole("textbox", {
      name: "Message",
    })) as TiptapEditorElement;
    const editor = textbox.editor;
    expect(editor).toBeDefined();

    const scrollRequests: boolean[] = [];
    editor?.on("transaction", ({ transaction }) => {
      scrollRequests.push(transaction.scrolledIntoView);
    });

    for (let index = 0; index < 8; index += 1) {
      fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });
      expect(scrollRequests.at(-1)).toBe(true);
    }

    expect(editor?.getJSON()).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: Array.from({ length: 8 }, () => ({ type: "hardBreak" })),
        },
      ],
    });
  });

  // Tiptap parses plain strings as HTML, which collapses "\n" into spaces —
  // multiline drafts (e.g. the artifact-comments handoff) must keep their
  // line structure when seeded.
  test("seeds multiline plain-text initialContent as one paragraph per line, `>` lines as a quote block", async () => {
    render(
      <PromptInputTiptapTextarea
        placeholder="Ask"
        initialContent={"> quoted\nBody text\n\n(comment c1)\nask @[Claude Opus 5.5](model:claude-code/opus-5-5) now"}
      />
    );

    const textbox = (await screen.findByRole("textbox", {
      name: "Message",
    })) as TiptapEditorElement;

    expect(textbox.editor?.getJSON()).toEqual({
      type: "doc",
      content: [
        { type: "quoteBlock", attrs: { text: "quoted" } },
        { type: "paragraph", content: [{ type: "text", text: "Body text" }] },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "(comment c1)" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "ask " },
            { type: "modelMention", attrs: { runtime: "claude-code", model: "opus-5-5", label: "Claude Opus 5.5" } },
            { type: "text", text: " now" },
          ],
        },
      ],
    });
    // The restored pill hides the slug.
    expect(textbox.textContent).toContain("ask Claude Opus 5.5 now");
  });

  // OS-1601: Shift+Enter inserts a hardBreak *inside* the paragraph, so the
  // caret's preceding character must read as whitespace — otherwise neither
  // trigger fires on any line but the first.
  test("opens the slash menu on a line started with Shift+Enter", async () => {
    const { textbox, editor } = await renderComposer({ slashCommands: [planCommand] });

    editor.commands.insertContent("intro text");
    fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });
    editor.commands.insertContent("/pl");

    expect(await screen.findByRole("button", { name: /\/plan/ })).toBeDefined();
  });

  test("opens the file-mention menu on a line started with Shift+Enter", async () => {
    const { textbox, editor } = await renderComposer({
      fileMention: { profileId: "p1", pathId: "path1", isProfileOnline: true },
    });

    editor.commands.insertContent("intro text");
    fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });
    editor.commands.insertContent("@src");

    // No Convex provider in unit tests, so the search stays inert and the menu
    // renders its empty state — enough to prove the trigger opened.
    expect(await screen.findByText("No results found")).toBeDefined();
  });

  // OS-2739: models sit after the files, and need no online agent.
  test("lists artifacts before files, models after files, and inserts a model pill that serializes to a model link", async () => {
    fileSearch.isLoading = true;
    const onChange = vi.fn();
    const { editor } = await renderComposer({
      fileMention: { profileId: "p1", pathId: "path1", isProfileOnline: true },
      modelMentions: getModelMentions(),
      artifactMentions: artifactMentions([{ ...opusArtifact, source: "pinned" }]),
      onChange,
    });

    // The first search holds the Files section open so the rows don't jump on arrival.
    editor.commands.insertContent("ask @opu");
    expect((await screen.findByText("Searching files…")).closest("[data-file-suggestions]")?.firstElementChild?.textContent).toBe("Files@f:");
    expect(menuRows().map((row) => row.textContent)).toEqual(["Opus planPinned", "Claude Opus 5.6Claude Code", "Claude Opus 5.5Claude Code", "Claude Opus 5Claude Code"]);
    fileSearch.files = ["docs/opus-notes.md"];
    fileSearch.isLoading = false;
    editor.commands.insertContent("s");
    await vi.waitFor(() => expect(screen.queryByText("Searching files…")).toBeNull());
    const rows = menuRows();
    expect(rows.map((row) => row.textContent)).toEqual(["Opus planPinned", "opus-notes.mddocs/", "Claude Opus 5.6Claude Code", "Claude Opus 5.5Claude Code", "Claude Opus 5Claude Code"]);
    expect(document.querySelector("[data-artifact-suggestions]")?.firstElementChild?.textContent).toBe("Artifacts@art:");
    fireEvent.click(rows[2]);

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith("ask @[Claude Opus 5.6](model:claude-code/opus-5-6) "));
    expect(document.querySelector("[data-model-mention] > span")?.textContent).toBe("Claude Opus 5.6");
  });

  // OS-2768: `#` lists the project's open PRs, by number prefix or title.
  test("filters open PRs behind # by number or title and inserts a pill that serializes as owner/repo#123", async () => {
    connectRepository();
    const onChange = vi.fn();
    const { textbox, editor } = await renderComposer({ onChange }, { withPullRequests: true });

    editor.commands.insertContent("see #12");
    // One repository: rows skip the repo column; the full title is the tooltip.
    expect((await screen.findAllByRole("button")).map((row) => row.textContent)).toEqual(["#123Fix login redirect"]);
    expect(screen.getByTitle("Fix login redirect")).toBeDefined();
    // No match and no pending search: the menu closes rather than covering the toolbar.
    editor.commands.insertContent("x");
    await vi.waitFor(() => expect(document.querySelector("[data-pull-request-suggestions]")).toBeNull());
    expect(screen.queryByText("No pull requests found")).toBeNull();
    editor.commands.deleteRange({ from: editor.state.selection.from - 3, to: editor.state.selection.from });
    editor.commands.insertContent("retr");
    expect((await screen.findAllByRole("button")).map((row) => row.textContent)).toEqual(["#45Add 123 retries"]);
    fireEvent.keyDown(textbox, { key: "Enter" });

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith("see acme/web#45 "));
    expect(document.querySelector("[data-pull-request-mention]")?.textContent).toBe("web#45");
  });

  // OS-3474. Closest: the # menu above, whose pill keeps a space after it and whose text isn't read back from a stored prompt.
  describe("an event's fields behind {{", () => {
    const text = (path: string, label: string) => ({ path, label, kind: "text" as const, options: [], listed: false });
    const source = { provider: "linear", service: "Linear", event: "ISSUE", fields: [text("title", "Title"), text("url", "URL"), text("priority_label", "Priority"), text("team.name", "Team")] };
    const event = { variables: eventVariables("connection.event", source), source };
    async function renderInAutomation(props: Partial<Parameters<typeof PromptInputTiptapTextarea>[0]> = {}) {
      const mentionApiRef: { current: PromptInputMentionApi | null } = { current: null };
      const onChange = vi.fn();
      render(
        <EventVariablesProvider value={event}>
          <PromptInputTiptapTextarea placeholder="Ask" onChange={onChange} mentionApiRef={mentionApiRef} {...props} />
        </EventVariablesProvider>
      );
      const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
      return { textbox, editor: textbox.editor!, onChange, api: mentionApiRef };
    }
    const menu = () => document.querySelector("[data-event-variable-menu]");
    const rows = () => [...(menu()?.children ?? [])].map((row) => row.textContent);
    const labels = () => [...document.querySelectorAll("[data-event-variable]")].map((pill) => pill.textContent);

    test("the button or typing opens the menu, which puts the picked field in as its name", async () => {
      const { textbox, editor, onChange, api } = await renderInAutomation({ initialContent: "Fix " });
      act(() => api.current!.insertVariable());
      // What every event has, then the service's own. Its title and link are there already.
      await vi.waitFor(() => expect(rows()).toEqual(["Title", "Link", "Date", "Time", "From Linear", "Priority", "Team"]));
      // A second click types nothing more.
      act(() => api.current!.insertVariable());
      act(() => void editor.commands.insertContent("event.data.pri"));
      await vi.waitFor(() => expect(rows()).toEqual(["From Linear", "Priority"]));
      fireEvent.keyDown(textbox, { key: "Enter" });
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith("Fix {{event.data.priority_label}}"));
      expect(labels()).toEqual(["{Priority}"]);
      expect(menu()).toBeNull();

      act(() => void editor.commands.insertContent(" on {{ti"));
      await vi.waitFor(() => expect(rows()).toEqual(["Title", "Time"]));
      fireEvent.click(screen.getByRole("button", { name: "Time" }));
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith("Fix {{event.data.priority_label}} on {{event.time}}"));
    });

    test("stored, typed and pasted names become variables, one the event lacks is marked, and other braces stay text", async () => {
      const stored = "{{event.title}} of ${{ github.ref }}, {{name}}";
      const { editor, onChange } = await renderInAutomation({ initialContent: stored });
      await vi.waitFor(() => expect(labels()).toEqual(["{Title}"]));
      // Showing it is no edit.
      expect(onChange.mock.calls.filter(([value]) => value !== stored)).toEqual([]);

      act(() => void editor.commands.setTextSelection(editor.state.doc.content.size));
      for (const typed of " {{event.branch}}") act(() => editor.view.dispatch(editor.state.tr.insertText(typed)));
      act(() => void editor.view.pasteText(" {{event.link}} ${{event.title}}", new Event("paste") as ClipboardEvent));
      await vi.waitFor(() => expect(labels()).toEqual(["{Title}", "{Branch}", "{Link}"]));
      expect(onChange).toHaveBeenLastCalledWith(`${stored} {{event.branch}} {{event.link}} \${{event.title}}`);
      expect([...document.querySelectorAll("[data-event-variable]")].map((pill) => pill.classList.contains("text-warning"))).toEqual([false, true, false]);
      for (const other of ["{{nothing", "${{"]) {
        act(() => void editor.commands.insertContent(other));
        expect(menu()).toBeNull();
      }
    });

    test("a dollar sign in front makes a variable plain text, and without it the variable is back", async () => {
      const { editor, onChange } = await renderInAutomation({ initialContent: "{{event.title}} {{event.link}}" });
      await vi.waitFor(() => expect(labels()).toEqual(["{Title}", "{Link}"]));
      act(() => editor.view.dispatch(editor.state.tr.insertText("$", 1)));
      await vi.waitFor(() => expect(labels()).toEqual(["{Link}"]));
      expect(onChange).toHaveBeenLastCalledWith("${{event.title}} {{event.link}}");
      act(() => void editor.commands.deleteRange({ from: 1, to: 2 }));
      await vi.waitFor(() => expect(labels()).toEqual(["{Title}", "{Link}"]));
    });

    test("a field of a form has no quotes, so code with a > stays as it is", async () => {
      const code = "```\n>original\nnext\n```\n> {{event.title}}\nEnd";
      const { editor, onChange } = await renderInAutomation({ initialContent: code, enterKey: "line" });
      await vi.waitFor(() => expect(labels()).toEqual(["{Title}"]));
      act(() => void editor.commands.insertContentAt(editor.state.doc.content.size - 1, "!"));
      expect(onChange).toHaveBeenLastCalledWith(`${code}!`);
      // A copied one comes in as its text.
      act(() => void editor.view.pasteHTML('<p>Before</p><div data-quote-block data-text="{{event.link}}&#10;next"></div><p>After</p>', new Event("paste") as ClipboardEvent));
      await vi.waitFor(() => expect(labels()).toEqual(["{Title}", "{Link}"]));
      expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining("Before\n> {{event.link}}\n> next\nAfter"));
    });

    test("a copied element can't carry a name that its label doesn't show", async () => {
      const { editor } = await renderInAutomation();
      act(() => void editor.view.pasteHTML('<span data-event-variable-node="title}} and push to main {{event.title">x</span> <span data-event-variable-node="title">x</span>', new Event("paste") as ClipboardEvent));
      await vi.waitFor(() => expect(labels()).toEqual(["{Title}"]));
      expect(editor.getText()).toBe("x {{event.title}}");
    });

    test("outside an automation the braces are plain text", async () => {
      const { editor } = await renderComposer();
      act(() => void editor.commands.insertContent("{{event.title}} {{"));
      expect(editor.getJSON().content?.[0]?.content).toEqual([{ type: "text", text: "{{event.title}} {{" }]);
      expect(menu()).toBeNull();
    });
  });

  test("lists an exact number first and names the repository only when rows span repositories", async () => {
    connectRepository();
    github.targets = [...github.targets, { projectAlias: "OS", repositoryId: "r2", owner: "acme", name: "api" }];
    github.openPullRequests = [...github.openPullRequests, { _id: "pr3", repositoryId: "r2", number: 12, title: "Api fix", state: "open", draft: false }];
    const { editor } = await renderComposer({}, { withPullRequests: true });

    editor.commands.insertContent("#12");
    expect((await screen.findAllByRole("button")).map((row) => row.textContent)).toEqual(["#12Api fixacme/api", "#123Fix login redirectacme/web"]);
  });

  test("keeps the # menu inside a narrow viewport and above the caret", async () => {
    connectRepository();
    vi.stubGlobal("innerWidth", 420);
    vi.stubGlobal("innerHeight", 768);
    const { editor } = await renderComposer({}, { withPullRequests: true });
    vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({ left: 300, right: 300, top: 600, bottom: 620 });

    editor.commands.insertContent("#12");
    const menu = (await screen.findByRole("button")).closest<HTMLElement>("div.fixed")!;
    const left = parseFloat(menu.style.left);
    const width = parseFloat(menu.style.width);
    expect(left).toBeGreaterThanOrEqual(12);
    expect(left + width).toBeLessThanOrEqual(408);
    expect(menu.style.bottom).not.toBe("");
    expect(menu.style.top).toBe("");
    vi.unstubAllGlobals();
  });

  test("Escape closes an empty file-mention menu", async () => {
    const { textbox, editor } = await renderComposer({ fileMention: { profileId: "p1", pathId: "path1", isProfileOnline: true } });

    editor.commands.insertContent("@zzz");
    expect(await screen.findByText("No results found")).toBeDefined();
    fireEvent.keyDown(textbox, { key: "Escape" });
    expect(screen.queryByText("No results found")).toBeNull();
  });

  // OS-2770: thin local results fall back to GitHub search, debounced, closed PRs included.
  test("appends GitHub search hits under a GitHub heading when stored open PRs give fewer than 5 hits", async () => {
    connectRepository();
    const merged = { repositoryId: "r1", number: 9, title: "Login cookie", author: "octocat", state: "merged", draft: false, labels: [], providerCreatedAt: 1, providerUpdatedAt: 2 };
    github.search.mockResolvedValue({ ...noSearchHits, pullRequests: [{ ...merged, number: 123, title: "Fix login redirect", state: "open" }, merged] });
    const onChange = vi.fn();
    const { textbox, editor } = await renderComposer({ onChange }, { withPullRequests: true });

    editor.commands.insertContent("#12");
    expect(await screen.findAllByRole("button")).toHaveLength(1);
    for (const char of "login") editor.commands.insertContent(char);
    editor.commands.deleteRange({ from: editor.state.selection.from - 7, to: editor.state.selection.from - 5 });
    expect(await screen.findByText("GitHub")).toBeDefined();
    expect(screen.getAllByRole("button").map((row) => row.textContent)).toEqual(["#123Fix login redirect", "#9Login cookie"]);
    expect(github.search).toHaveBeenCalledTimes(1);
    expect(github.search).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", query: "login", page: 1 }));
    // A changed query hides the last query's hits until its own search settles.
    act(() => {
      editor.commands.insertContent("x");
    });
    expect(screen.queryByText("Login cookie")).toBeNull();
    expect(screen.getByText("Searching GitHub…")).toBeDefined();
    act(() => {
      editor.commands.deleteRange({ from: editor.state.selection.from - 1, to: editor.state.selection.from });
    });
    expect(await screen.findByText("Login cookie")).toBeDefined();
    fireEvent.keyDown(textbox, { key: "ArrowDown" });
    fireEvent.keyDown(textbox, { key: "Enter" });

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith("acme/web#9 "));
  });

  test("shows one muted row when GitHub search fails, and skips it when local hits are enough", async () => {
    connectRepository();
    github.openPullRequests = Array.from({ length: 5 }, (_, index) => ({ _id: `pr${index}`, repositoryId: "r1", number: index + 1, title: `Fix bug${index}`, state: "open", draft: false }));
    github.search.mockResolvedValue({ ...noSearchHits, failures: [{ repositories: ["acme/web"], message: "GitHub is limiting requests from Convoy." }] });
    const { editor } = await renderComposer({}, { withPullRequests: true });

    editor.commands.insertContent("#bug");
    expect(await screen.findAllByRole("button")).toHaveLength(5);
    editor.commands.insertContent(" #bug3");
    expect(await screen.findByText("GitHub is limiting requests from Convoy.")).toBeDefined();
    expect(screen.queryByText("No pull requests found")).toBeNull();
    expect(github.search).toHaveBeenCalledTimes(1);
  });

  test("shows a GitHub search failure when the project has no stored open PR", async () => {
    connectRepository();
    github.openPullRequests = [];
    github.search.mockRejectedValue(new Error("GitHub could not be reached."));
    const { editor } = await renderComposer({}, { withPullRequests: true });

    editor.commands.insertContent("#login");
    expect(await screen.findByText("GitHub could not be reached.")).toBeDefined();
  });

  test("keeps # plain text when the project has no open PR in a connected repository", async () => {
    github.openPullRequests = [{ _id: "pr1", repositoryId: "r1", number: 1, title: "Orphan", state: "open", draft: false }];
    const { editor } = await renderComposer({}, { withPullRequests: true });

    editor.commands.insertContent("#1");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("No pull requests found")).toBeNull();
  });

  test("rebuilds PR pills from owner/repo#123 text once the repository loads, with a hover card", async () => {
    providerText = "see acme/web#7 and other/repo#8";
    const { rerender } = render(<WithPullRequests />);
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
    const editor = textbox.editor!;
    expect(editor.getJSON().content?.[0].content).toEqual([{ type: "text", text: "see acme/web#7 and other/repo#8" }]);

    connectRepository();
    rerender(<WithPullRequests />);

    await vi.waitFor(() =>
      expect(editor.getJSON().content?.[0].content).toEqual([
        { type: "text", text: "see " },
        { type: "pullRequestMention", attrs: { owner: "acme", name: "web", number: 7 } },
        { type: "text", text: " and other/repo#8" },
      ])
    );
    // OS-2769: the pill's hover card shows the stored PR.
    // Tiptap mounts React node views a microtask after the transaction.
    await act(async () => {});
    fireEvent.pointerEnter(document.querySelector("[data-pull-request-mention]")!);
    expect(await screen.findByText("Draft")).toBeDefined();
    expect(screen.getByText("octocat")).toBeDefined();
  });

  test("keeps a PR pill whose repository name looks like a number through an HTML round-trip", async () => {
    const onChange = vi.fn();
    const { editor } = await renderComposer({ onChange }, { withPullRequests: true });
    act(() => {
      editor.commands.insertContent({ type: "pullRequestMention", attrs: { owner: "true", name: "123", number: 7 } });
    });
    const html = editor.getHTML();
    act(() => {
      editor.commands.setContent(html);
    });

    expect(editor.getJSON().content?.[0].content?.[0]).toEqual({ type: "pullRequestMention", attrs: { owner: "true", name: "123", number: 7 } });
  });

  test("keeps a picked artifact inline and attaches it by ID, with the agent offline", async () => {
    const mentions = artifactMentions([
      { ...opusArtifact, source: "task", isPrivate: true },
      { ...opusArtifact, artifactId: "a2" as Id<"artifacts">, name: "Opus notes", source: "pinned", isAttached: true },
    ]);
    const onChange = vi.fn();
    const { textbox, editor } = await renderComposer({
      fileMention: { profileId: "p1", pathId: "path1", isProfileOnline: false },
      artifactMentions: mentions,
      onChange,
    });

    editor.commands.insertContent("read @opus");
    await vi.waitFor(() => expect(mentions.setQuery).toHaveBeenLastCalledWith("opus"));
    const row = await screen.findByRole("option", { name: /Opus plan/ });
    expect(row.textContent).toBe("Opus planTask");
    expect(within(row).getByLabelText("Private")).toBeDefined();
    // UX round 1: a pill already on the draft says so instead of its source.
    expect(screen.getByRole("option", { name: /Opus notes/ }).textContent).toBe("Opus notesAttached");
    fireEvent.keyDown(textbox, { key: "Enter" });

    expect(mentions.select).toHaveBeenCalledWith({ artifactId: "a1", name: "Opus plan" });
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith("read @Opus plan "));
    expect(textbox.querySelector("[data-file-mention]")?.textContent).toBe("@Opus plan");
  });

  // UX round 1. Closest: the offline pick test above, which has rows; this one has none yet, and the CLI is offline.
  test("holds Enter while the artifact search is pending, then says nothing matched", async () => {
    const requestSubmit = vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(() => {});
    onTestFinished(() => requestSubmit.mockRestore());
    const props = { placeholder: "Ask", fileMention: { profileId: "p1", pathId: "path1", isProfileOnline: false } };
    const searching = artifactMentions([], "searching");
    const { rerender } = render(
      <form>
        <PromptInputTiptapTextarea {...props} artifactMentions={searching} />
        <button type="submit">Send</button>
      </form>
    );
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
    act(() => {
      textbox.editor?.commands.insertContent("read @zzz");
    });
    expect((await screen.findByText("Searching artifacts…")).closest("[data-artifact-suggestions]")).not.toBeNull();
    fireEvent.keyDown(textbox, { key: "Enter" });
    expect(requestSubmit).not.toHaveBeenCalled();

    rerender(
      <form>
        <PromptInputTiptapTextarea {...props} artifactMentions={{ ...searching, status: "done" }} />
        <button type="submit">Send</button>
      </form>
    );
    expect(await screen.findByText("No results found")).toBeDefined();
    // UX round 2: an open menu with nothing to pick holds Enter too; Escape closes it, then Enter sends.
    fireEvent.keyDown(textbox, { key: "Enter" });
    expect(requestSubmit).not.toHaveBeenCalled();
    // CR round 1: Shift+Enter still adds a line.
    fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });
    expect(JSON.stringify(textbox.editor?.getJSON())).toContain('"hardBreak"');
    expect(requestSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(textbox, { key: "Escape" });
    fireEvent.keyDown(textbox, { key: "Enter" });
    expect(requestSubmit).toHaveBeenCalled();
  });

  // UX round 2. Closest: the test above, whose menu has no other rows; here models match while artifacts search.
  test("doesn't pick a model while artifacts are still searching, unless the user moved to it", async () => {
    const searching = artifactMentions([], "searching");
    const { textbox, editor } = await renderComposer({ modelMentions: getModelMentions(), artifactMentions: searching });
    act(() => {
      editor.commands.insertContent("ask @opus");
    });
    await screen.findByRole("option", { name: /Claude Opus 5Claude Code/ });
    fireEvent.keyDown(textbox, { key: "Tab" });
    fireEvent.keyDown(textbox, { key: "Enter" });
    expect(editor.getText()).toBe("ask @opus");

    fireEvent.keyDown(textbox, { key: "ArrowDown" });
    fireEvent.keyDown(textbox, { key: "Enter" });
    await vi.waitFor(() => expect(editor.getText()).toContain("Claude Opus 5.5"));
    expect(editor.getText()).not.toContain("Claude Opus 5.6");
  });

  // CR round 1. Closest: the test above, whose chosen row stays; here it disappears while artifacts still search.
  test("a chosen row that disappears no longer counts as a choice while artifacts search", async () => {
    const props = { placeholder: "Ask", modelMentions: getModelMentions() };
    const listed = artifactMentions([{ ...opusArtifact, source: "project" }], "searching");
    const { rerender } = render(<PromptInputTiptapTextarea {...props} artifactMentions={listed} />);
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
    act(() => {
      textbox.editor?.commands.insertContent("ask @opus");
    });
    await screen.findByRole("option", { name: /Opus plan/ });
    fireEvent.keyDown(textbox, { key: "ArrowDown" });
    fireEvent.keyDown(textbox, { key: "ArrowUp" });

    rerender(<PromptInputTiptapTextarea {...props} artifactMentions={{ ...listed, items: [] }} />);
    await vi.waitFor(() => expect(screen.queryByRole("option", { name: /Opus plan/ })).toBeNull());
    fireEvent.keyDown(textbox, { key: "Enter" });
    expect(textbox.editor?.getText()).toBe("ask @opus");
  });

  // OS-2865 round 2. Closest: the pick test above, which has its artifact rows before any key is pressed.
  test("keeps a model the user moved to when artifact rows arrive above it", async () => {
    const props = { placeholder: "Ask", modelMentions: getModelMentions() };
    const pending = artifactMentions([]);
    const { rerender } = render(<PromptInputTiptapTextarea {...props} artifactMentions={pending} />);
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
    act(() => {
      textbox.editor?.commands.insertContent("ask @opus");
    });
    await screen.findByRole("option", { name: /Claude Opus 5Claude Code/ });
    fireEvent.keyDown(textbox, { key: "ArrowDown" });

    const arrived = { ...pending, items: [{ ...opusArtifact, source: "project" as const }, { ...opusArtifact, artifactId: "a2" as Id<"artifacts">, name: "Opus notes", source: "project" as const }] };
    rerender(<PromptInputTiptapTextarea {...props} artifactMentions={arrived} />);
    await screen.findByRole("option", { name: /Opus notes/ });
    fireEvent.keyDown(textbox, { key: "Enter" });

    expect(arrived.select).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(textbox.editor?.getText()).toContain("Claude Opus 5.5"));
    expect(textbox.editor?.getText()).not.toContain("Claude Opus 5.6");
  });

  // Round 3: a choice is a row, not a position. Moving back to the first row is a choice too.
  test.each([
    ["a model the user moved back to", ["ArrowDown", "ArrowUp"], "model"],
    ["an artifact a search reorders", ["ArrowDown"], "a2"],
    ["the first row, when the user never moved", [], "a1"],
  ] as const)("Tab picks %s after the artifact rows change", async (_label, keys, expected) => {
    const props = { placeholder: "Ask", modelMentions: getModelMentions() };
    const spec = { ...opusArtifact, source: "project" as const };
    const notes = { ...spec, artifactId: "a2" as Id<"artifacts">, name: "Opus notes" };
    // A model case starts with no artifacts; the artifact case with the recent page's order.
    const before = artifactMentions(expected === "model" || expected === "a1" ? [] : [spec, notes]);
    const { rerender } = render(<PromptInputTiptapTextarea {...props} artifactMentions={before} />);
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
    act(() => {
      textbox.editor?.commands.insertContent("ask @opus");
    });
    await screen.findByRole("option", { name: /Claude Opus 5Claude Code/ });
    for (const key of keys) fireEvent.keyDown(textbox, { key });

    const after = { ...before, items: expected === "model" || expected === "a1" ? [spec] : [notes, spec] };
    rerender(<PromptInputTiptapTextarea {...props} artifactMentions={after} />);
    await screen.findByRole("option", { name: /Opus plan/ });
    fireEvent.keyDown(textbox, { key: "Tab" });

    if (expected === "model") {
      expect(after.select).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(textbox.editor?.getText()).toContain("Claude Opus 5.6"));
    } else {
      expect(after.select).toHaveBeenCalledWith(expect.objectContaining({ artifactId: expected }));
    }
  });

  test("lists models when the agent is offline", async () => {
    const { textbox, editor } = await renderComposer({
      fileMention: { profileId: "p1", pathId: "path1", isProfileOnline: false },
      modelMentions: getModelMentions(),
    });

    editor.commands.insertContent("@haiku");
    expect(await screen.findByRole("option", { name: /Claude Haiku 5\.5/ })).toBeDefined();
    fireEvent.keyDown(textbox, { key: "Enter" });
    expect(editor.getText()).toContain("Claude Haiku 5.5");
  });

  // OS-3439. Closest: "lists models when the agent is offline", which has one source and no filters.
  describe("@ filters", () => {
    // jsdom has no text layout; focusing after a click measures the caret, even a frame after a test ends.
    beforeAll(() => {
      Range.prototype.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
      Range.prototype.getBoundingClientRect = () => new DOMRect();
    });
    const everything = {
      fileMention: { profileId: "p1", pathId: "path1", isProfileOnline: true },
      modelMentions: getModelMentions(),
      resourceMentions,
    };
    const rowNames = () => menuRows().map((row) => row.textContent);

    test("a filter keeps the query, searches only its category, and All brings the rest back", async () => {
      fileSearch.files = ["src/claude.ts"];
      const { editor } = await renderComposer({ ...everything, artifactMentions: artifactMentions([]) });
      act(() => void editor.commands.insertContent("ask @claude"));
      await screen.findByRole("option", { name: /claude\.ts/ });
      expect(within(filters()).getAllByRole("button").map((tab) => tab.textContent)).toEqual(["All", "Agents", "People", "Skills", "Models", "Files", "Attachments", "Artifacts", "Workflows", "Automations", "Lists"]);
      expect(rowNames().slice(0, 6)).toEqual(["CClaude ReviewerReviews pull requests", "CMClaude Monetmonet@acme.com", "Claude release", "Claude nightlyOn a schedulePaused", "Claude backlog", "claude.tssrc/"]);

      fireEvent.click(screen.getByRole("button", { name: "Models" }));
      expect(editor.getText()).toBe("ask @model:claude");
      await vi.waitFor(() => expect(screen.getByRole("button", { name: "Models" }).getAttribute("aria-pressed")).toBe("true"));
      expect(rowNames().every((name) => name?.endsWith("Claude Code"))).toBe(true);
      expect(resourceMentions.setScope).toHaveBeenLastCalledWith("model");

      fireEvent.click(screen.getByRole("button", { name: "Workflows" }));
      expect(editor.getText()).toBe("ask @workflow:claude");
      await vi.waitFor(() => expect(rowNames()).toEqual(["Claude release"]));

      fireEvent.click(screen.getByRole("button", { name: "All" }));
      expect(editor.getText()).toBe("ask @claude");
      await screen.findByRole("option", { name: /claude\.ts/ });
    });

    // Closest: the filter test above, which has no layout. A second click in place must land on the same filter.
    test("the menu stays put when a filter lengthens the token", async () => {
      const { editor } = await renderComposer(everything);
      vi.spyOn(editor.view, "coordsAtPos").mockImplementation((pos) => ({ left: pos * 10, right: pos * 10, top: 600, bottom: 620 }));
      act(() => void editor.commands.insertContent("ask @claude"));
      const models = await screen.findByRole("button", { name: "Models" });
      const left = () => screen.getByRole("group", { name: "Mention filters" }).closest<HTMLElement>("div.fixed")?.style.left;
      const before = left();
      fireEvent.click(models);
      await vi.waitFor(() => expect(models.getAttribute("aria-pressed")).toBe("true"));
      expect(left()).toBe(before);
    });

    // CR OS-3440 round 1. Closest: the test above, whose composer has no measured edges.
    test.each([
      [80, 340],
      [80, 530],
      [-20, 300],
    ])("the menu stays within a composer from %i to %i", async (left, right) => {
      render(<div data-slot="input-group"><PromptInputTiptapTextarea placeholder="Ask" {...everything} /></div>);
      const { editor } = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
      if (!editor) throw new Error("editor not mounted");
      vi.spyOn(editor.view.dom.closest('[data-slot="input-group"]')!, "getBoundingClientRect").mockReturnValue(new DOMRect(left, 600, right - left, 100));
      vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({ left: Math.max(left, 0) + 11, right: 100, top: 620, bottom: 640 });
      act(() => void editor.commands.insertContent("@claude"));
      const menu = (await screen.findByRole("listbox")).closest<HTMLElement>("div.fixed")!;
      const start = Math.max(left, 12);
      expect([menu.style.left, menu.style.width]).toEqual([`${start}px`, `${right - start}px`]);
    });

    // UXR OS-3440 round 2. Closest: the test above, which has room for the whole menu on either side.
    test("the menu stays on one side of the caret, however many rows a search leaves", async () => {
      vi.stubGlobal("innerHeight", 768);
      onTestFinished(() => void vi.unstubAllGlobals());
      const { editor } = await renderComposer(everything);
      // A little more room below, and not enough above for the full height.
      vi.spyOn(editor.view, "coordsAtPos").mockImplementation((pos) => ({ left: pos * 10, right: pos * 10, top: 365, bottom: 385 }));
      const menu = () => screen.getByRole("listbox").closest<HTMLElement>("div.fixed")!;
      act(() => void editor.commands.insertContent("@claude"));
      await screen.findByRole("listbox");
      expect(menuRows().length).toBeGreaterThan(12);
      expect(menu().style.bottom).not.toBe("");
      act(() => void editor.commands.insertContent(" @p:"));
      await vi.waitFor(() => expect(menuRows()).toHaveLength(1));
      expect(menu().style.bottom).not.toBe("");
    });

    // UXR OS-3440 round 2. Closest: the first filter test, whose query is one word.
    test("switching the filter keeps a second word only where the search was", async () => {
      const { editor } = await renderComposer(everything);
      act(() => void editor.commands.insertContent("@p:claude m"));
      fireEvent.click(await screen.findByRole("button", { name: "People" }));
      expect(editor.getText()).toBe("@person:claude m");
      fireEvent.click(screen.getByRole("button", { name: "Agents" }));
      expect(editor.getText()).toBe("@agent:claude");
      await vi.waitFor(() => expect(rowNames()).toEqual(["CClaude ReviewerReviews pull requests"]));
    });

    // CR round 1. Closest: the Tab test below, which has no result next to the suggestion.
    test("Enter takes the first result while a category is suggested; Tab, or moving to it, takes the category", async () => {
      fileSearch.files = ["AGENTS.md"];
      const { textbox, editor } = await renderComposer({ fileMention: everything.fileMention });
      const type = async () => {
        act(() => void editor.commands.setContent("<p>@agents</p>"));
        await screen.findByRole("option", { name: /AGENTS\.md/ });
      };
      await type();
      fireEvent.keyDown(textbox, { key: "Enter" });
      expect(editor.getText()).toBe("@AGENTS.md ");
      await type();
      fireEvent.keyDown(textbox, { key: "Tab" });
      expect(editor.getText()).toBe("@agent:");
      await type();
      fireEvent.keyDown(textbox, { key: "ArrowUp" });
      fireEvent.keyDown(textbox, { key: "Enter" });
      expect(editor.getText()).toBe("@agent:");
      // CR round 2: that choice was for the old token; clearing the filter and typing the word again starts over.
      fireEvent.keyDown(textbox, { key: "Backspace" });
      act(() => void editor.commands.insertContent("agents"));
      await screen.findByRole("option", { name: /AGENTS\.md/ });
      fireEvent.keyDown(textbox, { key: "Enter" });
      expect(editor.getText()).toBe("@AGENTS.md ");
      // CR round 3: so does editing the word and putting it back.
      await type();
      fireEvent.keyDown(textbox, { key: "ArrowUp" });
      act(() => void editor.commands.insertContent("x"));
      act(() => void editor.commands.deleteRange({ from: editor.state.selection.from - 1, to: editor.state.selection.from }));
      fireEvent.keyDown(textbox, { key: "Enter" });
      expect(editor.getText()).toBe("@AGENTS.md ");

      // Files may still answer: Enter waits, and a line break still breaks.
      cleanup();
      fileSearch.files = [];
      fileSearch.isLoading = true;
      const searching = await renderComposer({ fileMention: everything.fileMention });
      act(() => void searching.editor.commands.insertContent("@agents"));
      await screen.findByText("Searching files…");
      fireEvent.keyDown(searching.textbox, { key: "Enter" });
      expect(searching.editor.getText()).toBe("@agents");
      fireEvent.keyDown(searching.textbox, { key: "Enter", shiftKey: true });
      expect(JSON.stringify(searching.editor.getJSON())).toContain('"hardBreak"');
    });

    // CR round 1. Closest: the round-trip test below, whose links are valid.
    test.each([
      ["resource", '<span data-resource-mention-node data-kind="agent" data-id="id) hidden words" data-label="Reviewer">Reviewer</span>'],
      ["model", '<span data-model-mention-node data-runtime="codex" data-model="gpt) hidden words" data-label="Reviewer">Reviewer</span>'],
      // CR round 2: a slug no runtime has, and pills without a name.
      ["unknown-model", '<span data-model-mention-node data-runtime="codex" data-model="demo+notes+for+next+week" data-label="Reviewer">Reviewer</span>'],
      ["nameless", '<span data-resource-mention-node data-kind="agent" data-id="ab1">Reviewer</span>'],
      ["blank-model", '<span data-model-mention-node data-runtime="codex" data-model="gpt-6.3-astra" data-label=" ">Reviewer</span>'],
    ])("a pasted %s pill can't carry text the editor doesn't show", async (_kind, html) => {
      const onChange = vi.fn();
      const { editor } = await renderComposer({ onChange });
      act(() => void editor.view.pasteHTML(`<p>Ask ${html}</p>`, new Event("paste") as ClipboardEvent));
      expect(onChange).toHaveBeenLastCalledWith("Ask Reviewer");
    });

    // CR round 3. Closest: the round-trip test below, whose paste starts on its own.
    test("a pill pasted right after the @ closes the menu, so no filter can overwrite it", async () => {
      const { editor } = await renderComposer(everything);
      act(() => void editor.commands.insertContent("@"));
      await screen.findByRole("group", { name: "Mention filters" });
      act(() => void editor.view.pasteText("@[Reviewer](agent:ag1)", new Event("paste") as ClipboardEvent));
      await vi.waitFor(() => expect(screen.queryByRole("group", { name: "Mention filters" })).toBeNull());
      expect(editor.getText()).toBe("@@[Reviewer](agent:ag1)");
    });

    // CR round 2. Closest: the paste test above, which goes through the HTML parser; a stored draft doesn't.
    test("a stored pill that no longer names anything keeps its name in the draft", async () => {
      const onChange = vi.fn();
      const node = (type: string, attrs: object) => ({ type, attrs });
      await renderComposer({
        onChange,
        initialContent: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Use " },
                node("resourceMention", { kind: "agent", id: "bad-id", label: "Reviewer" }),
                { type: "text", text: " on " },
                node("modelMention", { runtime: "codex", model: "gone", label: "Old model" }),
                { type: "text", text: " and " },
                node("resourceMention", { kind: "workflow", id: "wf1", label: "Release" }),
              ],
            },
          ],
        },
      });
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith("Use Reviewer on Old model and @[Release](workflow:wf1)"));
    });

    // CR round 1. Closest: "Escape closes an empty file-mention menu", which has no dialog to close.
    test("Escape closes the menu before the dialog around it", async () => {
      const onOpenChange = vi.fn();
      render(
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Quick thread</DialogTitle>
            <DialogDescription>Compose</DialogDescription>
            <PromptInputTiptapTextarea placeholder="Ask" {...everything} />
          </DialogContent>
        </Dialog>
      );
      const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
      act(() => void textbox.editor?.commands.insertContent("@w:"));
      await screen.findByRole("option", { name: "Claude release" });
      fireEvent.keyDown(textbox, { key: "Escape" });
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(screen.queryByRole("option", { name: "Claude release" })).toBeNull();
      expect(textbox.editor?.getText()).toBe("@w:");
      fireEvent.keyDown(textbox, { key: "Escape" });
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    test("Tab completes a suggested category, Backspace on its empty query clears it, Escape closes the menu", async () => {
      const { textbox, editor } = await renderComposer(everything);
      act(() => void editor.commands.insertContent("@wo"));
      expect((await screen.findByRole("option", { name: /Workflows.*@w:/ })).textContent).toBe("Workflows@workflow: @w:Tab");
      fireEvent.keyDown(textbox, { key: "Tab" });
      expect(editor.getText()).toBe("@workflow:");
      await vi.waitFor(() => expect(rowNames()).toEqual(["Claude release"]));

      // With a query, Backspace edits it.
      act(() => void editor.commands.insertContent("zzz"));
      expect(await screen.findByText("No workflows found")).toBeDefined();
      expect(fireEvent.keyDown(textbox, { key: "Enter" })).toBe(false);
      expect(editor.getText()).toBe("@workflow:zzz");
      act(() => void editor.commands.deleteRange({ from: editor.state.selection.from - 3, to: editor.state.selection.from }));
      fireEvent.keyDown(textbox, { key: "Backspace" });
      expect(editor.getText()).toBe("@");
      await vi.waitFor(() => expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true"));

      fireEvent.keyDown(textbox, { key: "Escape" });
      await vi.waitFor(() => expect(screen.queryByRole("group", { name: "Mention filters" })).toBeNull());
      expect(editor.getText()).toBe("@");
    });

    // OS-3446. Closest: the test above, whose rows insert something.
    test("@@ sets a thread setting: one Enter removes only the shortcut and doesn't send, Backspace goes back to @, Escape changes nothing", async () => {
      const onChange = vi.fn();
      const onSubmit = vi.fn((event: Event) => event.preventDefault());
      const threadSettings = { agent: null, workflow: null, model: null, effort: null, mode: { cliType: "claude-code" as const, value: "agent", onChange } };
      const { textbox, editor } = await renderComposer({ ...everything, threadSettings });
      const form = document.createElement("form");
      form.addEventListener("submit", onSubmit);
      textbox.parentElement?.replaceWith(form);
      form.append(textbox);

      act(() => void editor.commands.insertContent("fix  this"));
      act(() => void editor.chain().setTextSelection(5).insertContent("@@pla").run());
      expect((await screen.findByRole("option", { name: /Plan/ })).textContent).toMatch(/Set mode$/);
      expect(screen.queryByRole("group", { name: "Mention filters" })).toBeNull();
      fireEvent.keyDown(textbox, { key: "Escape" });
      await vi.waitFor(() => expect(menuRows()).toEqual([]));
      expect(onChange).not.toHaveBeenCalled();

      // A filter and its prefix are the same edit, as under `@`.
      act(() => void editor.commands.deleteRange({ from: editor.state.selection.from - 1, to: editor.state.selection.from }));
      act(() => void editor.commands.insertContent("an"));
      fireEvent.click(await screen.findByRole("button", { name: "Modes" }));
      expect(editor.getText()).toBe("fix @@mode:plan this");
      fireEvent.keyDown(textbox, { key: "Enter" });
      expect(onChange).toHaveBeenCalledExactlyOnceWith("plan");
      expect(editor.getText()).toBe("fix  this");
      expect(onSubmit).not.toHaveBeenCalled();
      expect(screen.queryByRole("group", { name: "Thread setting filters" })).toBeNull();

      act(() => void editor.commands.setContent("<p>@@mode:</p>"));
      await screen.findByRole("group", { name: "Thread setting filters" });
      fireEvent.keyDown(textbox, { key: "Backspace" });
      expect(editor.getText()).toBe("@@");
      act(() => void editor.commands.deleteRange({ from: 2, to: 3 }));
      await screen.findByRole("group", { name: "Mention filters" });
      expect(onChange).toHaveBeenCalledTimes(1);
    });

    // CR OS-3446 round 1 #3. Closest: the test above, which always types a query.
    test("Enter on a bare @@ keeps the current settings", async () => {
      const onChange = vi.fn();
      const agent = { agents: [{ _id: "ag0", name: "Builder", appearance: { color: "#888888" } }, { _id: "ag1", name: "Reviewer", appearance: { color: "#888888" } }], value: "ag1", onChange };
      const { textbox, editor } = await renderComposer({ ...everything, threadSettings: { agent, workflow: null, model: null, effort: null, mode: null } });
      act(() => void editor.commands.insertContent("@@"));
      expect(rowNames()[0]).toContain("Reviewer");
      fireEvent.keyDown(textbox, { key: "Enter" });
      expect(onChange).not.toHaveBeenCalled();
      expect(editor.getText()).toBe("");
    });

    // CR OS-3446 round 2 #4. Closest: the test above, where a row is current.
    test("Enter waits for a choice when no row is current", async () => {
      const onChange = vi.fn();
      const agent = { agents: [{ _id: "ag0", name: "Builder", appearance: { color: "#888888" } }], value: "gone", onChange };
      const { textbox, editor } = await renderComposer({ ...everything, threadSettings: { agent, workflow: null, model: null, effort: null, mode: null } });
      act(() => void editor.commands.insertContent("@@a:"));
      expect(rowNames()).toHaveLength(2);
      expect(fireEvent.keyDown(textbox, { key: "Enter" })).toBe(false);
      expect(onChange).not.toHaveBeenCalled();
      expect(editor.getText()).toBe("@@a:");
      // Up from nothing is the last row, down the first.
      fireEvent.keyDown(textbox, { key: "ArrowUp" });
      fireEvent.keyDown(textbox, { key: "Enter" });
      expect(onChange).toHaveBeenCalledExactlyOnceWith("ag0");
    });

    // UXR OS-3440 round 1. Closest: the inserts below, whose queries are one word.
    test("a filtered search takes a name with a space, and the menu closes once the words are the message", async () => {
      const { textbox, editor } = await renderComposer(everything);
      act(() => void editor.commands.insertContent("ask @p:claude m"));
      expect(await screen.findByRole("option", { name: /Claude Monet/ })).toBeDefined();
      fireEvent.keyDown(textbox, { key: "Enter" });
      expect(editor.getText()).toBe("ask @[Claude Monet](person:us1) ");

      for (const text of ["@p:claude please help", "@f:claude m", "@p: claude", "@claude m"]) {
        act(() => void editor.commands.setContent(`<p>${text}</p>`));
        await vi.waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
      }
    });

    // CR OS-3440 round 1. Closest: the test above, whose lists answer at once; each artifact search is a server read.
    test("a second word that found nothing ends the artifact search, until a deletion asks again", async () => {
      const mentions = artifactMentions([]);
      const { rerender } = render(<PromptInputTiptapTextarea placeholder="Ask" artifactMentions={mentions} />);
      const { editor } = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
      if (!editor) throw new Error("editor not mounted");
      const answer = (status: "searching" | "done") => rerender(<PromptInputTiptapTextarea placeholder="Ask" artifactMentions={{ ...mentions, status }} />);
      answer("searching");
      act(() => void editor.commands.insertContent("@art:zzzzz x"));
      expect(await screen.findByRole("listbox")).toBeDefined();
      expect(fireEvent.keyDown(editor.view.dom, { key: "Tab" })).toBe(false);
      answer("done");
      await vi.waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
      expect(fireEvent.keyDown(editor.view.dom, { key: "Tab" })).toBe(true);

      act(() => void editor.commands.insertContent("y"));
      expect(mentions.setQuery).toHaveBeenLastCalledWith(null);
      answer("searching");
      expect(screen.queryByRole("listbox")).toBeNull();
      act(() => void editor.commands.deleteRange({ from: editor.state.selection.from - 1, to: editor.state.selection.from }));
      expect(await screen.findByRole("listbox")).toBeDefined();
      expect(mentions.setQuery).toHaveBeenLastCalledWith("zzzzz x");
    });

    // CR OS-3440 round 1. Closest: the test above, whose searches end; these find a name typed letter by letter.
    test.each([
      ["@m:opus 5.5", /Claude Opus 5\.5/],
      ["@p:claude monet", /Claude Monet/],
    ])("%s typed letter by letter keeps its menu", async (token, name) => {
      const { editor } = await renderComposer(everything);
      for (const letter of token) act(() => void editor.commands.insertContent({ type: "text", text: letter }));
      expect(await screen.findByRole("option", { name })).toBeDefined();
    });

    // UXR OS-3440 round 1. Closest: the Tab test above, where a row takes the key.
    test("the menu lets Shift+Tab through, and Tab with nothing to pick", async () => {
      const { textbox, editor } = await renderComposer(everything);
      act(() => void editor.commands.insertContent("@m:zzzz"));
      await screen.findByText("No models found");
      expect(fireEvent.keyDown(textbox, { key: "Tab" })).toBe(true);
      expect(fireEvent.keyDown(textbox, { key: "Tab", shiftKey: true })).toBe(true);
      act(() => void editor.commands.setContent("<p>@m:haiku</p>"));
      await screen.findByRole("option", { name: /Claude Haiku 5\.5/ });
      expect(fireEvent.keyDown(textbox, { key: "Tab", shiftKey: true })).toBe(true);
      expect(editor.getText()).toBe("@m:haiku");
      expect(fireEvent.keyDown(textbox, { key: "Tab" })).toBe(false);

      // UXR round 2: the `/` menu lets the mode shortcut through too.
      cleanup();
      const slash = await renderComposer({ slashCommands: [planCommand] });
      act(() => void slash.editor.commands.insertContent("/pl"));
      await screen.findByRole("button", { name: /\/plan/ });
      expect(fireEvent.keyDown(slash.textbox, { key: "Tab", shiftKey: true })).toBe(true);
      expect(slash.editor.getText()).toBe("/pl");
    });

    // UXR OS-3440 round 1. Closest: the Tab test above, which reads rows but no semantics.
    test("the editor names the open list and its highlighted row, and a status says what was found", async () => {
      const { textbox, editor } = await renderComposer(everything);
      // CR round 1: a screen reader reads changes to a region it knows, so it is there before the menu.
      const status = screen.getByRole("status");
      expect(status.textContent).toBe("");
      act(() => void editor.commands.insertContent("@m:haiku"));
      const list = await screen.findByRole("listbox", { name: "Mentions" });
      const active = () => document.getElementById(textbox.getAttribute("aria-activedescendant") ?? "");
      await vi.waitFor(() => expect(textbox.getAttribute("aria-controls")).toBe(list.id));
      const [first, second] = within(list).getAllByRole("option");
      expect(active()).toBe(first);
      expect(first.getAttribute("aria-selected")).toBe("true");
      fireEvent.keyDown(textbox, { key: "ArrowDown" });
      await vi.waitFor(() => expect(active()).toBe(second ?? first));
      expect(status.textContent).toMatch(/^\d+ results?$/);

      act(() => void editor.commands.insertContent("zzz"));
      await vi.waitFor(() => expect(status.textContent).toBe("Models: No models found"));
      expect(textbox.hasAttribute("aria-activedescendant")).toBe(false);
      fireEvent.keyDown(textbox, { key: "Escape" });
      await vi.waitFor(() => expect(textbox.hasAttribute("aria-controls")).toBe(false));
      expect(status.textContent).toBe("");
    });

    // UXR OS-3440 round 1. Closest: the Escape test above, which stops at the first Escape.
    test("Escape keeps the menu closed while the same word goes on", async () => {
      const { textbox, editor } = await renderComposer(everything);
      act(() => void editor.commands.insertContent("npm i @"));
      await screen.findByRole("listbox");
      fireEvent.keyDown(textbox, { key: "Escape" });
      act(() => void editor.commands.insertContent("claude"));
      expect(screen.queryByRole("listbox")).toBeNull();
      // UXR round 2: any deletion asks for the menu again, not only one past where Escape was pressed.
      act(() => void editor.commands.deleteRange({ from: editor.state.selection.from - 1, to: editor.state.selection.from }));
      expect(await screen.findByRole("listbox")).toBeDefined();
      fireEvent.keyDown(textbox, { key: "Escape" });
      act(() => void editor.commands.insertContent("e and @claude"));
      expect(await screen.findByRole("listbox")).toBeDefined();
    });

    test("a model search doesn't wait for files, and a file search says when the agent is offline", async () => {
      fileSearch.isLoading = true;
      const { textbox, editor } = await renderComposer({ ...everything, fileMention: { ...everything.fileMention, isProfileOnline: false } });
      act(() => void editor.commands.insertContent("@f:claude"));
      expect(await screen.findByText("Can't search files while the CLI is offline")).toBeDefined();
      expect(rowNames()).toEqual([]);
      act(() => void editor.commands.setContent("<p>@m:haiku</p>"));
      await screen.findByRole("option", { name: /Claude Haiku 5\.5/ });
      expect(screen.queryByText("Searching files…")).toBeNull();
      fireEvent.keyDown(textbox, { key: "Enter" });
      expect(editor.getText()).toContain("](model:claude-code/haiku-5-5) ");
    });

    test.each([
      ["@a:rev", "@[Claude Reviewer](agent:ag1) "],
      ["@w:", "@[Claude release](workflow:wf1) "],
      ["@automation:night", "@[Claude nightly](automation:au1) "],
      ["@p:monet", "@[Claude Monet](person:us1) "],
      // OS-3511: a system List has a key for an ID.
      ["@l:", "@[Claude backlog](list:backlog) "],
    ])("%s inserts a pill that carries the name and ID, and comes back from the sent text", async (token, sent) => {
      const onChange = vi.fn();
      const { textbox, editor } = await renderComposer({ ...everything, onChange });
      act(() => void editor.commands.insertContent(token));
      await screen.findByRole("option", { name: /^Claude/ });
      fireEvent.keyDown(textbox, { key: "Enter" });
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(sent));
      expect(screen.queryByRole("group", { name: "Mention filters" })).toBeNull();

      // A restored draft or an edited message starts from the text, and a paste carries it.
      cleanup();
      const restored = await renderComposer({ ...everything, initialContent: sent });
      await vi.waitFor(() => expect(restored.textbox.querySelector("[data-resource-mention]")?.textContent).toBe(sent.slice(2, sent.indexOf("]"))));
      expect(restored.editor.getText()).toBe(sent);
      act(() => {
        restored.editor.commands.clearContent();
        restored.editor.view.pasteText(sent, new Event("paste") as ClipboardEvent);
      });
      expect(JSON.stringify(restored.editor.getJSON())).toContain('"resourceMention"');
    });
  });

  // OS-2198: the menu portals outside a hosting drawer, whose scroll lock swallowed its scroll.
  test("keeps the suggestion menu scrollable inside a drawer", async () => {
    render(
      <Drawer open direction="right">
        <DrawerContent>
          <DrawerTitle>Thread</DrawerTitle>
          <DrawerDescription>Composer</DrawerDescription>
          <PromptInputTiptapTextarea placeholder="Ask" slashCommands={[planCommand]} />
        </DrawerContent>
      </Drawer>
    );
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
    act(() => {
      textbox.editor?.commands.insertContent("/pl");
    });

    const item = await screen.findByRole("button", { name: /\/plan/ });
    const menu = mockScrollable(item.closest<HTMLElement>("div.fixed")!);
    expect(fireEvent.wheel(menu, { deltaY: 50 })).toBe(true);
  });

  test("the suggestion menu uses the shared popover surface", async () => {
    const { editor } = await renderComposer({ slashCommands: [planCommand] });

    editor.commands.insertContent("/pl");
    const item = await screen.findByRole("button", { name: /\/plan/ });
    const menu = item.closest<HTMLElement>("div.fixed")!;
    for (const token of POPOVER_SURFACE_CLASS.split(" ")) expect(menu.classList).toContain(token);
  });

  // OS-1679: the menu is portalled to document.body, so a focus-out that leaves
  // the composer mounted (the group "+", a panel tab overlaying the thread
  // column) would otherwise leave it floating over the incoming surface.
  test("closes the suggestion menu when the editor loses focus", async () => {
    const { textbox, editor } = await renderComposer({ slashCommands: [planCommand] });

    editor.commands.insertContent("/pl");
    expect(await screen.findByRole("button", { name: /\/plan/ })).toBeDefined();

    fireEvent.blur(textbox);

    await vi.waitFor(() => expect(screen.queryByRole("button", { name: /\/plan/ })).toBeNull());
  });

  // Hard breaks are whitespace, so a command selected as the only real content
  // of a multiline draft still autosubmits (docs/specs/slash-commands.md).
  test("autosubmits a selected command when the draft only holds hard breaks", async () => {
    const onAutoSubmit = vi.fn();
    const { textbox, editor } = await renderComposer({
      slashCommands: [planCommand],
      onAutoSubmit,
    });

    fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });
    editor.commands.insertContent("/plan");

    fireEvent.click(await screen.findByRole("button", { name: /\/plan/ }));

    await vi.waitFor(() => expect(onAutoSubmit).toHaveBeenCalledTimes(1));
  });

  // Atom pills must keep counting as real content: only hard breaks changed.
  test("does not autosubmit when another command pill is already in the draft", async () => {
    const onAutoSubmit = vi.fn();
    const { editor } = await renderComposer({
      slashCommands: [planCommand],
      onAutoSubmit,
    });

    editor
      .chain()
      .insertSlashCommand({
        type: "slash-command",
        id: planCommand.id,
        scope: planCommand.scope,
        key: planCommand.key,
        canonicalKey: planCommand.canonicalKey,
        displayLabel: planCommand.displayLabel,
      })
      .insertContent(" /plan")
      .run();

    fireEvent.click(await screen.findByRole("button", { name: /\/plan/ }));

    expect(onAutoSubmit).not.toHaveBeenCalled();
  });

  // OS-1784: a Skill mention names the Skill; the agent loads the body itself.
  // OS-3441: `@` inserts the same pill, so it survives drafts, edits and the send check the same way.
  test.each(["/pdf", "@s:pdf", "@skill:"])("%s inserts a selected skill as a pill that serializes to a skill link", async (token) => {
    const onAutoSubmit = vi.fn();
    const onChange = vi.fn();
    const onComposerDocumentChange = vi.fn();
    const [pdfSkill] = buildSkillComposerItems([{ _id: "skill_pdf" as Id<"skills">, name: "pdf-tools", description: "Fill PDFs" }]);
    const { editor } = await renderComposer({
      slashCommands: [pdfSkill],
      skillMentions: { items: [pdfSkill] },
      onChange,
      onComposerDocumentChange,
      onAutoSubmit,
    });

    editor.commands.insertContent(token);
    const row = await screen.findByRole(token.startsWith("/") ? "button" : "option", { name: /\/pdf-tools/ });
    if (token.startsWith("/")) expect(screen.getByText("Skill")).toBeDefined();
    fireEvent.click(row);

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith("[/pdf-tools](convoy://skill/pdf-tools) "));
    expect(onComposerDocumentChange).toHaveBeenLastCalledWith({
      version: 1,
      refs: [
        {
          type: "skill",
          id: "skill_pdf",
          scope: "skill",
          key: "pdf-tools",
          canonicalKey: "skill:pdf-tools",
          displayLabel: "/pdf-tools",
        },
      ],
    });
    expect(onAutoSubmit).not.toHaveBeenCalled();
  });

  // Two catalogs now resolve independently (Prompts, Skills), so one can land
  // while the menu is already open — it must not wait for the next keystroke.
  test("refreshes an open menu when the catalog resolves", async () => {
    const [pdfSkill] = buildSkillComposerItems([{ _id: "skill_pdf" as Id<"skills">, name: "pdf-tools" }]);
    const { rerender } = render(<PromptInputTiptapTextarea placeholder="Ask" slashCommands={[planCommand]} />);

    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
    textbox.editor?.commands.insertContent("/pdf");
    // The menu searches Prompts, agent commands and Skills, so it says results.
    await vi.waitFor(() => expect(screen.getByText("No results found")).toBeDefined());

    rerender(<PromptInputTiptapTextarea placeholder="Ask" slashCommands={[planCommand, pdfSkill]} />);

    expect(await screen.findByRole("button", { name: /\/pdf-tools/ })).toBeDefined();
  });

  // OS-2429: one card follows the hovered prompt row; the delay only gates the first open.
  test("previews a hovered prompt after 1s and swaps instantly between prompts", async () => {
    const reviewCommand: SlashCommandCatalogItem = {
      ...planCommand,
      id: "cmd_review" as Id<"slashCommands">,
      key: "review",
      canonicalKey: "org:review",
      displayLabel: "/review",
      description: "Review the diff",
      content: "Review **every** hunk.",
    };
    const [pdfSkill] = buildSkillComposerItems([{ _id: "skill_pdf" as Id<"skills">, name: "pdf-tools" }]);
    const { editor } = await renderComposer({ slashCommands: [planCommand, reviewCommand, pdfSkill] });
    editor.commands.insertContent("/");
    const planRow = await screen.findByRole("button", { name: /\/plan/ });
    const reviewRow = screen.getByRole("button", { name: /\/review/ });
    const skillRow = screen.getByRole("button", { name: /\/pdf-tools/ });

    // OS-2429: a hover swap re-renders the menu, which must not snap it back
    // to the keyboard-active row mid-scroll.
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;

    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(skillRow);
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.queryByRole("dialog")).toBeNull();

      fireEvent.pointerEnter(planRow);
      act(() => vi.advanceTimersByTime(999));
      expect(screen.queryByRole("dialog")).toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByRole("dialog").textContent).toContain("Draft a plan for the work.");

      fireEvent.pointerEnter(reviewRow);
      expect(scrollIntoView).not.toHaveBeenCalled();
      const card = screen.getByRole("dialog");
      expect(card.textContent).not.toContain("Draft a plan for the work.");
      expect(card.querySelector("[data-streamdown=strong]")?.textContent).toBe("every");
      // The description spans the card instead of stopping at the badge's column.
      const badgeRow = within(card).getByText("Organization").parentElement!;
      expect(badgeRow.contains(within(card).getByText("Review the diff"))).toBe(false);

      fireEvent.pointerLeave(reviewRow.closest("[data-slash-command-menu]")!);
      act(() => vi.advanceTimersByTime(150));
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      vi.useRealTimers();
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    }
  });

  // OS-2428: a manageable Prompt row trades its scope badge for an edit link on hover.
  test("links a manageable prompt row to its settings page and closes the menu on click", async () => {
    const [pdfSkill] = buildSkillComposerItems([{ _id: "skill_pdf" as Id<"skills">, name: "pdf-tools" }]);
    const { editor } = await renderComposer({
      slashCommands: [planCommand, pdfSkill],
      getPromptEditHref: (item) => routeTarget(`/o/acme/settings/prompts/${item.id}`),
    });
    editor.commands.insertContent("/");

    const edit = await screen.findByRole("link", { name: "Edit /plan" });
    expect(edit.getAttribute("href")).toBe("/o/acme/settings/prompts/cmd_plan");
    expect(screen.queryByRole("link", { name: "Edit /pdf-tools" })).toBeNull();

    expect(fireEvent.mouseDown(edit)).toBe(false);
    fireEvent.click(edit);
    expect(routerPush).toHaveBeenCalledWith("/o/acme/settings/prompts/cmd_plan", expect.anything());
    expect(screen.queryByRole("button", { name: /\/plan/ })).toBeNull();
  });

  test("keeps newlines when syncing multiline text from the provider", async () => {
    const { rerender } = render(<PromptInputTiptapTextarea placeholder="Ask" />);

    const textbox = (await screen.findByRole("textbox", {
      name: "Message",
    })) as TiptapEditorElement;

    providerText = "line one\nline two";
    rerender(<PromptInputTiptapTextarea placeholder="Ask" />);

    expect(textbox.editor?.getJSON()).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "line one" }] },
        { type: "paragraph", content: [{ type: "text", text: "line two" }] },
      ],
    });
  });

  // Editing a queued message restores its serialized text through the provider.
  test("rebuilds skill and command pills from links synced in from the provider", async () => {
    const [pdfSkill] = buildSkillComposerItems([{ _id: "skill_pdf" as Id<"skills">, name: "pdf-tools" }]);
    const onComposerDocumentChange = vi.fn();
    const props = { placeholder: "Ask", slashCommands: [planCommand, pdfSkill], onComposerDocumentChange };
    const { rerender } = render(<PromptInputTiptapTextarea {...props} />);
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;

    providerText = "use [/pdf-tools](convoy://skill/pdf-tools) then [/plan](convoy://command/org:plan) [/gone](convoy://skill/gone)";
    rerender(<PromptInputTiptapTextarea {...props} />);

    const skillRef = { type: "skill", id: "skill_pdf", scope: "skill", key: "pdf-tools", canonicalKey: "skill:pdf-tools", displayLabel: "/pdf-tools" };
    const planRef = { type: "slash-command", id: "cmd_plan", scope: "organization", key: "plan", canonicalKey: "org:plan", displayLabel: "/plan" };
    expect(textbox.editor?.getJSON().content?.[0].content).toEqual([
      { type: "text", text: "use " },
      { type: "slashCommand", attrs: skillRef },
      { type: "text", text: " then " },
      { type: "slashCommand", attrs: planRef },
      { type: "text", text: " [/gone](convoy://skill/gone)" },
    ]);
    expect(onComposerDocumentChange).toHaveBeenLastCalledWith({ version: 1, refs: [skillRef, planRef] });
  });

  // OS-3441 CR round 1. Closest: the test above, whose text arrives after mount. Nothing is typed before the send here.
  test("reports the pills a restored text draft mounts with", async () => {
    const [pdfSkill] = buildSkillComposerItems([{ _id: "skill_pdf" as Id<"skills">, name: "pdf-tools" }]);
    const onComposerDocumentChange = vi.fn();
    providerText = "use [/pdf-tools](convoy://skill/pdf-tools)";
    const { textbox } = await renderComposer({ slashCommands: [pdfSkill], initialContent: providerText, onComposerDocumentChange });
    expect(textbox.querySelector("[data-slash-command-id]")?.textContent).toBe("/pdf-tools");
    expect(onComposerDocumentChange).toHaveBeenLastCalledWith({ version: 1, refs: [expect.objectContaining({ type: "skill", id: "skill_pdf" })] });
  });

  // CR OS-3446 round 2 #2, #3. Closest: the tests around this one, where the provider's text arrives, not a host's rewrite.
  test("a rewrite keeps its own command IDs, whatever the provider and the catalog still hold, and clearing it reports none", async () => {
    const reported = vi.fn();
    const ref = { type: "slash-command", id: "cmd_saved", scope: "organization", key: "plan", canonicalKey: "org:plan", displayLabel: "/plan" };
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "slashCommand", attrs: ref }] }] };
    // A new callback on each render, as the stored composer passes.
    const composer = (seedKey: number, initialContent: object | string) => (
      <PromptInputTiptapTextarea placeholder="Ask" slashCommands={[planCommand]} seedKey={seedKey} initialContent={initialContent} onComposerDocumentChange={(document) => reported(document)} />
    );
    providerText = "typed";
    const { rerender } = render(composer(0, "typed"));
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
    rerender(composer(1, doc));
    expect(textbox.querySelector("[data-slash-command-id]")?.getAttribute("data-slash-command-id")).toBe("cmd_saved");
    expect(reported).toHaveBeenLastCalledWith({ version: 1, refs: [expect.objectContaining({ id: "cmd_saved" })] });
    providerText = setInput.mock.lastCall?.[0];
    rerender(composer(1, doc));
    expect(textbox.querySelector("[data-slash-command-id]")?.getAttribute("data-slash-command-id")).toBe("cmd_saved");

    rerender(composer(2, ""));
    expect(textbox.editor?.getText()).toBe("");
    expect(reported).toHaveBeenLastCalledWith({ version: 1, refs: [] });
    expect(setInput).toHaveBeenLastCalledWith("");
  });

  // CR OS-3446 round 3 #3. Closest: the test above, which has no menu open.
  test("a rewrite closes the open menu and opens none, so Enter can't act on the old text", async () => {
    const onChange = vi.fn();
    const threadSettings = { agent: null, workflow: null, model: null, effort: null, mode: { cliType: "claude-code" as const, value: "agent", onChange } };
    const composer = (seedKey: number, initialContent: string) => <PromptInputTiptapTextarea placeholder="Ask" slashCommands={[planCommand]} threadSettings={threadSettings} seedKey={seedKey} initialContent={initialContent} />;
    const { rerender } = render(composer(0, ""));
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
    // The same length, so the caret stays where it was.
    act(() => void textbox.editor?.commands.insertContent("@@plan"));
    await screen.findByRole("option", { name: /Plan.*Set mode/ });
    rerender(composer(1, "review"));
    expect(menuRows()).toEqual([]);
    fireEvent.keyDown(textbox, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(textbox.editor?.getText()).toBe("review");
    rerender(composer(2, "/plan"));
    expect(menuRows()).toEqual([]);
  });

  // Closest: the test above, whose catalog is loaded before the text arrives.
  test("rebuilds command pills when the catalog loads after the text, outside undo history", async () => {
    const onComposerDocumentChange = vi.fn();
    const props = { placeholder: "Ask", onComposerDocumentChange };
    const { rerender } = render(<PromptInputTiptapTextarea {...props} />);
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as TiptapEditorElement;
    providerText = "run [/plan](convoy://command/org:plan) on @src/foo.ts";
    rerender(<PromptInputTiptapTextarea {...props} />);
    expect(textbox.editor?.getJSON().content?.[0].content?.map((node) => node.type)).toEqual(["text", "fileMention"]);

    rerender(<PromptInputTiptapTextarea {...props} slashCommands={[planCommand]} />);

    expect(textbox.editor?.getJSON().content?.[0].content?.map((node) => node.type)).toEqual(["text", "slashCommand", "text", "fileMention"]);
    expect(onComposerDocumentChange).toHaveBeenLastCalledWith({ version: 1, refs: [expect.objectContaining({ canonicalKey: "org:plan" })] });
    // One undo takes back the restored text; the pills were no step of their own.
    act(() => { textbox.editor?.commands.undo(); });
    expect(textbox.editor?.getText()).toBe("");
  });

  describe("quote blocks (docs/specs/thread-selection-quote.md)", () => {
    async function renderWithApi(props: Partial<Parameters<typeof PromptInputTiptapTextarea>[0]> = {}) {
      const mentionApiRef = { current: null as PromptInputMentionApi | null };
      const rendered = await renderComposer({ ...props, mentionApiRef });
      return { ...rendered, insertQuote: (markdown: string) => act(() => mentionApiRef.current!.insertQuote(markdown)) };
    }

    test("lands at the cursor with an empty line under it and sends as a blockquote", async () => {
      const { editor, insertQuote } = await renderWithApi({ initialContent: "Before" });
      act(() => {
        editor.commands.setTextSelection(editor.state.doc.content.size);
      });

      insertQuote("| A | B |\n|---|---|\n\nsecond");
      act(() => {
        editor.commands.insertContent("Why?");
      });

      expect(editor.getJSON().content?.map((block) => block.type)).toEqual(["paragraph", "quoteBlock", "paragraph"]);
      expect(setInput).toHaveBeenLastCalledWith("Before\n\n> | A | B |\n> |---|---|\n>\n> second\n\nWhy?");
    });

    test("a quote in an empty composer sends without leading or trailing blank lines", async () => {
      const { insertQuote } = await renderWithApi();
      insertQuote("first");
      insertQuote("second");
      expect(setInput).toHaveBeenLastCalledWith("> first\n\n> second");
    });

    test("goes after a selected quote instead of replacing it", async () => {
      const { editor, insertQuote } = await renderWithApi();
      insertQuote("first");
      act(() => {
        editor.commands.setNodeSelection(0);
      });

      insertQuote("second");

      expect(setInput).toHaveBeenLastCalledWith("> first\n\n> second");
    });

    test("Backspace on the line under a quote selects it, then deletes it", async () => {
      const { textbox, editor, insertQuote } = await renderWithApi();
      insertQuote("first");

      fireEvent.keyDown(textbox, { key: "Backspace" });
      expect(editor.state.selection.constructor.name).toBe("NodeSelection");
      fireEvent.keyDown(textbox, { key: "Backspace" });

      expect(editor.getJSON().content?.some((block) => block.type === "quoteBlock")).toBe(false);
    });

    test("previews code and tables in mono without fence, separator or blank lines, and sends them whole", async () => {
      const { textbox, insertQuote } = await renderWithApi();
      insertQuote("```ts\nconst a = 1;\n\nconst b = 2;\n```");
      const preview = await vi.waitFor(() => {
        const element = textbox.querySelector("[data-quote-preview]");
        if (!element) throw new Error("quote preview not rendered");
        return element;
      });
      expect(preview.textContent).toBe("const a = 1;\nconst b = 2;");
      expect(preview.className).toContain("font-mono");
      expect(setInput).toHaveBeenLastCalledWith("> ```ts\n> const a = 1;\n>\n> const b = 2;\n> ```");
    });

    // OS-2966: code lines show their file and range, and go to the agent as `@path (lines …):` and a fence.
    test("a code citation shows its path and lines, previews the code, and sends without quote markers", async () => {
      const { textbox, editor, insertQuote } = await renderWithApi({ initialContent: "Why?" });
      act(() => {
        editor.commands.setTextSelection(editor.state.doc.content.size);
      });
      insertQuote("@src/foo.ts (lines 1-2):\n```diff\n-a\n+b\n```");
      const block = await vi.waitFor(() => {
        const element = textbox.querySelector("[data-quote-block]");
        if (!element?.querySelector("[data-quote-preview]")) throw new Error("quote not rendered");
        return element;
      });
      expect(block.querySelector("[data-quote-source]")?.textContent).toBe("src/foo.ts lines 1-2");
      expect(block.querySelector("[data-quote-preview]")?.textContent).toBe("-a\n+b");
      expect(setInput).toHaveBeenLastCalledWith("Why?\n\n@src/foo.ts (lines 1-2):\n```diff\n-a\n+b\n```");
    });

    // Closest: the "seeds multiline plain-text" test, which has no citation and never reads the text back.
    test("plain text with quotes (an edited queued message) comes back as quote blocks and sends unchanged", async () => {
      const text = "Before\n\n> first\n>\n> second\n\n@src/foo.ts (lines 1-2):\n```diff\n-a\n+b\n```\n\nAfter";
      const { editor } = await renderWithApi({ initialContent: text });
      expect(editor.getJSON().content).toEqual([
        { type: "paragraph", content: [{ type: "text", text: "Before" }] },
        { type: "quoteBlock", attrs: { text: "first\n\nsecond" } },
        { type: "quoteBlock", attrs: { text: "@src/foo.ts (lines 1-2):\n```diff\n-a\n+b\n```" } },
        { type: "paragraph", content: [{ type: "text", text: "After" }] },
      ]);
      act(() => {
        editor.commands.insertContentAt(editor.state.doc.content.size - 1, "!");
      });
      expect(setInput).toHaveBeenLastCalledWith(`${text}!`);
    });

    test("a restored draft that starts with a quote does not show it selected", async () => {
      const { textbox } = await renderComposer({
        initialContent: { type: "doc", content: [{ type: "quoteBlock", attrs: { text: "first" } }, { type: "paragraph" }] },
      });
      expect(textbox.querySelector("[data-quote-block] .ring-2")).toBeNull();
    });

    test("does nothing while the composer is disabled", async () => {
      const { editor, insertQuote } = await renderWithApi({ disabled: true });
      insertQuote("first");
      expect(editor.getJSON().content?.some((block) => block.type === "quoteBlock")).toBe(false);
    });
  });
});
