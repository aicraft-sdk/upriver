// A project is one repo with its own upriver.yml (its resources and where each was borrowed from),
// plus the state, history and git cache that upriver keeps next to it. The workspace file
// (~/.upriver/workspace.yml) lists local projects for the cross-repo view, `upriver ui --all`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { loadConfig, loadState } from "./config.ts";
import { buildDashboardData, type ProjectView } from "./dashboard.ts";
import { loadHistory } from "./history.ts";
import type { Config } from "./types.ts";

export interface Project {
  id: string;
  name: string;
  dir: string;
  config: string;
  state: string;
  history: string;
  cache: string;
}

export interface ProjectPaths { config?: string; state?: string; history?: string; cache?: string }

/** Paths are relative to the project directory unless absolute. */
export function projectAt(dir: string, paths: ProjectPaths = {}, id = basename(resolve(dir))): Project {
  const root = resolve(dir);
  const at = (p: string) => (isAbsolute(p) ? p : join(root, p));
  return {
    id,
    name: basename(root),
    dir: root,
    config: at(paths.config ?? "upriver.yml"),
    state: at(paths.state ?? "state/upriver-state.json"),
    history: at(paths.history ?? "state/upriver-history.json"),
    cache: at(paths.cache ?? ".upriver-cache"),
  };
}

/** A local-path repo ("." or "../skills") is resolved against the folder of the upriver.yml that names it. */
export function isLocalRepo(repo: string): boolean {
  return repo === "." || repo.startsWith("./") || repo.startsWith("../") || repo.startsWith("/") || repo.startsWith("~/");
}

export function resolveRepos(config: Config, configFile: string): Config {
  const base = dirname(configFile);
  const fix = (repo: string) =>
    !isLocalRepo(repo) ? repo : repo.startsWith("~/") ? join(homedir(), repo.slice(2)) : resolve(base, repo);
  return { ...config, sources: config.sources.map((s) => ({ ...s, repo: fix(s.repo) })) };
}

/** Config as written (for display and editing) and with local repo paths resolved (for scanning). */
export function loadProjectConfig(p: Project): { config: Config; scan: Config } {
  const config = loadConfig(p.config, { allowEmpty: true });
  return { config, scan: resolveRepos(config, p.config) };
}

export function projectView(p: Project, generatedAt = new Date().toISOString()): ProjectView {
  try {
    const { config } = loadProjectConfig(p);
    const data = buildDashboardData(config, loadState(p.state), loadHistory(p.history), { generatedAt, includeResources: true });
    return { id: p.id, name: p.name, dir: p.dir, data };
  } catch (err) {
    return { id: p.id, name: p.name, dir: p.dir, error: (err as Error).message };
  }
}

// ---------- workspace (~/.upriver/workspace.yml) ----------

export function upriverHome(): string {
  return process.env.UPRIVER_HOME || join(homedir(), ".upriver");
}

const workspaceFile = () => join(upriverHome(), "workspace.yml");

export function readWorkspace(): string[] {
  const file = workspaceFile();
  if (!existsSync(file)) return [];
  const raw = (parseYaml(readFileSync(file, "utf8")) ?? {}) as { projects?: unknown };
  return Array.isArray(raw.projects) ? raw.projects.filter((p): p is string => typeof p === "string") : [];
}

function writeWorkspace(dirs: string[]): void {
  mkdirSync(upriverHome(), { recursive: true });
  writeFileSync(workspaceFile(), `# Local repos shown by \`upriver ui --all\`. Each one has its own upriver.yml.\n${stringifyYaml({ projects: dirs })}`);
}

export function addToWorkspace(dir: string): boolean {
  const abs = resolve(dir);
  const dirs = readWorkspace();
  if (dirs.includes(abs)) return false;
  writeWorkspace([...dirs, abs]);
  return true;
}

export function removeFromWorkspace(dir: string): boolean {
  const abs = resolve(dir);
  const dirs = readWorkspace();
  if (!dirs.includes(abs)) return false;
  writeWorkspace(dirs.filter((d) => d !== abs));
  return true;
}

/** Projects with unique ids (folder name, then "-2", "-3"… for repeats). */
export function workspaceProjects(dirs: string[]): Project[] {
  const used = new Map<string, number>();
  return dirs.map((d) => {
    const base = basename(resolve(d)) || "project";
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return projectAt(d, {}, n === 1 ? base : `${base}-${n}`);
  });
}
