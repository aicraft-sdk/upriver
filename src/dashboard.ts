// Dashboard data model and page. The page (dashboard/index.html, style.css, app.js) is one
// self-contained HTML file: `upriver ui` serves it on localhost with a small API behind it,
// `upriver dashboard` writes it as a read-only snapshot.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { githubSlug } from "./git.ts";
import { baselineOf, splitRef, type History, type ScanRecord } from "./history.ts";
import type { Config, LineageLink, ResourceType, SourceKind, SourceSnapshot, State } from "./types.ts";

export interface DashboardOptions {
  generatedAt: string;
  /** Include each source's resource list (the local UI uses it to pick lineage paths). */
  includeResources?: boolean;
}

export interface ResourceRef { path: string; name: string; type: ResourceType }

export interface SourceRow {
  id: string;
  repo: string;
  kind: SourceKind;
  url?: string;
  commit?: string;
  scannedAt?: string;
  latestTag?: string;
  latestRelease?: { tag: string; publishedAt: string; url: string };
  resourceCount: number;
  countsByType: Record<string, number>;
  resources?: ResourceRef[];
  error?: string;
}

export type LineageState = "changed" | "in-sync" | "unknown" | "missing";

export interface LineageRow {
  local: string;
  upstream: string;
  localName?: string;
  upstreamName?: string;
  localUrl?: string;
  upstreamUrl?: string;
  commit?: string;
  /** Upstream commit reviewed and not taken; drift counts from here when set. */
  declined?: string;
  kind?: string;
  upstreamHead?: string;
  compareUrl?: string;
  /** Upstream files changed since the pinned commit; null = unknown. */
  changedFiles: string[] | null;
  status: LineageState;
  note?: string;
  /** "config" = a lineage entry in upriver.yml; "frontmatter" = `borrowed_from:` in the resource. */
  origin: "config" | "frontmatter";
}

export interface DashboardData {
  generatedAt: string;
  sources: SourceRow[];
  lineage: LineageRow[];
  scans: ScanRecord[];
}

export const MAX_DASHBOARD_SCANS = 30;
const STATUS_ORDER: Record<LineageState, number> = { changed: 0, missing: 1, unknown: 2, "in-sync": 3 };

function resourceAt(snap: SourceSnapshot | undefined, path: string) {
  return snap ? Object.values(snap.resources).find((r) => r.path === path) : undefined;
}

function treeUrl(snap: SourceSnapshot | undefined, path: string): string | undefined {
  const slug = snap && githubSlug(snap.repo);
  return slug ? `https://github.com/${slug}/tree/${snap!.commit}/${path}` : undefined;
}

export function buildDashboardData(config: Config, state: State, history: History, opts: DashboardOptions): DashboardData {
  const lastErrors = new Map((history.scans[0]?.errors ?? []).map((e) => [e.sourceId, e.error]));

  const sources: SourceRow[] = config.sources.map((s) => {
    const snap = state.sources[s.id];
    const slug = githubSlug(s.repo);
    const countsByType: Record<string, number> = {};
    for (const r of Object.values(snap?.resources ?? {})) countsByType[r.type] = (countsByType[r.type] ?? 0) + 1;
    const rel = snap?.releases[0];
    return {
      id: s.id,
      repo: s.repo,
      kind: s.kind,
      url: slug ? `https://github.com/${slug}` : undefined,
      commit: snap?.commit,
      scannedAt: snap?.scannedAt,
      latestTag: snap?.tags[0],
      latestRelease: rel ? { tag: rel.tag, publishedAt: rel.publishedAt, url: rel.url } : undefined,
      resourceCount: snap ? Object.keys(snap.resources).length : 0,
      countsByType,
      resources: opts.includeResources && snap
        ? Object.values(snap.resources).map((r) => ({ path: r.path, name: r.name, type: r.type })).sort((a, b) => a.path.localeCompare(b.path))
        : undefined,
      error: lastErrors.get(s.id) ?? (snap ? undefined : "not scanned yet"),
    };
  });

  // upriver.yml is the source of truth for which links exist; the last scan supplies their drift.
  // A link whose pinned commit changed since that scan (marked reviewed) is re-evaluated here.
  const key = (l: { local: string; upstream: string }) => `${l.local}\n${l.upstream}`;
  const checked = new Map(history.lineage.map((l) => [key(l), l]));
  const inConfig = new Set(config.lineage.map(key));
  const fromFrontmatter: LineageLink[] = [];
  for (const snap of Object.values(state.sources)) {
    for (const r of Object.values(snap.resources)) {
      const l = r.borrowedFrom ? { local: `${snap.sourceId}:${r.path}`, upstream: r.borrowedFrom } : undefined;
      if (l && !inConfig.has(key(l))) fromFrontmatter.push(l);
    }
  }
  const links = [
    ...config.lineage.map((l) => ({ ...l, origin: "config" as const })),
    ...fromFrontmatter.map((l) => ({ ...l, origin: "frontmatter" as const })),
  ].map((l) => {
    const last = checked.get(key(l));
    const upstreamHead = state.sources[splitRef(l.upstream)[0]]?.commit ?? last?.upstreamHead;
    const base = baselineOf(l);
    const changedFiles = base && base === upstreamHead ? []
      : last && baselineOf(last) === base && last.upstreamHead === upstreamHead ? last.changedFiles
      : null;
    return { ...l, upstreamHead, changedFiles };
  });

  const lineage: LineageRow[] = links.map((l) => {
    const [localId, localPath] = splitRef(l.local);
    const [upId, upPath] = splitRef(l.upstream);
    const localSnap = state.sources[localId];
    const upSnap = state.sources[upId];
    const upRes = resourceAt(upSnap, upPath);
    const slug = upSnap && githubSlug(upSnap.repo);
    const status: LineageState = !upRes ? "missing" : l.changedFiles === null ? "unknown" : l.changedFiles.length ? "changed" : "in-sync";
    return {
      local: l.local,
      upstream: l.upstream,
      localName: resourceAt(localSnap, localPath)?.name,
      upstreamName: upRes?.name,
      localUrl: treeUrl(localSnap, localPath),
      upstreamUrl: treeUrl(upSnap, upPath),
      commit: l.commit,
      ...(l.declined ? { declined: l.declined } : {}),
      ...(l.kind ? { kind: l.kind } : {}),
      upstreamHead: l.upstreamHead,
      compareUrl: slug && baselineOf(l) && l.upstreamHead && baselineOf(l) !== l.upstreamHead
        ? `https://github.com/${slug}/compare/${baselineOf(l)}...${l.upstreamHead}`
        : undefined,
      changedFiles: l.changedFiles,
      status,
      note: l.note,
      origin: l.origin,
    };
  });
  lineage.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.local.localeCompare(b.local));

  return {
    generatedAt: opts.generatedAt,
    sources,
    lineage,
    scans: history.scans.slice(0, MAX_DASHBOARD_SCANS),
  };
}

const asset = (name: string) => readFileSync(new URL(`../dashboard/${name}`, import.meta.url), "utf8");

/** JSON that is safe inside a <script> element. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c"); // no "</script>" can close the block early
}

/** One project (a repo with an upriver.yml) as the page sees it. */
export interface ProjectView {
  id: string;
  name: string;
  dir?: string;
  data?: DashboardData;
  /** Set when the project's upriver.yml or state could not be read. */
  error?: string;
}

export interface PageData {
  /** "local" = served by `upriver ui` (Sync and editing on); "static" = read-only snapshot. */
  mode: "local" | "static";
  generatedAt: string;
  projects: ProjectView[];
  /** Per-run secret the page sends with every API call (local mode only). */
  apiToken?: string;
}

export function renderPage(page: PageData): string {
  const app = asset("app.js");
  // The Content-Security-Policy allows only this exact inline script.
  const appHash = `sha256-${createHash("sha256").update(app).digest("base64")}`;
  // Function replacers so "$&"-style patterns in the assets or data are never interpreted.
  return asset("index.html")
    .replace("%APP_HASH%", () => appHash)
    .replace("/*STYLE*/", () => asset("style.css"))
    .replace("/*DATA*/", () => scriptJson(page))
    .replace("/*APP*/", () => app);
}
