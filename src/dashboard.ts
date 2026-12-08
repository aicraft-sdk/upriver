// Builds the static dashboard: one self-contained HTML page (data, CSS and JS inlined)
// that GitHub Pages serves. The page itself lives in dashboard/ (index.html, style.css, app.js).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { githubSlug } from "./git.ts";
import { splitRef, type History, type ScanRecord } from "./history.ts";
import type { Config, SourceKind, SourceSnapshot, State } from "./types.ts";

export interface DashboardOptions {
  /** "owner/name" of the upriver repo itself (where the scan workflow runs). */
  repo: string;
  workflowFile: string;
  branch: string;
  generatedAt: string;
}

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
  upstreamHead?: string;
  compareUrl?: string;
  /** Upstream files changed since the pinned commit; null = unknown. */
  changedFiles: string[] | null;
  status: LineageState;
  note?: string;
}

export interface DashboardData {
  generatedAt: string;
  repo: string;
  workflowFile: string;
  branch: string;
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
      error: lastErrors.get(s.id) ?? (snap ? undefined : "not scanned yet"),
    };
  });

  // Prefer the statuses the last scan computed; fall back to the config (e.g. before the first scan).
  const links = history.lineage.length
    ? history.lineage
    : config.lineage.map((l) => ({ ...l, upstreamHead: state.sources[splitRef(l.upstream)[0]]?.commit, changedFiles: null }));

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
      upstreamHead: l.upstreamHead,
      compareUrl: slug && l.commit && l.upstreamHead && l.commit !== l.upstreamHead
        ? `https://github.com/${slug}/compare/${l.commit}...${l.upstreamHead}`
        : undefined,
      changedFiles: l.changedFiles,
      status,
      note: l.note,
    };
  });
  lineage.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.local.localeCompare(b.local));

  return {
    generatedAt: opts.generatedAt,
    repo: opts.repo,
    workflowFile: opts.workflowFile,
    branch: opts.branch,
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

export function renderDashboard(data: DashboardData): string {
  const app = asset("app.js");
  // The Content-Security-Policy allows only this exact inline script (no other script can run or read the token).
  const appHash = `sha256-${createHash("sha256").update(app).digest("base64")}`;
  // Function replacers so "$&"-style patterns in the assets or data are never interpreted.
  return asset("index.html")
    .replace("%APP_HASH%", () => appHash)
    .replace("/*STYLE*/", () => asset("style.css"))
    .replace("/*DATA*/", () => scriptJson(data))
    .replace("/*APP*/", () => app);
}
