# upriver

Watch the AI resources you own and the ones you borrowed ideas from (Claude Code / Cursor plugins, skills, agents, commands, hooks, MCP configs, APM manifests). upriver tells you **which resource changed**, even when nobody cut a release, and flags changes to upstream resources you adapted.

It does not install anything. Claude Code and Cursor marketplaces, Microsoft APM and JFrog already do that; upriver is the awareness layer above them.

## What it does today (prototype)

- **Sources**: a YAML list of git repos, each `owned` (you publish it) or `watched` (an upstream you borrow from). Public or private (token), GitHub or any git host.
- **Discovery**: indexes resources by their manifest files: `.claude-plugin/` and `.cursor-plugin/` `plugin.json` / `marketplace.json`, `SKILL.md` directories, `agents/*.md`, `commands/*.md`, `hooks.json`, `rules/*.mdc`, `.mcp.json`, `server.json`, `apm.yml`.
- **Change detection without releases**: new GitHub release, new tag, manifest `version` bump, or a content-hash change on any tracked resource. It also flags **version drift**: a manifest version ahead of the latest tag (shipped without tagging).
- **Lineage ("borrowed from")**: declare it in `upriver.yml` or as `borrowed_from: <source>:<path>` in a skill or agent frontmatter. Changes to those upstream resources go to the top of the digest under *Needs your attention*.
- **AI summaries** (optional): with `ANTHROPIC_API_KEY`, each changed resource gets a one or two sentence summary of its diff, plus a "worth pulling in?" note for borrowed ones.
- **Digest**: Markdown file always; a GitHub issue and/or Slack message when something changed.

Example (craftflow v1.47.0 → HEAD and cc10x v12.8.0 → HEAD):

```
## Needs your attention
- **cc10x** Skill "cc10x-router" changed (14 files) → you borrowed this in `craftflow:plugins/craftflow/skills/craftflow-router`

## Owned
### craftflow
- ⬆️ Plugin "craftflow" 1.47.0 → 1.49.0
- ✨ New agent "qa-executor"
- ✏️ Skill "craftflow-router" changed (8 files)
...
```

## Use it with a coding agent

Tell your agent, in the repo that holds your skills, agents or plugins:

```text
Set up upriver (https://github.com/aicraft-sdk/upriver) in this repo, following docs/agents/setup.md there.
```

Then ask things like "track that skills/router was borrowed from romiluz13/cc10x", "what changed upstream?" or "post the digest to Slack every day". The agent guides are in [docs/agents/](docs/agents/README.md) and work with any agent that reads Markdown. Claude Code users can install them as skills:

```text
/plugin marketplace add aicraft-sdk/upriver
/plugin install upriver@upriver
```

## Run it

Requires Node 22.18+ (runs TypeScript directly, no build step) and git.

```bash
npm ci
node src/cli.ts list                 # inventory of every source
node src/cli.ts scan --dry-run       # print the digest, change nothing
node src/cli.ts scan                 # save state, write digest.md, notify
npm test
```

The first scan records a baseline; later scans report differences against `state/upriver-state.json`.

## Run it daily (GitHub Actions)

`.github/workflows/upriver.yml` runs every day at 06:00 UTC, posts the digest as an issue in this repo, and commits the updated state. Optional repository secrets:

| Secret | Why |
| --- | --- |
| `UPRIVER_GITHUB_TOKEN` | Read private sources (fine-grained token: Contents + Metadata read on those repos). Public repos need nothing. |
| `SLACK_WEBHOOK_URL` | Also post the digest to a Slack channel (incoming webhook). |
| `ANTHROPIC_API_KEY` | AI summaries of each change. |

## Local UI (`upriver ui`)

Run the dashboard on your own machine, per repo. Nothing is published: the page is served on `127.0.0.1`, and Sync runs the scan locally with your own git and GitHub token.

```bash
git clone https://github.com/aicraft-sdk/upriver && cd upriver && npm ci && npm link   # puts "upriver" on your PATH
cd ~/code/my-skills-repo
upriver ui                  # opens http://127.0.0.1:4477
```

Each repo keeps its own `upriver.yml`: the repo itself as an `owned` source (`repo: .` works), the upstreams it borrows from as `watched` sources, and one `lineage` entry per borrowed resource. If the repo has no `upriver.yml` yet, the UI starts empty and creates the file when you add the first source. State and the git cache live next to it (`state/`, `.upriver-cache/`).

What you can do in the UI. Every edit is written back to `upriver.yml`, which stays the source of truth (comments are kept):

- **Borrowed from**: one row per borrowed resource, grouped by upstream source, with whether the upstream changed since the commit you adopted.
  - **Diff** shows the upstream changes since that commit, read from the local git cache (works for private and non-GitHub repos too).
  - **Mark reviewed** pins the link to the upstream's current commit, so it shows as up to date until the upstream moves again.
  - **Add link** / **Remove** manage lineage entries. Links declared as `borrowed_from:` in a skill or agent's frontmatter show too; marking one reviewed adds a pinned entry for it.
- **Sources**: add or remove a source. Removing one also removes its lineage links.
- **Sync now**: scans every source of this repo and refreshes the page. It does not post issues or Slack messages; that stays with `upriver scan` and the daily Action.

**All your repos at once.** Register repos once, then open the cross-repo view, with a repo picker and an "All repos" view:

```bash
upriver workspace add ~/code/my-skills-repo
upriver workspace add ~/code/team-agents
upriver ui --all
```

The list is kept in `~/.upriver/workspace.yml` (set `UPRIVER_HOME` to move it). Each repo still keeps its own `upriver.yml`; there is no central server.

**Token.** Public repos need nothing. For private sources and a higher GitHub API limit, upriver uses `UPRIVER_GITHUB_TOKEN` or `GITHUB_TOKEN`, else the GitHub CLI's `gh auth token` if you are signed in. The token stays in the upriver process and is never sent to the page.

**Safety.** The server listens on 127.0.0.1 only, answers only to `127.0.0.1`/`localhost` host names (so another website cannot reach it through DNS rebinding), and every API call needs a random per-run token that only the served page has. The page runs no third-party code, and its Content-Security-Policy allows only its own script.

Options: `--dir <repo>` (default: current folder), `--port <n>` (default 4477, a free port is picked if it is busy), `--no-open` (print the URL instead of opening a browser), and `--no-summary` (skip AI summaries even when `ANTHROPIC_API_KEY` is set).

**Snapshot.** `upriver dashboard [--all] --out site/index.html` writes the same page as one read-only HTML file, for sharing or as a CI artifact.

## Configure

See `upriver.yml`, or edit it from `upriver ui`. Find resource paths for lineage with `node src/cli.ts list` (the UI suggests them in Add link after a Sync). Each scan also writes `state/upriver-history.json`: recent change events plus, for each lineage link, the upstream files changed since its pinned `commit`.

## Prototype defaults (open questions from the plan)

| Question | Default chosen | Revisit when |
| --- | --- | --- |
| Is craftflow private, does it tag? | It is in `aicraft-sdk`, tags releases (latest v1.49.0). upriver still hashes content so untagged changes are caught. | n/a |
| Upstreams on day one | cc10x only; add more in `upriver.yml`. | You list more |
| Where alerts land | GitHub issue in this repo (zero setup), Slack when a webhook secret is set, `digest.md` artifact always. | Slack/email/Claude Code session-start hook is preferred |
| Personal vs company | Personal-first, but multi-source, private-repo tokens and per-source filters work for a team today. | Phase 2 (team) |
| Self-hosted vs hosted | Local-first: `upriver ui` on each machine, per repo, plus the optional daily GitHub Action. No hosted page. | Team catalog (Phase 2) |
| APM for Cursor / custom apps | Out of prototype scope; discovery already indexes `apm.yml`. The update action will target Claude marketplaces + APM. | Act button (Phase 1) |

## Roadmap

- **Phase 0 (this)**: scheduled scan, digest, lineage, AI summaries.
- **Phase 1**: small service + dashboard (catalog, version timeline, "N versions behind"), GitHub webhooks for owned repos, one-click update PRs (marketplace entry, `apm.yml` pin, `borrowed_from` commit), instant alerts and per-source rules.
- **Phase 2/3**: team and company catalog (GitHub App for org repos, SSO), MCP Registry-shaped read API.

## Layout

```
src/cli.ts        CLI (scan, list, ui, workspace, dashboard)
src/server.ts     upriver ui: localhost server, Sync and edit API
src/edit.ts       edits to upriver.yml that keep comments
src/project.ts    per-repo paths, local repo sources, ~/.upriver workspace
src/history.ts    scan history and lineage drift (state/upriver-history.json)
src/dashboard.ts  dashboard data model and page (page in dashboard/)
src/scan.ts       one scan: snapshot sources, detect, summarize, build digest
src/git.ts        git CLI wrapper (shallow fetch, ls-tree, tags, diff)
src/discover.ts   resource discovery and hashing
src/detect.ts     snapshot diff → change events (pure)
src/digest.ts     events → Markdown + Slack (pure)
src/summarize.ts  optional Claude summaries
src/notify.ts     markdown file, Slack webhook, GitHub issue
```
