import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { detectChanges } from "../src/detect.ts";
import { buildDigest } from "../src/digest.ts";
import { discoverResources, parseFrontmatter } from "../src/discover.ts";
import { compareSemver, redact, repoUrl } from "../src/git.ts";
import { loadConfig } from "../src/config.ts";
import { buildDashboardData, renderPage, type PageData } from "../src/dashboard.ts";
import { addLineage, addSource, EditError, markReviewed, removeLineage, removeSource } from "../src/edit.ts";
import { MAX_SCANS, recordScan, type History } from "../src/history.ts";
import { addToWorkspace, projectAt, readWorkspace, removeFromWorkspace, resolveRepos, workspaceProjects } from "../src/project.ts";
import { runScan } from "../src/scan.ts";
import { startUi } from "../src/server.ts";
import type { ChangeEvent, Config, SourceConfig, SourceKind, SourceSnapshot, State } from "../src/types.ts";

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
      mine: { ...snap({ "skill:s/x": res("skill:s/x", "s/x", "1"), "skill:s/fm": { ...res("skill:s/fm", "s/fm", "1"), borrowedFrom: "up:s/y" } }), sourceId: "mine", repo: "o/mine" },
      up: { ...snap({ "skill:a:b": res("skill:a:b", "a:b", "1"), "skill:s/y": res("skill:s/y", "s/y", "1") }), sourceId: "up", repo: "o/up", commit: "head" },
    },
  };
  const links = [
    { local: "mine:s/x", upstream: "up:s/y", commit: "old" },
    { local: "mine:s/x", upstream: "up:a:b", commit: "old" },
    { local: "mine:s/x", upstream: "up:gone" },
  ];
  const config: Config = {
    sources: [{ id: "mine", repo: "o/mine", kind: "owned" }, { id: "up", repo: "o/up", kind: "watched" }],
    lineage: links,
    notify: {},
  };
  const history: History = {
    version: 1,
    scans: [{ at: "t", events: [], errors: [{ sourceId: "up", error: "boom" }] }],
    lineage: [
      { ...links[0], upstreamHead: "head", checkedAt: "t", changedFiles: [] },
      { ...links[1], upstreamHead: "head", checkedAt: "t", changedFiles: ["a:b/SKILL.md"] },
      { ...links[2], upstreamHead: "head", checkedAt: "t", changedFiles: null },
    ],
  };
  const opts = { generatedAt: "2026-12-08T00:00:00Z" };

  test("lineage status: changed first, paths with colons, missing upstreams, frontmatter links", () => {
    const d = buildDashboardData(config, state, history, opts);
    assert.deepEqual(d.lineage.map((l) => `${l.status}:${l.origin}`), ["changed:config", "missing:config", "unknown:frontmatter", "in-sync:config"]);
    assert.equal(d.lineage[0].upstreamName, "a:b");
    assert.equal(d.lineage[0].compareUrl, "https://github.com/o/up/compare/old...head");
    assert.equal(d.lineage[2].local, "mine:s/fm");
    assert.equal(d.sources[1].error, "boom");
    assert.equal(d.sources[0].url, "https://github.com/o/mine");
    assert.equal(d.sources[0].resources, undefined);
    assert.deepEqual(buildDashboardData(config, state, history, { ...opts, includeResources: true }).sources[1].resources!.map((r) => r.path), ["a:b", "s/y"]);
  });

  test("upriver.yml decides which links exist; a link pinned to the upstream head is up to date", () => {
    const reviewed: Config = { ...config, lineage: [{ ...links[1], commit: "head" }, { local: "mine:s/new", upstream: "up:s/y", commit: "zzz" }] };
    const d = buildDashboardData(reviewed, state, history, opts);
    const status = Object.fromEntries(d.lineage.map((l) => [`${l.local}>${l.upstream}`, l.status]));
    assert.equal(status["mine:s/x>up:a:b"], "in-sync"); // marked reviewed since the last scan
    assert.equal(status["mine:s/new>up:s/y"], "unknown"); // added since the last scan
    assert.equal(status["mine:s/x>up:s/y"], undefined); // removed from upriver.yml
  });

  test("renderPage embeds data that cannot break out of its script tag", () => {
    const evil: History = { version: 1, lineage: [], scans: [{ at: "t", events: [{ ...ev("changed"), summary: "</script><script>alert(1)</script>" }], errors: [] }] };
    const page: PageData = { mode: "static", generatedAt: "t", projects: [{ id: "p", name: "p", data: buildDashboardData(config, state, evil, opts) }] };
    const html = renderPage(page);
    assert.equal(html.split("</script>").length - 1, 2); // only the data block and the app script close
    assert.match(html, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(html, /connect-src 'self';/);
    assert.doesNotMatch(html, /\/\*(STYLE|DATA|APP)\*\/|%APP_HASH%/);
    const data = JSON.parse(html.match(/<script id="upriver-data" type="application\/json">(.*?)<\/script>/s)![1]);
    assert.equal(data.projects[0].data.scans[0].events[0].summary, "</script><script>alert(1)</script>");
  });
});

describe("editing upriver.yml", () => {
  const yml = `# top comment
sources:
  - id: mine
    repo: o/mine
    kind: owned # keep me
  - id: up
    repo: o/up
    kind: watched

lineage:
  - local: mine:s/x
    upstream: up:s/y
    commit: 1111111
notify:
  markdownPath: digest.md
`;
  const fresh = () => {
    const f = join(mkdtempSync(join(tmp, "edit-")), "upriver.yml");
    writeFileSync(f, yml);
    return f;
  };

  test("add source keeps comments and refuses duplicates and bad ids", () => {
    const f = fresh();
    addSource(f, { id: "cc10x", repo: "romiluz13/cc10x", kind: "watched" });
    const text = readFileSync(f, "utf8");
    assert.match(text, /# top comment/);
    assert.match(text, /kind: owned # keep me/);
    assert.deepEqual(loadConfig(f).sources.map((s) => s.id), ["mine", "up", "cc10x"]);
    assert.throws(() => addSource(f, { id: "up", repo: "x/y", kind: "watched" }), EditError);
    assert.throws(() => addSource(f, { id: "bad id", repo: "x/y", kind: "watched" }), EditError);
    assert.throws(() => addSource(f, { id: "ok", repo: "x/y", kind: "nope" as SourceKind }), EditError);
  });

  test("removing a source removes its links; links can be added, reviewed and removed", () => {
    const f = fresh();
    addLineage(f, { local: "mine:s/z", upstream: "up:s/w", note: "idea" });
    assert.throws(() => addLineage(f, { local: "mine:s/z", upstream: "up:s/w" }), EditError);
    assert.throws(() => addLineage(f, { local: "no-colon", upstream: "up:s/w" }), EditError);
    markReviewed(f, { local: "mine:s/z", upstream: "up:s/w" }, "abcdef1234567");
    markReviewed(f, { local: "mine:fm", upstream: "up:s/y" }, "abcdef1234567"); // frontmatter-only link gets an entry
    let c = loadConfig(f);
    assert.deepEqual(c.lineage.map((l) => `${l.local}@${l.commit}`), ["mine:s/x@1111111", "mine:s/z@abcdef1234567", "mine:fm@abcdef1234567"]);
    removeLineage(f, { local: "mine:s/x", upstream: "up:s/y" });
    assert.equal(removeSource(f, "up"), 2);
    c = loadConfig(f, { allowEmpty: true });
    assert.deepEqual(c.sources.map((s) => s.id), ["mine"]);
    assert.deepEqual(c.lineage, []);
    assert.equal(c.notify.markdownPath, "digest.md");
  });

  test("creates upriver.yml on the first add", () => {
    const f = join(mkdtempSync(join(tmp, "edit-")), "upriver.yml");
    assert.deepEqual(loadConfig(f, { allowEmpty: true }).sources, []);
    addSource(f, { id: "me", repo: ".", kind: "owned" });
    addSource(f, { id: "up", repo: "o/up", kind: "watched" });
    assert.match(readFileSync(f, "utf8"), /sources:\n {2}- id: me\n/);
    assert.equal(loadConfig(f).sources.length, 2);
  });
});

describe("projects and workspace", () => {
  test("local repo paths resolve against the folder of upriver.yml", () => {
    const c = resolveRepos({ sources: [{ id: "a", repo: ".", kind: "owned" }, { id: "b", repo: "../x", kind: "watched" }, { id: "c", repo: "o/c", kind: "watched" }], lineage: [], notify: {} }, "/w/proj/upriver.yml");
    assert.deepEqual(c.sources.map((s) => s.repo), ["/w/proj", "/w/x", "o/c"]);
  });

  test("upriver list and scan accept repo: . like the ui does", () => {
    const repo = join(tmp, "cli-local");
    mkdirSync(repo);
    sh(repo, "init", "-q", "-b", "main");
    write(repo, {
      "skills/hello/SKILL.md": "---\nname: hello\n---\nhi",
      "upriver.yml": "sources:\n  - id: mine\n    repo: .\n    kind: owned\n",
    });
    commit(repo, "init");
    const cli = join(import.meta.dirname, "..", "src", "cli.ts");
    const out = execFileSync(process.execPath, [cli, "list"], { cwd: repo, stdio: "pipe" }).toString();
    assert.match(out, /skill\s+hello\s+skills\/hello/);
    const digest = execFileSync(process.execPath, [cli, "scan", "--dry-run", "--no-summary"], { cwd: repo, stdio: "pipe" }).toString();
    assert.match(digest, /Now tracking 1 resource/);
  });

  test("workspace add, list, remove and unique project ids", () => {
    process.env.UPRIVER_HOME = join(tmp, "home");
    try {
      assert.deepEqual(readWorkspace(), []);
      assert.equal(addToWorkspace("/a/skills"), true);
      assert.equal(addToWorkspace("/a/skills"), false);
      addToWorkspace("/b/skills");
      assert.deepEqual(workspaceProjects(readWorkspace()).map((p) => p.id), ["skills", "skills-2"]);
      assert.equal(removeFromWorkspace("/a/skills"), true);
      assert.deepEqual(readWorkspace(), ["/b/skills"]);
    } finally {
      delete process.env.UPRIVER_HOME;
    }
  });
});

describe("upriver ui server", () => {
  async function setup() {
    const root = mkdtempSync(join(tmp, "ui-"));
    const upstream = join(root, "upstream");
    mkdirSync(upstream);
    sh(upstream, "init", "-q", "-b", "main");
    write(upstream, { "skills/router/SKILL.md": "---\nname: router\n---\nv1" });
    commit(upstream, "init");
    const adopted = sh(upstream, "rev-parse", "HEAD");
    const proj = join(root, "proj");
    mkdirSync(proj);
    sh(proj, "init", "-q", "-b", "main");
    write(proj, { "skills/mine/SKILL.md": "---\nname: mine\n---\nmine" });
    commit(proj, "init");
    const p = projectAt(proj);
    const srv = await startUi({ projects: [p], port: 0 });
    const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = await fetch(new URL(path, srv.url), {
        method,
        headers: { "x-upriver-token": srv.apiToken, ...(body ? { "content-type": "application/json" } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, any> };
    };
    const waitSync = async () => {
      for (let i = 0; i < 200; i++) {
        const { body } = await call("GET", "/api/sync");
        if (!body.running) return body;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error("sync did not finish");
    };
    return { upstream, adopted, proj, p, srv, call, waitSync };
  }

  test("serves the page and refuses foreign hosts, origins and missing tokens", async () => {
    const { srv, call } = await setup();
    try {
      const page = await fetch(srv.url);
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.match(html, /"mode":"local"/);
      assert.ok(html.includes(srv.apiToken));
      assert.equal((await call("GET", "/api/data", undefined, { "x-upriver-token": "nope" })).status, 401);
      assert.equal((await call("POST", "/api/sources/add", { project: "proj" }, { origin: "https://evil.example" })).status, 403);
      const rebinding = await new Promise<number>((done) => {
        const u = new URL(srv.url);
        httpRequest({ host: u.hostname, port: u.port, path: "/", headers: { host: "evil.example" } }, (r) => { r.resume(); done(r.statusCode!); }).end();
      });
      assert.equal(rebinding, 403);
      const form = await fetch(new URL("/api/sync", srv.url), { method: "POST", headers: { "x-upriver-token": srv.apiToken, "content-type": "text/plain" }, body: "{}" });
      assert.equal(form.status, 415);
    } finally {
      await srv.close();
    }
  });

  test("add sources and a link, sync, see the upstream change, open the diff, mark it reviewed", async () => {
    const { upstream, adopted, proj, p, srv, call, waitSync } = await setup();
    try {
      const pid = p.id;
      assert.equal((await call("POST", "/api/sources/add", { project: pid, id: "me", repo: ".", kind: "owned" })).status, 200);
      assert.equal((await call("POST", "/api/sources/add", { project: pid, id: "up", repo: upstream, kind: "watched" })).status, 200);
      const dup = await call("POST", "/api/sources/add", { project: pid, id: "up", repo: upstream, kind: "watched" });
      assert.equal(dup.status, 400);
      assert.match(dup.body.error, /already exists/);
      assert.equal((await call("POST", "/api/lineage/add", { project: pid, local: "me:skills/mine", upstream: "up:skills/router", commit: adopted })).status, 200);
      assert.match(readFileSync(join(proj, "upriver.yml"), "utf8"), /upstream: up:skills\/router/);

      await call("POST", "/api/sync", { project: pid });
      const first = await waitSync();
      assert.deepEqual(first.errors, []);
      let data = (await call("GET", "/api/data")).body.projects[0].data;
      assert.equal(data.sources.find((s: any) => s.id === "me").resourceCount, 1);
      assert.equal(data.lineage[0].status, "in-sync");

      write(upstream, { "skills/router/SKILL.md": "---\nname: router\n---\nv2 adds a step" });
      commit(upstream, "change");
      await call("POST", "/api/sync", {});
      await waitSync();
      data = (await call("GET", "/api/data")).body.projects[0].data;
      assert.equal(data.lineage[0].status, "changed");
      assert.deepEqual(data.lineage[0].changedFiles, ["skills/router/SKILL.md"]);

      const q = `?project=${pid}&local=${encodeURIComponent("me:skills/mine")}&upstream=${encodeURIComponent("up:skills/router")}`;
      const diff = await call("GET", `/api/diff${q}`);
      assert.equal(diff.status, 200);
      assert.match(diff.body.diff, /\+v2 adds a step/);

      const reviewed = await call("POST", "/api/lineage/reviewed", { project: pid, local: "me:skills/mine", upstream: "up:skills/router" });
      assert.equal(reviewed.body.commit, sh(upstream, "rev-parse", "HEAD"));
      data = (await call("GET", "/api/data")).body.projects[0].data;
      assert.equal(data.lineage[0].status, "in-sync");
      assert.equal(loadConfig(join(proj, "upriver.yml")).lineage[0].commit, reviewed.body.commit);

      assert.equal((await call("POST", "/api/sources/remove", { project: pid, id: "up" })).body.linksRemoved, 1);
      assert.equal((await call("POST", "/api/sources/add", { project: "other", id: "x", repo: "o/x", kind: "owned" })).status, 404);
    } finally {
      await srv.close();
    }
  });
});
