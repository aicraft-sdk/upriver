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
import { runScan } from "../src/scan.ts";
import type { Config, SourceConfig, SourceSnapshot, State } from "../src/types.ts";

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

    const config: Config = { sources: [{ id: "up", repo: upstream, kind: "watched" }], lineage: [{ local: "mine:skills/router", upstream: "up:skills/router" }], notify: {} };
    const cacheDir = join(tmp, "cache");
    const log = () => undefined;
    const first = await runScan(config, { version: 1, sources: {} } as State, { cacheDir, log });
    assert.deepEqual(first.digest.events.map((e) => e.kind), ["first-scan"]);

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
  });
});
