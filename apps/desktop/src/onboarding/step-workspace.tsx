import { api } from "../convex/_generated/api";
import { backendClient, desktopRequest, type Enrollment } from "@/lib/backend";
import { generateAliasFromName } from "../../../web/components/blocks/project/project-alias";

export interface Project {
  _id: string;
  alias: string;
  name: string;
  organizationName: string;
  organizationSlug: string;
  isArchived: boolean;
}

export interface Workspace {
  desktopSetup: boolean;
  needsProject: boolean;
  projects: Project[];
  organizations: { name: string; slug: string }[];
  slug: string;
  organization: string;
  name: string;
  key: string | null;
  id: string;
}

export function details(work: Workspace) {
  const selected = work.projects.find(item => item._id === work.id);
  const name = selected?.name ?? work.name.trim();
  const alias = selected?.alias ?? work.key ?? generateAliasFromName(name);
  return { name, alias, selected, valid: work.needsProject
    ? Boolean([work.organization, name].every(value => value.length <= 60 && /\S.*\S/.test(value)) && /^[A-Z][A-Z0-9]{1,4}$/.test(alias))
    : Boolean(selected) };
}

export async function loadWorkspace({ url, apiKey }: Enrollment): Promise<Workspace> {
  const backend = backendClient(url);
  const { desktopSetup = false } = await backend.query(api.appVersion.core.get, {});
  const needsProject = desktopSetup && (await backend.query(api.users.core.desktopAccount, { apiKey })).needsProject;
  const projects: Project[] = needsProject ? [] : (await backend.query(api.projects.core.listAccessible, { apiKey }))
    .filter((item: Project) => !item.isArchived);
  const organizations = needsProject ? [] : await backend.query(api.organizations.core.listForUser, { apiKey });
  if (!desktopSetup && !projects.length && !organizations.length) {
    throw new Error("This server requires you to set up your first workspace in the web app. Create or join one, then try again.");
  }
  return {
    desktopSetup, needsProject, projects, organizations,
    slug: projects[0]?.organizationSlug ?? organizations[0]?.slug ?? "",
    organization: "", name: "", key: null, id: projects[0]?._id ?? "",
  };
}

export function selectOrganization(work: Workspace, slug: string, preferredId?: string): Workspace {
  const projects = work.projects.filter(item => item.organizationSlug === slug);
  const selected = projects.find(item => item._id === preferredId) ?? projects[0];
  return { ...work, slug, id: selected?._id ?? "" };
}

/** Returns the folder of a project the CLI had added here, which keeps it. */
export async function connect(enrollment: Enrollment, agent: string, destination: string, desktopSetup: boolean, project?: { id: string; folder: string; identity?: string }) {
  const { folder } = await desktopRequest<{ folder?: string }>({ op: "connect", enrollment, agent, destination, project });
  if (desktopSetup) {
    await backendClient(enrollment.url).mutation(api.users.core.finishDesktopSetup, { apiKey: enrollment.apiKey });
  }
  return folder;
}

export async function createProject({ url, apiKey }: Enrollment, work: Workspace): Promise<string> {
  const { name, alias } = details(work);
  return backendClient(url).mutation(api.users.core.createDesktopProject, { apiKey, organization: work.organization.trim(), name, alias });
}
