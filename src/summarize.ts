// Optional AI summaries of what changed inside a resource. Off unless Anthropic credentials are set.
import Anthropic from "@anthropic-ai/sdk";
import type { ChangeEvent } from "./types.ts";

export const DEFAULT_MODEL = "claude-opus-5-5";

export function summariesEnabled(): boolean {
  return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

const SYSTEM = `You summarize changes to AI resources (Claude Code / Cursor skills, agents, commands, hooks, plugins, MCP configs).
Given a git diff of one resource, reply with ONE or TWO plain sentences, under 50 words, saying what behavior changed for someone who uses or copied this resource.
Name concrete things (new step, removed rule, new tool, changed trigger). No preamble, no markdown, no speculation beyond the diff.`;

export async function summarizeChange(
  client: Anthropic,
  model: string,
  event: ChangeEvent,
  diffText: string,
): Promise<string | undefined> {
  if (!diffText.trim()) return undefined;
  const context = event.borrowedBy?.length
    ? `\nThe reader adapted this resource into: ${event.borrowedBy.join(", ")}. End with whether the change is likely worth pulling in.`
    : "";
  const response = await client.beta.messages.create({
    model,
    max_tokens: 2000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    system: SYSTEM + context,
    messages: [{ role: "user", content: `Resource: ${event.resourceType} "${event.resourceName}" (${event.sourceId})\n\n<diff>\n${diffText}\n</diff>` }],
  } as Anthropic.Beta.MessageCreateParamsNonStreaming);
  if (response.stop_reason === "refusal") return undefined;
  const text = response.content
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("")
    .trim();
  return text || undefined;
}
