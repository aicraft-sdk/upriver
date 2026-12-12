// Finds AI resources in a repo's file list by their well-known manifest files.
import { createHash } from "node:crypto";
import { posix as path } from "node:path";
import { parse as parseYaml } from "yaml";
import { spdxFromField } from "./license.ts";
import type { FileEntry, Resource, ResourceType } from "./types.ts";

const IGNORED = ["node_modules/", "/.git/", "test/fixtures/", "tests/fixtures/"];

type Meta = Record<string, unknown>;

export function parseFrontmatter(text: string): Meta {
  const m = text.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) return {};
  try {
    const v = parseYaml(m[1]);
    return v && typeof v === "object" ? (v as Meta) : {};
  } catch {
    return {};
  }
}

interface Candidate {
  type: ResourceType;
  key: string;
  root: string;
  /** File whose content holds name/version metadata. */
  metaFile: string;
  metaFormat: "json" | "yaml" | "frontmatter" | "none";
  files: string[];
}

function str(v: unknown): string | undefined {
  if (typeof v === "string") return v.trim() || undefined;
  if (typeof v === "number") return String(v);
  return undefined;
}

function stripExt(p: string): string {
  return path.basename(p).replace(/\.(md|mdc|json|ya?ml)$/, "");
}

function classify(file: string, filesUnder: (dir: string) => string[]): Candidate | undefined {
  const base = path.basename(file);
  const dir = path.dirname(file);
  const parent = path.basename(dir);
  const single = (type: ResourceType, metaFormat: Candidate["metaFormat"]): Candidate => ({
    type, key: `${type}:${file}`, root: file, metaFile: file, metaFormat, files: [file],
  });

  if (/(^|\/)\.(claude|cursor)-plugin\/marketplace\.json$/.test(file)) return single("marketplace", "json");
  if (/(^|\/)\.(claude|cursor)-plugin\/plugin\.json$/.test(file)) {
    const root = path.dirname(dir) === "." ? "" : path.dirname(dir);
    return { type: "plugin", key: `plugin:${file}`, root, metaFile: file, metaFormat: "json", files: [file] };
  }
  if (base === "SKILL.md") {
    return { type: "skill", key: `skill:${dir}`, root: dir, metaFile: file, metaFormat: "frontmatter", files: filesUnder(dir) };
  }
  if (base.endsWith(".md") && parent === "agents") return single("agent", "frontmatter");
  if (base.endsWith(".md") && parent === "commands") return single("command", "frontmatter");
  if (base === "hooks.json") return single("hooks", "none");
  if (base.endsWith(".mdc") && parent === "rules") return single("cursor-rule", "frontmatter");
  if (base === ".mcp.json" || base === "server.json") return single("mcp", "json");
  if (base === "apm.yml" || base === "apm.yaml") return single("apm", "yaml");
  return undefined;
}

async function readMeta(c: Candidate, read: (p: string) => Promise<string>): Promise<Meta> {
  if (c.metaFormat === "none") return {};
  try {
    const text = await read(c.metaFile);
    if (c.metaFormat === "json") return JSON.parse(text) as Meta;
    if (c.metaFormat === "yaml") return (parseYaml(text) as Meta) ?? {};
    return parseFrontmatter(text);
  } catch {
    return {}; // unreadable metadata must not hide the resource
  }
}

function hashFiles(files: string[], shaOf: Map<string, string>): string {
  const lines = files.map((f) => `${f}\t${shaOf.get(f) ?? ""}`).sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

export async function discoverResources(
  files: FileEntry[],
  read: (path: string) => Promise<string>,
  include?: string[],
): Promise<Resource[]> {
  const kept = files.filter(
    (f) => !IGNORED.some((p) => f.path.includes(p)) && (!include?.length || include.some((p) => f.path.startsWith(p))),
  );
  const shaOf = new Map(kept.map((f) => [f.path, f.sha]));
  const paths = kept.map((f) => f.path);
  const filesUnder = (dir: string) => paths.filter((p) => p.startsWith(`${dir}/`));

  const resources: Resource[] = [];
  for (const file of paths) {
    const c = classify(file, filesUnder);
    if (!c) continue;
    const meta = await readMeta(c, read);
    const metadata = (meta.metadata ?? {}) as Meta;
    resources.push({
      key: c.key,
      type: c.type,
      path: c.root,
      name: str(meta.name) ?? (c.root ? stripExt(c.root) : "(root)"),
      description: str(metadata.description) ?? str(meta.description),
      version: str(metadata.version) ?? str(meta.version),
      hash: hashFiles(c.files, shaOf),
      files: c.files,
      fileShas: Object.fromEntries(c.files.map((f) => [f, shaOf.get(f) ?? ""])),
      borrowedFrom: str(meta.borrowed_from),
      license: spdxFromField(meta.license),
    });
  }
  return resources.sort((a, b) => a.key.localeCompare(b.key));
}
