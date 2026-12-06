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
}

export interface LineageLink {
  /** "<sourceId>:<path>" of the local resource, e.g. "craftflow:plugins/craftflow/skills/router". */
  local: string;
  /** "<sourceId>:<path>" of the upstream resource, e.g. "cc10x:plugins/cc10x/skills/cc10x-router". */
  upstream: string;
  /** Upstream commit that was last reviewed/adopted. Optional. */
  commit?: string;
  note?: string;
}

export interface NotifyConfig {
  /** Env var holding a Slack incoming-webhook URL. Default SLACK_WEBHOOK_URL. */
  slackWebhookEnv?: string;
  /** "owner/name": post the digest as a GitHub issue there. */
  githubIssueRepo?: string;
  /** Write the digest markdown here. Default "digest.md". */
  markdownPath?: string;
}

export interface Config {
  sources: SourceConfig[];
  lineage: LineageLink[];
  notify: NotifyConfig;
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
}

export interface SourceSnapshot {
  sourceId: string;
  repo: string;
  commit: string;
  scannedAt: string;
  tags: string[]; // tag names, newest first by semver where possible
  releases: { tag: string; name: string; publishedAt: string; url: string }[];
  resources: Record<string, Resource>; // by key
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
  url?: string;
}

export interface Digest {
  generatedAt: string;
  events: ChangeEvent[];
  markdown: string;
  /** Plain text for Slack mrkdwn. */
  slackText: string;
}
