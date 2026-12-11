# Check what changed

## Run a scan

```bash
upriver scan --dry-run --no-summary   # preview only: prints the digest, writes nothing, sends nothing
upriver scan                          # records state, writes digest.md, notifies (see notifications.md)
```

Always run from the folder holding `upriver.yml`: the state, cache and digest paths are relative to the current folder, not to the config file. Drop `--no-summary` to get AI summaries when `ANTHROPIC_API_KEY` is set. The exit code is 1 only when every source failed; one broken source is reported in the output and the rest still scan.

A scan compares against the **previous scan** (`state/upriver-state.json`). Reading the digest:

| Section | Meaning |
| --- | --- |
| **Needs your attention** | A watched resource that one of the user's resources borrowed from changed. Lead with these. |
| **Owned** | Changes in the user's own repos: releases, tags, version bumps, new/removed/changed resources, and version drift (manifest version ahead of the latest tag, i.e. shipped without tagging). |
| **Watched** | Changes in upstreams. |
| `No changes since the last scan.` | Nothing moved. |

## Is anything I borrowed out of date?

The digest only covers the time since the last scan. For "has the upstream moved since I adopted it", read the lineage status that every non-dry-run scan writes:

```bash
upriver scan --no-summary > /dev/null
node -e 'for (const l of require("./state/upriver-history.json").lineage) console.log(l.changedFiles === null ? "unknown " : l.changedFiles.length ? "CHANGED " : "current ", l.local, "<-", l.upstream, l.changedFiles?.join(", ") ?? "")'
```

- `changedFiles: []`: upstream unchanged since the pinned `commit`.
- a list of files: upstream changed those files since the pinned commit; `upstreamHead` is the newest commit.
- `null`: unknown (no `commit` pinned, source missing, or the commit is unreachable).

## Show the upstream diff

upriver keeps a shallow mirror per source in `.upriver-cache/<id>`. Fetch the pinned commit and diff:

```bash
C=.upriver-cache/<upstream id>
git -C $C fetch -q --depth=1 origin <commit>
git -C $C diff <commit> <upstreamHead> -- <upstream path>
```

Summarize the diff for the user and say whether it is worth pulling into their resource. Do not edit their resource unless they ask.

## Mark reviewed

Once the user has looked at (or merged) an upstream change, set that lineage entry's `commit:` in `upriver.yml` to its `upstreamHead`, then run `upriver scan --no-summary` again: it shows as current until the upstream moves again. `upriver ui` does the same with its **Mark reviewed** button.

## Other views

```bash
upriver list [--source <id>]                     # inventory: type, name, version, path, borrowed_from
upriver ui [--no-open] [--port 4477]             # local dashboard; Sync, Diff, Mark reviewed, Add link
upriver dashboard --out site/index.html          # one read-only HTML snapshot
upriver workspace add <path> | remove <path> | list   # repos for "upriver ui --all"
```
