# Set up upriver

Goal: `upriver` runs, the user's repo has an `upriver.yml`, and a first scan recorded a baseline.

## 1. Check prerequisites

```bash
node --version   # must be v22.18 or newer
git --version
```

If Node is older, stop and ask the user to upgrade (nvm, fnm, volta or their package manager). Do not try a build step: upriver relies on Node's built-in type stripping.

## 2. Install the CLI

Skip this if `upriver --help` already works.

```bash
git clone https://github.com/aicraft-sdk/upriver ~/.upriver/src
cd ~/.upriver/src && npm ci && npm link
upriver --help
```

If `npm link` fails on permissions (global prefix owned by root), do not use sudo. Use the path form instead and keep using it for every later command:

```bash
node ~/.upriver/src/src/cli.ts --help
```

To update later: `git -C ~/.upriver/src pull && (cd ~/.upriver/src && npm ci)`.

## 3. Pick where upriver.yml lives

Default (pick this unless the user says otherwise): **in the repo that holds the user's AI resources** (skills, agents, plugins). That repo is the `owned` source, written `repo: .`.

Alternative: a **dedicated tracking repo** (any repo, private is fine, with its own `upriver.yml`) that watches many repos and runs the daily GitHub Action. Use it when the user wants scheduled notifications for several repos from one place; see [notifications.md](notifications.md).

## 4. Write upriver.yml

In the chosen repo root, start from this and adjust:

```yaml
# What upriver watches. owned = you publish it; watched = an upstream you borrow ideas from.
sources:
  - id: mine            # short id used in refs like mine:skills/foo
    repo: .             # this repo; or owner/name, or any git URL
    kind: owned
  # - id: cc10x
  #   repo: romiluz13/cc10x
  #   kind: watched

lineage: []             # borrowed-from links; see tracking.md

notify:
  markdownPath: digest.md
```

Ask the user which upstreams they borrow from if they have not said; you can add them later with [tracking.md](tracking.md). Look for hints first: a NOTICE or CREDITS file, `borrowed_from:` in SKILL.md frontmatter, links in READMEs.

Add these to the repo's `.gitignore`:

```gitignore
.upriver-cache/
digest.md
```

Commit `state/` only if a scheduled job (the GitHub Action) owns it; for local-only use it can be ignored too.

## 5. Verify and take the baseline

```bash
upriver list                          # every source resolves and lists its resources
upriver scan --dry-run --no-summary   # preview: "Now tracking N resources" per source
upriver scan --no-summary             # records the baseline in state/
```

The first real scan only records a baseline. It sends nothing to Slack or GitHub because nothing has changed yet. Show the user the resource counts from the output.

## 6. Optional: the local dashboard

```bash
upriver ui                              # http://127.0.0.1:4477, edits write back to upriver.yml
upriver workspace add <path-to-repo>    # register more repos, then
upriver ui --all                        # one view across them
```

`upriver ui` keeps running until Ctrl+C. Tell the user to run it themselves, or run it in the background with `--no-open` and hand over the printed URL.

## Done when

- `upriver list` prints every source without errors.
- `state/upriver-state.json` exists.
- You told the user what is tracked, and how to check for changes (`upriver scan`, or `upriver ui` → Sync).
