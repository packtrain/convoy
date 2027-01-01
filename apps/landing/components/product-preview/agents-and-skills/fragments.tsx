import type { ReactNode } from "react";
import { ArrowDownToLine, ArrowRight, Bug, Bold, Bot, Check, ChevronDown, ChevronRight, CircleFadingArrowUp, Code, Ellipsis, FilePenLine, FileText, Italic, GitBranch, List, ListOrdered, Maximize2, MessageSquare, MessageSquarePlus, MousePointerClick, PanelRightOpen, Pencil, Pilcrow, Plug, Plus, Repeat2, Search, Sparkles, SquareCode, SquareTerminal, Strikethrough, TerminalSquare, Trash2, Underline, Wrench } from "lucide-react";
import { threads } from "../fixtures";
import { projectAgents } from "../project-organization/fixtures";
import { PreviewComposer } from "../preview-composer";
import { RuntimeIcon, type PreviewRuntime } from "../runtime-icons";
import styles from "./fragments.module.css";

// Crops for the Agents and skills page. Sources are named per crop.
// One story: Northstar's Reviewer agent and its webhook skills, the organization's council skill and prompts, and the agents installed from templates.
const agent = (name: string) => projectAgents.find(item => item.name === name)!;
const reviewer = agent("Reviewer");
const task = { id: threads[0].id, title: threads[0].title, icon: Bug, color: "#ef4444" };
const Avatar = ({ name, color, size = 16 }: { name: string; color: string; size?: number }) => <span className={styles.avatar} style={{ background: color, width: size, height: size, fontSize: size > 20 ? 14 : 10 }}>{name.slice(0, 1)}</span>;
const Command = ({ name, skill = false }: { name: string; skill?: boolean }) => <span className={styles.cmd} data-command={skill ? "skill" : "command"}>{name}</span>;

// thread-agent-selector.tsx: "No agent", then the project's agents by name, the selected one checked. The menu opens under the Agent pill.
export function AgentMenu() {
  return <div className={styles.hero}>
    <PreviewComposer projectAgent={reviewer} directory={["dev-box", "ns"]} placeholder="Describe a task or ask a question" />
    <div className={`${styles.menu} ${styles.agentMenu}`}>
      <span className={styles.item}><Bot /><span>No agent</span></span>
      {projectAgents.map(item => <span key={item.name} className={styles.item} data-focused={item === reviewer || undefined}><Avatar {...item} /><span>{item.name}</span>{item === reviewer && <Check className={styles.end} />}</span>)}
    </div>
  </div>;
}

// prompt-input-tiptap-textarea.tsx: the `/` menu for "/webhook", ranked as matchComposerSlashCommands ranks it (key prefix, then a later
// segment), prompts before skills on a tie. Prompts show their scope; Skills are violet with a Skill badge.
type Item = { key: string; description: string; scope: "Organization" | "Project" | "Skill" };
const slashItems: Item[] = [
  { key: "webhook-triage", description: "Group failed deliveries by cause and open a task for each", scope: "Organization" },
  { key: "webhook-replay", description: "Replay a failed delivery against a local receiver and compare the responses", scope: "Skill" },
  { key: "webhooks:test-plan", description: "Write the delivery test plan for the attached task", scope: "Project" },
  { key: "review-webhooks", description: "Review webhook changes for safe retries and verified deliveries", scope: "Skill" },
];
function SlashMenu() {
  return <div className={`${styles.menu} ${styles.slashMenu}`}>
    {slashItems.map((item, i) => <span key={item.key} className={styles.slashRow} data-focused={i === 0 || undefined} data-skill={item.scope === "Skill" || undefined}>
      {item.scope === "Skill" ? <Sparkles className={styles.violet} /> : <TerminalSquare />}
      <span className={styles.slashText}><b>/{item.key}</b><span>{item.description}</span></span>
      <span className={styles.scope}>{item.scope}</span>
    </span>)}
  </div>;
}

// new-thread-composer-view.tsx with Reviewer picked and "/webhook" typed. The composer sits at the bottom, so the menu opens up from the caret line.
export function SlashStage() {
  return <div className={styles.stage} data-fit>
    <header className={styles.header}><b>New thread</b><PanelRightOpen className={styles.end} /></header>
    <div className={styles.empty}><b>New thread</b><p>Send a message to start a conversation through your CLI.</p></div>
    <div className={styles.composerWrap}>
      <SlashMenu />
      <PreviewComposer projectAgent={reviewer} directory={["dev-box", "ns"]} text={<>Review the retry changes on {task.id} with /webhook<span data-caret /></>} />
    </div>
  </div>;
}

// Transcript pieces: message.tsx bubbles, tool-group-part.tsx, and mcp-tool-part.tsx (Plug, the title from formatMcpToolTitle, the server badge).
const User = ({ children }: { children: ReactNode }) => <div className={styles.user}>{children}</div>;
const Mcp = ({ tool }: { tool: string }) => <div className={styles.tool}><Plug /><span>{tool}</span><span className={styles.server}>convoy</span></div>;
const Worked = ({ time, children }: { time: string; children: ReactNode }) => <>
  <div className={styles.tool}><Wrench /><span>Worked for {time}</span><ChevronDown /></div>
  <div className={styles.toolRows}>{children}</div>
</>;

// The three nouns, each one plain fragment. A new thread with Reviewer picked: its role holds for the whole thread.
export function ThreadRole() {
  return <div className={styles.fragment}>
    <PreviewComposer projectAgent={reviewer} directory={["dev-box", "ns"]} text="Check my changes before I merge" />
  </div>;
}

// Nobody names the skill: the agent picks it from load_skill's list of names and descriptions (skills.md#agent-delivery).
export function SkillLoad() {
  return <div className={`${styles.fragment} ${styles.messages}`}>
    <User>Review the changes on {task.id}</User>
    <Mcp tool="Load skill" />
    <p>Found your webhook review skill. Following its checklist.</p>
  </div>;
}

// A selected prompt sits in the input as a compact reference (slash-commands.md), with the rest of the message around it.
export function PromptPill() {
  return <div className={styles.fragment}>
    <PreviewComposer projectAgent={reviewer} directory={["dev-box", "ns"]} text={<><Command name="/webhooks:test-plan" /> for {task.id}</>} />
  </div>;
}

// agent-form.tsx in project-agent-editor-page.tsx: Details, Automation (agent-automation-fields.tsx) and Prompt, as two-column sections.
const editorTools = [Bold, Italic, Strikethrough, Underline, Code, List, ListOrdered];
function Editor({ children, label = "Content" }: { children: ReactNode; label?: string | null }) {
  return <div>
    {label && <div className={styles.contentLabel}><span>{label}</span><Maximize2 /></div>}
    <div className={styles.editor}>
      <div className={styles.toolbar}><span className={styles.paragraph}><Pilcrow /></span><div>{editorTools.map((Icon, i) => <span key={i}><Icon /></span>)}</div><span><SquareCode /></span><span><Ellipsis /></span><span><FilePenLine /></span></div>
      <div className={styles.markdown}>{children}</div>
    </div>
  </div>;
}
const Section = ({ title, description, children }: { title: string; description: string; children: ReactNode }) => <div className={styles.section}>
  <div className={styles.sectionHead}><b>{title}</b><p>{description}</p></div>
  <div className={styles.sectionBody}>{children}</div>
</div>;
const Field = ({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) => <div className={styles.field} data-wide={wide || undefined}><span className={styles.label}>{label}</span>{children}</div>;

export function AgentEditor() {
  return <div className={`${styles.settings} ${styles.agentEditor}`} aria-hidden inert>
    <div className={styles.pageHeader}><span className={styles.breadcrumb}>Agents<ChevronRight /><span>Edit</span></span><b>Edit agent</b></div>
    <Section title="Details" description="Name the agent and choose how it appears in catalogs and assignee surfaces.">
      <div className={styles.grid}>
        <Field label="Agent name"><span className={styles.nameRow}><span className={styles.swatch}><span style={{ background: reviewer.color }} /></span><span className={styles.input}>Reviewer</span></span></Field>
        <Field label="Category"><span className={styles.input}>Engineering</span></Field>
        <Field label="Description" wide><span className={`${styles.input} ${styles.textarea}`}>Reviews changes against the task&apos;s plan and reports findings.</span></Field>
      </div>
    </Section>
    <Section title="Automation" description="Optionally start a thread when a task is assigned to this agent.">
      <span className={styles.checkbox}><span><Check /></span>Enable automation</span>
      <div className={styles.automation}>
        <p>Review the changes on this task against its plan.</p>
        <div className={styles.automationBar}><span><RuntimeIcon runtime="codex" />GPT-6.3 Astra<ChevronDown /></span><span><MousePointerClick />Act<ChevronDown /></span><span><GitBranch />Work locally<ChevronDown /></span></div>
      </div>
    </Section>
    <Section title="Prompt" description="Write the working prompt that will be copied into project agents.">
      <Editor>
        <p>Review the requested changes for correctness and regressions.</p>
        <p>Read the relevant specification before judging behavior. Give each finding a concrete trigger and a file location.</p>
        <p>Do not change files unless the user asks you to fix a finding.</p>
      </Editor>
    </Section>
  </div>;
}

// skill-form.tsx in skill-editor-page.tsx: the organization's council skill from its Details section, with the name's `/` addon and SKILL.md's steps.
export function SkillEditorStage() {
  return <div className={`${styles.settings} ${styles.skillStage}`}>
    <Section title="Details" description="The name and description agents see. Skills are mentioned as /name.">
      <div className={styles.grid}>
        <Field label="Name"><span className={styles.nameRow}><span className={styles.addon}>/</span><span className={`${styles.input} ${styles.addonInput}`}>council</span></span></Field>
        <Field label="Category"><span className={styles.input}>Development</span></Field>
      </div>
    </Section>
    <Section title="SKILL.md" description="The entry point an agent reads first.">
      <Editor>
        <h4>Council</h4>
        <p>Ask several models the same question, then merge their answers.</p>
        <h5>1. Prepare</h5>
        <ul>
          <li>Fetch the brief if it is a prompt key.</li>
          <li>With a task, note every artifact ID. Members must not read earlier answers of the same kind.</li>
        </ul>
        <h5>2. Spawn</h5>
        <p>One <code>create_thread</code> per member, with <code>cliType</code>, <code>cliModel</code> and <code>cliEffort</code> from <code>models.md</code>.</p>
      </Editor>
    </Section>
  </div>;
}

// skill-file-list.tsx: one row per path, then Add file. Agents reuse it for their files.
const filesDescription = "Additional files an agent can read on demand. Folders live in the path.";
const FileRows = ({ paths }: { paths: string[] }) => <>
  <ul className={styles.files}>{paths.map(path => <li key={path}><FileText /><span>{path}</span><Trash2 className={styles.end} /></li>)}</ul>
  <span className={styles.outlineButton}><Plus />Add file</span>
</>;
export function SkillFiles() {
  return <div className={`${styles.settings} ${styles.fileList}`}>
    <div className={styles.sectionHead}><b>Files</b><p>{filesDescription}</p></div>
    <FileRows paths={["models.md"]} />
  </div>;
}

// agent-file-section.tsx on a Project agent's edit page: the editor, its size against the 16 KB cap, who changed it last, and Save.
const AgentFile = ({ title, size, by, when, children }: { title: string; size: string; by: string; when: string; children: ReactNode }) => <div className={styles.agentFile}>
  <Editor label={null}>{children}</Editor>
  <div className={styles.fileFoot}><span>{size} of 16 KB · {by} · {when}</span><span className={styles.saveButton}>Save {title.toLowerCase()}</span></div>
</div>;
const reviewerMemory = <ul>
  <li>Maya owns billing. Ask her before approving a change to invoices.</li>
  <li>Retries go through the delivery queue, never inline in the request.</li>
  <li>Run <code>pnpm test webhooks</code> before approving a webhook change.</li>
  <li>Deploy notes go to #releases, not #ops.</li>
</ul>;

// Reviewer's Memory and Files sections, in the edit page's order. The agent wrote the last memory entry, so it is credited "Reviewer for Maya Chen".
export function MemoryStage() {
  return <div className={`${styles.settings} ${styles.memoryStage}`} data-shrink>
    <Section title="Memory" description="Facts the agent keeps between threads. It edits this itself, and every new thread starts with it.">
      <AgentFile title="Memory" size="242 B" by="Reviewer for Maya Chen" when="2h ago">{reviewerMemory}</AgentFile>
    </Section>
    <Section title="Files" description="Files the agent reads on demand. Folders live in the path.">
      <div className={styles.fileList}><FileRows paths={["checklists/review.md", "runbooks/release.md"]} /></div>
    </Section>
  </div>;
}

// The agent saving a correction: the files instructions point it at `convoy agent files`, a shell call titled by its command (terminal-tool-part.tsx).
export function MemoryWrite() {
  return <div className={`${styles.fragment} ${styles.messages}`}>
    <User>Deploy notes go to #releases now, not #ops.</User>
    <div className={styles.tool}><SquareTerminal /><span>convoy agent files append MEMORY.md --text &quot;- Deploy notes go to #releases, not #ops.&quot;</span></div>
    <p>Saved to my memory. My next threads will post deploy notes in #releases.</p>
  </div>;
}

// The agent keeping a procedure as one of its files, the runbook MemoryStage lists.
export function RunbookWrite() {
  return <div className={`${styles.fragment} ${styles.messages}`}>
    <User>Write down how we cut a release, so you don&apos;t have to ask next time.</User>
    <div className={styles.tool}><SquareTerminal /><span>convoy agent files write runbooks/release.md --file release.md</span></div>
    <p>Saved runbooks/release.md. My next threads will see it in my file list.</p>
  </div>;
}

// The agent fixing the skill's model table after a run used an old ID: update_skill returns the saved version (skills.md#authoring).
// A finished run folds two or more tool calls under one row (group-consecutive-tool-parts.ts).
export function SkillFix() {
  return <div className={`${styles.fragment} ${styles.messages}`}>
    <User>Council used an old Codex model ID. Point <code>codex</code> at GPT-6.3 Astra.</User>
    <Worked time="6s">
      <Mcp tool="Read skill file" />
      <Mcp tool="Update skill" />
    </Worked>
    <p>Updated models.md in council, now v5.</p>
  </div>;
}

// The organization's plan → build → review prompts (example data), drawn as their threads: council fan-outs merge in your thread,
// and the review and UX rounds loop until clean. Each parallel group mixes vendors, and Opus never reviews its own thread's work.
// Codex runs GPT-6.3 Astra, as after the SkillFix above; Gemini is models.md's Gemini 4 Neon. A diagram, not product UI.
type Node = { runtime: PreviewRuntime; model: string; text?: string };
type Stage = { title: string; note?: string; parallel?: Node[]; node: Node; loop?: string };
const fable: Node = { runtime: "claude-code", model: "Fable 5.2" }, astra: Node = { runtime: "codex", model: "GPT-6.3 Astra" };
const neon: Node = { runtime: "gemini", model: "Gemini 4 Neon" }, opus: Node = { runtime: "claude-code", model: "Opus 5.5" };
const stages: Stage[] = [
  { title: "Plan", note: "Three planners in parallel", parallel: [fable, astra, neon], node: { ...opus, text: "Merges the plans into one on the task, and waits for your approval if you ask" } },
  { title: "Implement", node: { ...opus, text: "Builds the merged plan and runs the tests" } },
  { title: "Review", note: "Two reviewers in round 1", parallel: [astra, neon], node: { ...opus, text: "Merges their findings and fixes them" }, loop: "Then one reviewer a round until a round is clean, 3 rounds at most" },
  { title: "UX review", note: "Two reviewers score each screen", parallel: [{ runtime: "codex", model: "GPT-6.2 Sol" }, fable], node: { ...opus, text: "Fixes what they found" }, loop: "Again until every category scores 8 or more, 2 rounds at most" },
  { title: "Report", node: { ...opus, text: "Writes a report on the task for you to review" } },
];
const ThreadNode = ({ node, mine }: { node: Node; mine: boolean }) => <div className={styles.node} data-node>
  <span className={styles.nodeThread}>{mine ? <MessageSquare /> : <MessageSquarePlus />}{mine ? "Your thread" : "New thread"}</span>
  <span className={styles.nodeModel}><RuntimeIcon runtime={node.runtime} />{node.model}</span>
  {node.text && <p>{node.text}</p>}
</div>;
export function TeamDiagram() {
  return <figure className={styles.diagram} data-diagram>
    {stages.map((stage, i) => <div key={stage.title} className={styles.phase} data-stage>
      <div className={styles.phaseHead}><span className={styles.phaseNumber}>{i + 1}</span><b>{stage.title}</b>{stage.note && <small>{stage.note}</small>}</div>
      <div className={styles.lane} data-fan={stage.parallel ? true : undefined}>
        {stage.parallel && <>
          <div className={styles.parallel} data-parallel>{stage.parallel.map(node => <ThreadNode key={node.model} node={node} mine={false} />)}</div>
          <span className={styles.arrow}><ArrowRight aria-hidden /></span>
        </>}
        <ThreadNode node={stage.node} mine />
        {stage.loop && <div className={styles.loop} data-loop><span><Repeat2 aria-hidden />{stage.loop}</span></div>}
      </div>
    </div>)}
  </figure>;
}

// slash-command-form.tsx: the Command key field (SettingsCatalogNameField) and the Prompt's content, trimmed from the organization's
// plan → build → review prompts. Each item is numbered and named like the diagram stage it drives.
export function TeamPrompt() {
  return <div className={`${styles.settings} ${styles.card}`}>
    <Field label="Command key"><span className={styles.nameRow}><span className={styles.addon}>/</span><span className={`${styles.input} ${styles.addonInput}`}>plan-build-review</span></span></Field>
    <Editor>
      <ol>
        <li><b>Plan.</b> Start three new threads, on Fable 5.2, GPT-6.3 Astra and Gemini 4 Neon, and ask each to plan this task. Wait until all three report, then merge their plans into one artifact on the task.</li>
        <li><b>Implement.</b> Build the merged plan, then run the lint, typecheck and tests.</li>
        <li><b>Review.</b> Start two reviewer threads, on GPT-6.3 Astra and Gemini 4 Neon, and merge their findings. Fix what holds up. Then start one new reviewer a round until a round comes back clean, 3 rounds at most.</li>
        <li><b>UX review.</b> Start two UX reviewers, on GPT-6.2 Sol and Fable 5.2, to score each changed screen. Fix their findings, and repeat until every category scores 8 or more, 2 rounds at most.</li>
        <li><b>Report.</b> Write a report artifact on the task.</li>
      </ol>
    </Editor>
  </div>;
}

// project-agent-list.tsx rows: update hint, version badge (red once edited) and category, then the row menu.
type Row = { name: string; description: string; category: string; version?: number; available?: number; edited?: boolean; menu?: "Update" | "Reset" };
const agentRows: Row[] = [
  { name: "Docs Writer", description: "Updates docs and changelog entries for shipped changes.", category: "Docs" },
  { name: "Implementer", description: "Implements a task from its plan and runs the tests.", category: "Engineering", version: 2, edited: true },
  { name: "Planner", description: "Writes the implementation plan as a task artifact.", category: "Engineering", version: 3 },
  { name: "Reviewer", description: "Reviews changes against the task's plan and reports findings.", category: "Engineering", version: 3, available: 4, menu: "Update" },
];
// project-agent-list.tsx's menu is w-48, settings-catalog-row.tsx's (skills) w-40.
const RowMenu = ({ action }: { action: "Update" | "Reset" }) => <div className={`${styles.menu} ${styles.rowMenu}`} data-skill={action === "Reset" || undefined}>
  <span className={styles.item}><Pencil /><span>Edit</span></span>
  <span className={styles.item} data-focused><ArrowDownToLine /><span>{action}</span></span>
  <span className={`${styles.item} ${styles.danger}`}><Trash2 /><span>Delete</span></span>
</div>;
function CatalogRow({ row, lead, title }: { row: Row; lead?: ReactNode; title: string }) {
  return <div className={styles.row}>
    {lead}
    <span className={styles.rowText}><b>{title}</b><small>{row.description}</small></span>
    <span className={styles.badges}>
      {row.available && <CircleFadingArrowUp />}
      {row.version && <span className={styles.version} data-edited={row.edited || undefined}>v{row.version}</span>}
      <span className={styles.category}>{row.category}</span>
    </span>
    <span className={styles.more} data-pressed={row.menu ? true : undefined}><Ellipsis /></span>
    {row.menu && <RowMenu action={row.menu} />}
  </div>;
}

// project-agents-section.tsx in project settings: search, the New agent group (From template, From project), then the category nav
// (settings-catalog-category-nav.tsx: All, then the categories by name, with counts) beside the rows.
const categories = [["All", agentRows.length], ...Object.entries(Object.groupBy(agentRows, row => row.category)).sort(([a], [b]) => a.localeCompare(b)).map(([name, rows]) => [name, rows!.length])] as [string, number][];
const AgentRow = ({ row }: { row: Row }) => <CatalogRow row={row} title={row.name} lead={<Avatar name={row.name} color={agent(row.name).color} size={36} />} />;
export function TemplatesStage() {
  return <div className={`${styles.settings} ${styles.templates}`} data-fit>
    <div className={styles.sectionTitle}><b>Agents</b><p>Manage project-local agents that can later be assigned to tasks.</p></div>
    <div className={styles.toolbar2}>
      <span className={styles.search}><Search /><span>Search project agents</span></span>
      <span className={styles.group2}><span className={styles.outlineButton}><Plus />New agent</span><span className={styles.outlineButton}><ChevronDown /></span></span>
    </div>
    <div className={styles.catalog}>
      <div className={styles.categories}>{categories.map(([name, count], i) => <span key={name} data-selected={i === 0 || undefined}><span>{name}</span><small>{count}</small></span>)}</div>
      <div className={styles.list}>{agentRows.map(row => <AgentRow key={row.name} row={row} />)}</div>
    </div>
  </div>;
}

// The edited Implementer copy on its own: its version badge is red until Reset.
export const EditedCopy = () => <div className={`${styles.settings} ${styles.fileList}`}><div className={styles.list}><AgentRow row={agentRows[1]} /></div></div>;

// skills-section.tsx: an installed copy edited in the project and already current, so its action is Reset.
export function SkillReset() {
  return <div className={`${styles.settings} ${styles.fileList}`}>
    <div className={styles.list}>
      <CatalogRow row={{ name: "council", description: "Ask several models, then merge their answers.", category: "Development", version: 4, edited: true, menu: "Reset" }} title="/council" />
    </div>
  </div>;
}

// Each group's --help, trimmed to its commands (apps/cli src/commands/{project-agents,skills,prompts,agent}), then the agent-facing MCP tools.
const groups: [group: string, commands: [string, string][]][] = [
  ["project-agents", [["list", "List Project agents"], ["create", "Create a Project agent"], ["update", "Update a Project agent"]]],
  ["skills", [["list", "List Skills for a project or an organization"], ["show", "Show a Skill with its SKILL.md and file list"], ["create", "Create a Skill in a project or an organization"], ["install", "Install an organization Skill into the project as an independent copy"], ["update", "Edit a Skill's name, description, category, or SKILL.md"], ["remove", "Delete a Skill"]]],
  ["prompts", [["list", "List prompts for a project or an organization"], ["create", "Create a prompt in a project or an organization"], ["update", "Edit a prompt"]]],
  ["agent files", [["list", "List the agent's files"], ["show", "Print a file"], ["write", "Overwrite a file"], ["append", "Add text to the end of a file, on a new line"], ["replace", "Replace one exact string in a file"]]],
];
const tools = ["load_skill", "read_skill_file", "install_skill", "create_skill", "update_skill", "create_project_agent", "update_project_agent", "create_prompt", "update_prompt", "list_agent_files", "read_agent_file", "edit_agent_files"];
export const CliCommands = () => <div className={styles.help} aria-hidden inert>
  {groups.map(([group, commands]) => <div key={group} className={styles.helpGroup}>
    <p><span className={styles.helpHead}>$</span> <span>convoy {group} --help</span></p>
    <dl>{commands.map(([name, description]) => <div key={name}><dt>{name}</dt><dd>{description}</dd></div>)}</dl>
  </div>)}
  <p className={styles.helpHead}>MCP tools</p>
  <ul className={styles.toolList}>{tools.map(tool => <li key={tool}>{tool}</li>)}</ul>
</div>;
