// Who owns a resource: lineage `owners`, then the source's `owners`, then the repo's CODEOWNERS,
// then the top-level `owners` of upriver.yml.
// (CODEOWNERS parsing first drafted by qwen3.6:35b-a3b-coding, then rewritten: its pattern matching was wrong.)
import { splitRef } from "./history.ts";
import type { Config, LineageLink, SourceSnapshot } from "./types.ts";

export const CODEOWNERS_PATHS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];

export function parseCodeowners(text: string): [string, string[]][] {
  const rules: [string, string[]][] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    const [pattern, ...owners] = line.split(/\s+/);
    rules.push([pattern, owners]);
  }
  return rules;
}

const escape = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");

function globToRegex(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") { out += "(?:.*/)?"; i += 2; } else { out += ".*"; i += 1; }
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += escape(c);
  }
  return out;
}

/** gitignore-style CODEOWNERS pattern → RegExp over repo-relative paths. Matches everything under a matched dir. */
export function codeownersRegex(pattern: string): RegExp {
  let p = pattern.replace(/\/+$/, "");
  const anchored = p.startsWith("/") || p.includes("/");
  p = p.replace(/^\/+/, "");
  if (p === "" || p === "*" || p === "**") return /^/;
  return new RegExp(`${anchored ? "^" : "(?:^|/)"}${globToRegex(p)}(?:/.*)?$`);
}

/** GitHub semantics: the last matching rule wins; a rule with no owners un-assigns. */
export function codeownersFor(rules: [string, string[]][], path: string): string[] {
  let owners: string[] = [];
  for (const [pattern, o] of rules) if (codeownersRegex(pattern).test(path)) owners = o;
  return owners;
}

/** Owners of a "<sourceId>:<path>" resource. */
export function ownersOfRef(config: Config, snaps: Record<string, SourceSnapshot | undefined>, ref: string): string[] {
  const [sourceId, path] = splitRef(ref);
  const source = config.sources.find((s) => s.id === sourceId);
  if (source?.owners?.length) return source.owners;
  const rules = snaps[sourceId]?.codeowners;
  const fromFile = rules ? codeownersFor(rules, path) : [];
  return fromFile.length ? fromFile : config.owners ?? [];
}

/** Owners who review upstream changes for a lineage link. */
export function ownersOfLink(config: Config, snaps: Record<string, SourceSnapshot | undefined>, link: LineageLink): string[] {
  return link.owners?.length ? link.owners : ownersOfRef(config, snaps, link.local);
}
