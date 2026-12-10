/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { AttachedIssuePill } from "./attached-issue-pill";

// Closest: attached-pull-request-pill.test.tsx; the issue pill is its own component, so the same states live here.
let live: unknown;
vi.mock("convex/react", () => ({ useQuery: () => live }));
vi.mock("@/lib/auth/hooks", () => ({ useAppConvexAuth: () => ({ isAuthenticated: true }) }));
vi.mock("@/lib/routing/current-org-project-context", () => ({
  useOptionalCurrentOrgProject: () => ({ organizationId: "org_1", organizationSlug: "acme", projectAlias: "WEB" }),
}));

const issue = { owner: "contoso", name: "convoy", number: 412, ref: "contoso/convoy#412" };
const pill = (onRemove?: () => void) => <AttachedIssuePill issue={issue} projectId={"project_1" as Id<"projects">} onRemove={onRemove} />;

afterEach(cleanup);

describe("AttachedIssuePill (docs/specs/github-issues.md#attached-issues)", () => {
  test("an issue in a connected repository shows its number and title, and opens the reader", () => {
    live = { repositoryId: "repo_1", title: "Billing breaks", state: "open" };
    render(pill());
    expect(screen.getByText("#412")).toBeTruthy();
    expect(screen.getByText("Billing breaks")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open contoso/convoy#412" }).getAttribute("href")).toBe("/o/acme/WEB/issues?repo=repo_1&issue=412");
  });

  test("an issue outside the connected repositories shows its full name and opens GitHub", () => {
    live = null;
    render(pill());
    expect(screen.getByText("contoso/convoy#412")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open contoso/convoy#412" }).getAttribute("href")).toBe("https://github.com/contoso/convoy/issues/412");
  });

  test("a composer pill removes instead of linking", () => {
    live = null;
    render(pill(vi.fn()));
    expect(screen.getByRole("button", { name: "Remove contoso/convoy#412" })).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
