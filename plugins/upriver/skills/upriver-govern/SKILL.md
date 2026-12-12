---
name: upriver-govern
description: Set up upriver for a team - owners, policy checks in CI (allowed sources, licenses, pinned and reviewed borrowed resources), review PRs for upstream changes, and a generated NOTICE. Use when the user asks who owns a resource, for a policy or license check, to review or decline an upstream change, or for attribution.
---

# Owners, policy, review PRs, NOTICE

Run from the folder holding `upriver.yml`. Full guide: https://github.com/aicraft-sdk/upriver/blob/main/docs/agents/governance.md

1. **Owners.** Add `owners: ["@user", "@org/team"]` at the top level, on a source, or on a lineage link. Without them upriver uses the source repo's CODEOWNERS for the resource path. Never invent handles: ask the user.
2. **How it was borrowed.** On each lineage link set `kind: copied`, `adapted` (default) or `inspired` (ideas only). Copied and adapted links are held to `policy.allowedLicenses`.
3. **Policy.** Add a `policy:` block (`allowedHosts`, `allowedOwners`, `allowedLicenses`, `requirePinned`, `requireOwners`, `maxReviewDays`) with only the rules the user wants. Then:
   ```bash
   upriver check            # scans without writing or sending, exit 1 on errors
   upriver check --offline  # uses the last saved scan
   ```
   Explain each ERROR and propose the fix (pin a commit, add an owner, set `license:` on a source after the user confirms it).
4. **Review PRs.** Set `review.repo: owner/name`. After `upriver scan`, `upriver review --dry-run` lists the PRs it would open, update, or the declines it would record; `upriver review` does it and needs `GITHUB_TOKEN` with contents and pull-requests write. Merge a review PR to adopt; close it to decline. Ask before running it without `--dry-run`: it creates branches and PRs.
5. **NOTICE.** `upriver notice [--source <owned id>] [--out NOTICE.upriver.md]` after a scan.

Get resource paths from `upriver list`; never guess them. Never put tokens in `upriver.yml`.
