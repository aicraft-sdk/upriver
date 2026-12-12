// Edits upriver.yml in place for the local UI. upriver.yml stays the source of truth:
// every change goes through the YAML document model, so comments and layout survive.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isMap, isSeq, parseDocument, type Document } from "yaml";
import { parseConfig } from "./config.ts";
import type { LineageLink, SourceKind } from "./types.ts";

const EMPTY = `# What upriver watches. "owned" = repos you publish; "watched" = upstreams you borrow ideas from.
sources: []

# "I adapted X from Y": local and upstream are "<sourceId>:<path>".
lineage: []
`;

export const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA = /^[0-9a-f]{7,64}$/;

export class EditError extends Error {}

type Edit = (doc: Document) => void;

/** Applies one edit to upriver.yml text and checks the result still loads. */
export function editText(source: string, file: string, edit: Edit): string {
  const doc = parseDocument(source);
  if (doc.errors.length) throw new EditError(`${file} is not valid YAML: ${doc.errors[0].message}`);
  edit(doc);
  const text = doc.toString();
  parseConfig(text, file, { allowEmpty: true }); // never write a file upriver cannot read back
  return text;
}

/** Applies one edit, checks the result still loads, then replaces the file atomically. */
export function editConfig(file: string, edit: Edit): void {
  const text = editText(existsSync(file) ? readFileSync(file, "utf8") : EMPTY, file, edit);
  const tmp = `${file}.upriver-tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

function items(doc: Document, key: "sources" | "lineage"): unknown[] {
  const node = doc.get(key);
  if (node == null) return [];
  if (!isSeq(node)) throw new EditError(`"${key}" in upriver.yml is not a list`);
  return node.items.map((it) => (isMap(it) ? it.toJSON() : it));
}

/** Appends to a top-level list, turning a flow-style "[]" into a block list first. */
function append(doc: Document, key: "sources" | "lineage", value: Record<string, unknown>): void {
  const node = doc.get(key);
  if (isSeq(node)) {
    if (node.flow) node.flow = false;
    node.items.push(doc.createNode(value));
  } else {
    doc.set(key, doc.createNode([value]));
  }
}

function removeWhere(doc: Document, key: "sources" | "lineage", match: (v: Record<string, unknown>) => boolean): number {
  const node = doc.get(key);
  if (!isSeq(node)) return 0;
  const before = node.items.length;
  node.items = node.items.filter((it) => !(isMap(it) && match(it.toJSON() as Record<string, unknown>)));
  return before - node.items.length;
}

const sameLink = (a: { local?: unknown; upstream?: unknown }, b: { local: string; upstream: string }) =>
  a.local === b.local && a.upstream === b.upstream;

export interface NewSource { id: string; repo: string; kind: SourceKind }

export function addSource(file: string, s: NewSource): void {
  const id = String(s.id ?? "").trim();
  const repo = String(s.repo ?? "").trim();
  if (!SOURCE_ID.test(id)) throw new EditError("Source id: letters, digits, dot, dash or underscore, up to 64 characters.");
  if (!repo || /\s/.test(repo)) throw new EditError("Repo: owner/name, a git URL or a local path, without spaces.");
  if (s.kind !== "owned" && s.kind !== "watched") throw new EditError('Kind must be "owned" or "watched".');
  editConfig(file, (doc) => {
    if (items(doc, "sources").some((x) => (x as { id?: unknown }).id === id)) throw new EditError(`A source with id "${id}" already exists.`);
    append(doc, "sources", { id, repo, kind: s.kind });
  });
}

/** Removes the source and every lineage link that points at it. Returns how many links went with it. */
export function removeSource(file: string, id: string): number {
  let links = 0;
  editConfig(file, (doc) => {
    if (!removeWhere(doc, "sources", (v) => v.id === id)) throw new EditError(`No source with id "${id}".`);
    const uses = (ref: unknown) => typeof ref === "string" && ref.startsWith(`${id}:`);
    links = removeWhere(doc, "lineage", (v) => uses(v.local) || uses(v.upstream));
  });
  return links;
}

function checkRef(ref: string, label: string): string {
  const r = String(ref ?? "").trim();
  const i = r.indexOf(":");
  if (i < 1 || i === r.length - 1) throw new EditError(`${label} must look like "<sourceId>:<path>".`);
  return r;
}

export function addLineage(file: string, link: LineageLink): void {
  const local = checkRef(link.local, "Your resource");
  const upstream = checkRef(link.upstream, "Borrowed from");
  const commit = link.commit?.trim();
  if (commit && !SHA.test(commit)) throw new EditError("Commit must be a git commit sha.");
  const note = link.note?.trim();
  editConfig(file, (doc) => {
    if (items(doc, "lineage").some((x) => sameLink(x as LineageLink, { local, upstream }))) {
      throw new EditError("That borrowed-from link already exists.");
    }
    append(doc, "lineage", { local, upstream, ...(commit ? { commit } : {}), ...(note ? { note } : {}) });
  });
}

export function removeLineage(file: string, ref: { local: string; upstream: string }): void {
  editConfig(file, (doc) => {
    if (!removeWhere(doc, "lineage", (v) => sameLink(v, ref))) throw new EditError("No such borrowed-from link in upriver.yml.");
  });
}

/** "Declined": the upstream changes up to `commit` were reviewed and not taken. The adopted pin stays. */
export function markDeclined(file: string, ref: { local: string; upstream: string }, commit: string): void {
  if (!SHA.test(commit)) throw new EditError("Commit must be a git commit sha.");
  editConfig(file, declineEdit(ref, commit));
}

export function declineEdit(ref: { local: string; upstream: string }, commit: string): Edit {
  return (doc) => {
    const node = doc.get("lineage");
    const i = isSeq(node) ? node.items.findIndex((it) => isMap(it) && sameLink(it.toJSON() as LineageLink, ref)) : -1;
    if (i >= 0) doc.setIn(["lineage", i, "declined"], commit);
    else append(doc, "lineage", { local: ref.local, upstream: ref.upstream, declined: commit, note: "borrowed_from frontmatter" });
  };
}

/**
 * "Reviewed": pin the link to the upstream commit you looked at, so it shows as up to date
 * until the upstream moves again. A link that only exists as `borrowed_from:` frontmatter
 * gets an entry in upriver.yml that carries the pin.
 */
export function markReviewed(file: string, ref: { local: string; upstream: string }, commit: string): void {
  if (!SHA.test(commit)) throw new EditError("Nothing to mark: the upstream has not been scanned yet.");
  editConfig(file, adoptEdit(ref, commit));
}

export function adoptEdit(ref: { local: string; upstream: string }, commit: string): Edit {
  return (doc) => {
    const node = doc.get("lineage");
    const i = isSeq(node) ? node.items.findIndex((it) => isMap(it) && sameLink(it.toJSON() as LineageLink, ref)) : -1;
    if (i >= 0) {
      doc.setIn(["lineage", i, "commit"], commit);
      doc.deleteIn(["lineage", i, "declined"]); // adopted: an older decline no longer applies
    } else append(doc, "lineage", { local: ref.local, upstream: ref.upstream, commit, note: "borrowed_from frontmatter" });
  };
}
