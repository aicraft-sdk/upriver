# Owners, policy, review PRs and NOTICE (team use)

These features make one repo team-ready. Everything is configured in `upriver.yml` and runs with the CLI or the daily Action; there is no server.

## Owners

Every change and every borrowed resource resolves to owners (GitHub users or teams, written `@alice` or `@org/team`). The first match wins:

1. `owners:` on the lineage entry
2. `owners:` on the local resource's source
3. the source repo's CODEOWNERS (`.github/CODEOWNERS`, `CODEOWNERS` or `docs/CODEOWNERS`), matched against the resource path
4. top-level `owners:` in `upriver.yml`

```yaml
owners: ["@acme/platform"]          # fallback for everything
sources:
  - id: agents
    repo: acme/agents
    kind: owned
    owners: ["@acme/agents-team"]   # optional: overrides CODEOWNERS for this source
lineage:
  - local: agents:skills/router
    upstream: cc10x:plugins/cc10x/skills/cc10x-router
    commit: <sha>
    kind: adapted                   # copied | adapted (default) | inspired
    owners: ["@alice"]              # optional: who reviews upstream changes for this link
```

Owners show up on change events, drive [notification routes](notifications.md#routes), and are requested as reviewers on review PRs. Default approval rule: **the resource owner approves**. To also require a central team, list it under `review.reviewers` and protect the branch with CODEOWNERS as usual.

## Licenses

Each scan records the SPDX license of every source (from a repo-root `LICENSE`, `LICENCE` or `COPYING` file; `none` when there is no file, `unknown` when the text is not a common license) and of each resource that declares `license:` in its manifest or frontmatter. A license change on a watched source is reported (`⚖️ License changed from MIT to unknown`) under "Needs your attention" when you borrowed from it. If detection is wrong, set `license: <SPDX id>` on the source.

## Policy check: `upriver check`

```yaml
policy:
  allowedHosts: [github.com]          # watched sources must live here (local paths are always fine)
  allowedOwners: [acme, romiluz13]    # GitHub owners watched sources may belong to
  allowedLicenses: [MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC]   # for copied and adapted links
  requirePinned: true                 # every lineage link has commit:
  requireOwners: true                 # every owned source and link resolves to an owner
  maxReviewDays: 30                   # an upstream change waits at most this many days for adopt or decline
```

```bash
upriver check              # scans (writes nothing, sends nothing), then checks; exit 1 on any error
upriver check --offline    # uses the last saved scan instead (state/ and state/upriver-history.json)
upriver check --json       # findings as JSON
```

Errors fail the command; warnings (for example `review-pending`, or a license problem on an `inspired` link) only print. Unset rules are not checked. [`examples/workflows/upriver-check.yml`](../../examples/workflows/upriver-check.yml) runs it on pull requests that change `upriver.yml`; copy it to `.github/workflows/`.

## Review PRs: `upriver review`

For each lineage link whose upstream changed since its pinned `commit` (or since its `declined` commit), `upriver review` opens one pull request in the repo that holds `upriver.yml`. The PR changes only that link's `commit:` to the upstream head, and its body has the changed upstream files, a compare link, the upstream diff, the license, the owners and, with `ANTHROPIC_API_KEY`, a short summary. The owners are requested as reviewers.

- **Adopt**: port what you want into your resource, then merge the PR.
- **Decline**: close the PR without merging. The next `upriver review` writes `declined: <upstream head>` on that link, and upriver stays quiet until the upstream moves again.

When the upstream moves again while a PR is open, the same PR is updated. Run it after a scan, since it reads the last saved lineage status:

```bash
upriver scan --no-summary
upriver review --dry-run     # prints what it would open, update or record; needs a token to list PRs
upriver review               # needs GITHUB_TOKEN with contents and pull-requests write
```

```yaml
review:
  repo: acme/ai-registry          # default: $GITHUB_REPOSITORY in Actions
  base: main                      # default: the repo's default branch
  configPath: upriver.yml         # path of upriver.yml in that repo
  reviewers: ["@acme/security"]   # optional: also requested on every review PR
```

In the daily Action template ([`examples/workflows/upriver.yml`](../../examples/workflows/upriver.yml)) the step is already there. The repo needs **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests** turned on, and the Action commits recorded declines in `upriver.yml` together with `state/`. PRs opened with the Action's `GITHUB_TOKEN` do not trigger other workflows (a GitHub rule).

## NOTICE: `upriver notice`

```bash
upriver notice                          # print attribution for every borrowed resource
upriver notice --source craftflow --out NOTICE.upriver.md
```

Groups lineage by upstream repo with its license, how each resource was taken (copied, adapted, ideas only), the note, and the pinned commit. Run it after a scan so licenses are known.
