---
name: upriver-track
description: Add a source to upriver or record that a skill, agent or plugin was borrowed from an upstream repo. Use when the user says track, watch, "I borrowed X from Y", "based on", or wants upriver to follow a repo.
---

# Track a source or a borrowed-from link

Edit `upriver.yml` in the folder where upriver runs. If there is none, follow the `upriver-setup` skill first. Full reference: https://github.com/aicraft-sdk/upriver/blob/main/docs/agents/tracking.md

## Add a source

```yaml
sources:
  - id: cc10x                 # short, unique
    repo: romiluz13/cc10x     # owner/name, a git URL, or a local path like . or ../x
    kind: watched             # watched = upstream you borrow from; owned = you publish it
    # branch: main            # optional
    # include: [plugins/]     # optional: index only these path prefixes
    # only: [skill, agent]    # optional: report only these types
```

Then `upriver list --source <id>` must list its resources. Private repos need `UPRIVER_GITHUB_TOKEN` (read-only Contents + Metadata) in the environment; never write a token into a file.

## Record "my resource was borrowed from theirs"

1. Make sure both repos are sources (add the upstream as `watched`).
2. Get exact paths, never guess: `upriver list --source <local id>` and `upriver list --source <upstream id>`. A skill's path is its folder; an agent's or command's is its `.md` file.
3. Find the upstream commit that was adopted. Copied just now: `git ls-remote https://github.com/<owner>/<repo> HEAD`. Copied earlier: ask the user, or look for a sha in NOTICE or in the commit that added the file. If nobody knows, leave `commit` out.
4. Append:
   ```yaml
   lineage:
     - local: mine:skills/router
       upstream: cc10x:plugins/cc10x/skills/cc10x-router
       commit: <full 40-char sha>
       note: <what was borrowed>
   ```
   Alternative the user may prefer: `borrowed_from: <upstream id>:<path>` in the local SKILL.md or agent frontmatter. It has no pinned commit, so upriver cannot tell drift since adoption.
5. Verify: `upriver list` (config parses, frontmatter links show as `← <ref>`) and `upriver scan --dry-run --no-summary` (no source errors).

## Remove a source

Delete it and every lineage entry whose `local` or `upstream` starts with `<id>:`.
