// Phase A (team-ready repo): owners, licenses, routing, policy check, review PRs, NOTICE.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { parseConfig } from "../src/config.ts";
import type { LineageStatus } from "../src/history.ts";
import { detectLicense, LICENSE_FILE } from "../src/license.ts";
import { matchesRoute } from "../src/notify.ts";
import { renderNotice } from "../src/notice.ts";
import { codeownersFor, parseCodeowners } from "../src/owners.ts";
import { checkPolicy, repoHost } from "../src/policy.ts";
import { applyDeclines, branchFor, markedHead, planReview, prBody, runReview } from "../src/review.ts";
import { runScan } from "../src/scan.ts";
import type { ChangeEvent, Config, LineageLink, SourceSnapshot, State } from "../src/types.ts";

const tmp = mkdtempSync(join(tmpdir(), "upriver-company-"));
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
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const MIT = "MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software ... without restriction, including";

describe("licenses", () => {
  test("detects common licenses from text and from a bare SPDX line", () => {
    assert.equal(detectLicense(MIT), "MIT");
    assert.equal(detectLicense("                                 Apache License\n                           Version 2.0, January 2004"), "Apache-2.0");
    assert.equal(detectLicense("mit\n"), "MIT");
    assert.equal(detectLicense("Redistribution and use in source and binary forms ... Neither the name of"), "BSD-3-Clause");
    assert.equal(detectLicense("All rights reserved."), undefined);
  });
  test("finds repo-root license files only", () => {
    for (const f of ["LICENSE", "LICENSE.md", "licence.txt", "COPYING", "LICENSE-MIT"]) assert.ok(LICENSE_FILE.test(f), f);
    for (const f of ["docs/LICENSE", "LICENSEmd", "MY-LICENSE"]) assert.ok(!LICENSE_FILE.test(f), f);
  });
});

describe("owners", () => {
  test("CODEOWNERS: last matching rule wins, dirs match everything under them, empty owners un-assign", () => {
    const rules = parseCodeowners(`# comment
*                       @org/everyone
agents/                 @agents-team   # any agents dir
/plugins/x/skills/      @skills-team
/plugins/x/skills/old
*.json                  @json
`);
    assert.deepEqual(codeownersFor(rules, "README.md"), ["@org/everyone"]);
    assert.deepEqual(codeownersFor(rules, "plugins/x/agents/a.md"), ["@agents-team"]);
    assert.deepEqual(codeownersFor(rules, "plugins/x/skills/router"), ["@skills-team"]);
    assert.deepEqual(codeownersFor(rules, "plugins/x/skills/router/SKILL.md"), ["@skills-team"]);
    assert.deepEqual(codeownersFor(rules, "plugins/x/skills/old"), []);
    assert.deepEqual(codeownersFor(rules, "plugins/x/.claude-plugin/plugin.json"), ["@json"]);
    assert.deepEqual(codeownersFor(rules, "src/skills/x"), ["@org/everyone"]); // anchored rule does not match deeper
  });
});

describe("config", () => {
  const base = "sources:\n  - { id: a, repo: o/a, kind: owned }\n";
  test("validates lineage kind, owners and routes", () => {
    assert.throws(() => parseConfig(`${base}lineage:\n  - { local: a:x, upstream: a:y, kind: stolen }\n`, "f"), /kind must be/);
    assert.throws(() => parseConfig(`${base}owners: "@me"\n`, "f"), /owners must be a list/);
    assert.throws(() => parseConfig(`${base}notify:\n  routes:\n    - { name: t }\n`, "f"), /slackWebhookEnv or githubIssueRepo/);
    const ok = parseConfig(`${base}owners: ["@me"]\npolicy: { requirePinned: true }\nreview: { repo: o/a }\n`, "f");
    assert.deepEqual([ok.owners, ok.policy, ok.review], [["@me"], { requirePinned: true }, { repo: "o/a" }]);
  });
});

describe("notification routes", () => {
  const e = (extra: Partial<ChangeEvent>) => ({ sourceId: "up", sourceKind: "watched", kind: "changed", summary: "", ...extra }) as ChangeEvent;
  test("an event matches only when every criterion the route sets matches", () => {
    assert.ok(matchesRoute(e({ owners: ["@Org/Platform"] }), { owners: ["org/platform"], slackWebhookEnv: "X" }));
    assert.ok(!matchesRoute(e({ owners: ["@other"] }), { owners: ["@org/platform"], slackWebhookEnv: "X" }));
    assert.ok(!matchesRoute(e({}), { borrowedOnly: true, slackWebhookEnv: "X" }));
    assert.ok(matchesRoute(e({ borrowedBy: ["mine:x"] }), { borrowedOnly: true, sources: ["up"], kinds: ["changed"], slackWebhookEnv: "X" }));
    assert.ok(!matchesRoute(e({ kind: "first-scan" }), { slackWebhookEnv: "X" }));
  });
});

describe("scan with licenses, owners and declines", () => {
  test("records license and CODEOWNERS, routes owners, counts drift from a decline", async () => {
    const up = join(tmp, "up");
    const mine = join(tmp, "mine");
    for (const d of [up, mine]) { mkdirSync(d); sh(d, "init", "-q", "-b", "main"); }
    write(up, { LICENSE: MIT, "skills/router/SKILL.md": "---\nname: router\n---\nv1" });
    commit(up, "init");
    const adopted = sh(up, "rev-parse", "HEAD");
    write(mine, { ".github/CODEOWNERS": "skills/ @skills-team\n", "skills/router/SKILL.md": "---\nname: my-router\n---\nmine" });
    commit(mine, "init");

    const link: LineageLink = { local: "mine:skills/router", upstream: "up:skills/router", commit: adopted, kind: "copied" };
    const config: Config = {
      sources: [{ id: "mine", repo: mine, kind: "owned" }, { id: "up", repo: up, kind: "watched" }],
      lineage: [link],
      notify: {},
    };
    const cacheDir = join(tmp, "cache");
    const log = () => undefined;
    const t0 = new Date("2026-12-01T00:00:00Z");
    const first = await runScan(config, { version: 1, sources: {} } as State, { cacheDir, log, now: t0 });
    assert.equal(first.state.sources.up.license, "MIT");
    assert.equal(first.state.sources.mine.license, "none");
    assert.deepEqual(first.state.sources.mine.codeowners, [["skills/", ["@skills-team"]]]);

    write(up, { LICENSE: "Copyright Example. All rights reserved.", "skills/router/SKILL.md": "---\nname: router\n---\nv2" });
    commit(up, "relicense and change");
    const t1 = new Date("2026-12-02T00:00:00Z");
    const second = await runScan(config, first.state, { cacheDir, log, now: t1, previousLineage: first.lineage });
    const lic = second.digest.events.find((x) => x.kind === "license-change")!;
    assert.deepEqual([lic.from, lic.to, lic.borrowedBy, lic.owners], ["MIT", "unknown", ["mine:skills/router"], ["@skills-team"]]);
    assert.deepEqual(second.digest.events.find((x) => x.kind === "changed")!.owners, ["@skills-team"]);
    assert.equal(second.lineage[0].driftSince, t1.toISOString());

    const t2 = new Date("2026-12-20T00:00:00Z");
    const third = await runScan(config, second.state, { cacheDir, log, now: t2, previousLineage: second.lineage });
    assert.equal(third.lineage[0].driftSince, t1.toISOString(), "drift date carries forward");
    const findings = checkPolicy({ ...config, policy: { maxReviewDays: 7, allowedLicenses: ["MIT"] } }, third.state.sources, third.lineage, t2);
    assert.deepEqual(findings.map((f) => `${f.severity}:${f.rule}`).sort(), ["error:license", "error:review-overdue"]);

    const declinedConfig: Config = { ...config, lineage: [{ ...link, declined: third.lineage[0].upstreamHead }] };
    const fourth = await runScan(declinedConfig, third.state, { cacheDir, log, now: t2, previousLineage: third.lineage });
    assert.deepEqual(fourth.lineage[0].changedFiles, [], "a decline at the upstream head means nothing to review");
  });
});

describe("policy", () => {
  const snap = (id: string, license?: string): SourceSnapshot => ({ sourceId: id, repo: id, commit: SHA_A, scannedAt: "", tags: [], releases: [], resources: {}, license });
  test("hosts, owners, pins and licenses", () => {
    assert.equal(repoHost("o/n"), "github.com");
    assert.equal(repoHost("git@gitlab.com:o/n.git"), "gitlab.com");
    assert.equal(repoHost("/home/me/repo"), undefined);
    const config: Config = {
      sources: [
        { id: "mine", repo: "acme/mine", kind: "owned" },
        { id: "gl", repo: "https://gitlab.com/x/y.git", kind: "watched" },
        { id: "gh", repo: "stranger/skills", kind: "watched" },
      ],
      lineage: [
        { local: "mine:a", upstream: "gh:a", kind: "inspired" },
        { local: "mine:b", upstream: "gh:b", commit: SHA_A, owners: ["@b"] },
      ],
      notify: {},
      policy: { allowedHosts: ["github.com"], allowedOwners: ["acme"], allowedLicenses: ["MIT"], requirePinned: true, requireOwners: true },
    };
    const snaps = { mine: snap("mine", "MIT"), gl: snap("gl", "MIT"), gh: snap("gh", "GPL-3.0") };
    const got = checkPolicy(config, snaps, [], new Date()).map((f) => `${f.severity}:${f.rule}:${f.subject.split(" ")[0]}`).sort();
    assert.deepEqual(got, [
      "error:host:gl",
      "error:license:mine:b",
      "error:owner:gh",
      "error:unowned:mine",
      "error:unowned:mine:a",
      "error:unpinned:mine:a",
      "warning:license:mine:a",
    ]);
  });
});

describe("review PRs", () => {
  const link: LineageLink = { local: "mine:skills/router", upstream: "up:skills/router", commit: SHA_A, kind: "adapted" };
  const status: LineageStatus = { ...link, upstreamHead: SHA_B, checkedAt: "", changedFiles: ["skills/router/SKILL.md"] };
  const body = prBody(link, status, { owners: ["@me"], license: "MIT", diff: "", repoUrl: "https://github.com/o/up" });
  const pull = (n: number, state: string, merged: boolean, b = body) => ({ number: n, state, merged_at: merged ? "x" : null, body: b, html_url: "" });

  test("plans open, update, skip and decline from the PRs on the link's branch", () => {
    assert.equal(markedHead(body), SHA_B);
    assert.match(body, /compare\/a{40}\.\.\.b{40}/);
    assert.equal(planReview(link, status, []).kind, "open");
    assert.equal(planReview(link, status, [pull(3, "open", false)]).kind, "skip");
    assert.deepEqual(planReview(link, status, [pull(3, "open", false, "old")]), { kind: "update", link, head: SHA_B, pr: 3 });
    assert.deepEqual(planReview(link, status, [pull(4, "closed", false)]), { kind: "decline", link, head: SHA_B, pr: 4 });
    assert.equal(planReview(link, status, [pull(5, "closed", true)]).kind, "skip");
    assert.equal(planReview(link, { ...status, changedFiles: [] }, []).kind, "skip");
    assert.match(branchFor(link), /^upriver\/review\/router-[0-9a-f]{10}$/);
  });

  test("a decline is written into upriver.yml, keeping comments", () => {
    const text = `sources:\n  - { id: mine, repo: o/mine, kind: owned }\n  - { id: up, repo: o/up, kind: watched }\nlineage:\n  # adopted in June\n  - local: mine:skills/router\n    upstream: up:skills/router\n    commit: ${SHA_A}\n`;
    const out = applyDeclines(text, "upriver.yml", [{ link, head: SHA_B }]);
    assert.match(out, /# adopted in June/);
    assert.match(out, new RegExp(`commit: ${SHA_A}\\n    declined: ${SHA_B}`));
  });

  test("opens a PR on a fake GitHub: branch, pinned upriver.yml, PR, label, owners as reviewers", async () => {
    const calls: string[] = [];
    let pushed = "";
    const yml = `sources:\n  - { id: mine, repo: o/mine, kind: owned, owners: ["@alice", "@o/team"] }\n  - { id: up, repo: o/up, kind: watched }\nlineage:\n  - { local: mine:skills/router, upstream: up:skills/router, commit: ${SHA_A} }\n`;
    const srv = createServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        calls.push(`${req.method} ${req.url!.split("?")[0]}`);
        const send = (code: number, v: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
        const u = req.url!;
        if (u.includes("/pulls?")) return send(200, []);
        if (u === "/repos/o/mine") return send(200, { default_branch: "main" });
        if (u.includes("/git/ref/heads/main")) return send(200, { object: { sha: "c".repeat(40) } });
        if (u.includes("/contents/") && req.method === "GET") return send(200, { content: Buffer.from(yml).toString("base64"), sha: "f1" });
        if (u.includes("/contents/")) { pushed = Buffer.from(JSON.parse(data).content, "base64").toString(); return send(200, {}); }
        if (u.endsWith("/git/refs")) return send(201, { ref: "x" });
        if (u.endsWith("/pulls")) return send(201, { number: 9 });
        if (u.endsWith("/requested_reviewers")) { calls.push(data); return send(201, {}); }
        return send(200, {});
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    try {
      const config = parseConfig(yml, "upriver.yml");
      const result = await runReview(config, {}, [status], {
        repo: "o/mine", token: "t", configPath: "upriver.yml", cacheDir: join(tmp, "none"), dryRun: false, summarize: false,
        log: () => undefined, apiBase: `http://127.0.0.1:${port}`,
      });
      assert.equal(result.actions[0].kind, "open");
      assert.match(pushed, new RegExp(`commit: ${SHA_B}`));
      assert.deepEqual(calls.filter((c) => c.startsWith("POST") || c.startsWith("PUT")), [
        "POST /repos/o/mine/git/refs", "PUT /repos/o/mine/contents/upriver.yml", "POST /repos/o/mine/pulls",
        "POST /repos/o/mine/issues/9/labels", "POST /repos/o/mine/pulls/9/requested_reviewers",
      ]);
      assert.deepEqual(JSON.parse(calls.at(-1)!), { reviewers: ["alice"], team_reviewers: ["team"] });
    } finally {
      srv.close();
    }
  });
});

describe("notice", () => {
  test("groups borrowed resources by upstream with license and how they were taken", () => {
    const config: Config = {
      sources: [{ id: "mine", repo: "o/mine", kind: "owned" }, { id: "up", repo: "o/up", kind: "watched" }],
      lineage: [{ local: "mine:a", upstream: "up:x", commit: SHA_A, kind: "inspired", note: "ideas | only" }],
      notify: {},
    };
    const text = renderNotice(config, { up: { sourceId: "up", repo: "o/up", commit: SHA_A, scannedAt: "", tags: [], releases: [], resources: {}, license: "MIT" } });
    assert.match(text, /## \[o\/up\]\(https:\/\/github.com\/o\/up\)\n\nLicense: MIT/);
    assert.match(text, /\| `a` \| `x` \| ideas only: ideas \\\| only \| \[aaaaaaa\]/);
  });
});
