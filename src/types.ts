// Shared contracts for upriver. Every module imports from here.

export type SourceKind = "owned" | "watched";

export type ResourceType =
  | "marketplace" // .claude-plugin/marketplace.json, .cursor-plugin/marketplace.json
  | "plugin" // .claude-plugin/plugin.json, .cursor-plugin/plugin.json (resource = plugin root dir)
  | "skill" // directory containing SKILL.md
  | "agent" // agents/*.md
  | "command" // commands/*.md
  | "hooks" // hooks.json or hooks/hooks.json
  | "cursor-rule" // .cursor/rules/*.mdc, rules/*.mdc
  | "mcp" // .mcp.json, server.json
  | "apm"; // apm.yml

export interface SourceConfig {
  /** Short id used in output and lineage refs, e.g. "craftflow". */
  id: string;
  /** "owner/name" (GitHub) or a full git URL. */
  repo: string;
  kind: SourceKind;
  /** Branch to track. Default: remote HEAD. */
  branch?: string;
  /** Only index paths starting with one of these prefixes. Default: whole repo. */
  include?: string[];
  /** Only report these resource types for this source. Default: all. */
  only?: ResourceType[];
  /** GitHub users or teams ("@alice", "@org/team") who own this source's resources. */
  owners?: string[];
  /** SPDX license id; overrides the one detected from the repo's LICENSE file. */
  license?: string;
}

export interface LineageLink {
  /** "<sourceId>:<path>" of the local resource, e.g. "craftflow:plugins/craftflow/skills/router". */
  local: string;
  /** "<sourceId>:<path>" of the upstream resource, e.g. "cc10x:plugins/cc10x/skills/cc10x-router". */
  upstream: string;
  /** Upstream commit that was last reviewed/adopted. Optional. */
  commit?: string;
  /** Upstream commit whose changes were reviewed and not taken. Drift is counted from here when set. */
  declined?: string;
  /** How much was taken: copied (code or text), adapted (reworked), inspired (ideas only). Default adapted. */
  kind?: LineageKind;
  /** Who reviews upstream changes for this link; default: the local source's owners or CODEOWNERS. */
  owners?: string[];
  note?: string;
}

export type LineageKind = "copied" | "adapted" | "inspired";

/** Send the events that match to their own channel, in addition to the main digest. */
export interface NotifyRoute {
  /** Label used in logs, e.g. "platform team". */
  name?: string;
  /** Match events whose owners include one of these. */
  owners?: string[];
  /** Match events from these source ids. */
  sources?: string[];
  /** Match these change kinds. */
  kinds?: ChangeKind[];
  /** Match only changes to upstream resources you borrowed from. */
  borrowedOnly?: boolean;
  slackWebhookEnv?: string;
  githubIssueRepo?: string;
  /** GitHub users assigned to the route's issue (without "@"; teams are skipped). */
  assignees?: string[];
}

export interface PolicyConfig {
  /** Hosts watched sources may live on, e.g. ["github.com"]. Local paths are always allowed. */
  allowedHosts?: string[];
  /** GitHub owners (users or orgs) watched sources may belong to. */
  allowedOwners?: string[];
  /** SPDX ids allowed for upstreams you copied or adapted from. */
  allowedLicenses?: string[];
  /** Every lineage link must carry the upstream commit it was taken from. */
  requirePinned?: boolean;
  /** Every owned source and lineage link must resolve to an owner. */
  requireOwners?: boolean;
  /** Days an upstream change may wait for review before it is a violation. */
  maxReviewDays?: number;
}

export interface ReviewConfig {
  /** "owner/name" of the repo that holds this upriver.yml; review PRs open there. Default: $GITHUB_REPOSITORY. */
  repo?: string;
  /** Base branch of review PRs. Default: the repo's default branch. */
  base?: string;
  /** Path of upriver.yml inside that repo. Default: upriver.yml. */
  configPath?: string;
  /** Reviewers added to every review PR besides the link's owners, e.g. a security team. */
  reviewers?: string[];
}

export interface NotifyConfig {
  /** Env var holding a Slack incoming-webhook URL. Default SLACK_WEBHOOK_URL. */
  slackWebhookEnv?: string;
  /** "owner/name": post the digest as a GitHub issue there. */
  githubIssueRepo?: string;
  /** Write the digest markdown here. Default "digest.md". */
  markdownPath?: string;
  routes?: NotifyRoute[];
}

export interface Config {
  sources: SourceConfig[];
  lineage: LineageLink[];
  notify: NotifyConfig;
  /** Default owners for anything without its own owners or CODEOWNERS entry. */
  owners?: string[];
  policy?: PolicyConfig;
  review?: ReviewConfig;
  /** Claude model for change summaries; summaries are off when ANTHROPIC_API_KEY is unset. */
  summaryModel?: string;
}

export interface FileEntry {
  path: string;
  /** git blob sha */
  sha: string;
}

export interface Resource {
  /** "<type>:<path>", unique within a source. */
  key: string;
  type: ResourceType;
  /** Path of the resource root (dir for skill/plugin, file otherwise). */
  path: string;
  name: string;
  description?: string;
  version?: string;
  /** sha256 over sorted "path\tsha" lines of all files belonging to the resource. */
  hash: string;
  files: string[];
  /** git blob sha per file, used to report exactly which files changed. */
  fileShas: Record<string, string>;
  /** From SKILL.md / agent frontmatter `borrowed_from:` ("<sourceId>:<path>" or a URL). */
  borrowedFrom?: string;
  /** `license:` from the manifest or frontmatter. */
  license?: string;
}

export interface SourceSnapshot {
  sourceId: string;
  repo: string;
  commit: string;
  scannedAt: string;
  tags: string[]; // tag names, newest first by semver where possible
  releases: { tag: string; name: string; publishedAt: string; url: string }[];
  resources: Record<string, Resource>; // by key
  /** SPDX id detected from the repo-root LICENSE file. */
  license?: string;
  /** CODEOWNERS rules of the repo, in file order: [pattern, owners]. */
  codeowners?: [string, string[]][];
}

export interface State {
  version: 1;
  sources: Record<string, SourceSnapshot>; // by sourceId
}

export type ChangeKind =
  | "first-scan"
  | "release"
  | "tag"
  | "version-bump"
  | "added"
  | "removed"
  | "changed"
  | "license-change"
  | "version-drift"; // manifest version is ahead of the latest tag/release (untagged release)

export interface ChangeEvent {
  sourceId: string;
  sourceKind: SourceKind;
  kind: ChangeKind;
  resourceKey?: string;
  resourceType?: ResourceType;
  resourceName?: string;
  from?: string;
  to?: string;
  /** Files of the resource that changed (for "changed"). */
  files?: string[];
  /** Human one-liner, filled by detect; may be replaced by an AI summary. */
  summary: string;
  /** Local resources that borrowed from this resource (filled for watched sources). */
  borrowedBy?: string[];
  /** Who owns this change: the owners of the borrowing links, or of the owned source. */
  owners?: string[];
  url?: string;
}

export interface Digest {
  generatedAt: string;
  events: ChangeEvent[];
  markdown: string;
  /** Plain text for Slack mrkdwn. */
  slackText: string;
}
