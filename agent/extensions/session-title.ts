/**
 * Names the session from the first prompt, like Claude Code and opencode do.
 *
 * Pi writes the session name into the terminal title (`π - <name> - <cwd>`),
 * which herdr shows as the pane label. Set PI_TITLE_MODEL=provider/model to
 * pick the naming model; otherwise the first configured fallback is used.
 */
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const FALLBACK_MODELS = [
  "opencode-go/glm-5.3-flash",
  "opencode-go/deepseek-v4.1-flash",
  "openai/gpt-6-luna",
];
const MAX_PROMPT_CHARS = 4_000;
const MAX_TITLE_CHARS = 60;
const TIMEOUT_MS = 20_000;

const INSTRUCTIONS = [
  "Write a short title for a coding session that starts with the request below.",
  "Use 3 to 6 words in sentence case. Name the task, not the user.",
  "Reply with the title only: no quotes, no trailing punctuation.",
].join("\n");

function pickModel(ctx: ExtensionContext) {
  const wanted = process.env.PI_TITLE_MODEL?.trim();
  const candidates = wanted ? [wanted, ...FALLBACK_MODELS] : FALLBACK_MODELS;
  for (const ref of candidates) {
    const slash = ref.indexOf("/");
    if (slash <= 0) continue;
    const model = ctx.modelRegistry.find(ref.slice(0, slash), ref.slice(slash + 1));
    if (model && ctx.modelRegistry.hasConfiguredAuth(model)) return model;
  }
  return ctx.model;
}

export function cleanTitle(raw: string): string | undefined {
  const line = raw
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (!line) return undefined;
  const title = line
    .replace(/^(title:\s*)/i, "")
    .replace(/^["'`*#\s]+|["'`*.\s]+$/g, "")
    .replace(/\s+/g, " ");
  if (!title) return undefined;
  return title.length > MAX_TITLE_CHARS ? `${title.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…` : title;
}

async function generateTitle(ctx: ExtensionContext, prompt: string): Promise<string | undefined> {
  const model = pickModel(ctx);
  if (!model) return undefined;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const stream = ctx.modelRegistry.streamSimple(
    model,
    {
      systemPrompt: INSTRUCTIONS,
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: `<request>\n${prompt.slice(0, MAX_PROMPT_CHARS)}\n</request>` }],
          timestamp: Date.now(),
        },
      ],
    },
    { reasoning: "minimal", signal, sessionId: randomUUID() },
  );
  const message = await stream.result();
  if (message.stopReason === "error" || message.stopReason === "aborted") return undefined;
  const text = message.content
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  return cleanTitle(text);
}

export default function (pi: ExtensionAPI) {
  let attempted = false;

  pi.on("session_start", async () => {
    attempted = false;
  });

  pi.on("before_agent_start", async (event, ctx) => {
    if (attempted || ctx.mode !== "tui") return;
    if (event.messageType !== "user") return;
    if (pi.getSessionName()) {
      attempted = true;
      return;
    }
    const prompt = event.prompt?.trim();
    // Skip bare slash-command input; wait for a real request.
    if (!prompt || prompt.startsWith("/")) return;
    attempted = true;

    // Fire and forget so the agent run is not delayed.
    void generateTitle(ctx, prompt)
      .then((title) => {
        if (title && !pi.getSessionName()) pi.setSessionName(title);
      })
      .catch(() => {});
  });
}
