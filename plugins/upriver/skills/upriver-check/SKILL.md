---
name: upriver-check
description: Run an upriver scan and explain what changed, including whether borrowed upstream resources moved since they were adopted, with diffs. Use when the user asks what changed, to run upriver, or whether anything they borrowed is out of date.
---

# Check what changed

Run everything from the folder holding `upriver.yml`: state and cache paths are relative to the current folder. Full guide: https://github.com/aicraft-sdk/upriver/blob/main/docs/agents/checking.md

1. **Scan.** `upriver scan --no-summary` records and reports. Use `--dry-run` as well when the user only wants a peek: a real scan posts to Slack or GitHub if those are configured and something changed. Drop `--no-summary` for AI summaries when `ANTHROPIC_API_KEY` is set.
2. **Read the digest** (stdout, also `digest.md`). "Needs your attention" means a resource the user borrowed from changed upstream: lead with it. Then Owned (their releases, tags, version bumps, added, removed or changed resources, and version drift, a manifest version ahead of the latest tag) and Watched. The digest covers only the time since the previous scan.
3. **Drift since adoption.** After a scan without `--dry-run`:
   ```bash
   node -e 'for (const l of require("./state/upriver-history.json").lineage) console.log(l.changedFiles === null ? "unknown " : l.changedFiles.length ? "CHANGED " : "current ", l.local, "<-", l.upstream, l.changedFiles?.join(", ") ?? "")'
   ```
   `unknown` means no pinned `commit`, or it is unreachable.
4. **Diff** a CHANGED link. Its `commit` and `upstreamHead` are in the same entry of `state/upriver-history.json`:
   ```bash
   C=.upriver-cache/<upstream id>
   git -C "$C" fetch -q --depth=1 origin <commit>
   git -C "$C" diff <commit> <upstreamHead> -- <upstream path>
   ```
   Summarize what changed and whether it looks worth porting into the user's resource. Do not edit their resource unless asked.
5. **Mark reviewed** only when the user says so: set that lineage entry's `commit:` in `upriver.yml` to its `upstreamHead`, then run `upriver scan --no-summary` again. To decline instead (reviewed, not taken), set `declined:` to the `upstreamHead` and keep `commit:`. If `review.repo` is set, the team may prefer review PRs: see the upriver-govern skill.
6. **Policy.** If `upriver.yml` has a `policy:` block, `upriver check --offline` lists rule violations from the scan just saved.

Report the attention items first, then a short list of other changes, then any sources that errored (the scan prints them, and exits 1 only if every source failed).
