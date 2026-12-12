#!/usr/bin/env node
// upriver CLI: scan | list | check | review | notice | ui | workspace | dashboard
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, loadState, saveState } from "./config.ts";
import { renderPage } from "./dashboard.ts";
import { loadHistory, recordScan, saveHistory } from "./history.ts";
import { renderNotice } from "./notice.ts";
import { checkPolicy, formatFindings } from "./policy.ts";
import { applyDeclines, runReview } from "./review.ts";
import { deliver, deliverRoute, matchesRoute, routeName } from "./notify.ts";
import { addToWorkspace, projectAt, projectView, readWorkspace, removeFromWorkspace, resolveRepos, workspaceProjects, type Project } from "./project.ts";
import { runScan, snapshotSource } from "./scan.ts";
import { startUi } from "./server.ts";

const HELP = `upriver: watch the AI resources you own and borrow from

Usage:
  upriver scan [--config upriver.yml] [--state state/upriver-state.json] [--cache .upriver-cache]
               [--dry-run] [--no-summary] [--notify-empty]
  upriver list [--config upriver.yml] [--source <id>]
  upriver check [--offline] [--json]
               policy check for CI: exits 1 when a rule in the policy block of upriver.yml is broken
               (scans first; --offline uses the last saved scan instead)
  upriver review [--repo owner/name] [--dry-run]
               open or update one pull request per borrowed resource whose upstream moved, and record
               closed ones as declined in upriver.yml (uses the last saved scan)
  upriver notice [--source <ownedId>] [--out NOTICE.md]
               attribution file generated from lineage
  upriver ui [--dir .] [--all] [--port 4477] [--no-open]
               local dashboard: Sync, add/remove sources and borrowed-from links, mark updates reviewed
  upriver workspace add|remove [path] | list
               repos shown by "upriver ui --all" (kept in ~/.upriver/workspace.yml)
  upriver dashboard [--dir .] [--all] [--out site/index.html]
               write a read-only snapshot of the dashboard to one HTML file

Environment:
  UPRIVER_GITHUB_TOKEN / GITHUB_TOKEN   read private repos, releases API, digest issues
                                        (ui: falls back to "gh auth token" when neither is set)
  SLACK_WEBHOOK_URL                     post the digest to Slack
  ANTHROPIC_API_KEY                     add AI summaries of each change
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: "string", default: "upriver.yml" },
    state: { type: "string", default: "state/upriver-state.json" },
    cache: { type: "string", default: ".upriver-cache" },
    source: { type: "string" },
    history: { type: "string", default: "state/upriver-history.json" },
    out: { type: "string" },
    dir: { type: "string", default: "." },
    all: { type: "boolean", default: false },
    port: { type: "string", default: "4477" },
    "no-open": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    "no-summary": { type: "boolean", default: false },
    "notify-empty": { type: "boolean", default: false },
    offline: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    repo: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

const log = (m: string) => process.stderr.write(`${m}\n`);
const token = process.env.UPRIVER_GITHUB_TOKEN || process.env.GITHUB_TOKEN || undefined;

/** upriver.yml with local repo paths ("repo: .") resolved against the file's folder, as "upriver ui" does. */
const loadScanConfig = () => resolveRepos(loadConfig(values.config!), values.config!);

async function scan(): Promise<number> {
  const config = loadScanConfig();
  const state = loadState(values.state!);
  const previousLineage = loadHistory(values.history!).lineage;
  const result = await runScan(config, state, { cacheDir: values.cache!, token, log, summarize: !values["no-summary"], previousLineage });
  process.stdout.write(result.digest.markdown);
  if (values["dry-run"]) {
    log("dry run: state and notifications skipped");
  } else {
    saveState(values.state!, result.state);
    const rec = { at: new Date().toISOString(), events: result.digest.events, errors: result.errors };
    saveHistory(values.history!, recordScan(loadHistory(values.history!), rec, result.lineage));
    for (const r of await deliver(result.digest, config.notify, { quietIfEmpty: !values["notify-empty"] })) {
      log(`${r.ok ? "sent" : "FAILED"} ${r.channel}: ${r.detail}`);
    }
  }
  for (const [i, route] of (config.notify.routes ?? []).entries()) {
    const name = routeName(route, i);
    const events = result.digest.events.filter((e) => matchesRoute(e, route));
    if (!events.length) continue;
    if (values["dry-run"]) { log(`route "${name}": ${events.length} event(s) would be sent`); continue; }
    for (const r of await deliverRoute(result.digestOf(events, `upriver digest for ${name}`), route, name)) {
      log(`${r.ok ? "sent" : "FAILED"} ${r.channel}: ${r.detail}`);
    }
  }
  // Fail the run only when every source failed, so one broken upstream does not hide the rest.
  return result.errors.length && result.errors.length === config.sources.length ? 1 : 0;
}

async function list(): Promise<number> {
  const config = loadScanConfig();
  const sources = config.sources.filter((s) => !values.source || s.id === values.source);
  for (const source of sources) {
    const { snap } = await snapshotSource(source, { cacheDir: values.cache!, token, log });
    process.stdout.write(`\n${source.id} (${source.kind}) ${source.repo} @ ${snap.commit.slice(0, 7)}  latest tag: ${snap.tags[0] ?? "none"}\n`);
    for (const r of Object.values(snap.resources)) {
      const lineage = r.borrowedFrom ? `  ← ${r.borrowedFrom}` : "";
      process.stdout.write(`  ${r.type.padEnd(12)} ${r.name.padEnd(36)} ${(r.version ?? "").padEnd(10)} ${r.path}${lineage}\n`);
    }
  }
  return 0;
}

async function check(): Promise<number> {
  const config = loadScanConfig();
  let snaps = loadState(values.state!).sources;
  let lineage = loadHistory(values.history!).lineage;
  if (!values.offline) {
    const result = await runScan(config, loadState(values.state!), { cacheDir: values.cache!, token, log, summarize: false, previousLineage: lineage });
    snaps = result.state.sources;
    lineage = result.lineage;
  }
  const findings = checkPolicy(config, snaps, lineage, new Date());
  process.stdout.write(values.json ? `${JSON.stringify(findings, null, 2)}\n` : formatFindings(findings));
  return findings.some((f) => f.severity === "error") ? 1 : 0;
}

async function review(): Promise<number> {
  const config = loadScanConfig();
  const repo = values.repo ?? config.review?.repo ?? process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("no repo for review PRs: pass --repo owner/name or set review.repo in upriver.yml");
  const writeToken = process.env.GITHUB_TOKEN || process.env.UPRIVER_GITHUB_TOKEN;
  if (!writeToken) throw new Error("upriver review needs GITHUB_TOKEN (or UPRIVER_GITHUB_TOKEN) with contents and pull-requests write");
  const history = loadHistory(values.history!);
  if (!history.lineage.length) log("no saved lineage status: run upriver scan first");
  const result = await runReview(config, loadState(values.state!).sources, history.lineage, {
    repo, token: writeToken, configPath: config.review?.configPath ?? "upriver.yml", base: config.review?.base,
    cacheDir: values.cache!, dryRun: values["dry-run"]!, summarize: !values["no-summary"], log,
  });
  if (result.declined.length && !values["dry-run"]) {
    writeFileSync(values.config!, applyDeclines(readFileSync(values.config!, "utf8"), values.config!, result.declined));
    log(`recorded ${result.declined.length} decline(s) in ${values.config}`);
  }
  return 0;
}

async function notice(): Promise<number> {
  const text = renderNotice(loadScanConfig(), loadState(values.state!).sources, values.source);
  if (values.out) {
    writeFileSync(values.out, text);
    log(`wrote ${values.out}`);
  } else process.stdout.write(text);
  return 0;
}

/** The repos a ui/dashboard run covers: the workspace list with --all, else --dir. */
function selectedProjects(): Project[] {
  if (!values.all) {
    return [projectAt(values.dir!, { config: values.config, state: values.state, history: values.history, cache: values.cache })];
  }
  const dirs = readWorkspace();
  if (!dirs.length) throw new Error('the workspace is empty: add repos with "upriver workspace add <path>"');
  return workspaceProjects(dirs);
}

async function dashboard(): Promise<number> {
  const generatedAt = new Date().toISOString();
  const projects = selectedProjects().map((p) => projectView(p, generatedAt));
  const out = values.out ?? "site/index.html";
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, renderPage({ mode: "static", generatedAt, projects }));
  log(`wrote ${out}`);
  return 0;
}

/** The user's GitHub token: env first, then the GitHub CLI if it is installed and signed in. */
function localToken(): string | undefined {
  if (token) return token;
  try {
    return execFileSync("gh", ["auth", "token"], { stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).toString().trim() || undefined;
  } catch {
    return undefined;
  }
}

function openBrowser(url: string): void {
  const [cmd, args]: [string, string[]] = process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
  } catch { /* no browser: the URL is printed */ }
}

async function ui(): Promise<number> {
  const projects = selectedProjects();
  for (const p of projects) {
    if (!existsSync(p.config)) log(`${p.name}: no upriver.yml yet; it is created when you add the first source`);
  }
  const ghToken = localToken();
  if (!ghToken) log("no GitHub token (UPRIVER_GITHUB_TOKEN, GITHUB_TOKEN or gh auth): public repos only, lower API rate limit");
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`invalid --port ${values.port}`);
  const start = (p: number) => startUi({ projects, port: p, token: ghToken, summarize: !values["no-summary"], log });
  const srv = await start(port).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "EADDRINUSE") throw err;
    log(`port ${port} is busy, picking a free one`);
    return start(0);
  });
  log(`upriver ui: ${srv.url}  (${projects.length === 1 ? projects[0].dir : `${projects.length} repos`}; Ctrl+C to stop)`);
  if (!values["no-open"]) openBrowser(srv.url);
  await new Promise<void>((done) => {
    const stop = () => { srv.close().then(done); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

async function workspace(): Promise<number> {
  const [, action, path] = positionals;
  if (action === "list" || !action) {
    const dirs = readWorkspace();
    process.stdout.write(dirs.length ? `${dirs.join("\n")}\n` : 'empty: add repos with "upriver workspace add <path>"\n');
    return 0;
  }
  if (action === "add" || action === "remove") {
    const dir = resolve(path ?? ".");
    if (action === "add") {
      if (!existsSync(dir)) throw new Error(`${dir} does not exist`);
      log(addToWorkspace(dir) ? `added ${dir}` : `${dir} is already in the workspace`);
    } else {
      log(removeFromWorkspace(dir) ? `removed ${dir}` : `${dir} is not in the workspace`);
    }
    return 0;
  }
  throw new Error(`unknown workspace action "${action}" (add, remove or list)`);
}

const command = positionals[0];
if (values.help || !command) {
  process.stdout.write(HELP);
  process.exit(command || values.help ? 0 : 1);
}
const commands: Record<string, () => Promise<number>> = { scan, list, check, review, notice, ui, workspace, dashboard };
const run = Object.hasOwn(commands, command) ? commands[command] : undefined;
if (!run) {
  log(`unknown command "${command}"\n\n${HELP}`);
  process.exit(1);
}
run().then((code) => process.exit(code), (err: Error) => { log(`error: ${err.message}`); process.exit(1); });
