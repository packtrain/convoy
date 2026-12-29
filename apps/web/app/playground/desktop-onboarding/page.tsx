"use client";

import { Check, ChevronDown, Folder, Moon, RotateCcw, Sun } from "lucide-react";
import { SetupPanel, agents, steps } from "@/components/custom/desktop-onboarding";
import { Landscape } from "@/components/custom/landscape";
import { useTheme } from "next-themes";
import { useState } from "react";
import { generateAliasFromName } from "@/components/blocks/project/project-alias";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { appRoute, href } from "@/lib/navigation";
import { cn } from "@/lib/utils";
type Agent = (typeof agents)[number];
const projects = ["Marketing", "Human Resources", "Sales"];
const cliConnections = [
  { id: "mac", label: "Studio Mac", host: "happy-otter-123.convex.cloud" },
  { id: "dev", label: "Studio Mac (dev)", host: "convoy.example.org" },
];

export default function DesktopOnboarding() {
  const { resolvedTheme, setTheme } = useTheme();
  const night = resolvedTheme === "dark";
  const [step, setStep] = useState(0);
  const [installed, setInstalled] = useState<Agent[]>([]);
  const [selection, setAgent] = useState<Agent | null>(null);
  const agent = selection ?? (installed.length >= 2 ? agents.find(item => installed.includes(item))! : agents[0]);
  const [deployment, setDeployment] = useState("");
  const [newAccount, setNewAccount] = useState(false);
  const [organization, setOrganization] = useState("");
  const [name, setName] = useState("");
  const [editedKey, setEditedKey] = useState<string | null>(null);
  const projectKey = editedKey ?? generateAliasFromName(name);
  const validKey = /^[A-Z][A-Z0-9]{1,4}$/.test(projectKey);
  const [existingProject, setExistingProject] = useState(projects[0]);
  const [skipped, setSkipped] = useState(false);
  const [projectOpen, setProjectOpen] = useState(false);
  const project = newAccount ? name.trim() : existingProject;
  const projectId = newAccount ? "new:" + project : existingProject;
  const incomplete = newAccount && (!organization.trim() || !project || !validKey);
  const [customFolders, setCustomFolders] = useState<Record<string, string>>({});
  const [choosingFolder, setChoosingFolder] = useState(false);
  const suggestedFolder = `~/Documents/Convoy/${project}`;
  const folder = customFolders[projectId] ?? suggestedFolder;
  const [startup, setStartup] = useState(true);
  const [waiting, setWaiting] = useState(false);
  const [saved, setSaved] = useState(0);
  const [connection, setConnection] = useState(cliConnections[0].id);
  const [another, setAnother] = useState(false);
  const [adopted, setAdopted] = useState(false);
  const offered = saved > 0 && !another;

  const [browser, setBrowser] = useState<"approve" | "approved" | "denied" | null>(null);

  function goTo(index: number, skipProject = false) {
    setBrowser(null);
    setSkipped(skipProject);
    setStep(index);
    setWaiting(false);
  }

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-[#e8e8e3] p-4 text-[#202421] sm:p-8 dark:bg-[#121516] dark:text-[#f4f3ec]">
      <section
        aria-label="Convoy Connect setup"
        className="grid w-full max-w-[900px] overflow-hidden rounded-[20px] bg-[#fffefa] shadow-[0_32px_70px_-24px_#192c3445,0_4px_12px_#16242a12] ring-1 ring-black/10 md:grid-cols-[40%_1fr] dark:bg-[#202325] dark:ring-white/10"
      >
        <div className="relative h-40 overflow-hidden md:h-auto">
          <div className="absolute inset-x-0 top-1/2 aspect-[3/5] -translate-y-[38%] md:inset-0 md:aspect-auto md:translate-y-0">
            <Landscape step={(step * 3) / (steps.length - 1)} night={night} />
          </div>
          <div aria-hidden className="absolute top-4 left-4 flex gap-2">
            {["#ff6058", "#ffbd44", "#29c840"].map((color) => (
              <span key={color} style={{ background: color }} className="size-3 rounded-full ring-1 ring-black/10" />
            ))}
          </div>
        </div>
        <SetupPanel
          deployment={deployment} setDeployment={setDeployment}
          step={step} waiting={waiting} newAccount={newAccount} skipped={skipped}
          installed={installed} selection={selection} setAgent={setAgent}
          organization={organization} setOrganization={setOrganization}
          name={name} setName={setName} projectKey={projectKey} setEditedKey={setEditedKey}
          projects={projects.map((label) => ({ id: label, label }))} projectId={existingProject}
          setExistingProject={setExistingProject} project={project} incomplete={incomplete}
          folder={folder} chooseFolder={() => setChoosingFolder(true)}
          startup={startup} setStartup={setStartup}
          connections={offered ? {
            options: cliConnections.slice(0, saved), selected: connection, select: setConnection, another: () => setAnother(true),
          } : undefined}
          canGoBack={saved > 0 && another}
          back={() => {
            if (!step && !waiting) setAnother(false);
            goTo(skipped ? 2 : Math.max(0, step - 1));
          }}
          skip={() => goTo(4, true)}
          next={() => {
            if (!step && offered) setAdopted(true);
            else if (!step) { setWaiting(true); setBrowser("approve"); }
            else if (step === 4 && !skipped) setProjectOpen(true);
            else if (step === 4) window.open(href(appRoute.home()), "_blank", "noopener");
            else goTo(step + 1);
          }}
        />
      </section>
      <Dialog open={choosingFolder} onOpenChange={setChoosingFolder}>
        <DialogContent className="sm:max-w-sm">
          <DialogTitle>Choose a folder for {project}</DialogTitle>
          <DialogDescription>
            This preview uses sample folders. The desktop app will open your computer’s folder picker.
          </DialogDescription>
          {[suggestedFolder, `~/Documents/${project}`, `~/Desktop/${project}`].map((path) => (
            <Button
              key={path}
              variant="outline"
              className="h-auto justify-start py-3 text-left whitespace-normal [overflow-wrap:anywhere]"
              onClick={() => {
                setCustomFolders({ ...customFolders, [projectId]: path });
                setChoosingFolder(false);
              }}
            >
              <Folder />
              {path}
              {path === folder && <Check className="ml-auto" />}
            </Button>
          ))}
        </DialogContent>
      </Dialog>
      <Dialog open={browser !== null} onOpenChange={(open) => {
        if (!open) goTo(browser === "approved" ? 1 : 0);
      }}>
        <DialogContent className="sm:max-w-md">
          <DialogTitle>{browser === "approve" ? "Connect this computer?" : browser === "approved" ? "Approved" : "Denied"}</DialogTitle>
          <DialogDescription>
            {browser === "approve" ? "Only approve if you started setup in Convoy Desktop on this Mac. It can run tasks in every project you can access."
              : browser === "approved" ? "Finish setup on your Mac." : "Nothing was shared."}
          </DialogDescription>
          {browser === "approve" ? <>
            <p className="text-sm">MacBook Pro · alex@example.com</p>
            <div className="flex justify-end gap-3">
              <Button variant="outline" onClick={() => setBrowser("denied")}>Deny</Button>
              <Button onClick={() => setBrowser("approved")}>Approve</Button>
            </div>
          </> : <Button onClick={() => goTo(browser === "approved" ? 1 : 0)}>Return to Convoy Desktop</Button>}
        </DialogContent>
      </Dialog>
      <nav aria-label="Prototype controls" className="flex flex-wrap items-center justify-center gap-1 text-xs">
        <span className="mr-1 opacity-60">Preview only</span>
        <Select
          value={newAccount ? "new" : "existing"}
          onValueChange={(value) => {
            setNewAccount(value === "new");
            goTo(Math.min(step, 2));
          }}
        >
          <SelectTrigger size="sm" aria-label="Account type" className="mr-2 border-current/15 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="new">New account</SelectItem>
            <SelectItem value="existing">Existing account</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={String(saved)}
          onValueChange={(value) => {
            setSaved(Number(value));
            setConnection(cliConnections[0].id);
            setAnother(false);
            goTo(0);
          }}
        >
          <SelectTrigger size="sm" aria-label="Connected with the CLI" className="mr-2 border-current/15 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="0">Fresh Mac</SelectItem>
            <SelectItem value="1">One CLI connection</SelectItem>
            <SelectItem value="2">Two CLI connections</SelectItem>
          </SelectContent>
        </Select>
        {steps.map((label, index) => (
          <Button
            key={label}
            size="sm"
            variant="ghost"
            aria-current={index === step ? "step" : undefined}
            className={cn("text-xs", step === index ? "bg-current/10" : "opacity-65")}
            disabled={index > 2 && incomplete && Boolean(name || organization || editedKey !== null)}
            onClick={() => {
              if (index > 2 && incomplete) {
                setOrganization("Acme");
                setName("Marketing");
              }
              goTo(index);
            }}
          >
            {label}
          </Button>
        ))}
        {step === 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="text-xs opacity-65">
                Installed ({installed.length}) <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {agents.map((choice) => (
                <DropdownMenuCheckboxItem
                  key={choice.name}
                  checked={installed.includes(choice)}
                  onSelect={(event) => event.preventDefault()}
                  onCheckedChange={(checked) => {
                    setInstalled(checked ? [...installed, choice] : installed.filter((item) => item !== choice));
                    setAgent(null);
                  }}
                >
                  {choice.name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Restart preview"
          onClick={() => {
            goTo(0);
            setAgent(null);
            setDeployment("");
            setSaved(0);
            setAnother(false);
            setNewAccount(false);
            setInstalled([]);
            setExistingProject(projects[0]);
            setOrganization("");
            setName("");
            setEditedKey(null);
            setCustomFolders({});
            setStartup(true);
          }}
        >
          <RotateCcw />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Switch theme"
          onClick={() => setTheme(night ? "light" : "dark")}
        >
          {night ? <Sun /> : <Moon />}
        </Button>
      </nav>
      <Dialog open={adopted} onOpenChange={setAdopted}>
        <DialogContent className="sm:max-w-sm">
          <DialogTitle>Settings opens here</DialogTitle>
          <DialogDescription>This Mac is already approved, so Desktop skips setup and lists its projects.</DialogDescription>
        </DialogContent>
      </Dialog>
      <Dialog open={projectOpen} onOpenChange={setProjectOpen}>
        <DialogContent className="sm:max-w-md [overflow-wrap:anywhere]">
          <DialogTitle>
            {newAccount && `${organization.trim()} / `}
            {project}
          </DialogTitle>
          <DialogDescription>Project preview · {agent.name} on this computer</DialogDescription>
          <textarea
            aria-label="New thread"
            placeholder="What would you like to work on?"
            className="min-h-28 rounded-xl border p-3 text-sm"
          />
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Folder className="size-4 shrink-0" />
            {folder}
          </p>
        </DialogContent>
      </Dialog>
    </main>
  );
}
