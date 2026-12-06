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

## Configure

See `upriver.yml`. Find resource paths for lineage with `node src/cli.ts list`.

## Prototype defaults (open questions from the plan)

| Question | Default chosen | Revisit when |
| --- | --- | --- |
| Is craftflow private, does it tag? | It is in `aicraft-sdk`, tags releases (latest v1.49.0). upriver still hashes content so untagged changes are caught. | n/a |
| Upstreams on day one | cc10x only; add more in `upriver.yml`. | You list more |
| Where alerts land | GitHub issue in this repo (zero setup), Slack when a webhook secret is set, `digest.md` artifact always. | Slack/email/Claude Code session-start hook is preferred |
| Personal vs company | Personal-first, but multi-source, private-repo tokens and per-source filters work for a team today. | Phase 2 (team) |
| Self-hosted vs hosted | Runs as a scheduled GitHub Action, no servers, state in git. | Phase 1 MVP service |
| APM for Cursor / custom apps | Out of prototype scope; discovery already indexes `apm.yml`. The update action will target Claude marketplaces + APM. | Act button (Phase 1) |

## Roadmap

- **Phase 0 (this)**: scheduled scan, digest, lineage, AI summaries.
- **Phase 1**: small service + dashboard (catalog, version timeline, "N versions behind"), GitHub webhooks for owned repos, one-click update PRs (marketplace entry, `apm.yml` pin, `borrowed_from` commit), instant alerts and per-source rules.
- **Phase 2/3**: team and company catalog (GitHub App for org repos, SSO), MCP Registry-shaped read API.

## Layout

```
src/cli.ts        CLI (scan, list)
src/scan.ts       one scan: snapshot sources, detect, summarize, build digest
src/git.ts        git CLI wrapper (shallow fetch, ls-tree, tags, diff)
src/discover.ts   resource discovery and hashing
src/detect.ts     snapshot diff → change events (pure)
src/digest.ts     events → Markdown + Slack (pure)
src/summarize.ts  optional Claude summaries
src/notify.ts     markdown file, Slack webhook, GitHub issue
```
