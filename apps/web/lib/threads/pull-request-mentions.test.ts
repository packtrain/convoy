import { expect, test } from "vitest";
import { matchesPullRequestQuery, splitPullRequestMentions, toPullRequestMention } from "./pull-request-mentions";

test("a numeric query matches the number's prefix, any other query the title", () => {
  const pr = { number: 123, title: "Fix 12-hour clock" };
  expect(matchesPullRequestQuery(pr, "")).toBe(true);
  expect(matchesPullRequestQuery(pr, "12")).toBe(true);
  expect(matchesPullRequestQuery(pr, "23")).toBe(false);
  expect(matchesPullRequestQuery(pr, "CLOCK")).toBe(true);
  expect(matchesPullRequestQuery(pr, "12-hour")).toBe(true);
  expect(matchesPullRequestQuery(pr, "merge")).toBe(false);
});

test("splits owner/repo#number tokens of connected repositories only", () => {
  const repos = [{ owner: "Acme", name: "web" }];
  expect(splitPullRequestMentions("see acme/web#12, and other/repo#3 or xacme/web#4 acme/web#5x", repos)).toEqual([
    { type: "text", value: "see " },
    { type: "pullRequest", mention: { owner: "acme", name: "web", number: 12 } },
    { type: "text", value: ", and other/repo#3 or xacme/web#4 acme/web#5x" },
  ]);
  expect(splitPullRequestMentions("acme/web#7", repos)).toEqual([{ type: "pullRequest", mention: { owner: "acme", name: "web", number: 7 } }]);
});

test("reads node attrs back, or null when they are not a PR", () => {
  expect(toPullRequestMention({ owner: "acme", name: "web", number: 7 })).toEqual({ owner: "acme", name: "web", number: 7 });
  expect(toPullRequestMention({ owner: "acme", name: "web", number: "7" })).toBeNull();
  expect(toPullRequestMention(null)).toBeNull();
});
