#!/usr/bin/env node
// upriver CLI: scan | list | ui | workspace | dashboard
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, loadState, saveState } from "./config.ts";
import { renderPage } from "./dashboard.ts";
import { loadHistory, recordScan, saveHistory } from "./history.ts";
import { deliver } from "./notify.ts";
import { addToWorkspace, projectAt, projectView, readWorkspace, removeFromWorkspace, resolveRepos, workspaceProjects, type Project } from "./project.ts";
import { runScan, snapshotSource } from "./scan.ts";
import { startUi } from "./server.ts";

const HELP = `upriver: watch the AI resources you own and borrow from

Usage:
  upriver scan [--config upriver.yml] [--state state/upriver-state.json] [--cache .upriver-cache]
               [--dry-run] [--no-summary] [--notify-empty]
  upriver list [--config upriver.yml] [--source <id>]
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
    out: { type: "string", default: "site/index.html" },
    dir: { type: "string", default: "." },
    all: { type: "boolean", default: false },
    port: { type: "string", default: "4477" },
    "no-open": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    "no-summary": { type: "boolean", default: false },
    "notify-empty": { type: "boolean", default: false },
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
  const result = await runScan(config, state, { cacheDir: values.cache!, token, log, summarize: !values["no-summary"] });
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
  mkdirSync(dirname(values.out!), { recursive: true });
  writeFileSync(values.out!, renderPage({ mode: "static", generatedAt, projects }));
  log(`wrote ${values.out}`);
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
const commands: Record<string, () => Promise<number>> = { scan, list, ui, workspace, dashboard };
const run = Object.hasOwn(commands, command) ? commands[command] : undefined;
if (!run) {
  log(`unknown command "${command}"\n\n${HELP}`);
  process.exit(1);
}
run().then((code) => process.exit(code), (err: Error) => { log(`error: ${err.message}`); process.exit(1); });
