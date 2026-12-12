# upriver for coding agents

These pages tell a coding agent (Claude Code, Cursor, Codex, Copilot…) how to install, configure and run upriver for a user. Every command here was run against the code in this repo; nothing needs a hosted service.

Claude Code users can install the same procedures as skills: see [Claude Code plugin](#claude-code-plugin).

| The user says… | Read |
| --- | --- |
| "Set up upriver", "install upriver", "track the skills in this repo" | [setup.md](setup.md) |
| "Track X", "I borrowed this skill from Y", "watch this repo" | [tracking.md](tracking.md) |
| "What changed?", "run upriver", "is anything I borrowed out of date?" | [checking.md](checking.md) |
| "Notify me", "run it daily", "post to Slack", "send my team only its changes" | [notifications.md](notifications.md) |
| "Who owns this?", "check licenses", "fail CI on...", "review or decline an upstream change", "generate NOTICE" | [governance.md](governance.md) |
| Something failed | [troubleshooting.md](troubleshooting.md) |

## Prompts a user can paste

```text
Set up upriver (https://github.com/aicraft-sdk/upriver) in this repo, following docs/agents/setup.md there.
Use upriver to track that skills/<name> was borrowed from <owner>/<repo>:<path>.
Run upriver and tell me which of the things I borrowed changed upstream.
Set up the upriver daily scan with Slack notifications.
Add owners and a policy check to upriver.yml, and open review PRs for upstream changes.
```

## Facts an agent needs

- upriver is a Node CLI that runs TypeScript directly: **Node 22.18+ and git**, no build step.
- Command: `upriver` once installed with `npm link`, else `node <upriver checkout>/src/cli.ts`. Both take the same arguments.
- Everything lives in one file per repo: `upriver.yml` (sources, lineage, notify, and optionally owners, policy, review). Run upriver from the folder that holds it.
- upriver writes `state/upriver-state.json`, `state/upriver-history.json`, `digest.md` and a git cache `.upriver-cache/` next to `upriver.yml`.
- A resource ref is `<sourceId>:<path>`. Get exact paths from `upriver list`; never guess them.
- `upriver scan --dry-run --no-summary` and `upriver check` are always safe: they change no file and send nothing. `upriver review` without `--dry-run` creates branches and PRs: ask first.
- `upriver ui` starts a long-running local server. Do not start it in a blocking shell; tell the user to run it, or run it in the background with `--no-open` and give them the URL.

## Claude Code plugin

This repo is also a Claude Code plugin marketplace with an `upriver` plugin holding five skills (`upriver-setup`, `upriver-track`, `upriver-check`, `upriver-notify`, `upriver-govern`):

```text
/plugin marketplace add aicraft-sdk/upriver
/plugin install upriver@upriver
```

Inside a checkout of this repo the same skills load from `.claude/skills/` with no install.
