#!/usr/bin/env node
// An ACP-only stand-in. Refuse the TUI invocation or any extra flags.
import { createInterface } from "node:readline";

if (process.argv.slice(2).join(" ") !== "acp") process.exit(2);
const sessionId = "3eff3366-34ba-4872-a32b-581a9a585ddb";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
function chunk(sessionUpdate, text) {
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate, content: { type: "text", text } } } });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const reply = (result) => send({ id, result });
  switch (method) {
    case "initialize":
      reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: false } } });
      break;
    case "session/new":
      reply({ sessionId });
      break;
    case "session/load":
      if (params.sessionId !== sessionId) throw new Error("Expected the session ID");
      chunk("user_message_chunk", "hello");
      chunk("agent_message_chunk", "Hello from Rovo.");
      reply({});
      break;
    case "session/prompt":
      if (params.sessionId !== sessionId) throw new Error("Expected the session ID");
      chunk("agent_message_chunk", "Hello from ");
      chunk("agent_message_chunk", "Rovo.");
      reply({ stopReason: "end_turn" });
      break;
    default:
      send({ id, error: { code: -32601, message: "Method not found" } });
  }
}
