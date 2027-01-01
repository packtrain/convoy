import { describe, expect, test } from "vitest";
import { toCatalogEvent, type EventField } from "@convoy/integrations";
import { AUTOMATION_TRIGGER_KINDS } from "./automations";
import { eventVariables, splitVariables, unknownVariables, variableLabel, variableNames, variableText } from "./eventVariables";

const field = (path: string, label: string, kind: EventField["kind"] = "text"): EventField => ({ path, label, kind, options: [], listed: false });

// New: nothing else reads names out of a text. Runs are in automations/runs.test.ts.
describe("event variables", () => {
  test("only {{event.<name>}} counts, and every other brace stays as it is", () => {
    expect(splitVariables("Fix {{event.title}}, {{event.data.Deal Name}}.")).toEqual(["Fix ", { name: "title" }, ", ", { name: "data.Deal Name" }, "."]);
    for (const text of ["{{name}}", "${{ github.ref }}", "${{event.title}}", "{{ event.title }}", "{{event. title}}", "{{event.title }}", "{event.title}", "{{event.}}", "{{event}}", "{{event.a\nb}}", "{{event.{{name}}"])
      expect(splitVariables(text)).toEqual([text]);
    expect(splitVariables("")).toEqual([]);
    expect(variableNames(["{{event.title}} {{event.link}}", "{{{event.title}}}"])).toEqual(["title", "link"]);
  });

  test("each of Convoy's Triggers has the shared names first and then its own, without a name twice", () => {
    expect(eventVariables("issue.labeled").map(({ label }) => label)).toEqual(["Title", "Description", "Link", "Author", "Number", "Date", "Time", "Repository", "Label added"]);
    expect(eventVariables("commit.checks_failed").map(({ name }) => name)).toEqual(["title", "description", "link", "number", "date", "time", "repository", "branch"]);
    for (const kind of AUTOMATION_TRIGGER_KINDS) {
      const names = eventVariables(kind).map(({ name }) => name);
      expect([kind, new Set(names).size]).toEqual([kind, names.length]);
    }
  });

  test("a service's event has the shared names that its fields can fill, and its own under data", () => {
    const linear = { provider: "linear", event: "LINEAR_PRIVATE_TEAM_ISSUE_CREATED", fields: [field("identifier", "Identifier", "id"), field("title", "Title"), field("url", "URL", "link"), field("creator", "Creator", "name"), field("priority_label", "Priority", "name"), field("a}b", "Odd")] };
    const variables = eventVariables("connection.event", linear);
    expect(variables.filter(({ repeats }) => !repeats).map(({ name, own }) => [name, own])).toEqual([["title", false], ["link", false], ["author", false], ["number", false], ["date", false], ["time", false], ["data.priority_label", true]]);
    expect(unknownVariables(["title", "data.title", "description", "branch", "data.nope"], variables, linear)).toEqual(["description", "branch", "data.nope"]);
    // A link where outsiders write could be theirs.
    expect(eventVariables("connection.event", { ...linear, provider: "zorb" }).map(({ name }) => name)).not.toContain("link");
    // Without fields in the catalog, nobody knows what the event has.
    const bare = { ...linear, fields: [] };
    expect(eventVariables("connection.event", bare)).toHaveLength(7);
    expect(unknownVariables(["data.answer", "branch"], eventVariables("connection.event", bare), bare)).toEqual(["branch"]);
    // Number can be one. A list is no text, so the field keeps its own name.
    const ticket = { ...linear, fields: [field("ticket_number", "Ticket", "number"), field("title", "Title", "number"), field("message", "Messages", "list")] };
    expect(eventVariables("connection.event", ticket).filter(({ repeats }) => !repeats).map(({ name }) => name)).toEqual(["number", "date", "time", "data.title", "data.message"]);
    // Nor is an object, of which the catalog shows the name. An author can be one.
    const person = { type: "object", properties: { name: { type: "string" } } };
    const payload = { type: "object", properties: { title: { type: "string" }, message: person, sender: person, comments: { type: "array", items: person } } };
    const { fields } = toCatalogEvent({ slug: "ORB_TOLD", name: "Orb told", version: "1", payload }, { slug: "zorb", name: "Zorb" })!;
    expect(eventVariables("connection.event", { provider: "zorb", event: "ORB_TOLD", fields }).filter(({ repeats }) => !repeats).map(({ name }) => name)).toEqual(["title", "author", "date", "time", "data.message", "data.comments"]);
    // A text that no condition can test is one that a task can have, as the run reads it from all of the data.
    const message = { type: "object", properties: { subject: { type: "string" }, body: { type: "object", properties: { content: { type: "string" } } } } };
    const told = toCatalogEvent({ slug: "ORB_MESSAGE_SENT", name: "Orb message sent", version: "1", payload: message }, { slug: "zorb", name: "Zorb" })!;
    const source = { provider: "zorb", event: told.slug, fields: told.fields, shared: told.shared };
    expect(eventVariables("connection.event", source).filter(({ repeats }) => !repeats).map(({ name }) => name)).toEqual(["title", "description", "date", "time"]);
    expect(unknownVariables(["description", "author"], eventVariables("connection.event", source), source)).toEqual(["author"]);
    // A name that every object has is a name like any other.
    eventVariables("connection.event", { ...linear, fields: [field("__proto__.zzz", "Odd"), field("constructor.name", "Odd")] });
    expect(Object.hasOwn(Object.prototype, "zzz")).toBe(false);
    expect(Object.name).toBe("Object");
  });

  test("a name that the Trigger doesn't have still reads as words", () => {
    expect(["title", "target_branch", "data.priority_label", "data.orb.size", "constructor"].map((name) => variableLabel(name))).toEqual(["Title", "Target branch", "Priority", "Size", "Constructor"]);
    expect(variableLabel("data.x", [{ name: "data.x", label: "Depth", own: true }])).toBe("Depth");
    expect(variableText("title")).toBe("{{event.title}}");
  });
});
