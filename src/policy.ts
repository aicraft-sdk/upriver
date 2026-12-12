// `upriver check`: evaluates the policy block of upriver.yml against the latest scan. Pure: no I/O.
import { githubSlug } from "./git.ts";
import { baselineOf, splitRef, type LineageStatus } from "./history.ts";
import { ownersOfLink, ownersOfRef } from "./owners.ts";
import type { Config, LineageLink, Resource, SourceSnapshot } from "./types.ts";

export type Severity = "error" | "warning";

export interface Finding {
  rule: "host" | "owner" | "license" | "unpinned" | "unowned" | "review-overdue" | "review-pending" | "not-scanned";
  severity: Severity;
  /** The source id or "<local> ← <upstream>" the finding is about. */
  subject: string;
  message: string;
}

const NO_LICENSE = new Set(["none", "unknown", "NOASSERTION"]);

/** Host of a repo spec; undefined for a local path. */
export function repoHost(repo: string): string | undefined {
  if (/^[\w.-]+\/[\w.-]+$/.test(repo)) return "github.com";
  const scp = repo.match(/^[\w.-]+@([\w.-]+):/);
  if (scp) return scp[1].toLowerCase();
  try {
    const u = new URL(repo);
    return u.protocol === "file:" ? undefined : u.hostname.toLowerCase();
  } catch {
    return undefined; // a local path
  }
}

function resourceAt(snap: SourceSnapshot | undefined, path: string): Resource | undefined {
  return snap ? Object.values(snap.resources).find((r) => r.path === path) : undefined;
}

/** License of an upstream resource: its own `license:` field, else the repo's LICENSE file. */
export function upstreamLicense(snaps: Record<string, SourceSnapshot>, ref: string): string | undefined {
  const [id, path] = splitRef(ref);
  return resourceAt(snaps[id], path)?.license ?? snaps[id]?.license;
}

const linkName = (l: LineageLink) => `${l.local} ← ${l.upstream}`;
const DAY = 864e5;

export function checkPolicy(config: Config, snaps: Record<string, SourceSnapshot>, lineage: LineageStatus[], now: Date): Finding[] {
  const p = config.policy ?? {};
  const out: Finding[] = [];
  const add = (f: Finding) => out.push(f);
  const hosts = p.allowedHosts?.map((h) => h.toLowerCase());
  const orgs = p.allowedOwners?.map((o) => o.toLowerCase());

  for (const s of config.sources) {
    if (!snaps[s.id]) add({ rule: "not-scanned", severity: "warning", subject: s.id, message: `${s.repo} has not been scanned; rules that need its contents were skipped` });
    if (s.kind === "watched") {
      const host = repoHost(s.repo);
      if (hosts?.length && host && !hosts.includes(host)) {
        add({ rule: "host", severity: "error", subject: s.id, message: `${s.repo} is on ${host}, which is not in policy.allowedHosts` });
      }
      const owner = githubSlug(s.repo)?.split("/")[0].toLowerCase();
      if (orgs?.length && owner && !orgs.includes(owner)) {
        add({ rule: "owner", severity: "error", subject: s.id, message: `${s.repo} belongs to ${owner}, which is not in policy.allowedOwners` });
      }
    } else if (p.requireOwners && !ownersOfRef(config, snaps, `${s.id}:`).length) {
      add({ rule: "unowned", severity: "error", subject: s.id, message: "no owners: set owners on the source, in upriver.yml or in the repo's CODEOWNERS" });
    }
  }

  const statusOf = new Map(lineage.map((l) => [`${l.local}\n${l.upstream}`, l]));
  for (const l of config.lineage) {
    const name = linkName(l);
    const kind = l.kind ?? "adapted";
    if (p.requirePinned && !l.commit) {
      add({ rule: "unpinned", severity: "error", subject: name, message: "no commit: record the upstream commit this was taken from" });
    }
    if (p.requireOwners && !ownersOfLink(config, snaps, l).length) {
      add({ rule: "unowned", severity: "error", subject: name, message: "no owner to review upstream changes" });
    }
    const [upId] = splitRef(l.upstream);
    if (snaps[upId]) {
      const lic = upstreamLicense(snaps, l.upstream);
      const strict = kind !== "inspired";
      if (!lic) {
        if (strict) add({ rule: "license", severity: "warning", subject: name, message: "upstream license not recorded yet: run upriver scan" });
      } else if (NO_LICENSE.has(lic)) {
        if (strict) add({ rule: "license", severity: p.allowedLicenses?.length ? "error" : "warning", subject: name, message: `${kind} from an upstream with no recognised license (${lic}); set license: on the source once checked` });
      } else if (p.allowedLicenses?.length && !p.allowedLicenses.includes(lic)) {
        add({ rule: "license", severity: strict ? "error" : "warning", subject: name, message: `${kind} from ${lic}, which is not in policy.allowedLicenses` });
      }
    }
    const st = statusOf.get(`${l.local}\n${l.upstream}`);
    if (st?.changedFiles?.length && baselineOf(st) === baselineOf(l)) {
      const since = st.driftSince ? Date.parse(st.driftSince) : now.getTime();
      const days = Math.floor((now.getTime() - since) / DAY);
      const files = `${st.changedFiles.length} upstream file${st.changedFiles.length === 1 ? "" : "s"} changed`;
      if (p.maxReviewDays !== undefined && days > p.maxReviewDays) {
        add({ rule: "review-overdue", severity: "error", subject: name, message: `${files}, waiting ${days} days (limit ${p.maxReviewDays})` });
      } else {
        add({ rule: "review-pending", severity: "warning", subject: name, message: `${files} since ${baselineOf(l)?.slice(0, 7)}; adopt or decline` });
      }
    }
  }
  return out;
}

export function formatFindings(findings: Finding[]): string {
  if (!findings.length) return "upriver check: no policy findings\n";
  const lines = findings
    .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1))
    .map((f) => `${f.severity === "error" ? "ERROR" : "warn "} ${f.rule.padEnd(14)} ${f.subject}\n      ${f.message}`);
  const errors = findings.filter((f) => f.severity === "error").length;
  return `${lines.join("\n")}\n\n${errors} error(s), ${findings.length - errors} warning(s)\n`;
}
