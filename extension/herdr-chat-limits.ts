// herdr-chat-limits: the bridge from Pi's extension event bus to the chat's
// host, for the account's usage limits (protocol.md v3.11, "The Pi bridge").
//
// A Pi provider extension that knows its plan's usage windows (pi-claude-code
// does) announces them on Pi's in-process bus, without knowing herdr-chat:
//
//   pi.events.emit("usage:limits", { source: "claude-code", limits: [
//     { id: "five_hour", label: "5h", usedPercent: 12, resetsAt: 1797096802000 }, // ms, or null
//   ] });                                                // an empty list clears that source's report
//
// In RPC mode the only way from an extension to the client is the extension UI
// sub-protocol, so this passes each report on as a fire-and-forget `setStatus`
// under one reserved key, its text the report as JSON. The Pi adapter
// (host/providers/pi/limits.ts) takes that key, checks the report and makes it
// the chat's `limits` event; it is never shown as a status.
//
// Not installed into the person's Pi: the host passes it with `-e` to the Pi it
// starts for a chat (host/providers/pi/adapter.ts), and to no other Pi.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/** The bus event any provider extension emits. */
const EVENT = "usage:limits";
/** The status key the adapter reserves (host/providers/pi/limits.ts LIMITS_STATUS_KEY). */
const KEY = "herdr-chat:usage-limits";

export default function herdrChatLimits(pi: ExtensionAPI) {
  let ctx: ExtensionContext | null = null;
  // Reports announced before a session context exists (a provider's factory), the last one per source.
  const pending = new Map<string, string>();

  const send = (source: string, text: string) => {
    if (!ctx) {
      pending.set(source, text);
      return;
    }
    try {
      ctx.ui.setStatus(KEY, text);
    } catch {
      // A context from a replaced session throws: the new session's instance takes over.
    }
  };

  const off = pi.events.on(EVENT, (data: unknown) => {
    // The adapter checks every field; here only what JSON needs.
    const source = data && typeof data === "object" && typeof (data as { source?: unknown }).source === "string" ? (data as { source: string }).source : "";
    let text: string;
    try {
      text = JSON.stringify(data);
    } catch {
      return; // not JSON (a cycle, a BigInt): nothing the host could read
    }
    if (text) send(source, text);
  });

  pi.on("session_start", (_event, c) => {
    ctx = c;
    for (const [source, text] of pending) send(source, text);
    pending.clear();
  });

  pi.on("session_shutdown", () => {
    ctx = null;
    off();
  });
}
