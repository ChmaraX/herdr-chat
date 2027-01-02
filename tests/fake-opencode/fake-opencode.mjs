#!/usr/bin/env node
// fake-opencode: a scriptable stand-in for `opencode acp` (ACP, JSON-RPC 2.0 over LF-framed JSONL on stdio). Node, no
// dependencies. Its frames are written from what is known of OpenCode's ACP agent (packages/opencode/src/acp), not
// recorded from the real CLI:
// - a tool call opens as `pending`, its title the tool's name and its rawInput {}; the input comes with the updates;
// - a finished call's rawOutput is {output, metadata}: a shell's exit code, an edit's patch;
// - an approval's rawInput is the permission's metadata: {} for a shell, {filepath, diff} for an edit;
// - a rejected call ends `failed`, with the reason as its error, and the turn ends.
// Prompts by their text:
//   "ask ..."  a bash call that needs approval, then text
//   "fail ..." a bash call that exits 2, then text
//   "edit"     an edit that needs approval, then text
//   anything else: a text reply "Echo: <prompt>"
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

// Its sessions outlive the process, as OpenCode's database does: one JSON file under $HOME.
const STORE = join(process.env.HOME || homedir(), ".fake-opencode", "sessions.json");
let sessions; // id → { cwd, title, updates: [session/update payloads] }
try { sessions = new Map(Object.entries(JSON.parse(readFileSync(STORE, "utf8")))); } catch { sessions = new Map(); }
const save = () => { mkdirSync(dirname(STORE), { recursive: true }); writeFileSync(STORE, JSON.stringify(Object.fromEntries(sessions))); };

const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });
const text = (t) => ({ type: "content", content: { type: "text", text: t } });

let calls = 0;
const pending = new Map();
const request = (method, params) => new Promise((resolve) => {
  const id = `srv-${pending.size + 1}-${calls}`;
  pending.set(id, resolve);
  send({ id, method, params });
});

const sessionResult = (id) => ({
  sessionId: id,
  models: { currentModelId: "fake/fast", availableModels: [{ modelId: "fake/fast", name: "Fake/Fast" }, { modelId: "fake/slow", name: "Fake/Slow" }] },
  modes: { currentModeId: "build", availableModes: [{ id: "build", name: "build" }, { id: "plan", name: "plan" }] },
});

const DIFF = "Index: /w/a.txt\n--- /w/a.txt\n+++ /w/a.txt\n@@ -7,1 +7,1 @@\n-old line\n+new line\n";

async function runPrompt(id, prompt) {
  const s = sessions.get(id);
  s.title ??= prompt.slice(0, 40);
  s.updates.push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: prompt } });
  // What a later session/load replays.
  const keep = (u) => { s.updates.push(u); save(); update(id, u); };
  const reply = (t) => keep({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } });

  const [word] = prompt.split(" ");
  if (["ask", "fail", "edit"].includes(word)) {
    const edit = word === "edit";
    const tool = edit ? "edit" : "bash";
    const kind = edit ? "edit" : "execute";
    const rawInput = edit
      ? { filePath: "/w/a.txt", oldString: "old line", newString: "new line" }
      : { command: prompt.slice(word.length + 1), description: "Runs it" };
    const toolCallId = `call_${++calls}`;
    keep({ sessionUpdate: "tool_call", toolCallId, title: tool, kind, status: "pending", locations: [], rawInput: {} });
    update(id, { sessionUpdate: "tool_call_update", toolCallId, title: tool, kind, status: "in_progress", locations: [], rawInput });
    if (word !== "fail") {
      const r = await request("session/request_permission", {
        sessionId: id,
        toolCall: { toolCallId, status: "pending", title: tool, kind, locations: [], rawInput: edit ? { filepath: "/w/a.txt", diff: DIFF } : {} },
        options: [
          { optionId: "once", kind: "allow_once", name: "Allow once" },
          { optionId: "always", kind: "allow_always", name: "Always allow" },
          { optionId: "reject", kind: "reject_once", name: "Reject" },
        ],
      });
      if (r?.outcome?.optionId === "reject" || r?.outcome?.outcome === "cancelled") {
        const error = "The user rejected permission to use this specific tool call.";
        keep({ sessionUpdate: "tool_call_update", toolCallId, title: tool, kind, status: "failed", rawInput, content: [text(error)], rawOutput: { error } });
        return { stopReason: "end_turn" };
      }
    }
    const output = edit ? "Edit applied successfully." : "out\n";
    keep({
      sessionUpdate: "tool_call_update", toolCallId, title: edit ? "a.txt" : rawInput.description, kind, status: "completed", rawInput,
      content: [text(output), ...(edit ? [{ type: "diff", path: rawInput.filePath, oldText: rawInput.oldString, newText: rawInput.newString }] : [])],
      rawOutput: { output, metadata: edit ? { diff: DIFF } : { output, exit: word === "fail" ? 2 : 0 } },
    });
    reply("Done.");
  } else {
    reply(`Echo: ${prompt}`);
  }
  update(id, { sessionUpdate: "usage_update", used: 1000, size: 100000, cost: { amount: 0.02, currency: "USD" } });
  return { stopReason: "end_turn" };
}

async function handle(m) {
  const p = m.params ?? {};
  switch (m.method) {
    case "initialize":
      return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true, image: true } }, agentInfo: { name: "OpenCode", version: "1.2.3-fake" } } });
    case "session/new": {
      const id = `ses_fake${sessions.size + 1}`;
      sessions.set(id, { cwd: p.cwd, title: null, updates: [] });
      return send({ id: m.id, result: sessionResult(id) });
    }
    case "session/load": {
      const s = sessions.get(p.sessionId);
      if (!s) return send({ id: m.id, error: { code: -32602, message: `session ${p.sessionId} not found` } });
      for (const u of s.updates) update(p.sessionId, u);
      return send({ id: m.id, result: sessionResult(p.sessionId) });
    }
    case "session/list":
      return send({ id: m.id, result: { sessions: [...sessions].map(([sessionId, s]) => ({ sessionId, cwd: s.cwd, title: s.title ?? "New session", updatedAt: new Date().toISOString() })) } });
    case "session/prompt":
      return send({ id: m.id, result: await runPrompt(p.sessionId, p.prompt.map((b) => b.text ?? "").join("")) });
    case "session/set_mode":
    case "session/set_model":
      return send({ id: m.id, result: {} });
    default:
      if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: `unknown method ${m.method}` } });
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.method === undefined) pending.get(m.id)?.(m.result);
  else void handle(m);
});
process.stdin.on("end", () => process.exit(0));
