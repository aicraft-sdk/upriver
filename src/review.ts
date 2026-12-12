// `upriver review`: one pull request per borrowed resource whose upstream moved.
// Merging the PR adopts the change (the link's pinned commit moves to the upstream head);
// closing it without merging declines it (the next run records `declined:` and stops asking
// until the upstream moves again). Approval is plain GitHub review: the link's owners are
// requested as reviewers, so CODEOWNERS and branch protection apply as usual.
import { createHash } from "node:crypto";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { adoptEdit, declineEdit, editText } from "./edit.ts";
import * as git from "./git.ts";
import { baselineOf, splitRef, type LineageStatus } from "./history.ts";
import { ownersOfLink } from "./owners.ts";
import { upstreamLicense } from "./policy.ts";
import { DEFAULT_MODEL, summariesEnabled, summarizeChange } from "./summarize.ts";
import type { Config, LineageLink, SourceSnapshot } from "./types.ts";

export interface ReviewOptions {
  /** "owner/name" that holds upriver.yml. */
  repo: string;
  token: string;
  /** Path of upriver.yml in that repo. */
  configPath: string;
  base?: string;
  /** Local git cache, for diffs in the PR body. */
  cacheDir: string;
  dryRun: boolean;
  summarize: boolean;
  log: (m: string) => void;
  /** GitHub API root; tests point it at a local fake. */
  apiBase?: string;
}

export type ReviewAction =
  | { kind: "open"; link: LineageLink; head: string }
  | { kind: "update"; link: LineageLink; head: string; pr: number }
  | { kind: "decline"; link: LineageLink; head: string; pr: number }
  | { kind: "skip"; link: LineageLink; reason: string };

export interface ReviewResult { actions: ReviewAction[]; declined: { link: LineageLink; head: string }[] }

interface Pull { number: number; state: string; merged_at: string | null; body: string | null; html_url: string }

const MARKER = /<!-- upriver-review (\{.*?\}) -->/;

export function branchFor(link: LineageLink): string {
  const h = createHash("sha1").update(`${link.local}\n${link.upstream}`).digest("hex").slice(0, 10);
  const name = splitRef(link.local)[1].split("/").pop()!.replace(/[^\w.-]+/g, "-").slice(0, 40);
  return `upriver/review/${name}-${h}`;
}

/** The upstream head a review PR was opened for, read from the marker in its body. */
export function markedHead(body: string | null): string | undefined {
  const m = body?.match(MARKER);
  if (!m) return undefined;
  try {
    return (JSON.parse(m[1]) as { head?: string }).head;
  } catch {
    return undefined;
  }
}

/** What to do for one link, given the review PRs already on its branch (newest first). Pure. */
export function planReview(link: LineageLink, status: LineageStatus | undefined, pulls: Pull[]): ReviewAction {
  const head = status?.upstreamHead;
  if (!head || !status?.changedFiles?.length) return { kind: "skip", link, reason: "upstream unchanged or unknown" };
  if (baselineOf(status) !== baselineOf(link)) return { kind: "skip", link, reason: "upriver.yml changed since the last scan; scan first" };
  const open = pulls.find((p) => p.state === "open");
  if (open) return markedHead(open.body) === head ? { kind: "skip", link, reason: `PR #${open.number} is up to date` } : { kind: "update", link, head, pr: open.number };
  const closed = pulls.find((p) => p.state === "closed" && !p.merged_at && markedHead(p.body) === head);
  if (closed) return { kind: "decline", link, head, pr: closed.number };
  if (pulls.some((p) => p.merged_at && markedHead(p.body) === head)) return { kind: "skip", link, reason: "already adopted; pull the latest upriver.yml" };
  return { kind: "open", link, head };
}

function githubApi(opts: ReviewOptions) {
  const root = opts.apiBase ?? "https://api.github.com";
  return async <T>(method: string, path: string, body?: unknown, okStatus: number[] = []): Promise<T> => {
    const res = await fetch(`${root}${path}`, {
      method,
      headers: { authorization: `Bearer ${opts.token}`, accept: "application/vnd.github+json", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok && !okStatus.includes(res.status)) throw new Error(`GitHub ${method} ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return (res.status === 204 ? undefined : await res.json().catch(() => undefined)) as T;
  };
}

async function upstreamDiff(link: LineageLink, head: string, opts: ReviewOptions): Promise<string> {
  const [id, path] = splitRef(link.upstream);
  const base = baselineOf(link);
  const dir = join(opts.cacheDir, id);
  try {
    if (!base || !(await git.fetchCommit(dir, base)) || !(await git.fetchCommit(dir, head))) return "";
    return await git.diff(dir, base, head, [path], 20000);
  } catch {
    return "";
  }
}

export function prBody(link: LineageLink, status: LineageStatus, ctx: { owners: string[]; license?: string; repoUrl?: string; diff: string; summary?: string }): string {
  const head = status.upstreamHead!;
  const base = baselineOf(link);
  const files = status.changedFiles ?? [];
  const compare = ctx.repoUrl && base ? `${ctx.repoUrl}/compare/${base}...${head}` : undefined;
  const lines = [
    `<!-- upriver-review ${JSON.stringify({ local: link.local, upstream: link.upstream, head })} -->`,
    `The upstream of \`${link.local}\` moved: \`${link.upstream}\` has ${files.length} changed file${files.length === 1 ? "" : "s"} since \`${base?.slice(0, 7) ?? "?"}\`${compare ? ` ([compare](${compare}))` : ""}.`,
    "",
    `- How it was borrowed: **${link.kind ?? "adapted"}**${link.note ? `: ${link.note}` : ""}`,
    `- Upstream license: ${ctx.license ?? "unknown"}`,
    `- Owners: ${ctx.owners.length ? ctx.owners.join(" ") : "none set"}`,
    "",
  ];
  if (ctx.summary) lines.push("**Summary**", "", ctx.summary, "");
  lines.push("**Changed upstream files**", "", ...files.slice(0, 30).map((f) => `- \`${f}\``));
  if (files.length > 30) lines.push(`- …and ${files.length - 30} more`);
  if (ctx.diff) lines.push("", "<details><summary>Upstream diff</summary>", "", "```diff", ctx.diff.replace(/```/g, "``​`"), "```", "</details>");
  lines.push(
    "",
    "**What to do**",
    "",
    `- **Adopt**: port what you want into \`${splitRef(link.local)[1]}\` (on this branch or another PR), then merge this PR. It pins the link to \`${head.slice(0, 7)}\`.`,
    "- **Decline**: close this PR without merging. upriver records the decline and asks again only when the upstream moves.",
    "",
    "_Opened by `upriver review`._",
  );
  return lines.join("\n");
}

export async function runReview(config: Config, snaps: Record<string, SourceSnapshot>, lineage: LineageStatus[], opts: ReviewOptions): Promise<ReviewResult> {
  const api = githubApi(opts);
  const [owner] = opts.repo.split("/");
  const statusOf = new Map(lineage.map((l) => [`${l.local}\n${l.upstream}`, l]));
  const result: ReviewResult = { actions: [], declined: [] };
  let base = opts.base;
  const client = opts.summarize && summariesEnabled() ? new Anthropic() : undefined;

  for (const link of config.lineage) {
    const status = statusOf.get(`${link.local}\n${link.upstream}`);
    if (!status?.changedFiles?.length) continue;
    const branch = branchFor(link);
    const pulls = await api<Pull[]>("GET", `/repos/${opts.repo}/pulls?state=all&per_page=20&head=${encodeURIComponent(`${owner}:${branch}`)}`);
    const action = planReview(link, status, pulls);
    result.actions.push(action);
    if (action.kind === "skip") { opts.log(`${link.local}: ${action.reason}`); continue; }
    if (action.kind === "decline") {
      opts.log(`${link.local}: PR #${action.pr} was closed, recording declined: ${action.head.slice(0, 7)}`);
      result.declined.push({ link, head: action.head });
      continue;
    }
    opts.log(`${link.local}: ${action.kind === "open" ? "opening a review PR" : `updating PR #${action.pr}`} for ${action.head.slice(0, 7)}`);
    if (opts.dryRun) continue;

    base ??= (await api<{ default_branch: string }>("GET", `/repos/${opts.repo}`)).default_branch;
    const baseSha = (await api<{ object: { sha: string } }>("GET", `/repos/${opts.repo}/git/ref/heads/${base}`)).object.sha;
    const file = await api<{ content: string; sha: string }>("GET", `/repos/${opts.repo}/contents/${opts.configPath}?ref=${baseSha}`);
    const text = editText(Buffer.from(file.content, "base64").toString("utf8"), opts.configPath, adoptEdit(link, action.head));
    // The branch always restarts from the base, so it holds exactly one commit: the new pin.
    const created = await api<unknown>("POST", `/repos/${opts.repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: baseSha }, [422]);
    if (created === undefined || (created as { message?: string }).message) {
      await api("PATCH", `/repos/${opts.repo}/git/refs/heads/${branch}`, { sha: baseSha, force: true });
    }
    await api("PUT", `/repos/${opts.repo}/contents/${opts.configPath}`, {
      message: `chore(upriver): adopt ${link.upstream} at ${action.head.slice(0, 7)}`,
      content: Buffer.from(text).toString("base64"),
      sha: file.sha,
      branch,
    });

    const owners = ownersOfLink(config, snaps, link);
    const diff = await upstreamDiff(link, action.head, opts);
    let summary: string | undefined;
    if (client && diff) {
      const [id, path] = splitRef(link.upstream);
      const event = { sourceId: id, sourceKind: "watched" as const, kind: "changed" as const, resourceName: path, summary: "", borrowedBy: [link.local] };
      summary = await summarizeChange(client, config.summaryModel ?? DEFAULT_MODEL, event, diff).catch(() => undefined);
    }
    const upRepo = config.sources.find((s) => s.id === splitRef(link.upstream)[0])?.repo;
    const slug = upRepo && git.githubSlug(upRepo);
    const body = prBody(link, status, { owners, license: upstreamLicense(snaps, link.upstream), repoUrl: slug ? `https://github.com/${slug}` : undefined, diff, summary });
    const title = `upriver: review upstream changes to ${splitRef(link.local)[1].split("/").pop()} (${link.upstream.split("/").pop()} @ ${action.head.slice(0, 7)})`;

    let number: number;
    if (action.kind === "update") {
      number = action.pr;
      await api("PATCH", `/repos/${opts.repo}/pulls/${number}`, { title, body });
    } else {
      number = (await api<{ number: number }>("POST", `/repos/${opts.repo}/pulls`, { title, head: branch, base, body })).number;
      await api("POST", `/repos/${opts.repo}/issues/${number}/labels`, { labels: ["upriver-review"] }).catch((e: Error) => opts.log(`  label: ${e.message}`));
    }
    const wanted = [...new Set([...owners, ...(config.review?.reviewers ?? [])])].map((o) => o.replace(/^@/, ""));
    const reviewers = wanted.filter((o) => !o.includes("/") && !o.includes("@"));
    const teams = wanted.filter((o) => o.includes("/")).map((o) => o.split("/")[1]);
    if (reviewers.length || teams.length) {
      // GitHub refuses the PR author as a reviewer; that is fine, the rest still get the request.
      await api("POST", `/repos/${opts.repo}/pulls/${number}/requested_reviewers`, { reviewers, team_reviewers: teams })
        .catch((e: Error) => opts.log(`  reviewers: ${e.message}`));
    }
    opts.log(`  PR #${number}`);
  }
  return result;
}

/** Writes `declined:` for every closed review PR into the local upriver.yml text. */
export function applyDeclines(text: string, file: string, declined: ReviewResult["declined"]): string {
  return declined.reduce((t, d) => editText(t, file, declineEdit(d.link, d.head)), text);
}
