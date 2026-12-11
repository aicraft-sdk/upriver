---
name: upriver-notify
description: Configure upriver notifications (GitHub issue, Slack) and the daily GitHub Actions scan. Use when the user wants to be notified of new versions, run upriver on a schedule, or post digests to Slack.
---

# Notifications and the daily scan

Full guide: https://github.com/aicraft-sdk/upriver/blob/main/docs/agents/notifications.md

## Channels (in upriver.yml, used by `upriver scan`)

```yaml
notify:
  markdownPath: digest.md          # always written
  githubIssueRepo: owner/name      # an issue per digest; needs GITHUB_TOKEN or UPRIVER_GITHUB_TOKEN with issues write
  # slackWebhookEnv: SLACK_WEBHOOK_URL   # env var holding a Slack incoming-webhook URL (this is the default name)
```

Remote channels fire only when something changed. `upriver scan --notify-empty` forces one post to test the setup; ask before running it, because it posts for real. stderr prints `sent` or `FAILED` per channel.

Secrets go in the shell environment or in repository secrets, never in files: `UPRIVER_GITHUB_TOKEN` (private sources, read-only Contents + Metadata), `SLACK_WEBHOOK_URL`, `ANTHROPIC_API_KEY` (AI summaries). Ask the user to set them; with `gh` they can run `gh secret set <NAME> --repo <owner>/<repo>`.

## Daily scan with GitHub Actions

Easiest: a fork of `aicraft-sdk/upriver` used as the tracking repo. Its `.github/workflows/upriver.yml` runs at 06:00 UTC, scans, posts the issue or Slack message, and commits `state/` back.

1. Fork, edit `upriver.yml` there, and set `notify.githubIssueRepo` to the fork.
2. Add the secrets the user needs.
3. Enable Actions on the fork and run it once: `gh workflow run upriver.yml --repo <owner>/<fork>`. The first run takes the baseline.

To run it in the user's own repo instead, copy that workflow there, remove its `npm ci` and `npm test` steps (they test upriver itself), and replace the scan step's command with:

```yaml
      - run: git clone --depth=1 https://github.com/aicraft-sdk/upriver /tmp/upriver && (cd /tmp/upriver && npm ci)
      - run: node /tmp/upriver/src/cli.ts scan
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          SLACK_WEBHOOK_URL: ${{ secrets.SLACK_WEBHOOK_URL }}
```

Keep `permissions` (`contents: write`, `issues: write`) and the "Commit state" step. The schedule is the `cron` line, in UTC.
