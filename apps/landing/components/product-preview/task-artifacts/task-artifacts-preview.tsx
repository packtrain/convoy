"use client";

import { useState, type ReactNode } from "react";
import { Bold, Bug, Code, Download, FilePenLine, FileText, Highlighter, Info, Italic, Link2, List, ListOrdered, Maximize2, MessageSquarePlus, MessageSquareText, MoreHorizontal, Paperclip, Pilcrow, Plus, Quote, Redo2, SquareCode, Strikethrough, Table2, Underline, Undo2, UnfoldHorizontal, X } from "lucide-react";
import { planPassages, threads } from "../fixtures";
import styles from "./task-artifacts-preview.module.css";

// Follows product task-artifacts-section pills, task-artifact-panel header and mdx-editor toolbar.
const task = threads[0];

// Passages with an open comment are highlighted as in comment-decorations.ts.
type Passage = keyof typeof planPassages;

// The plan's Markdown source; artifact-comments-handoff.ts counts its lines.
// `marked` passages carry a comment highlight. `revised` is the plan after the agent's two replaces.
// `selected` draws a passage as a text selection with the floating Comment button under it (task-artifact-panel.tsx).
export function PlanDocument({ active, selected, marked = ["backoff", "statuses"], revised = false }: { active?: Passage; selected?: Passage; marked?: Passage[]; revised?: boolean }) {
  const mark = (key: Passage) => key === selected
    ? <span className={styles.selection}>{planPassages[key]}<span className={styles.commentButton}><MessageSquarePlus />Comment</span></span>
    : marked.includes(key) ? <mark className={styles.passage} data-active={active === key} data-resolved={revised}>{planPassages[key]}</mark> : planPassages[key];
  return <>
    <h4>Webhook delivery retries</h4>
    <p>Keep deliveries reliable when an endpoint is briefly unavailable.</p>
    <h5>Retry policy</h5>
    <p>Retry failed deliveries {mark("backoff")}{revised ? ", at most 10 minutes apart" : ""}. {mark("deliveryId")}</p>
    <ul><li>{revised ? "Retry timeouts, 429s and 5xx responses. Wait for Retry-After on a 429." : mark("statuses")}</li><li>Record each attempt with its response status.</li><li>Stop after a successful delivery.</li></ul>
    <h5>Verification</h5>
    <p>Test a failed attempt followed by a successful retry. {mark("verify")}</p>
  </>;
}

// Rich-text toolbar (mdx-editor toolbar.tsx). A narrow panel keeps the first groups, as the product's overflow mode does.
export function EditorToolbar() {
  return <div className={styles.toolbar} aria-hidden="true">
    <span className={styles.wide}><Undo2 /><Redo2 /></span><i className={styles.wide} />
    <span><Pilcrow /></span><i />
    <span><Bold /><Italic /><Strikethrough /><Underline /><Code /><Highlighter /></span><i className={styles.wide} />
    <span className={styles.wide}><Quote /><List /><ListOrdered /></span><i className={styles.wide} />
    <span className={styles.wide}><Link2 /><Info /><SquareCode /><Table2 /></span>
    <span className={styles.narrow}><MoreHorizontal /></span>
    <span className={styles.mode}><FilePenLine /></span>
  </div>;
}

// Panel header: Markdown has the width toggle, a save status and the comments toggle; HTML has neither.
export function ArtifactHeader({ name, html = false, comments = 0, commentsOpen = false, actions }: { name: string; html?: boolean; comments?: number; commentsOpen?: boolean; actions?: ReactNode }) {
  return <header className={styles.header}>
    <FileText aria-hidden="true" />
    <span className={styles.name}>{name}</span>
    {!html && <span className={styles.status}>Saved</span>}
    <span className={styles.actions} aria-hidden="true">
      {!html && <UnfoldHorizontal />}<Maximize2 /><Download />
      {!html && <span className={styles.comments} data-open={commentsOpen}><MessageSquareText />{comments > 0 && <small>{comments}</small>}</span>}
      {actions}<X />
    </span>
  </header>;
}

// A table of contents rail: one marker per heading, the first one active (inline-table-of-contents.tsx).
const Contents = ({ headings }: { headings: number[] }) => <span className={styles.contents} aria-hidden="true">{headings.map((depth, i) => <i key={i} data-active={i === 0} style={{ width: Math.max(8, 18 - (depth - 1) * 4) }} />)}</span>;

// The open plan as the review stage draws it: rich text, its highlights and the contents rail.
export function PlanArticle({ active, selected, marked }: { active?: Passage; selected?: Passage; marked?: Passage[] }) {
  return <article className={styles.document}><PlanDocument active={active} selected={selected} marked={marked} /><Contents headings={[1, 2, 2]} /></article>;
}

const artifacts = [
  { id: "plan", name: "Implementation plan", type: "md", headings: [1, 2, 2], body: <PlanDocument revised /> },
  // HTML renders the agent's own page in a sandboxed frame, with its own styles.
  { id: "report", name: "Test report", type: "html", body: <div className={styles.page}>
    <span className={styles.eyebrow}>delivery-worker · CI run #482</span>
    <div className={styles.heading}><h4>Retry test report</h4><span className={styles.badge}>All passed</span></div>
    <p>Delivery worker suite, run before review.</p>
    <dl><div><dt>Passed</dt><dd>18</dd></div><div><dt>Failed</dt><dd>0</dd></div><div><dt>Duration</dt><dd>4.2s</dd></div></dl>
    <figure>
      <figcaption>Delay before each retry<small>10m cap</small></figcaption>
      <div className={styles.bars}>{[["30s", 5], ["1m", 10], ["2m", 20], ["4m", 40], ["8m", 80]].map(([label, height]) => <span key={label} style={{ height: `${height}%` }}><small>{label}</small></span>)}</div>
    </figure>
    <table><tbody>
      {["Retries after a 503", "Waits for Retry-After on a 429", "Stops after a successful delivery", "Delivers each event once"].map(name => <tr key={name}><th scope="row">{name}</th><td><span>Passed</span></td></tr>)}
    </tbody></table>
  </div> },
] as const;

// `compact`: below 700px the artifact fills the frame, as the product's mobile drawer does.
export function TaskArtifactsPreview({ initial = "plan", compact = false }: { initial?: (typeof artifacts)[number]["id"]; compact?: boolean }) {
  const [selectedId, setSelectedId] = useState<string>(initial);
  const selected = artifacts.find((artifact) => artifact.id === selectedId) ?? artifacts[0];
  const html = selected.type === "html";
  return (
    <section className={styles.preview} data-compact={compact || undefined} aria-label="Task artifacts preview">
      <div className={styles.body}>
        <div className={styles.task}>
          <p className={styles.reference}><Bug aria-hidden="true" />{task.id}</p>
          <h3>{task.title}</h3>
          <h4>Resources <Paperclip aria-hidden="true" /></h4>
          <ul className={styles.pills} aria-label="Resources">
            {artifacts.map((artifact) => (
              <li key={artifact.id}>
                <button type="button" className={styles.pill} aria-pressed={artifact.id === selected.id} onClick={() => setSelectedId(artifact.id)}>
                  <FileText aria-hidden="true" /><span>{artifact.name}</span><small>{artifact.type}</small>
                </button>
              </li>
            ))}
            <li className={styles.create} aria-hidden="true"><Plus /></li>
          </ul>
        </div>
        <section className={styles.panel} aria-label="Open artifact">
          <ArtifactHeader name={selected.name} html={html} comments={selected.id === "plan" ? 2 : 0} />
          {!html && <EditorToolbar />}
          <article className={html ? styles.frame : styles.document}>{selected.body}{"headings" in selected && <Contents headings={[...selected.headings]} />}</article>
        </section>
      </div>
    </section>
  );
}
