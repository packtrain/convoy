"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Bug, Calendar, Check, ChevronsUp, Circle, Loader, Plus, Search, User, X } from "lucide-react";
import { projectAgents as agents, projectPeople } from "../project-organization/fixtures";
import { RuntimeIcon } from "../runtime-icons";
import styles from "./task-assignment-preview.module.css";

const people = projectPeople.map(name => ({ name, color: "#343434" }));
type Person = (typeof people)[number];

function Avatar({ person }: { person: Person }) {
  return <span className={styles.avatar} style={{ backgroundColor: person.color }} aria-hidden="true">{person.name.trim().slice(0, 1).toUpperCase()}</span>;
}

export function TaskAssignmentPreview() {
  const [owner, setOwner] = useState<Person | null>(people[0]);
  // The task opens already delegated, so the owner and the agent show together.
  const [agent, setAgent] = useState<Person | null>(agents[1]);
  const [query, setQuery] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const matches = (person: Person) => person.name.toLowerCase().includes(query.trim().toLowerCase());
  const visibleAgents = agents.filter(matches);
  const visiblePeople = people.filter(matches);
  const showUnassigned = "no assignee".includes(query.trim().toLowerCase());
  const showClear = agent !== null && `Clear delegation (${agent.name})`.toLowerCase().includes(query.trim().toLowerCase());
  const label = [agent?.name, owner?.name].filter(Boolean).join(" · ") || "No assignee";

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") { event.preventDefault(); trigger.current?.focus(); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, button[data-option]"));
    const current = controls.indexOf(document.activeElement as HTMLElement);
    controls[(current + (event.key === "ArrowDown" ? 1 : -1) + controls.length) % controls.length]?.focus();
  }

  return (
    <div className={styles.scene}>
    <section className={styles.frame} aria-label="Task assignment preview">
      <header className={styles.header}><Bug aria-hidden="true" /><span>NS-142</span></header>
      <div className={styles.content}>
        <h2>Add retry handling for failed deliveries</h2>
        <div className={styles.metadata}>
          <div className={styles.row}><span>List</span><span><Circle style={{ color: "#93c5fd" }} />Milestone 1</span></div>
          <div className={styles.row}><span>Type</span><span><Bug className={styles.bug} />Bug</span></div>
          <div className={styles.row}><span>Status</span><span><Loader style={{ color: "#f59e0b" }} />In Progress</span></div>
          <div className={styles.row}><span>Priority</span><span><ChevronsUp style={{ color: "#dc2626" }} />High</span></div>
          <div className={styles.row}><span>Label</span><span><span className={styles.label}><i style={{ background: "#f59e0b" }} />Retries</span></span></div>
          <div className={styles.assignment}>
            <div className={styles.row}>
              <span>Assignee</span>
              <button ref={trigger} className={styles.trigger} aria-label={`Assignee: ${label}`} aria-controls={menuId} onClick={() => input.current?.focus()}>
                <span className={styles.avatars}>{owner ? <Avatar person={owner} /> : null}{agent ? <Avatar person={agent} /> : null}{!owner && !agent ? <User /> : null}</span>
                <span>{label}</span>
              </button>
            </div>
            {/* Always open: the picker is what this scene is about. */}
            <div id={menuId} role="group" aria-label="Choose assignee" className={styles.menu} onKeyDown={onKeyDown}>
              <div className={styles.search}><Search aria-hidden="true" /><input ref={input} aria-label="Search assignees" placeholder="Search assignees..." value={query} onChange={event => setQuery(event.target.value)} />{query ? <button aria-label="Clear assignee search" onClick={() => { setQuery(""); input.current?.focus(); }}><X /></button> : null}</div>
              <div className={styles.options}>
                {showUnassigned ? <button data-option onClick={() => { setOwner(null); setQuery(""); }}><User /><span>No assignee</span></button> : null}
                {showClear ? <button data-option onClick={() => { setAgent(null); setQuery(""); }}><X /><span>Clear delegation ({agent?.name})</span></button> : null}
                {([{ title: "Agents", items: visibleAgents, isAgent: true }, { title: "People", items: visiblePeople, isAgent: false }]).map(group => group.items.length ? <div key={group.title} className={styles.group}>
                  <div className={styles.groupLabel}><span>{group.title}</span><button type="button" aria-label={group.isAgent ? "Add an agent" : "Invite teammates"} aria-disabled="true"><Plus /></button></div>
                  {group.items.map(person => <button key={person.name} data-option aria-label={person.name} onClick={() => {
                    // Delegating an ownerless task makes the acting user its owner, as in the product.
                    if (group.isAgent) { const clear = agent?.name === person.name; setAgent(clear ? null : person); if (!clear && !owner) setOwner(people[0]); }
                    else setOwner(person);
                    setQuery("");
                  }}><Avatar person={person} /><span>{person.name}</span>{!group.isAgent && person.name === "Alex Morgan" ? <small>(you)</small> : null}{(group.isAgent ? agent : owner)?.name === person.name ? <><Check className={styles.check} aria-hidden="true" /><span className={styles.srOnly}>Selected</span></> : null}</button>)}
                </div> : null)}
                {!showUnassigned && !showClear && !visibleAgents.length && !visiblePeople.length ? <p className={styles.empty}>No assignees found</p> : null}
              </div>
            </div>
          </div>
          <div className={`${styles.row} ${styles.threads}`}>
            <span>Threads</span>
            <div className={styles.threadBlock}>
            <ul className={styles.threadList} aria-label="Task threads">
              {/* The task's two runs: the Implementer's thread at work, and the earlier one that planned it. */}
              {([{ title: "Implement retries", runtime: "codex", time: "now" }, { title: "Plan retry handling", runtime: "claude-code", time: "2h" }] as const).map((thread) => <li key={thread.title}>
                <div className={styles.thread}>
                  {thread.time === "now" ? <span className={styles.working} role="img" aria-label="Streaming response" title="Streaming response">
                    <span className={styles.snake}>{[[0,0],[3,0],[6,0],[6,3],[6,6],[6,9],[3,9],[0,9],[0,6],[0,3]].map(([x,y], pixel) => <i key={pixel} style={{ left:x, top:y, animationDelay:`${pixel * .08}s` }} />)}</span>
                  </span> : <span className={styles.working} />}
                  <span className={styles.threadTitle} title={thread.title}>{thread.title}</span>
                  <span className={styles.threadMeta}><span>{thread.time}</span><RuntimeIcon runtime={thread.runtime} /></span>
                </div>

              </li>)}
            </ul>
            <button type="button" aria-label="Open threads composer" aria-disabled="true" className={styles.addThread}><Plus /></button>
            </div>
          </div>
          <div className={styles.row}><span>Due date</span><span className={styles.muted}><Calendar aria-hidden="true" />Set date</span></div>
          <div className={styles.row}><span>Tags</span><span><span className={styles.tag}>webhooks</span></span></div>
          <div className={styles.row}><span>Created</span><span className={styles.muted}>by Alex Morgan 2 days ago</span></div>
        </div>
        <div className={styles.description}>
          <h3>Description</h3>
          <p>Retry failed webhook deliveries with exponential backoff. Record each attempt in the delivery history.</p>
        </div>
      </div>
    </section>
    </div>
  );
}
