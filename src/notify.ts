// Delivers a digest: Markdown file always, Slack webhook and GitHub issue when configured.
import { writeFileSync } from "node:fs";
import type { Digest, NotifyConfig } from "./types.ts";

export interface DeliveryResult { channel: string; ok: boolean; detail: string }

async function postSlack(url: string, digest: Digest): Promise<DeliveryResult> {
  // Slack section blocks cap text at 3000 chars; split on line boundaries.
  const chunks: string[] = [];
  let cur = "";
  for (const line of digest.slackText.split("\n")) {
    if (cur.length + line.length + 1 > 2900) { chunks.push(cur); cur = ""; }
    cur += `${line}\n`;
  }
  if (cur.trim()) chunks.push(cur);
  const blocks = chunks.slice(0, 45).map((text) => ({ type: "section", text: { type: "mrkdwn", text } }));
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: digest.slackText.slice(0, 3000), blocks }),
  });
  return { channel: "slack", ok: res.ok, detail: `HTTP ${res.status}` };
}

async function postIssue(repo: string, token: string, digest: Digest): Promise<DeliveryResult> {
  const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json" },
    body: JSON.stringify({ title: `upriver digest ${digest.generatedAt.slice(0, 10)}`, body: digest.markdown.slice(0, 65000), labels: ["upriver-digest"] }),
  });
  const body = (await res.json().catch(() => ({}))) as { html_url?: string };
  return { channel: "github-issue", ok: res.ok, detail: body.html_url ?? `HTTP ${res.status}` };
}

/** Sends the digest. Skips remote channels when nothing changed, unless forced. */
export async function deliver(digest: Digest, cfg: NotifyConfig, opts: { quietIfEmpty: boolean }): Promise<DeliveryResult[]> {
  const results: DeliveryResult[] = [];
  const mdPath = cfg.markdownPath ?? "digest.md";
  writeFileSync(mdPath, digest.markdown);
  results.push({ channel: "markdown", ok: true, detail: mdPath });

  const meaningful = digest.events.some((e) => e.kind !== "first-scan");
  if (!meaningful && opts.quietIfEmpty) return results;

  const slackUrl = process.env[cfg.slackWebhookEnv ?? "SLACK_WEBHOOK_URL"];
  if (slackUrl) results.push(await postSlack(slackUrl, digest).catch((e: Error) => ({ channel: "slack", ok: false, detail: e.message })));

  const token = process.env.GITHUB_TOKEN || process.env.UPRIVER_GITHUB_TOKEN; // in Actions, GITHUB_TOKEN can write issues in this repo
  if (cfg.githubIssueRepo && token) {
    results.push(await postIssue(cfg.githubIssueRepo, token, digest).catch((e: Error) => ({ channel: "github-issue", ok: false, detail: e.message })));
  }
  return results;
}
