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
type Model = { runtime: PreviewRuntime; label: string; effort?: string };
// Mode icons from lib/cli-runtime-ui.
const modeIcons: Record<string, LucideIcon> = { Act: MousePointerClick, "Ask to approve": MessageCircleQuestion, Plan: ListChecks, Guarded: Shield };
export function PreviewComposer({ task, agent, text, tools, model = { runtime: "codex", label: "GPT-6.2 Astra" }, mode = "Act", worktree = false, files, placeholder, running = false, directory = ["Local Dev", "workspace"] }: { task?: { id: string; title: string; icon?: LucideIcon; color?: string }; agent?: string; text?: string; tools?: ReactNode; model?: Model; mode?: string; worktree?: boolean | string; files?: string[]; placeholder?: string; running?: boolean; directory?: [name: string, folder: string] }) {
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
          <span className={styles.workspace}><GitBranch /><span>{worktree === true ? "From main" : worktree || "main"}</span></span>
          {task ? <>
            <button type="button" className={`${styles.control} ${agent ? styles.locked : styles.agent}`} aria-disabled="true"><Bot /><span>{agent ?? "Default"}</span>{!agent && <ChevronDown className={styles.chevron} />}</button>
            {!agent && <button type="button" className={`${styles.control} ${styles.workflow}`} aria-disabled="true"><Workflow /><span>Workflow</span><ChevronDown className={styles.chevron} /></button>}
          </> : worktree === true || files ? null : <div className={styles.meters}>
            <span className={styles.cost}>$4.71</span>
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
          <textarea readOnly value={text} aria-label={task ? "Start a new thread" : "Follow-up message"} placeholder={placeholder ?? (task ? "Start a new thread..." : "Ask a follow-up question...")} className={styles.textarea} />
          <div className={styles.footer}>
            <div className={`${styles.tools} ${tools ? styles.compactTools : ""}`}>
              <button type="button" className={styles.add} aria-label="Add attachment" aria-disabled="true"><Plus /></button>
              {tools}
              <button type="button" className={`${styles.control} ${styles.model}`} aria-disabled="true"><RuntimeIcon runtime={model.runtime} /><span>{model.label}{model.effort && <span className={styles.effort}> {model.effort}</span>}</span><ChevronDown className={styles.chevron} /></button>
              <button type="button" className={styles.control} aria-label={`Agent mode: ${mode}`} aria-disabled="true"><ModeIcon /><span>{mode}</span><ChevronDown className={styles.chevron} /></button>
            </div>
            <button type="button" className={styles.send} aria-label={running ? "Stop" : "Send message"} aria-disabled="true">{running ? <span className={styles.stop} /> : <CornerDownLeft />}</button>
          </div>
        </div>
      </div>
    </section>
  );
}
