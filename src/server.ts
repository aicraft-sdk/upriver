// `upriver ui`: serves the dashboard on 127.0.0.1 with a small JSON API to sync (scan with the
// user's own git and GitHub token) and to manage sources and borrowed-from links in upriver.yml.
// Nothing leaves the machine except the git fetches and GitHub API reads a scan already makes.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { loadState, saveState } from "./config.ts";
import { renderPage, type PageData } from "./dashboard.ts";
import { addLineage, addSource, EditError, markReviewed, removeLineage, removeSource } from "./edit.ts";
import * as git from "./git.ts";
import { loadHistory, recordScan, saveHistory, splitRef } from "./history.ts";
import { loadProjectConfig, projectView, type Project } from "./project.ts";
import { runScan } from "./scan.ts";
import type { SourceKind } from "./types.ts";

export interface UiOptions {
  projects: Project[];
  host?: string;
  port?: number;
  /** GitHub token for private sources and the releases API. */
  token?: string;
  /** Add AI summaries during Sync when ANTHROPIC_API_KEY is set. */
  summarize?: boolean;
  log?: (m: string) => void;
}

interface SyncJob {
  running: boolean;
  startedAt?: string;
  finishedAt?: string;
  projects: string[];
  log: string[];
  errors: string[];
}

const MAX_BODY = 64 * 1024;
const MAX_LOG = 400;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface UiServer { server: Server; url: string; apiToken: string; close: () => Promise<void> }

export async function startUi(opts: UiOptions): Promise<UiServer> {
  const host = opts.host ?? "127.0.0.1";
  const apiToken = randomBytes(24).toString("hex");
  const log = opts.log ?? (() => undefined);
  const byId = new Map(opts.projects.map((p) => [p.id, p]));
  let job: SyncJob = { running: false, projects: [], log: [], errors: [] };
  let port = 0;

  const page = (): PageData => {
    const generatedAt = new Date().toISOString();
    return { mode: "local", generatedAt, apiToken, projects: opts.projects.map((p) => projectView(p, generatedAt)) };
  };

  function project(id: unknown): Project {
    const p = typeof id === "string" ? byId.get(id) : undefined;
    if (!p) throw new HttpError(404, "Unknown project.");
    return p;
  }

  async function sync(targets: Project[]): Promise<void> {
    job = { running: true, startedAt: new Date().toISOString(), projects: targets.map((p) => p.id), log: [], errors: [] };
    const say = (m: string) => {
      job.log.push(m);
      if (job.log.length > MAX_LOG) job.log.splice(0, job.log.length - MAX_LOG);
      log(m);
    };
    for (const p of targets) {
      say(`== ${p.name}`);
      try {
        const { scan } = loadProjectConfig(p);
        if (!scan.sources.length) { say("no sources yet: add one first"); continue; }
        const previousLineage = loadHistory(p.history).lineage;
        const result = await runScan(scan, loadState(p.state), { cacheDir: p.cache, token: opts.token, log: say, summarize: opts.summarize, previousLineage });
        saveState(p.state, result.state);
        saveHistory(p.history, recordScan(loadHistory(p.history), { at: new Date().toISOString(), events: result.digest.events, errors: result.errors }, result.lineage));
        const n = result.digest.events.filter((e) => e.kind !== "first-scan").length;
        say(`${n} change${n === 1 ? "" : "s"}${result.errors.length ? `, ${result.errors.length} source(s) failed` : ""}`);
        for (const e of result.errors) job.errors.push(`${p.name}/${e.sourceId}: ${e.error}`);
      } catch (err) {
        const msg = git.redact((err as Error).message);
        job.errors.push(`${p.name}: ${msg}`);
        say(`failed: ${msg}`);
      }
    }
    job.running = false;
    job.finishedAt = new Date().toISOString();
  }

  /** The upstream diff since the pinned commit, read from the local git cache. */
  async function lineageDiff(p: Project, local: string, upstream: string): Promise<{ from: string; to: string; diff: string }> {
    const view = projectView(p);
    const link = view.data?.lineage.find((l) => l.local === local && l.upstream === upstream);
    if (!link) throw new HttpError(404, "No such borrowed-from link.");
    const base = link.declined ?? link.commit;
    if (!base) throw new HttpError(409, "No commit is pinned for this link, so there is nothing to compare. Mark it reviewed to pin the current upstream.");
    if (!link.upstreamHead) throw new HttpError(409, "The upstream has not been scanned yet. Run Sync first.");
    const [upId, upPath] = splitRef(upstream);
    const dir = join(p.cache, upId);
    if (!(await git.fetchCommit(dir, base)) || !(await git.fetchCommit(dir, link.upstreamHead))) {
      throw new HttpError(409, "These commits are not in the local cache and could not be fetched. Run Sync, or use the GitHub compare link.");
    }
    const diff = await git.diff(dir, base, link.upstreamHead, [upPath], 400_000);
    return { from: base, to: link.upstreamHead, diff };
  }

  async function api(req: IncomingMessage, url: URL): Promise<unknown> {
    const route = `${req.method} ${url.pathname}`;
    if (req.method === "GET") {
      if (route === "GET /api/data") return page();
      if (route === "GET /api/sync") return job;
      if (route === "GET /api/diff") {
        const q = url.searchParams;
        return lineageDiff(project(q.get("project")), q.get("local") ?? "", q.get("upstream") ?? "");
      }
      throw new HttpError(404, "Not found.");
    }
    if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
    if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "Send JSON.");
    const body = await readJson(req);
    switch (url.pathname) {
      case "/api/sync": {
        if (job.running) throw new HttpError(409, "A sync is already running.");
        const targets = body.project ? [project(body.project)] : opts.projects;
        void sync(targets);
        return job;
      }
      case "/api/sources/add":
        addSource(project(body.project).config, { id: str(body.id), repo: str(body.repo), kind: str(body.kind) as SourceKind });
        return { ok: true };
      case "/api/sources/remove":
        return { ok: true, linksRemoved: removeSource(project(body.project).config, str(body.id)) };
      case "/api/lineage/add":
        addLineage(project(body.project).config, { local: str(body.local), upstream: str(body.upstream), commit: str(body.commit), note: str(body.note) });
        return { ok: true };
      case "/api/lineage/remove":
        removeLineage(project(body.project).config, { local: str(body.local), upstream: str(body.upstream) });
        return { ok: true };
      case "/api/lineage/reviewed": {
        const p = project(body.project);
        const ref = { local: str(body.local), upstream: str(body.upstream) };
        const link = projectView(p).data?.lineage.find((l) => l.local === ref.local && l.upstream === ref.upstream);
        if (!link) throw new HttpError(404, "No such borrowed-from link.");
        markReviewed(p.config, ref, link.upstreamHead ?? "");
        return { ok: true, commit: link.upstreamHead };
      }
      default:
        throw new HttpError(404, "Not found.");
    }
  }

  function allowed(req: IncomingMessage): boolean {
    // DNS-rebinding guard: only answer to the loopback names this server was opened on.
    const hostOk = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(String(req.headers.host ?? ""));
    const origin = req.headers.origin;
    const originOk = !origin || [`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`].includes(origin);
    return hostOk && originOk;
  }

  function tokenOk(req: IncomingMessage): boolean {
    const got = Buffer.from(String(req.headers["x-upriver-token"] ?? ""));
    const want = Buffer.from(apiToken);
    return got.length === want.length && timingSafeEqual(got, want);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!allowed(req)) return send(res, 403, { error: "Forbidden host or origin." });
    if (url.pathname === "/" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY" });
      res.end(renderPage(page()));
      return;
    }
    if (!url.pathname.startsWith("/api/")) return send(res, 404, { error: "Not found." });
    if (!tokenOk(req)) return send(res, 401, { error: "Missing or wrong API token. Reload the page." });
    try {
      send(res, 200, await api(req, url));
    } catch (err) {
      if (err instanceof HttpError) send(res, err.status, { error: err.message });
      else if (err instanceof EditError) send(res, 400, { error: err.message });
      else send(res, 500, { error: git.redact((err as Error).message) });
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => send(res, 500, { error: git.redact(String(err)) }));
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(opts.port ?? 0, host, () => { server.off("error", fail); ok(); });
  });
  port = (server.address() as AddressInfo).port;
  return {
    server,
    apiToken,
    url: `http://${host.includes(":") ? `[${host}]` : host}:${port}/`,
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "Request too large.");
    chunks.push(c as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch { /* fall through */ }
  throw new HttpError(400, "Invalid JSON.");
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}
