import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Bot, ChevronDown, CornerDownLeft, FileText, FolderGit2, GitBranch, Laptop, ListChecks, MessageCircleQuestion, MousePointerClick, Plus, Shield, SquareCheck, Workflow } from "lucide-react";
import { RuntimeIcon, type PreviewRuntime } from "./runtime-icons";
import styles from "./preview-composer.module.css";

// Geometry and spacing mirror thread-composer.tsx and context-window-meter.tsx.
// `agent` locks the Agent pill to a project agent (the assignment dialog, which has no Workflow pill),
// `text` prefills the request, `tools` sit before the model pill. `model`, `mode`, `worktree` and `files` set the pills for a new thread.
// `worktree` as a branch name is a thread already in that worktree; `running` swaps Send for Stop, as while a run streams with the input empty.
// `directory` is the working-directory pill: the profile's name (an environment's name) and its folder.
// `projectAgent` is a selected agent (thread-agent-selector.tsx), or with `locked` an existing thread's read-only chip (thread-agent-chip.tsx).
// `text` as nodes draws the input with pills in it. `workflow` is the armed workflow selector (workflow-selector.tsx), its icon in the workflow's color.
type Model = { runtime: PreviewRuntime; label: string; effort?: string };
// Mode icons from lib/cli-runtime-ui.
const modeIcons: Record<string, LucideIcon> = { Act: MousePointerClick, "Ask to approve": MessageCircleQuestion, Plan: ListChecks, Guarded: Shield };
type ProjectAgent = { name: string; color: string; locked?: boolean };
const AgentMark = ({ agent }: { agent: ProjectAgent }) => <span className={styles.avatar} style={{ background: agent.color }}>{agent.name.slice(0, 1).toUpperCase()}</span>;
export function PreviewComposer({ task, agent, projectAgent, text, tools, model = { runtime: "codex", label: "GPT-6.3 Astra" }, mode = "Act", worktree = false, files, placeholder, running = false, directory = ["Local Dev", "workspace"], workflow, cost = "$4.71" }: { task?: { id: string; title: string; icon?: LucideIcon; color?: string }; agent?: string; projectAgent?: ProjectAgent; text?: ReactNode; tools?: ReactNode; model?: Model; mode?: string; worktree?: boolean | string; files?: string[]; placeholder?: string; running?: boolean; directory?: [name: string, folder: string]; workflow?: { name: string; color: string }; /** The cost chip: one total, or the task's and the thread's. */ cost?: string }) {
  const ModeIcon = modeIcons[mode] ?? MousePointerClick;
  const TaskIcon = task?.icon ?? SquareCheck;
  const circumference = 2 * Math.PI * 7.5;
  return (
    <section className={`${styles.area} ${task ? styles.embedded : ""}`} aria-label={task ? "Activity composer" : "Thread composer"}>
      <div className={styles.content}>
        <div className={styles.context} data-composer-context>
          <button type="button" className={`${styles.control} ${styles.directory}`} aria-disabled="true" title={directory.join(" / ")}>
            <span className={styles.online} />
            <span className={styles.directoryLabel}>{directory[0]}{!task && <span className={styles.path}> / {directory[1]}</span>}</span>
            <ChevronDown className={styles.chevron} />
          </button>
          <span className={`${styles.workspace} ${task ? styles.environment : ""} ${worktree === true ? styles.newWorktree : ""}`}>{worktree === true ? <Plus /> : worktree ? <FolderGit2 /> : <Laptop />}<span>{worktree === true ? "New worktree" : worktree ? "Worktree" : "Work locally"}</span>{task && <ChevronDown className={styles.chevron} />}</span>
          <span className={`${styles.workspace} ${styles.branch}`}><GitBranch /><span>{worktree === true ? "From main" : worktree || "main"}</span></span>
          {projectAgent?.locked && <span className={styles.agentChip} title={projectAgent.name}><AgentMark agent={projectAgent} /><span>{projectAgent.name}</span></span>}
          {task || (projectAgent && !projectAgent.locked) ? <>
            {projectAgent ? <button type="button" className={`${styles.control} ${styles.agent}`} aria-disabled="true" aria-label={`Agent: ${projectAgent.name}`} data-agent-pill><AgentMark agent={projectAgent} /><span>{projectAgent.name}</span><ChevronDown className={styles.chevron} /></button>
              : <button type="button" className={`${styles.control} ${agent ? styles.locked : styles.agent}`} aria-disabled="true" aria-label={`Agent: ${agent ?? "No agent"}`}><Bot />{agent && <span>{agent}</span>}{!agent && <ChevronDown className={styles.chevron} />}</button>}
            {!agent && <button type="button" className={`${styles.control} ${styles.workflow}`} aria-disabled="true" aria-label={`Workflow: ${workflow?.name ?? "none"}`}><Workflow style={workflow && { color: workflow.color, opacity: 1 }} />{workflow && <span>{workflow.name}</span>}<ChevronDown className={styles.chevron} /></button>}
          </> : worktree === true || files ? null : <div className={styles.meters}>
            <span className={styles.cost}>{cost}</span>
            <button type="button" className={styles.meter} aria-label="Context window 28% used" title="Context window: 28% used (72% left)">
              <span><svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r={7.5} fill="none" stroke="color-mix(in oklab, currentColor 35%, transparent)" strokeWidth="2.5" />
                <circle cx="12" cy="12" r={7.5} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={circumference * .72} />
              </svg></span>
            </button>
          </div>}
        </div>
        <div className={styles.input}>
          {(task || files) && <div className={styles.attachments}>{task && <span className={styles.task} style={task.color ? { borderColor: task.color } : undefined}><TaskIcon style={task.color ? { color: task.color } : undefined} /><span>{task.id}</span><span className={styles.taskTitle}>{task.title}</span></span>}{files?.map(file => <span key={file} className={styles.file}><FileText /><span>{file}</span></span>)}</div>}
          {typeof text === "string" || text === undefined
            ? <textarea readOnly value={text} aria-label={task ? "Start a new thread" : "Follow-up message"} placeholder={placeholder ?? (task ? "Start a new thread..." : "Ask a follow-up question...")} className={styles.textarea} />
            : <div className={`${styles.textarea} ${styles.rich}`}>{text}</div>}
          <div className={styles.footer}>
            <div className={`${styles.tools} ${tools ? styles.compactTools : ""}`}>
              <button type="button" className={styles.add} aria-label="Add attachment" aria-disabled="true"><Plus /></button>
              {tools}
              <button type="button" className={`${styles.control} ${styles.model}`} aria-disabled="true" data-model><RuntimeIcon runtime={model.runtime} /><span>{model.label}{model.effort && <span className={styles.effort}> {model.effort}</span>}</span><ChevronDown className={styles.chevron} /></button>
              <button type="button" className={styles.control} aria-label={`Agent mode: ${mode}`} aria-disabled="true"><ModeIcon /><span>{mode}</span><ChevronDown className={styles.chevron} /></button>
            </div>
            <button type="button" className={styles.send} aria-label={running ? "Stop" : "Send message"} aria-disabled="true">{running ? <span className={styles.stop} /> : <CornerDownLeft />}</button>
          </div>
        </div>
      </div>
    </section>
  );
}
