// Who sent a user message (protocol.md "v3.11: the sender"). Decided once, here:
// the view draws a message with `from` as another agent's report, else as the person's.

/** The sender of a message the agent's own route brought in (a Pi extension, a Codex sub-thread, the agent itself). */
export const EXTENSION_SENDER = "an extension";

/** `<hc from="t7 review" reach="…">body</hc>` (hc send's envelope) → {text: body, from}. */
export function parseHcEnvelope(text: string): { text: string; from?: string } {
  const m = /^\s*<hc\b([^>]*)>([\s\S]*?)<\/hc>\s*$/.exec(text);
  if (!m) return { text };
  const from = /\bfrom="([^"]*)"/.exec(m[1]!)?.[1];
  return { text: m[2]!.trim(), ...(from ? { from } : {}) };
}

/**
 * A user message's text without its envelope, and its sender: the one given (an `hc send`
 * the host took on its terminal), else the envelope's (one the agent got some other way,
 * live or in its history), else an extension for the agent's own route. None: the person.
 */
export function senderOf(text: string, source: string, from?: string): { text: string; from?: string } {
  const env = parseHcEnvelope(text);
  const who = from ?? env.from ?? (source === "extension" ? EXTENSION_SENDER : undefined);
  return { text: env.text, ...(who ? { from: who } : {}) };
}
