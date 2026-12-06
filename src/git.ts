// Thin wrapper over the git CLI. Git (not the GitHub API) is the source of truth so that
// untagged changes, private repos (token in URL) and non-GitHub hosts all work the same way.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { FileEntry } from "./types.ts";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;

export function redact(s: string): string {
  return s.replace(/x-access-token:[^@\s]+@/g, "x-access-token:***@");
}

async function git(dir: string | undefined, args: string[]): Promise<string> {
  const full = dir ? ["-C", dir, ...args] : args;
  try {
    const { stdout } = await execFileAsync("git", full, {
      maxBuffer: MAX_BUFFER,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1" },
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    throw new Error(redact(`git ${args[0]} failed: ${(e.stderr || e.message || "").trim()}`));
  }
}

export function repoUrl(repo: string, token?: string): string {
  const url = /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}.git` : repo;
  if (token && url.startsWith("https://github.com/")) {
    return url.replace("https://github.com/", `https://x-access-token:${token}@github.com/`);
  }
  return url;
}

/** GitHub "owner/name" for a repo spec, or undefined for non-GitHub URLs. */
export function githubSlug(repo: string): string | undefined {
  if (/^[\w.-]+\/[\w.-]+$/.test(repo)) return repo;
  const m = repo.match(/github\.com[/:]([\w.-]+\/[\w.-]+?)(\.git)?$/);
  return m?.[1];
}

export async function ensureMirror(cacheDir: string, sourceId: string, url: string): Promise<string> {
  const dir = join(cacheDir, sourceId);
  if (!existsSync(join(dir, ".git"))) await git(undefined, ["init", "-q", dir]);
  await git(dir, ["remote", "remove", "origin"]).catch(() => undefined);
  await git(dir, ["remote", "add", "origin", url]); // re-added each run so a rotated token works
  return dir;
}

export async function fetchHead(dir: string, branch?: string): Promise<string> {
  await git(dir, ["fetch", "-q", "--depth=1", "--no-tags", "origin", branch ?? "HEAD"]);
  return (await git(dir, ["rev-parse", "FETCH_HEAD"])).trim();
}

export async function hasCommit(dir: string, sha: string): Promise<boolean> {
  return git(dir, ["cat-file", "-e", `${sha}^{commit}`]).then(() => true, () => false);
}

export async function fetchCommit(dir: string, sha: string): Promise<boolean> {
  if (await hasCommit(dir, sha)) return true;
  return git(dir, ["fetch", "-q", "--depth=1", "--no-tags", "origin", sha]).then(() => true, () => false);
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/;

/** Ascending comparison. Semver tags sort above non-semver ones. */
export function compareSemver(a: string, b: string): number {
  const ma = a.match(SEMVER);
  const mb = b.match(SEMVER);
  if (!ma && !mb) return a.localeCompare(b);
  if (!ma) return -1;
  if (!mb) return 1;
  for (let i = 1; i <= 3; i++) {
    const d = Number(ma[i]) - Number(mb[i]);
    if (d !== 0) return d;
  }
  if (ma[4] && !mb[4]) return -1; // 1.0.0-rc < 1.0.0
  if (!ma[4] && mb[4]) return 1;
  return (ma[4] ?? "").localeCompare(mb[4] ?? "");
}

export function isSemver(s: string): boolean {
  return SEMVER.test(s);
}

export async function listTags(dir: string): Promise<string[]> {
  const out = await git(dir, ["ls-remote", "--tags", "--refs", "origin"]);
  const tags = out
    .split("\n")
    .map((l) => l.split("\t")[1])
    .filter((ref): ref is string => !!ref && ref.startsWith("refs/tags/"))
    .map((ref) => ref.slice("refs/tags/".length));
  return tags.sort((a, b) => compareSemver(b, a));
}

export async function lsTree(dir: string, commit: string): Promise<FileEntry[]> {
  const out = await git(dir, ["ls-tree", "-r", "--full-tree", commit]);
  const entries: FileEntry[] = [];
  for (const line of out.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const [, type, sha] = line.slice(0, tab).split(" ");
    if (type === "blob") entries.push({ path: line.slice(tab + 1), sha });
  }
  return entries;
}

export async function readFile(dir: string, commit: string, path: string): Promise<string> {
  return git(dir, ["show", `${commit}:${path}`]);
}

export async function diff(dir: string, from: string, to: string, paths: string[], maxChars = 12000): Promise<string> {
  const out = await git(dir, ["diff", "--no-color", "-U2", from, to, "--", ...paths]);
  return out.length > maxChars ? `${out.slice(0, maxChars)}\n[diff truncated]` : out;
}
