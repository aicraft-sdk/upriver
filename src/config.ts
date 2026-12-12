// Loads upriver.yml and the JSON state file.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Config, LineageLink, SourceConfig, State } from "./types.ts";

const KINDS = new Set(["owned", "watched"]);
const LINEAGE_KINDS = new Set(["copied", "adapted", "inspired"]);

function stringList(v: unknown, what: string, file: string): void {
  if (v !== undefined && (!Array.isArray(v) || v.some((x) => typeof x !== "string"))) {
    throw new Error(`${file}: ${what} must be a list of strings`);
  }
}

export interface LoadOptions {
  /** Accept a missing file or an empty "sources" list (the local UI starts from nothing). */
  allowEmpty?: boolean;
}

export function loadConfig(file: string, opts: LoadOptions = {}): Config {
  if (opts.allowEmpty && !existsSync(file)) return { sources: [], lineage: [], notify: {} };
  return parseConfig(readFileSync(file, "utf8"), file, opts);
}

export function parseConfig(text: string, file: string, opts: LoadOptions = {}): Config {
  const raw = (parseYaml(text) ?? {}) as Record<string, unknown>;
  const sources = (raw.sources ?? []) as SourceConfig[];
  if (!Array.isArray(sources)) throw new Error(`${file}: "sources" must be a list`);
  if (sources.length === 0 && !opts.allowEmpty) throw new Error(`${file}: "sources" must be a non-empty list`);
  const ids = new Set<string>();
  for (const s of sources) {
    if (!s.id || !s.repo) throw new Error(`${file}: every source needs "id" and "repo"`);
    if (!KINDS.has(s.kind)) throw new Error(`${file}: source "${s.id}" kind must be owned or watched`);
    stringList(s.owners, `source "${s.id}" owners`, file);
    if (ids.has(s.id)) throw new Error(`${file}: duplicate source id "${s.id}"`);
    ids.add(s.id);
  }
  const lineage = (raw.lineage ?? []) as LineageLink[];
  if (!Array.isArray(lineage)) throw new Error(`${file}: "lineage" must be a list`);
  for (const l of lineage) {
    if (!l.local?.includes(":") || !l.upstream?.includes(":")) {
      throw new Error(`${file}: lineage entries need local and upstream as "<sourceId>:<path>"`);
    }
    if (l.kind !== undefined && !LINEAGE_KINDS.has(l.kind)) {
      throw new Error(`${file}: lineage kind must be copied, adapted or inspired (${l.local})`);
    }
    stringList(l.owners, `lineage owners (${l.local})`, file);
  }
  stringList(raw.owners, "owners", file);
  const notify = (raw.notify ?? {}) as Config["notify"];
  if (notify.routes !== undefined && !Array.isArray(notify.routes)) throw new Error(`${file}: notify.routes must be a list`);
  for (const r of notify.routes ?? []) {
    for (const k of ["owners", "sources", "kinds", "assignees"] as const) stringList(r[k], `notify.routes ${k}`, file);
    if (!r.slackWebhookEnv && !r.githubIssueRepo) throw new Error(`${file}: each notify route needs slackWebhookEnv or githubIssueRepo`);
  }
  const policy = raw.policy as Config["policy"];
  if (policy !== undefined && (typeof policy !== "object" || policy === null)) throw new Error(`${file}: policy must be a map`);
  for (const k of ["allowedHosts", "allowedOwners", "allowedLicenses"] as const) stringList(policy?.[k], `policy.${k}`, file);
  return {
    sources,
    lineage,
    notify,
    ...(raw.owners ? { owners: raw.owners as string[] } : {}),
    ...(policy ? { policy } : {}),
    ...(raw.review ? { review: raw.review as Config["review"] } : {}),
    summaryModel: raw.summaryModel as string | undefined,
  };
}

export function loadState(file: string): State {
  if (!existsSync(file)) return { version: 1, sources: {} };
  const s = JSON.parse(readFileSync(file, "utf8")) as State;
  if (s.version !== 1) throw new Error(`${file}: unsupported state version ${s.version}`);
  return s;
}

export function saveState(file: string, state: State): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
}
