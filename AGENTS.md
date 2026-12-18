# AGENTS.md

upriver watches the AI resources a user owns (skills, agents, plugins, commands, hooks, MCP configs) and the upstream repos they borrowed ideas from, and reports what changed, even without releases. It is a Node CLI plus a local dashboard; config is one `upriver.yml` per repo.

## If the user wants to *use* upriver

Follow the guides in [docs/agents/](docs/agents/README.md). They are written for agents and every command in them has been run:

| Ask | Guide | Claude Code skill |
| --- | --- | --- |
| Install it, set it up in a repo | [setup.md](docs/agents/setup.md) | `upriver-setup` |
| Track a repo, record "borrowed from" | [tracking.md](docs/agents/tracking.md) | `upriver-track` |
| What changed, is a borrowed thing out of date | [checking.md](docs/agents/checking.md) | `upriver-check` |
| Notifications, daily scan, Slack, team routes | [notifications.md](docs/agents/notifications.md) | `upriver-notify` |
| Owners, policy check, review PRs, NOTICE | [governance.md](docs/agents/governance.md) | `upriver-govern` |
| Errors | [troubleshooting.md](docs/agents/troubleshooting.md) | |

The skills live in `plugins/upriver/skills/` (linked from `.claude/skills/`). Other users install them with `/plugin marketplace add aicraft-sdk/upriver` then `/plugin install upriver@upriver`.

Rules that apply to every task:

- Get resource paths from `upriver list`; never guess them.
- Use `upriver scan --dry-run --no-summary` to try things: it writes nothing and sends nothing. A plain `upriver scan` may post to Slack or a GitHub issue; `upriver review` opens PRs.
- Never write tokens into `upriver.yml` or any committed file.
- `upriver ui` is a long-running server: do not block on it.

## If you are *changing* upriver itself

- Node 22.18+ runs the TypeScript in `src/` directly. There is no build step, so use only erasable TypeScript syntax (no `enum`, no `namespace`, no parameter properties) and `.ts` extensions in imports.
- Setup: `npm ci`. Checks before every commit: `npm test` and `npm run typecheck`.
- Tests are in `test/upriver.test.ts` and `test/company.test.ts` (`node:test`). They build throwaway git repos in a temp folder and need no network; keep it that way.
- Layout: `src/cli.ts` (commands), `src/scan.ts` (one scan), `src/git.ts` (git CLI wrapper; git is the source of truth, the GitHub API is only for releases and issues), `src/discover.ts` (finds resources by manifest), `src/detect.ts` and `src/digest.ts` (pure), `src/notify.ts`, `src/summarize.ts`, `src/history.ts` (lineage drift), `src/owners.ts` (owners, CODEOWNERS), `src/license.ts`, `src/policy.ts` (`upriver check`), `src/review.ts` (review PRs), `src/notice.ts`, `src/server.ts` + `dashboard/` (`upriver ui`), `src/edit.ts` (comment-preserving edits to `upriver.yml`), `src/project.ts` (paths, local repos, workspace). Shared types are in `src/types.ts`.
- This repo holds the tool only: no `upriver.yml` or `state/` are committed (both are gitignored, so local runs stay local). `examples/upriver.yml` and `examples/workflows/` are what users copy; keep them working when the CLI or format changes. CI (`.github/workflows/ci.yml`) runs typecheck and tests.
- When you change a command, a flag or the `upriver.yml` format, update `README.md`, `docs/agents/` and the skills in `plugins/upriver/skills/` in the same change, and bump `version` in `plugins/upriver/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json` when the skills change.
