import { useEffect, useRef, useState } from "react";
import { SetupPanel, agents } from "../../../web/components/custom/desktop-onboarding";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { disable, enable } from "@tauri-apps/plugin-autostart";
import { open } from "@tauri-apps/plugin-dialog";
import { Landscape } from "../../../web/components/custom/landscape";
import { appRoute } from "../../../web/lib/navigation/routes";
import { href } from "../../../web/lib/navigation/target";
import { desktopRequest, detectAgents, type AgentStatus } from "@/lib/backend";
import { approveComputer, type Account } from "./step-connect";
import { connect, createProject, details, loadWorkspace, selectOrganization, type Project, type Workspace } from "./step-workspace";
const choices = agents.filter(({ kind }) => ["claude-code", "codex", "opencode", "cursor"].includes(kind));

const server = import.meta.env.VITE_CONVEX_URL || "";

export function Onboarding({ approval }: { approval?: Account }) {
  const [step, setStep] = useState(approval ? 1 : 0);
  const [url, setUrl] = useState<string>(approval?.enrollment.url ?? server);
  const [account, setAccount] = useState(approval);
  const [statuses, setStatuses] = useState<AgentStatus[]>([]);
  const [selection, choose] = useState<(typeof agents)[number] | null>(null);
  const [checks] = useState(() => new EventTarget());
  const [work, change] = useState<Workspace>();
  const [folders, setFolders] = useState<Record<string, string>>({});
  const [ready, setReady] = useState<{
    project?: Project;
    folder?: string;
    fresh?: boolean;
    destination: string;
  }>();
  const [startup, setStartup] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    if (!account) return;
    let active = true;
    void detectAgents().then(
      (items) => { if (active) setStatuses(items); },
      (reason) => { if (active) setError(String(reason)); }
    );
    return () => { active = false; };
  }, [account]);

  const installed = choices.filter((item) => statuses.some((s) => s.kind === item.kind && s.installed));
  const agent = selection ?? (installed.length >= 2 ? installed[0] : choices[0]);
  const fresh = work?.needsProject;
  const project = work && details(work);
  const name = project?.name ?? "";
  const folderKey = work?.id || "new:" + name;
  const picked = folders[folderKey];
  const waiting = step === 0 && busy === "Waiting for approval…";

  async function run(label: string, action: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const task = new AbortController();
    pending.current = task;
    setError("");
    setBusy(label);
    try {
      await action(task.signal);
    } catch (reason) {
      if (!task.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (pending.current === task) {
        pending.current = null;
        setBusy("");
      }
    }
  }

  function back() {
    pending.current?.abort();
    pending.current = null;
    setBusy("");
    setError("");
    if (step === 2 && ready) return setStep(4);
    if (step === 1) {
      return run("Disconnecting…", async () => {
        await desktopRequest({ op: "forget" });
        setAccount(undefined);
        change(undefined);
        setFolders({});
        setStatuses([]);
        setStep(0);
      });
    }
    setStep(step === 4 && !ready?.project ? 2 : Math.max(0, step - 1));
  }

  function login() {
    void run("Connecting…", async (signal) => {
      const approved = await approveComputer(url, signal, checks, () => setBusy("Waiting for approval…"));
      if (signal.aborted) return;
      await desktopRequest({ op: "remember", account: approved });
      if (signal.aborted) return;
      setAccount(approved);
      change(undefined);
      choose(null);
      setStep(1);
      await getCurrentWindow().setFocus();
    });
  }

  async function finish(skip: boolean) {
    if (!account || !work) return;
    let selected = skip ? undefined : project?.selected;
    let checked: { folder: string; identity?: string } | undefined;
    if (!skip) {
      checked = await desktopRequest<{ folder: string; identity?: string }>({ op: "folder", name, picked });
      if (work.needsProject) {
        const id = await createProject(account.enrollment, work);
        const loaded = await loadWorkspace(account.enrollment);
        selected = loaded.projects.find((item) => item._id === id);
        change({ ...loaded, id });
        if (picked) setFolders({ ...folders, [id]: picked });
      }
      if (!selected) throw new Error("This project is no longer available. Go back and reload projects.");
    }
    if (startup) await enable();
    const target = selected
      ? appRoute.project(selected.organizationSlug, selected.alias)
      : appRoute.organizations();
    const destination = new URL(href(target), account.origin).href;
    await connect(
      account.enrollment,
      agent.name,
      destination,
      work.desktopSetup,
      selected && checked ? { id: selected._id, ...checked } : undefined
    );
    setReady({ project: selected, folder: picked, destination, fresh });
    setStep(4);
  }

  function next() {
    if (waiting) return checks.dispatchEvent(new Event("check"));
    if (step === 0) return login();
    if (step === 1 && account)
      return run("Loading projects…", async () => {
        const detected = await detectAgents();
        setStatuses(detected);
        choose(agent);
        if (!detected.some((item) => item.kind === agent.kind && item.installed)) {
          throw new Error(`Couldn’t find ${agent.name}. Follow the setup guide, then try again.`);
        }
        const loaded = await loadWorkspace(account.enrollment);
        if (work?.needsProject && loaded.needsProject) {
          change({ ...loaded, organization: work.organization, name: work.name, key: work.key });
        } else if (work && loaded.organizations.some(org => org.slug === work.slug)) {
          change(selectOrganization(loaded, work.slug, work.id));
        } else {
          change(loaded);
        }
        setStep(2);
      });
    if (step === 2) return setStep(3);
    if (step === 3 && ready?.project) return setStep(4);
    if (step === 3) return run("Connecting…", () => finish(false));
    if (step === 4 && ready)
      return run("Opening…", async () => {
        await openUrl(ready.destination);
        await getCurrentWindow().close();
      });
  }

  const suggested = "~/Documents/Convoy/" + name;
  const projects = work?.projects.filter(item => item.organizationSlug === work.slug) ?? [];
  return (
    <main className="desktop-setup relative grid h-screen grid-cols-[40%_1fr] bg-[#202325] text-[#f4f3ec]">
      <div className="relative">
        <Landscape step={step * 0.75} night />
      </div>
      <div data-tauri-drag-region className="absolute inset-x-0 top-0 z-10 h-9" />
      <section className="grid min-h-0 min-w-0 overflow-y-auto">
        <SetupPanel
          step={step}
          waiting={waiting}
          skipped={!ready?.project}
          newAccount={step === 4 ? Boolean(ready?.fresh) : Boolean(fresh)}
          reviewing={step === 3 && Boolean(ready?.project)}
          deployment={url}
          setDeployment={(value) => {
            setUrl(value);
            setError("");
            setFolders({});
          }}
          choices={choices}
          installed={installed}
          selection={selection}
          setAgent={(choice) => {
            choose(choice);
            setError("");
          }}
          openGuide={(link) => run("Opening…", () => openUrl(link))}
          organization={work?.organization ?? ""}
          setOrganization={(organization) => work && change({ ...work, organization })}
          name={work?.name ?? ""}
          setName={(name) => work && change({ ...work, name })}
          projectKey={project?.alias ?? ""}
          setEditedKey={(key) => work && change({ ...work, key })}
          project={name}
          projectId={work?.id ?? ""}
          incomplete={!project?.valid}
          organizations={work?.organizations.map(({ name, slug }) => ({
            id: slug,
            label: work.organizations.some(org => org.name === name && org.slug !== slug) ? name + " · " + slug : name,
          }))}
          organizationSlug={work?.slug}
          setOrganizationSlug={(slug) => work && change(selectOrganization(work, slug))}
          projects={projects.map((item) => ({
            id: item._id,
            label: projects.some((other) => other !== item && other.name === item.name)
              ? item.name + " · " + item.alias
              : item.name,
          }))}
          setExistingProject={(id) => work && change({ ...work, id })}
          folder={(step === 4 ? ready?.folder : picked) ?? suggested}
          chooseFolder={() =>
            run("Choosing folder…", async () => {
              const path = await open({ directory: true, multiple: false });
              if (path) setFolders({ ...folders, [folderKey]: path });
            })
          }
          startup={startup}
          setStartup={(enabled) =>
            run("Saving…", async () => {
              await (enabled ? enable() : disable());
              setStartup(enabled);
            })
          }
          busy={waiting ? "" : busy}
          error={error}
          back={back}
          next={next}
          skip={() => run("Connecting…", () => finish(true))}
        />
      </section>
    </main>
  );
}
