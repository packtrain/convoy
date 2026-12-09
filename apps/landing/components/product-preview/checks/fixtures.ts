export type PreviewCheck = {
  key: string;
  label: string;
  status: "passed" | "warning" | "failed" | "pending" | "not_performed";
  note: string;
  added?: boolean;
  file?: string;
  evidence?: string;
};

export const checks: PreviewCheck[] = [
  { key: "tests", label: "All tests pass", status: "warning", note: "42 tests passed. The integration suite needs staging credentials and was not run.", file: "test-results.log", evidence: "PASS delivery.test.ts\n42 passed · 0 failed · 4.2s\nIntegration suite: staging credentials unavailable" },
  { key: "screenshots", label: "Add screenshot evidence", status: "pending", note: "No result reported yet." },
  { key: "diff", label: "Diff contains only intended changes", status: "not_performed", note: "The final diff review has not been performed." },
  { key: "lint", label: "Lint and type check are clean", status: "failed", note: "TypeScript found a missing return type in the delivery worker.", file: "typecheck.log", evidence: "src/workers/deliver-webhook.ts\nTS7023: Return type annotation required." },
  { key: "regression", label: "Regression test fails before the fix, passes after", status: "passed", note: "Confirmed the retry regression fails on the old worker and passes with the fix." },
  { key: "mobile", label: "Mobile layout", status: "passed", added: true, note: "Checked at 390px. Delivery history and retry controls fit without horizontal scrolling." },
];

// The Checks and evidence page (fragments.tsx): NS-142's Bug fix Checklist, answered by Alex Morgan's "Implement retries" thread.
export type Status = "passed" | "warning" | "failed" | "not_performed";
export type Result = { status: Status; value?: string; note?: string; files?: [name: string, size: string][]; images?: string[]; artifact?: string; ago: string; by?: string; thread?: string };
export type Check = { key: string; label: string; instruction: string; results: Result[] };

const implement = { by: "Alex Morgan", thread: "Implement retries" };
export const bugFix: Check[] = [
  { key: "regression", label: "Regression test fails before the fix, passes after", instruction: "Run the new test before and after the fix, and attach both runs.", results: [{ status: "passed", note: "retry.test.ts fails on main and passes with the fix.", files: [["regression.log", "1.8 KB"]], ago: "2h ago", ...implement }] },
  { key: "tests", label: "All tests pass", instruction: "Run the test suite and attach the output.", results: [
    { status: "passed", value: "42 passed", files: [["test-results.log", "3.1 KB"]], ago: "2h ago", ...implement },
    { status: "failed", value: "41 passed", note: "delivery.test.ts times out waiting for the fifth attempt.", files: [["test-results.log", "3.4 KB"]], ago: "3h ago", ...implement },
  ] },
  { key: "schema", label: "Schema changes", instruction: "List new tables, fields and indexes. Warn on any new index.", results: [{ status: "warning", value: "+1 index", note: "Adds an index on deliveries by endpoint and attempt.", ago: "2h ago", ...implement }] },
  { key: "mobile", label: "Mobile layout", instruction: "Screenshot every changed screen at 390px wide.", results: [{ status: "failed", note: "The Retry button wraps under the status at 390px.", images: ["delivery-history.png", "retry-row.png"], ago: "2h ago", ...implement }] },
  { key: "performance", label: "Performance impact", instruction: "Compare query counts before and after. Report Low, Medium or High: Low passes, Medium warns, High fails.", results: [] },
];

// Section 2: three Checks from other NS work, one row each.
export const judgments: Check[] = [
  { key: "merge-risk", label: "Merge risk", instruction: "Report Low, Medium or High. Low passes, Medium warns, High fails.", results: [{ status: "failed", value: "High", note: "Changes how webhook signatures are verified, and no test covers the new branch.", ago: "40m ago" }] },
  { key: "test-cases", label: "Test cases", instruction: "Write the test cases as an artifact on the task and report how many.", results: [{ status: "passed", value: "12 cases", artifact: "Signature test cases", ago: "1h ago" }] },
  { key: "ui", label: "UI verified", instruction: "Open every changed screen in a browser and attach screenshots. Report not performed if you can't.", results: [{ status: "not_performed", note: "No browser in this environment.", ago: "25m ago" }] },
];
