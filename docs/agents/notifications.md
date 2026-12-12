# Notifications and the daily scan

`upriver scan` (without `--dry-run`) always writes `digest.md`. When something changed it also posts to:

- **GitHub issue**: set `notify.githubIssueRepo: owner/name` and provide `GITHUB_TOKEN` or `UPRIVER_GITHUB_TOKEN` with issues write on that repo. Issues are titled `upriver digest YYYY-MM-DD` with the label `upriver-digest`.
- **Slack**: set the `SLACK_WEBHOOK_URL` env var to an incoming-webhook URL (or name another env var with `notify.slackWebhookEnv`).

## Routes

Send a team only the changes it owns, in its own channel, besides the main digest. A route matches an event when every criterion it sets matches; `owners` are compared with the event's owners (see [governance.md](governance.md#owners)).

```yaml
notify:
  routes:
    - name: platform team
      owners: ["@acme/platform"]     # changes owned by this team
      sources: [cc10x]               # optional: only these sources
      kinds: [changed, release, license-change]   # optional
      borrowedOnly: true             # optional: only upstream changes to things they borrowed
      slackWebhookEnv: SLACK_PLATFORM_WEBHOOK_URL # env var with that channel's webhook
      githubIssueRepo: acme/ai-registry           # optional: also an issue, titled "...: platform team"
      assignees: [alice]             # optional: issue assignees (users, not teams)
```

`upriver scan --dry-run` prints how many events each route would get.

A scan with no real changes (including the first, baseline scan) posts nothing; add `--notify-empty` to post anyway, for example to test the setup once.

## Secrets

| Variable | Needed for |
| --- | --- |
| `UPRIVER_GITHUB_TOKEN` | Private sources, and a higher GitHub API limit. Fine-grained token, read-only Contents + Metadata on those repos. |
| `GITHUB_TOKEN` | Same as above if the first is unset; in GitHub Actions it also posts the issue. |
| `SLACK_WEBHOOK_URL` | Slack message. |
| `ANTHROPIC_API_KEY` | One or two sentence AI summary per change. |

Never write a token into `upriver.yml` or commit it. Ask the user to set it in their shell or as a repository secret. `upriver ui` also falls back to `gh auth token`.

## Daily GitHub Action

The workflow in this repo, [`.github/workflows/upriver.yml`](../../.github/workflows/upriver.yml), runs every day at 06:00 UTC: tests, `node src/cli.ts scan`, commits `state/` back, uploads `digest.md` as an artifact. It is meant for a **tracking repo that is a fork of upriver** (it runs `src/cli.ts` from the checkout).

Steps for the user's fork:

1. Fork `aicraft-sdk/upriver` (or use it as a template) and edit `upriver.yml` there; set `notify.githubIssueRepo` to the fork.
2. Add repository secrets as needed (Settings → Secrets and variables → Actions): `UPRIVER_GITHUB_TOKEN`, `SLACK_WEBHOOK_URL`, `ANTHROPIC_API_KEY`. With `gh`: `gh secret set SLACK_WEBHOOK_URL --repo <owner>/<fork>`.
3. Enable Actions on the fork, then run it once by hand: Actions → "upriver daily scan" → Run workflow (or `gh workflow run upriver.yml --repo <owner>/<fork>`). The first run takes the baseline.

To scan a different repo's `upriver.yml` from Actions instead, copy the workflow there, remove its `npm ci` and `npm test` steps (they test upriver itself), and replace the scan step with:

```yaml
      - run: git clone --depth=1 https://github.com/aicraft-sdk/upriver /tmp/upriver && (cd /tmp/upriver && npm ci)
      - run: node /tmp/upriver/src/cli.ts scan
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          SLACK_WEBHOOK_URL: ${{ secrets.SLACK_WEBHOOK_URL }}
```

Keep the `permissions` (`contents: write`, `issues: write`, `pull-requests: write`) and the "Commit state" step.

The workflow also runs `upriver review` (one PR per borrowed resource whose upstream moved; see [governance.md](governance.md#review-prs-upriver-review)) and a report-only `upriver check --offline` into the run summary. For the review step, turn on **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**, or delete the step.

Changing the schedule: edit the `cron` line (UTC).
