import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "../../..");
const portable = "packages/integrations";
const options = new Map();

function compilerOptions(app) {
  if (!options.has(app)) {
    const directory = path.join(root, "apps", app);
    const { config } = ts.readConfigFile(path.join(directory, "tsconfig.json"), ts.sys.readFile);
    options.set(app, ts.convertCompilerOptionsFromJson({ baseUrl: directory, ...config.compilerOptions }, directory).options);
  }
  return options.get(app);
}

export function allowedImport(file, specifier) {
  const target = path.posix.join(path.posix.dirname(file), specifier);
  if (file.startsWith(`${portable}/`)) {
    if (file.endsWith(".mjs") && specifier.startsWith("node:")) return true;
    return specifier.startsWith(".") && target.startsWith(`${portable}/`);
  }
  if (specifier === "@convoy/integrations") return true;
  if (specifier.startsWith("@convoy/integrations/") || /(^|\/)packages\/integrations(\/|$)/.test(specifier)) return false;
  if (specifier.startsWith(".")) return target !== portable && !target.startsWith(`${portable}/`);
  const config = compilerOptions(file.split("/")[1]);
  if (!config.paths || !Object.keys(config.paths).some((alias) => specifier.startsWith(alias.split("*")[0]))) return true;
  const resolved = ts.resolveModuleName(specifier, path.join(root, file), config, ts.sys).resolvedModule;
  return !resolved?.resolvedFileName.startsWith(`${root}/${portable}/`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "apps", portable], { cwd: root, encoding: "utf8" });
  for (const file of files.split("\n")) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const source = readFileSync(path.join(root, file), "utf8");
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!allowedImport(file, fileName)) throw new Error(`${file}: forbidden connector import ${fileName}`);
    }
  }
}
