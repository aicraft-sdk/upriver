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

Use the template `examples/workflows/upriver.yml` from `aicraft-sdk/upriver` in the repo that holds `upriver.yml` (the resource repo, or a dedicated tracking repo, private is fine). It installs upriver from GitHub (`UPRIVER_REF` pins a version), runs at 06:00 UTC, scans, posts the issue or Slack message, opens review PRs, and commits `state/` back.

1. Copy it to `.github/workflows/upriver.yml`: `curl -fsSL https://raw.githubusercontent.com/aicraft-sdk/upriver/main/examples/workflows/upriver.yml -o .github/workflows/upriver.yml`. Set `notify.githubIssueRepo` to that repo.
2. Add the secrets the user needs.
3. Commit, push, and run it once: `gh workflow run upriver.yml --repo <owner>/<repo>`. The first run takes the baseline.

Keep `permissions` (`contents: write`, `issues: write`, `pull-requests: write`) and the "Commit state" step. Review PRs need Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests"; otherwise delete that step. A PR policy gate: `examples/workflows/upriver-check.yml`. The schedule is the `cron` line, in UTC.
