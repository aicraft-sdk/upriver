#!/usr/bin/env node
// upriver CLI: scan | list
import { parseArgs } from "node:util";
import { loadConfig, loadState, saveState } from "./config.ts";
import { deliver } from "./notify.ts";
import { runScan, snapshotSource } from "./scan.ts";

const HELP = `upriver: watch the AI resources you own and borrow from

Usage:
  upriver scan [--config upriver.yml] [--state state/upriver-state.json] [--cache .upriver-cache]
               [--dry-run] [--no-summary] [--notify-empty]
  upriver list [--config upriver.yml] [--source <id>]

Environment:
  UPRIVER_GITHUB_TOKEN / GITHUB_TOKEN   read private repos, releases API, digest issues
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
    "dry-run": { type: "boolean", default: false },
    "no-summary": { type: "boolean", default: false },
    "notify-empty": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

const log = (m: string) => process.stderr.write(`${m}\n`);
const token = process.env.UPRIVER_GITHUB_TOKEN || process.env.GITHUB_TOKEN || undefined;

async function scan(): Promise<number> {
  const config = loadConfig(values.config!);
  const state = loadState(values.state!);
  const result = await runScan(config, state, { cacheDir: values.cache!, token, log, summarize: !values["no-summary"] });
  process.stdout.write(result.digest.markdown);
  if (values["dry-run"]) {
    log("dry run: state and notifications skipped");
  } else {
    saveState(values.state!, result.state);
    for (const r of await deliver(result.digest, config.notify, { quietIfEmpty: !values["notify-empty"] })) {
      log(`${r.ok ? "sent" : "FAILED"} ${r.channel}: ${r.detail}`);
    }
  }
  // Fail the run only when every source failed, so one broken upstream does not hide the rest.
  return result.errors.length && result.errors.length === config.sources.length ? 1 : 0;
}

async function list(): Promise<number> {
  const config = loadConfig(values.config!);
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

const command = positionals[0];
if (values.help || !command) {
  process.stdout.write(HELP);
  process.exit(command || values.help ? 0 : 1);
}
const run = command === "scan" ? scan : command === "list" ? list : undefined;
if (!run) {
  log(`unknown command "${command}"\n\n${HELP}`);
  process.exit(1);
}
run().then((code) => process.exit(code), (err: Error) => { log(`error: ${err.message}`); process.exit(1); });
