# Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `SyntaxError` / `ERR_UNKNOWN_FILE_EXTENSION ".ts"` | Node is older than 22.18. Upgrade Node. |
| `upriver: command not found` | Not linked. Run `npm link` in the upriver checkout, or call `node <checkout>/src/cli.ts`. |
| `ENOENT ... upriver.yml` | Run from the folder with `upriver.yml` (state and cache paths are relative to the current folder). |
| `"sources" must be a non-empty list` | `upriver.yml` has no sources yet. `upriver ui` accepts an empty file; `scan` and `list` do not. |
| `source "x" kind must be owned or watched` / `duplicate source id` | Fix that entry in `upriver.yml`. |
| `lineage entries need local and upstream as "<sourceId>:<path>"` | A lineage ref is missing its `<id>:` prefix. |
| `git fetch failed: ... Authentication failed` or `Repository not found` | Private repo without a token. Set `UPRIVER_GITHUB_TOKEN` (Contents + Metadata read). |
| `git fetch failed: couldn't find remote ref <branch>` | `branch:` names a branch that does not exist. |
| A lineage link shows `changedFiles: null` | No `commit:` pinned, or that commit is not on the upstream any more. Pin a current one (see checking.md, Mark reviewed). |
| GitHub API rate limit errors | Set a token; anonymous calls are limited to 60 an hour. |
| Issue not posted | Nothing changed (use `--notify-empty` to force), or no token with issues write, or `notify.githubIssueRepo` unset. The scan prints `sent`/`FAILED` per channel on stderr. |
| `upriver review`: `HTTP 403 ... not permitted to create or approve pull requests` | Turn on Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests". |
| `upriver review`: `no repo for review PRs` | Set `review.repo` in `upriver.yml` or pass `--repo owner/name` (Actions sets `GITHUB_REPOSITORY`). |
| `upriver check` fails with `license` errors right after upgrading | Old state has no licenses. Run `upriver scan` once, or `upriver check` without `--offline`. |
| `each notify route needs slackWebhookEnv or githubIssueRepo` / `lineage kind must be copied, adapted or inspired` | Fix that entry in `upriver.yml`. |
| `upriver ui` says port is busy | It picks a free port by itself and prints the URL. |

Reset everything for a repo: delete `state/` and `.upriver-cache/`, then run `upriver scan --no-summary` to take a fresh baseline.
