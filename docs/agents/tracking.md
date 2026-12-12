# Track resources and where they were borrowed from

## upriver.yml reference

```yaml
sources:
  - id: mine                  # required, unique; used in refs "<id>:<path>"
    repo: .                   # required: ".", "../other", "~/code/x", "owner/name" (GitHub) or a git URL
    kind: owned               # required: owned (you publish it) | watched (an upstream you borrow from)
    branch: main              # optional, default: the remote's default branch
    include: [plugins/foo/]   # optional: only index paths starting with these prefixes
    only: [skill, agent]      # optional: only report these types in the digest
    owners: ["@alice"]        # optional: owners of this source's resources (else CODEOWNERS, else top-level owners)
    license: MIT              # optional: SPDX id, overrides the one detected from the repo's LICENSE file

lineage:
  - local: mine:skills/router                 # your resource
    upstream: cc10x:plugins/cc10x/skills/cc10x-router
    commit: 36c7b06a7c846d18cfbf33969ee0a7a2483985af   # upstream commit you adopted (full sha); optional but needed for drift
    kind: adapted                             # optional: copied | adapted (default) | inspired (ideas only)
    declined: <sha>                           # optional: upstream commit reviewed and not taken; drift counts from here
    owners: ["@alice"]                        # optional: who reviews upstream changes for this link
    note: router protocol                     # optional, free text

notify:
  markdownPath: digest.md                     # default digest.md
  githubIssueRepo: owner/name                 # optional: post each digest as an issue there
  slackWebhookEnv: SLACK_WEBHOOK_URL          # optional: env var holding a Slack incoming webhook

owners: ["@acme/platform"]                    # optional: fallback owners
policy: {}                                    # optional: rules for `upriver check`, see governance.md
review: { repo: owner/name }                  # optional: where `upriver review` opens PRs, see governance.md
summaryModel: claude-opus-5-5                 # optional; AI summaries only run when ANTHROPIC_API_KEY is set
```

Resource types (for `only`): `marketplace`, `plugin`, `skill`, `agent`, `command`, `hooks`, `cursor-rule`, `mcp`, `apm`. upriver finds them by manifest: `SKILL.md` folders, `agents/*.md`, `commands/*.md`, `.claude-plugin/` and `.cursor-plugin/` `plugin.json` / `marketplace.json`, `hooks.json`, `rules/*.mdc`, `.mcp.json`, `server.json`, `apm.yml`. A skill's path is its folder; an agent's or command's path is its `.md` file.

## Add a source

1. Pick a short unique `id` (lowercase, dashes).
2. Add the entry under `sources:` (`kind: watched` for an upstream).
3. Check it resolves and see its resource paths:

```bash
upriver list --source <id>
```

Private repos need a token: see [notifications.md](notifications.md#secrets).

## Record "I borrowed this from there"

Two ways; use the first unless the user prefers frontmatter.

**A. A lineage entry in upriver.yml** (works for every resource type):

1. Both sides must be sources in upriver.yml (add the upstream as `watched` if missing).
2. Get exact paths: `upriver list --source <local id>` and `upriver list --source <upstream id>`. Use the path column as printed.
3. Find the upstream commit the user adopted. If they copied it just now, use the current head:

   ```bash
   git ls-remote https://github.com/<owner>/<repo> HEAD     # first column is the full sha
   ```

   If they copied it earlier, ask, or look for a pinned sha in a NOTICE file or commit message. Leave `commit` out only if nobody knows; drift then shows as unknown.
4. Append under `lineage:`:

   ```yaml
     - local: mine:skills/hello
       upstream: mp:skills/engineering/diagnosing-bugs
       commit: <full sha>
       kind: adapted            # copied, adapted or inspired: ask the user if unclear
       note: <what was borrowed>
   ```

**B. Frontmatter** in the local SKILL.md or agent file:

```yaml
---
name: hello
borrowed_from: mp:skills/engineering/diagnosing-bugs
---
```

This has no pinned commit, so upriver reports upstream changes but not drift since adoption. Pinning it later (in the UI: Mark reviewed) adds a lineage entry.

## Verify

```bash
upriver list                           # config parses; borrowed_from shows as "← <ref>"
upriver scan --dry-run --no-summary    # no errors for the new source
```

A malformed entry fails fast with the file name and the reason (for example `lineage entries need local and upstream as "<sourceId>:<path>"`).

## Remove

Delete the source entry and every lineage entry whose `local` or `upstream` starts with `<id>:`. Optionally delete `.upriver-cache/<id>`.
