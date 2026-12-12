// One scan: snapshot every source, compare with the last state, summarize, build the digest.
import Anthropic from "@anthropic-ai/sdk";
import { detectChanges } from "./detect.ts";
import { buildDigest } from "./digest.ts";
import { discoverResources } from "./discover.ts";
import * as git from "./git.ts";
import { lineageStatus, type LineageStatus } from "./history.ts";
import { detectLicense, LICENSE_FILE } from "./license.ts";
import { CODEOWNERS_PATHS, ownersOfLink, ownersOfRef, parseCodeowners } from "./owners.ts";
import { DEFAULT_MODEL, summariesEnabled, summarizeChange } from "./summarize.ts";
import type { ChangeEvent, Config, Digest, LineageLink, SourceConfig, SourceSnapshot, State } from "./types.ts";

export interface ScanOptions {
  cacheDir: string;
  token?: string;
  log: (msg: string) => void;
  summarize?: boolean;
  now?: Date;
  /** Last scan's lineage statuses, so review deadlines survive across scans. */
  previousLineage?: LineageStatus[];
}

export interface ScanResult {
  state: State;
  digest: Digest;
  errors: { sourceId: string; error: string }[];
  /** Each lineage link checked against the upstream's current commit. */
  lineage: LineageStatus[];
  /** Builds a digest of a subset of this scan's events (for notification routes). */
  digestOf: (events: ChangeEvent[], heading?: string) => Digest;
}

async function fetchReleases(repo: string, token?: string): Promise<SourceSnapshot["releases"]> {
  const slug = git.githubSlug(repo);
  if (!slug) return [];
  const headers: Record<string, string> = { accept: "application/vnd.github+json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com/repos/${slug}/releases?per_page=20`, { headers });
  if (!res.ok) return []; // releases are a bonus signal; tags and content hashes still work without the API
  const body = (await res.json()) as { tag_name: string; name: string | null; published_at: string | null; html_url: string; draft: boolean }[];
  return body.filter((r) => !r.draft).map((r) => ({ tag: r.tag_name, name: r.name ?? r.tag_name, publishedAt: r.published_at ?? "", url: r.html_url }));
}

export async function snapshotSource(source: SourceConfig, opts: ScanOptions): Promise<{ snap: SourceSnapshot; dir: string }> {
  const dir = await git.ensureMirror(opts.cacheDir, source.id, git.repoUrl(source.repo, opts.token));
  const commit = await git.fetchHead(dir, source.branch);
  const [tags, releases, files] = await Promise.all([
    git.listTags(dir),
    fetchReleases(source.repo, opts.token).catch(() => []),
    git.lsTree(dir, commit),
  ]);
  const read = (p: string) => git.readFile(dir, commit, p);
  const resources = await discoverResources(files, read, source.include);
  const licenseFile = files.find((f) => LICENSE_FILE.test(f.path));
  const license = source.license
    ?? (licenseFile ? detectLicense(await read(licenseFile.path).catch(() => "")) ?? "unknown" : "none");
  const ownersFile = CODEOWNERS_PATHS.find((p) => files.some((f) => f.path === p));
  const codeowners = ownersFile ? parseCodeowners(await read(ownersFile).catch(() => "")) : undefined;
  return {
    dir,
    snap: {
      sourceId: source.id,
      repo: source.repo,
      commit,
      scannedAt: (opts.now ?? new Date()).toISOString(),
      tags,
      releases,
      resources: Object.fromEntries(resources.map((r) => [r.key, r])),
      license,
      ...(codeowners?.length ? { codeowners } : {}),
    },
  };
}

/** Lineage from config plus `borrowed_from:` frontmatter found in owned resources. */
export function collectLineage(config: Config, snaps: SourceSnapshot[]): LineageLink[] {
  const links = [...config.lineage];
  const seen = new Set(links.map((l) => `${l.local}\n${l.upstream}`));
  for (const snap of snaps) {
    for (const r of Object.values(snap.resources)) {
      if (!r.borrowedFrom) continue;
      const link = { local: `${snap.sourceId}:${r.path}`, upstream: r.borrowedFrom };
      // An upriver.yml entry for the same pair wins: it may carry the reviewed commit.
      if (!seen.has(`${link.local}\n${link.upstream}`)) links.push(link);
    }
  }
  return links;
}

function repoWebUrl(repo: string): string | undefined {
  const slug = git.githubSlug(repo);
  return slug ? `https://github.com/${slug}` : undefined;
}

async function addSummaries(
  events: ChangeEvent[],
  ctx: Map<string, { dir: string; prev?: SourceSnapshot; next: SourceSnapshot }>,
  model: string,
  log: (m: string) => void,
): Promise<Map<ChangeEvent, string>> {
  const out = new Map<ChangeEvent, string>();
  const client = new Anthropic();
  const targets = events.filter((e) => (e.kind === "changed" || e.kind === "version-bump") && e.files?.length).slice(0, 25);
  for (const e of targets) {
    const c = ctx.get(e.sourceId);
    if (!c?.prev || !(await git.fetchCommit(c.dir, c.prev.commit))) continue;
    try {
      const d = await git.diff(c.dir, c.prev.commit, c.next.commit, e.files!);
      const s = await summarizeChange(client, model, e, d);
      if (s) out.set(e, s);
    } catch (err) {
      log(`summary skipped for ${e.resourceKey}: ${(err as Error).message}`);
    }
  }
  return out;
}

/** Fills ChangeEvent.owners: the owners of the links that borrowed it, else of the resource itself. */
export function assignOwners(events: ChangeEvent[], config: Config, snaps: Record<string, SourceSnapshot>, lineage: LineageLink[]): void {
  for (const e of events) {
    const owners = new Set<string>();
    if (e.borrowedBy?.length) {
      for (const l of lineage.filter((x) => e.borrowedBy!.includes(x.local))) {
        for (const o of ownersOfLink(config, snaps, l)) owners.add(o);
      }
    } else {
      const r = e.resourceKey ? snaps[e.sourceId]?.resources[e.resourceKey] : undefined;
      for (const o of ownersOfRef(config, snaps, `${e.sourceId}:${r?.path ?? ""}`)) owners.add(o);
    }
    if (owners.size) e.owners = [...owners];
  }
}

export async function runScan(config: Config, state: State, opts: ScanOptions): Promise<ScanResult> {
  const errors: ScanResult["errors"] = [];
  const nextState: State = { version: 1, sources: {} };
  const ctx = new Map<string, { dir: string; prev?: SourceSnapshot; next: SourceSnapshot }>();

  for (const source of config.sources) {
    opts.log(`scanning ${source.id} (${source.repo})`);
    try {
      const { snap, dir } = await snapshotSource(source, opts);
      nextState.sources[source.id] = snap;
      ctx.set(source.id, { dir, prev: state.sources[source.id], next: snap });
      opts.log(`  ${Object.keys(snap.resources).length} resources at ${snap.commit.slice(0, 7)}, ${snap.tags.length} tags`);
    } catch (err) {
      const msg = git.redact((err as Error).message);
      errors.push({ sourceId: source.id, error: msg });
      opts.log(`  failed: ${msg}`);
      if (state.sources[source.id]) nextState.sources[source.id] = state.sources[source.id]; // keep last good snapshot
    }
  }

  const lineage = collectLineage(config, Object.values(nextState.sources));
  const events: ChangeEvent[] = [];
  for (const source of config.sources) {
    const c = ctx.get(source.id);
    if (c) events.push(...detectChanges(source, c.prev, c.next, lineage));
  }
  assignOwners(events, config, nextState.sources, lineage);

  const ai = opts.summarize && summariesEnabled()
    ? await addSummaries(events, ctx, config.summaryModel ?? DEFAULT_MODEL, opts.log)
    : new Map<ChangeEvent, string>();

  const kinds = new Map(config.sources.map((s) => [s.id, s.repo]));
  const digestOf = (subset: ChangeEvent[], heading?: string) => buildDigest(subset, {
    generatedAt: (opts.now ?? new Date()).toISOString(),
    repoUrlOf: (id) => (kinds.get(id) ? repoWebUrl(kinds.get(id)!) : undefined),
    aiSummaries: ai,
    heading,
  });
  const digest = digestOf(events);
  if (errors.length) {
    const lines = errors.map((e) => `- ${e.sourceId}: ${e.error}`).join("\n");
    digest.markdown += `\n## Scan errors\n\n${lines}\n`;
    digest.slackText += `\n*Scan errors*\n${lines.replace(/^- /gm, "• ")}\n`;
  }
  const lineageChecked = await lineageStatus(lineage, ctx, opts.now ?? new Date(), opts.previousLineage);
  return { state: nextState, digest, errors, lineage: lineageChecked, digestOf };
}
