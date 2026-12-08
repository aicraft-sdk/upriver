import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { detectChanges } from "../src/detect.ts";
import { buildDigest } from "../src/digest.ts";
import { discoverResources, parseFrontmatter } from "../src/discover.ts";
import { compareSemver, redact, repoUrl } from "../src/git.ts";
import { buildDashboardData, renderDashboard } from "../src/dashboard.ts";
import { MAX_SCANS, recordScan, type History } from "../src/history.ts";
import { runScan } from "../src/scan.ts";
import type { ChangeEvent, Config, SourceConfig, SourceSnapshot, State } from "../src/types.ts";

const tmp = mkdtempSync(join(tmpdir(), "upriver-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

function write(root: string, files: Record<string, string>) {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
}
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
function commit(repo: string, msg: string) {
  sh(repo, "add", "-A");
  sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", msg);
}

describe("git helpers", () => {
  test("repoUrl adds token only for github https", () => {
    assert.equal(repoUrl("a/b"), "https://github.com/a/b.git");
    assert.equal(repoUrl("a/b", "tok"), "https://x-access-token:tok@github.com/a/b.git");
    assert.equal(repoUrl("https://gitlab.com/a/b.git", "tok"), "https://gitlab.com/a/b.git");
    assert.equal(redact("https://x-access-token:secret@github.com/a"), "https://x-access-token:***@github.com/a");
  });
  test("compareSemver orders versions numerically", () => {
    const sorted = ["v1.10.0", "v1.9.0", "1.2.0-rc.1", "1.2.0", "latest"].sort(compareSemver);
    assert.deepEqual(sorted, ["latest", "1.2.0-rc.1", "1.2.0", "v1.9.0", "v1.10.0"]);
  });
});

describe("discover", () => {
  test("finds plugins, skills, agents and reads frontmatter", async () => {
    const content: Record<string, string> = {
      "p/.claude-plugin/plugin.json": JSON.stringify({ name: "p", version: "1.2.3" }),
      "p/skills/x/SKILL.md": "---\nname: x-skill\ndescription: does x\nborrowed_from: up:skills/y\n---\nbody",
      "p/skills/x/refs/a.md": "a",
      "p/agents/rev.md": "---\nname: reviewer\n---\n",
      "node_modules/z/SKILL.md": "ignored",
      "README.md": "not a resource",
    };
    const files = Object.keys(content).map((path, i) => ({ path, sha: `sha${i}` }));
    const res = await discoverResources(files, async (p) => content[p]);
    assert.deepEqual(res.map((r) => r.key), ["agent:p/agents/rev.md", "plugin:p/.claude-plugin/plugin.json", "skill:p/skills/x"]);
    const skill = res.find((r) => r.type === "skill")!;
    assert.equal(skill.name, "x-skill");
    assert.equal(skill.borrowedFrom, "up:skills/y");
    assert.deepEqual(skill.files, ["p/skills/x/SKILL.md", "p/skills/x/refs/a.md"]);
    assert.equal(res.find((r) => r.type === "plugin")!.path, "p");
  });
  test("bad frontmatter does not throw", () => {
    assert.deepEqual(parseFrontmatter("---\n: [\n---\n"), {});
    assert.deepEqual(parseFrontmatter("no frontmatter"), {});
  });
});

const src: SourceConfig = { id: "up", repo: "o/up", kind: "watched" };
const snap = (resources: SourceSnapshot["resources"], tags: string[] = []): SourceSnapshot => ({
  sourceId: "up", repo: "o/up", commit: "c", scannedAt: "", tags, releases: [], resources,
});
const res = (key: string, path: string, hash: string, version?: string) => ({
  key, type: "skill" as const, path, name: path, version, hash, files: [`${path}/SKILL.md`], fileShas: { [`${path}/SKILL.md`]: hash },
});

describe("detect", () => {
  test("reports changes, lineage and untagged versions", () => {
    const prev = snap({ "skill:s/a": res("skill:s/a", "s/a", "1"), "skill:s/gone": res("skill:s/gone", "s/gone", "1") }, ["v1.0.0"]);
    const next = snap({
      "skill:s/a": res("skill:s/a", "s/a", "2"),
      "skill:s/new": res("skill:s/new", "s/new", "1"),
      "plugin:p": { ...res("plugin:p", "p", "1", "1.1.0"), type: "plugin" },
    }, ["v1.0.0"]);
    const events = detectChanges(src, prev, next, [{ local: "mine:skills/a", upstream: "up:s/a" }]);
    const byKind = Object.fromEntries(events.map((e) => [`${e.kind}:${e.resourceKey ?? ""}`, e]));
    assert.ok(byKind["version-drift:"], "manifest 1.1.0 > tag v1.0.0 is flagged");
    assert.deepEqual(byKind["changed:skill:s/a"].borrowedBy, ["mine:skills/a"]);
    assert.ok(byKind["added:skill:s/new"]);
    assert.ok(byKind["removed:skill:s/gone"]);
    assert.equal(byKind["added:plugin:p"].summary, 'New plugin "p" v1.1.0');
  });
  test("drift is reported once per manifest version", () => {
    const s = snap({ "plugin:p": { ...res("plugin:p", "p", "1", "2.0.0"), type: "plugin" } }, ["v1.0.0"]);
    assert.equal(detectChanges(src, s, s, []).length, 0);
  });
  test("only filter limits resource types", () => {
    const events = detectChanges({ ...src, only: ["agent"] }, snap({}), snap({ "skill:s/a": res("skill:s/a", "s/a", "1") }), []);
    assert.equal(events.length, 0);
  });
});

describe("digest", () => {
  test("renders markdown and slack from the same model", () => {
    const events = detectChanges(src, snap({ "skill:s/a": res("skill:s/a", "s/a", "1") }), snap({ "skill:s/a": res("skill:s/a", "s/a", "2") }), [
      { local: "mine:x", upstream: "up:s/a" },
    ]);
    const d = buildDigest(events, { generatedAt: "2026-12-07T06:00:00Z", repoUrlOf: () => "https://github.com/o/up", aiSummaries: new Map([[events[0], "Adds a step."]]) });
    assert.match(d.markdown, /^# upriver digest — 2026-12-07/);
    assert.match(d.markdown, /## Needs your attention/);
    assert.match(d.markdown, /### \[up\]\(https:\/\/github.com\/o\/up\)/);
    assert.match(d.markdown, / {2}- Adds a step\./);
    assert.match(d.slackText, /\*<https:\/\/github.com\/o\/up\|up>\*/);
    assert.doesNotMatch(d.slackText, /^#/m);
  });
});

describe("scan end to end on local git repos", () => {
  test("baseline, then detects untagged change in a borrowed skill", async () => {
    const upstream = join(tmp, "upstream");
    mkdirSync(upstream);
    sh(upstream, "init", "-q", "-b", "main");
    write(upstream, {
      ".claude-plugin/plugin.json": JSON.stringify({ name: "up", version: "1.0.0" }),
      "skills/router/SKILL.md": "---\nname: router\n---\nv1",
    });
    commit(upstream, "init");
    sh(upstream, "tag", "v1.0.0");
    const adopted = sh(upstream, "rev-parse", "HEAD");

    const config: Config = {
      sources: [{ id: "up", repo: upstream, kind: "watched" }],
      lineage: [{ local: "mine:skills/router", upstream: "up:skills/router", commit: adopted }, { local: "mine:other", upstream: "up:.claude-plugin" }],
      notify: {},
    };
    const cacheDir = join(tmp, "cache");
    const log = () => undefined;
    const first = await runScan(config, { version: 1, sources: {} } as State, { cacheDir, log });
    assert.deepEqual(first.digest.events.map((e) => e.kind), ["first-scan"]);
    assert.deepEqual(first.lineage.map((l) => l.changedFiles), [[], null]);

    write(upstream, {
      ".claude-plugin/plugin.json": JSON.stringify({ name: "up", version: "1.1.0" }),
      "skills/router/SKILL.md": "---\nname: router\n---\nv2 with a new step",
    });
    commit(upstream, "untagged release");
    const second = await runScan(config, first.state, { cacheDir, log });
    const kinds = second.digest.events.map((e) => `${e.kind}:${e.resourceKey ?? ""}`).sort();
    assert.deepEqual(kinds, ["changed:skill:skills/router", "version-bump:plugin:.claude-plugin/plugin.json", "version-drift:"]);
    assert.match(second.digest.markdown, /you borrowed this in `mine:skills\/router`/);
    assert.match(second.digest.markdown, /Manifest says 1\.1\.0 but latest tag is v1\.0\.0/);
    assert.deepEqual(second.lineage[0].changedFiles, ["skills/router/SKILL.md"]);
    assert.equal(second.lineage[0].upstreamHead, sh(upstream, "rev-parse", "HEAD"));
    assert.equal(second.lineage[1].changedFiles, null); // no pinned commit: unknown
  });
});

describe("history and dashboard", () => {
  const ev = (kind: string) => ({ sourceId: "up", sourceKind: "watched", kind, summary: kind }) as ChangeEvent;

  test("recordScan keeps newest first, drops baseline events and caps the length", () => {
    let h: History = { version: 1, lineage: [], scans: [] };
    for (let i = 0; i < MAX_SCANS + 5; i++) h = recordScan(h, { at: String(i), events: [ev("first-scan"), ev("changed")], errors: [] }, []);
    assert.equal(h.scans.length, MAX_SCANS);
    assert.equal(h.scans[0].at, String(MAX_SCANS + 4));
    assert.deepEqual(h.scans[0].events.map((e) => e.kind), ["changed"]);
  });

  const state: State = {
    version: 1,
    sources: {
      mine: { ...snap({ "skill:s/x": res("skill:s/x", "s/x", "1") }), sourceId: "mine", repo: "o/mine" },
      up: { ...snap({ "skill:a:b": res("skill:a:b", "a:b", "1"), "skill:s/y": res("skill:s/y", "s/y", "1") }), sourceId: "up", repo: "o/up", commit: "head" },
    },
  };
  const config: Config = {
    sources: [{ id: "mine", repo: "o/mine", kind: "owned" }, { id: "up", repo: "o/up", kind: "watched" }],
    lineage: [],
    notify: {},
  };
  const opts = { repo: "o/upriver", workflowFile: "upriver.yml", branch: "main", generatedAt: "2026-12-08T00:00:00Z" };

  test("lineage status: changed first, paths with colons, missing upstreams", () => {
    const history: History = {
      version: 1,
      scans: [{ at: "t", events: [], errors: [{ sourceId: "up", error: "boom" }] }],
      lineage: [
        { local: "mine:s/x", upstream: "up:s/y", commit: "old", upstreamHead: "head", checkedAt: "t", changedFiles: [] },
        { local: "mine:s/x", upstream: "up:a:b", commit: "old", upstreamHead: "head", checkedAt: "t", changedFiles: ["a:b/SKILL.md"] },
        { local: "mine:s/x", upstream: "up:gone", checkedAt: "t", changedFiles: null },
      ],
    };
    const d = buildDashboardData(config, state, history, opts);
    assert.deepEqual(d.lineage.map((l) => l.status), ["changed", "missing", "in-sync"]);
    assert.equal(d.lineage[0].upstreamName, "a:b");
    assert.equal(d.lineage[0].compareUrl, "https://github.com/o/up/compare/old...head");
    assert.equal(d.sources[1].error, "boom");
    assert.equal(d.sources[0].url, "https://github.com/o/mine");
  });

  test("renderDashboard embeds data that cannot break out of its script tag", () => {
    const evil: History = { version: 1, lineage: [], scans: [{ at: "t", events: [{ ...ev("changed"), summary: "</script><script>alert(1)</script>" }], errors: [] }] };
    const html = renderDashboard(buildDashboardData(config, state, evil, opts));
    assert.equal(html.split("</script>").length - 1, 2); // only the data block and the app script close
    assert.match(html, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.doesNotMatch(html, /\/\*(STYLE|DATA|APP)\*\/|%APP_HASH%/);
    const data = JSON.parse(html.match(/<script id="upriver-data" type="application\/json">(.*?)<\/script>/s)![1]);
    assert.equal(data.scans[0].events[0].summary, "</script><script>alert(1)</script>");
  });
});
