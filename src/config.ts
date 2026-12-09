// Loads upriver.yml and the JSON state file.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Config, LineageLink, SourceConfig, State } from "./types.ts";

const KINDS = new Set(["owned", "watched"]);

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
    if (ids.has(s.id)) throw new Error(`${file}: duplicate source id "${s.id}"`);
    ids.add(s.id);
  }
  const lineage = (raw.lineage ?? []) as LineageLink[];
  if (!Array.isArray(lineage)) throw new Error(`${file}: "lineage" must be a list`);
  for (const l of lineage) {
    if (!l.local?.includes(":") || !l.upstream?.includes(":")) {
      throw new Error(`${file}: lineage entries need local and upstream as "<sourceId>:<path>"`);
    }
  }
  return {
    sources,
    lineage,
    notify: (raw.notify ?? {}) as Config["notify"],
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
