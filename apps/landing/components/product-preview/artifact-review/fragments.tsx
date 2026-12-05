import type { ReactNode } from "react";
import { Bug, FileText, ListFilter, LoaderCircle, MousePointer2, Paperclip, Plus, Search, Send } from "lucide-react";
import { RuntimeIcon, type PreviewRuntime } from "../runtime-icons";
import { projectAgents } from "../project-organization/fixtures";
import { Terminal, type Shell } from "../project-organization/fragments";
import { ArtifactHeader, EditorToolbar, PlanArticle } from "../task-artifacts";
import { planPassages } from "../fixtures";
import styles from "./fragments.module.css";

// Crops of the artifact panel for the Plans and artifacts page. Sources are named per crop.
// One story: Implementer saved NS-142's plan; the team comments on it and Alex Morgan sends the comments back.
const artifactId = "n97rm6br441s2dp6k42f1m7vvp1r5qy7";
const implementer = projectAgents.find(agent => agent.name === "Implementer")!;
type Passage = keyof typeof planPassages;
type Thread = { id: string; author: string; time: string; passage: Passage; body: string; replies?: { author: string; time: string; body: string }[] };
// In document order. Maya Chen's comment is the one she is writing in the Comments stage.
const comments: Thread[] = [
  { id: "jx72r6gan5hpe2e1ghq77hcpw749bj8h", author: "Alex Morgan", time: "12m ago", passage: "backoff", body: "Cap the wait between attempts at 10 minutes.", replies: [{ author: "Priya Shah", time: "10m ago", body: "Agreed. Our receivers time out long before an hour." }] },
  { id: "jx7c1n2qk8m4tz6r0vbe3yha5d9wfs7p", author: "Priya Shah", time: "9m ago", passage: "deliveryId", body: "Receivers dedupe on this ID. Worth saying so here." },
  { id: "jx7ew32jwbskdgs6w2mdqqwcftavjbq4", author: "Maya Chen", time: "5m ago", passage: "statuses", body: "Also retry 429s, after the Retry-After delay." },
  { id: "jx79p4hd2ma6ks1xq8wnct3ve0rz5ybg", author: "Sam Rivera", time: "3m ago", passage: "verify", body: "Add a case where two retries race for the same event." },
];
const written = comments.filter(comment => comment.author !== "Maya Chen");


// AuthorAvatar: a member's two-letter fallback; a project agent's colored avatar.
const Avatar = ({ name, color }: { name: string; color?: string }) => <span className={styles.avatar} style={color ? { background: color, color: "#fff" } : undefined}>{color ? name[0] : name.slice(0, 2).toUpperCase()}</span>;

// One comment: artifact-comment-thread.tsx CommentBody.
function Comment({ name, time, quote, children }: { name: string; time: string; quote?: string; children: ReactNode }) {
  return <div className={styles.comment}>
    <div className={styles.author}>
      <Avatar name={name} />
      <span className={styles.byline}><b>{name}</b><small>{time}</small></span>
    </div>
    <div className={styles.commentBody}>{quote && <blockquote>{quote}</blockquote>}<p>{children}</p></div>
  </div>;
}
const Reply = ({ viewer }: { viewer: string }) => <div className={styles.reply}><Avatar name={viewer} /><span>Reply…</span></div>;

// A task thread as a Send destination: compact-thread-destination-content.tsx.
function Destination({ title, runtime, time, working = false, focused = false }: { title: string; runtime: PreviewRuntime; time: string; working?: boolean; focused?: boolean }) {
  return <div className={styles.destination} data-focused={focused}>
    <span className={styles.state}>{working && <LoaderCircle className={styles.spinner} />}</span>
    <span className={styles.title}><span className={styles.ref}><Bug />NS-142</span><b>{title}</b></span>
    <span className={styles.meta}><small>{time}</small><Avatar name={implementer.name} color={implementer.color} /><RuntimeIcon runtime={runtime} /></span>
  </div>;
}

// A .md file dragged over task details: AttachmentDropZone's inset glow and label over task-artifacts-section.tsx.
export function ResourcesDrop() {
  return <div className={`${styles.fragment} ${styles.drop}`}>
    <p className={styles.dropRef}><Bug />NS-142</p>
    <p className={styles.dropTitle}>Add retry handling for failed deliveries</p>
    <p className={styles.dropDescription}>Retry failed webhook deliveries with exponential backoff. Record each attempt in the delivery history.</p>
    <h4>Resources <Paperclip /></h4>
    <div className={styles.pills}>
      <span className={styles.pill}><FileText /><span>Implementation plan</span><small>md</small></span>
      <span className={styles.pill}><FileText /><span>Test report</span><small>html</small></span>
      <span className={styles.create}><Plus /></span>
    </div>
    <div className={styles.dropOverlay}><span>Drop files to attach</span></div>
    <span className={styles.dragged}><FileText />rollout-checklist.md<MousePointer2 /></span>
  </div>;
}

// The agent saving its plan from its shell: apps/cli src/commands/tasks/artifacts/create.ts.
const saved: Shell = [[`convoy tasks artifacts create NS-142 --name "Implementation plan" --content-file plan.md`, [[["ok", "✓"], " Artifact created"], "  Implementation plan", [["dim", `  ID: ${artifactId}`]]]]];
export const SaveCommand = () => <Terminal session={saved} />;

// The plan open with its comments rail: task-artifact-panel.tsx, artifact-comments-rail.tsx.
// `sending` opens "Send open comments to a thread" (send-comments-to-thread-menu.tsx); otherwise Maya is selecting a passage.
function ArtifactStage({ sending }: { sending: boolean }) {
  const open = sending ? comments : written;
  const viewer = sending ? "Alex Morgan" : "Maya Chen";
  return <div className={styles.stage} data-focus={sending ? "rail" : "editor"}>
    <ArtifactHeader name="Implementation plan" comments={open.length} commentsOpen />
    <div className={styles.body}>
      <div className={styles.editor}><EditorToolbar /><PlanArticle marked={open.map(comment => comment.passage)} active={sending ? "statuses" : undefined} selected={sending ? undefined : "statuses"} /></div>
      <aside className={styles.rail}>
        <div className={styles.railHeader}>Comments<span><span className={styles.sendOpen} data-open={sending}><Send /></span><Plus /><ListFilter /></span></div>
        {open.map(comment => <div key={comment.id} className={styles.thread} data-active={sending && comment.passage === "statuses"}>
          <Comment name={comment.author} time={comment.time} quote={planPassages[comment.passage]}>{comment.body}</Comment>
          {comment.replies?.map(reply => <Comment key={reply.author} name={reply.author} time={reply.time}>{reply.body}</Comment>)}
          <Reply viewer={viewer} />
        </div>)}
        {sending && <div className={styles.menu}>
          <p>Task threads</p>
          <Destination title="Implement retries" runtime="codex" time="2m" working />
          <Destination title="Plan retry handling" runtime="claude-code" time="1h" focused />
          <hr />
          <span className={styles.item}><Plus />New thread</span>
          <span className={styles.item}><Search />Search threads...</span>
        </div>}
      </aside>
    </div>
  </div>;
}
export const CommentStage = () => <ArtifactStage sending={false} />;
export const SendStage = () => <ArtifactStage sending />;

// `convoy tasks artifacts --help` and its comments group, trimmed to command names: apps/cli src/commands/tasks/artifacts.
const commands = (rows: [string, string][]) => ["Commands:", ...rows.map(([name, description]) => [`  ${name.padEnd(11)}`, ["dim", description]] as [string, [tone: "dim", text: string]])];
const help: Shell = [
  ["convoy tasks artifacts --help", commands([
    ["list", "List document artifacts for a task"],
    ["get", "Get a document artifact by ID"],
    ["create", "Create a document artifact (markdown or html) on a task"],
    ["update", "Update artifact fields"],
    ["replace", "Replace an exact string in artifact content"],
    ["move", "Move an artifact to another task in the same project"],
    ["delete", "Delete an artifact"],
    ["comments", "Artifact comment commands"],
  ])],
  ["convoy tasks artifacts comments --help", commands([
    ["list", "List an artifact's comment threads"],
    ["add", "Comment on a text snippet in a markdown artifact"],
    ["reply", "Reply to a root artifact comment"],
    ["resolve", "Resolve root artifact comments (atomic batch)"],
    ["unresolve", "Unresolve root artifact comments (atomic batch)"],
  ])],
];
export const CliCommands = () => <Terminal session={help} />;
