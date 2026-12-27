export type Place = {
  machine: string;
  profileKey: string;
  path: string;
  team?: boolean;
  offline?: boolean;
  overloaded?: boolean;
  repo?: boolean;
  repoCount?: number;
  setup?: "new" | "pending" | "failed";
};

function folder(machine: string, profileKey: string, path: string, options?: Partial<Place>): Place {
  return { machine, profileKey, path, ...options };
}

const personal = [
  folder("Pavlos-MBP.mynet", "na-os", "/Users/pavlo/Work/01-personal/packtrain/convoy-test"),
  folder("Sandbox", "ndbox", "/workspace/sandbox/playground"),
  folder("454b9bb73ff5", "os", "/workspace/os", { offline: true }),
  folder("MacBook-Air-Lubov.local", "opensana", "/Users/gecko/Documents/Work/convoy", { offline: true }),
  folder("MacBook-Air-Lubov.local", "opensana", "/workspace", { offline: true }),
  folder("Pavlos-MacBook-Pro.local", "os-local", "/Users/pavlo/Work/01-personal/packtrain/convoy/apps/cli", { offline: true }),
];

function teamMachine(machine: string, key: string, setup?: Place["setup"]): Place {
  return folder(machine, key, `/srv/convoy/spaces/${key}/web`, { team: true, repo: true, setup });
}

const team = [
  ...personal.slice(0, 2),
  teamMachine("Spare box", "spare-box"),
  { ...teamMachine("GPU trainer", "gpu-trainer"), overloaded: true },
  teamMachine("Build box", "build-box", "new"),
  teamMachine("CI runner", "ci-runner", "pending"),
  teamMachine("Test bench", "test-bench", "failed"),
  ...personal.slice(2),
];

function repositories(machine: string, key: string, path: string, names: string[]) {
  const places = names.map((name) => folder(machine, key, `${path}/${name}`, { repo: true }));
  if (names.length > 1) places.push(folder(machine, key, path, { repoCount: names.length }));
  return places;
}

const repos = [
  ...repositories("Agent laptop", "agent-laptop", "/srv/convoy/spaces/agent-laptop", ["web"]),
  ...repositories("Sandbox", "ndbox", "/workspace/acme", ["api", "dashboard", "mobile"]),
];

const duplicates = [
  folder("Sandbox", "ndbox", "/workspace/client/web"),
  folder("Sandbox", "ndbox", "/workspace/internal/web"),
];

const many = ["Pavlos-MacBook-Pro.local", "Sandbox", "Developer workstation in Frankfurt", "Build box", "Spare box", "CI runner"].flatMap(
  (machine, index) => ["customer-notification-service-frontend", "customer-notification-service-backend", "billing", "docs", "web"]
    .map((name) => folder(machine, `dev-${index + 1}`, `/workspace/${name}`, { team: index >= 3 })),
);

export const cases = [
  { id: "personal", label: "Your machines", places: personal, selected: 1,
    hint: 'Open Offline or search for "cli" to find a folder on a disconnected machine.' },
  { id: "team", label: "Team machines", places: team, selected: 1,
    hint: "Try Set up on Build box or retry Test bench. GPU trainer is overloaded but still accepts runs." },
  { id: "repos", label: "Repositories", places: repos, selected: 1,
    hint: "Agent laptop has one repository. Sandbox has three. Try picking all three and watch the branch controls." },
  { id: "duplicates", label: "Same folder name", places: duplicates, selected: 0,
    hint: "Both folders are called web. The parent folder tells the two copies apart, even after you pick one." },
  { id: "single", label: "One folder", places: [personal[1]], selected: 0,
    hint: "With one place to run, the machine name fits on the row and needs no heading." },
  { id: "many", label: "30 folders", places: many, selected: 0,
    hint: 'Search for "backend" or hover over a machine to see the full path. The machine name shortens first.' },
  { id: "offline", label: "All offline", places: personal.map((place) => ({ ...place, offline: true })), selected: 1,
    hint: "Offline opens automatically when every machine is disconnected. You can still pick a folder for a draft." },
  { id: "empty", label: "No results", places: personal, selected: 1,
    hint: "Clear the search to see all folders again." },
  { id: "compare", label: "Button order", places: personal, selected: 1,
    hint: "I recommend folder first. It matches the menu and keeps the folder visible when the composer gets narrow." },
];

export type Example = (typeof cases)[number];

function shortName(place: Place) {
  if (/^[a-f0-9]{12}$/i.test(place.machine)) return place.profileKey;
  return place.machine.replace(/\.(local|mynet)$/i, "");
}

export function machineName(place: Place, places: Place[]) {
  const name = shortName(place);
  const ambiguous = places.some((other) =>
    other.machine !== place.machine && shortName(other).toLowerCase() === name.toLowerCase()
  );
  return ambiguous ? place.machine : name;
}

export function placeName(place: Place) {
  if (place.setup) return place.machine;
  if (place.repoCount) return `All ${place.repoCount} repositories`;
  return place.path.split("/").at(-1)!;
}

export function parentLabel(place: Place, places: Place[]) {
  const duplicate = places.some((other) =>
    other !== place && other.machine === place.machine && placeName(other) === placeName(place)
  );
  return duplicate ? place.path.split("/").at(-2) : undefined;
}
