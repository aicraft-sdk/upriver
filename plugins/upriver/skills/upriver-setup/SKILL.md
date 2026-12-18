---
name: upriver-setup
description: Install upriver and set it up in a repo (upriver.yml, first baseline scan). Use when the user asks to set up, install or start using upriver, or to track the skills, agents or plugins in a repo.
---

# Set up upriver

upriver is a Node CLI that watches AI resources (skills, agents, plugins, MCP configs) the user owns and the upstreams they borrowed from. Full guide: https://github.com/aicraft-sdk/upriver/blob/main/docs/agents/setup.md

## Steps

1. **Prerequisites.** `node --version` must be v22.18+ (upriver runs TypeScript directly; there is no build step) and `git` must exist. If Node is older, stop and ask the user to upgrade.
2. **Install** unless `upriver --help` already works:
   ```bash
   git clone https://github.com/aicraft-sdk/upriver ~/.upriver/src
   cd ~/.upriver/src && npm ci && npm link
   upriver --help
   ```
   If `npm link` fails on permissions, do not use sudo: use `node ~/.upriver/src/src/cli.ts` in place of `upriver` from then on.
3. **Where.** Default: `upriver.yml` in the root of the repo that holds the user's resources, with that repo as `repo: .`, `kind: owned`. Only if the user wants a scheduled scan of many repos from one place, use a dedicated tracking repo with its own `upriver.yml` instead (see the `upriver-notify` skill).
4. **Write `upriver.yml`** (if it exists, skip to step 6):
   ```yaml
   sources:
     - id: mine          # short, unique; used in refs "mine:<path>"
       repo: .
       kind: owned
   lineage: []
   notify:
     markdownPath: digest.md
   ```
   Look for upstreams the user borrowed from (NOTICE or CREDITS files, `borrowed_from:` frontmatter, README links) and ask before adding them; adding them follows the `upriver-track` skill.
5. **Ignore generated files:** add `.upriver-cache/` and `digest.md` to `.gitignore`.
6. **Verify and baseline**, from the folder holding `upriver.yml`:
   ```bash
   upriver list                          # every source resolves
   upriver scan --dry-run --no-summary   # preview, writes nothing
   upriver scan --no-summary             # records the baseline in state/
   ```
   The baseline scan sends no notifications.
7. **Tell the user** what is tracked (resource counts per source) and how to check later: `upriver scan`, or `upriver ui` (local dashboard at http://127.0.0.1:4477). `upriver ui` runs until Ctrl+C, so let the user start it, or start it in the background with `--no-open` and give them the URL.

## Done when

`upriver list` prints every source without errors and `state/upriver-state.json` exists.
