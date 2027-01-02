#!/usr/bin/env node
// fake-opencode: a scriptable stand-in for `opencode acp` (ACP, JSON-RPC 2.0 over LF-framed JSONL on stdio). Node, no
// dependencies. Its frames are those recorded from the real OpenCode 2.7.0 (with a stand-in model), shortened:
// - a tool call opens as `pending` with its name and no input (a shell: its cwd); the input comes with the updates;
//   the one that completes it carries no name, kind or input;
// - an approval carries the whole input; a rejected call ends `failed` and its turn `cancelled`; one a rule blocks is
//   never asked for;
// - results are in rawOutput.metadata: a shell's `exit`, an edit's `files[].patch`, `todos`;
// - every chunk has its message's id; a replay sends each message whole, and a shell's title is its command;
// - models, effort and mode are config options; session/set_model doesn't exist;
// - a sub-agent and a background shell outlive their turn. When one ends, OpenCode goes on with no prompt: chunks
//   only, no usage and no end.
// Not in the recording: where a sub-agent's updates carry their mark (`update._meta`, from the report of that run), and
// that its approvals come as any other.
// Prompts by their first word:
//   "shell <cmd>"  needs approval, exits 0        "fail <cmd>"  needs approval, exits 2
//   "push"         a shell a rule blocks          "locked"      a read that fails on the file's permissions
//   "edit", "patch" (two files)  need approval    "todo"        a to-do list
//   "v1"           version 1's bash and edit      "subagent"    one in the background; its "Done." comes with the reply
//   "kid"          a sub-agent whose shell asks for approval and outlives the turn; "finish" ends that shell
//   "overwrite"    a write over an existing file  "/compact"    a compaction that fails
//   "chatty"       goes on writing by itself until session/new, which then takes 200 ms
//   "background"   a shell whose end wakes OpenCode: text, a long pause, more text
//   anything else: a text reply "Echo: <prompt>"
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const CHILD = "opencode/child-session";
// Its sessions outlive the process, as OpenCode's database does: one JSON file under $HOME. One is another folder's.
const STORE = join(process.env.HOME || homedir(), ".fake-opencode", "sessions.json");
let sessions; // id → { cwd, title, parent?, updates: [what session/load replays] }
try { sessions = new Map(Object.entries(JSON.parse(readFileSync(STORE, "utf8")))); } catch {
  sessions = new Map([["ses_elsewhere", { cwd: "/somewhere/else", title: "Elsewhere", updates: [] }]]);
}
const save = () => { mkdirSync(dirname(STORE), { recursive: true }); writeFileSync(STORE, JSON.stringify(Object.fromEntries(sessions))); };

const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (t) => ({ type: "content", content: { type: "text", text: t } });
const chunk = (messageId, t) => ({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text: t } });

let n = 0;
let finishKid = null; // ends the "kid" sub-agent's shell
let chatty = false;
const pending = new Map();
const request = (method, params) => new Promise((resolve) => {
  const id = n++;
  pending.set(id, resolve);
  send({ id, method, params });
});

const current = { model: "fake/fast", effort: "default", mode: "build" };
const MODES = [{ id: "build", name: "Build", description: "The default agent." }, { id: "plan", name: "Plan", description: "Read-only agent." }];
const select = (id, name, category, options) => ({ id, name, category, type: "select", currentValue: current[id], options });
const configOptions = () => [
  select("model", "Model", "model", [{ value: "fake/fast", name: "Fake / Fast" }, { value: "fake/slow", name: "Fake / Slow" }]),
  select("effort", "Effort", "thought_level", [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "default", name: "Default" }]),
  select("mode", "Session Mode", "mode", MODES.map(({ id, ...m }) => ({ value: id, ...m }))),
];
const sessionResult = () => ({ configOptions: configOptions(), modes: { currentModeId: current.mode, availableModes: MODES } });

const patchOf = (file, hunk) => `Index: ${file}\n${"=".repeat(67)}\n--- ${file}\n+++ ${file}\n${hunk}`;

/** One tool call, live and as a replay has it. Resolves false when the person rejected it. */
async function tool(id, { name, kind, input, title = name, locations = [], ask = false, error, output, metadata }) {
  const toolCallId = `call_${++n}`;
  const call = { kind, title, locations, rawInput: input };
  const { updates } = sessions.get(id);
  updates.push({ sessionUpdate: "tool_call", toolCallId, name, status: "pending", ...call });
  const end = (u) => { updates.push(u); save(); update(id, u); };
  const fail = (e) => end({ sessionUpdate: "tool_call_update", toolCallId, status: "failed", ...call, content: [text(e)], rawOutput: { metadata: {}, error: e } });

  update(id, { sessionUpdate: "tool_call", toolCallId, name, title: name, kind, status: "pending", locations: [], rawInput: name === "shell" ? { cwd: input.cwd } : {} });
  update(id, { sessionUpdate: "tool_call_update", toolCallId, status: "in_progress", ...call });
  if (ask) {
    const r = await request("session/request_permission", {
      sessionId: id,
      toolCall: { toolCallId, name, status: "pending", ...call },
      options: [{ optionId: "once", kind: "allow_once", name: "Allow once" }, { optionId: "always", kind: "allow_always", name: "Always allow" }, { optionId: "reject", kind: "reject_once", name: "Reject" }],
    });
    if (r?.outcome?.outcome !== "selected" || r.outcome.optionId === "reject") {
      fail("The user declined this tool call");
      return false;
    }
  }
  if (error) fail(error);
  else end({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", locations, content: [text(output)], rawOutput: { metadata: { ...metadata, truncated: false } } });
  return true;
}

/** A message, in two chunks; its replay has it whole. */
function say(id, a, b = "") {
  const messageId = `msg_${++n}`;
  for (const t of [a, b]) if (t) update(id, chunk(messageId, t));
  sessions.get(id).updates.push(chunk(messageId, a + b));
  save();
}

/** Runs a prompt. Returns its stop reason, and what OpenCode does by itself after it. */
async function runPrompt(id, prompt) {
  const s = sessions.get(id);
  if (!s.title) update(id, { sessionUpdate: "session_info_update", title: (s.title = prompt.slice(0, 40)) });
  s.updates.push({ sessionUpdate: "user_message_chunk", messageId: `msg_${++n}`, content: { type: "text", text: prompt } });
  const [word, ...rest] = prompt.split(" ");
  const shell = (command, o) => tool(id, { name: "shell", kind: "execute", title: command, locations: [{ path: s.cwd }], input: { command, description: "Runs it", cwd: s.cwd, ...o.input }, ...o.call });
  const file = join(s.cwd, "a.txt");
  let after;
  let ran = true;
  switch (word) {
    case "shell":
      ran = await shell(rest.join(" "), { call: { ask: true, output: "out\n", metadata: { status: "completed", exit: 0 } } });
      break;
    case "fail":
      ran = await shell(rest.join(" "), { call: { ask: true, output: "oops\n", metadata: { status: "completed", exit: 2 } } });
      break;
    case "push":
      await shell("git push origin", { call: { error: "Permission denied: shell" } });
      break;
    case "locked":
      await tool(id, { name: "read", kind: "read", input: { path: "/etc/shadow" }, error: "Permission denied: /etc/shadow" });
      break;
    case "edit":
      ran = await tool(id, { name: "edit", kind: "edit", ask: true, locations: [{ path: file }], input: { path: file, oldString: "three", newString: "THREE" }, output: "Edited a.txt (1 replacement)",
        metadata: { files: [{ file: "a.txt", patch: patchOf("a.txt", "@@ -7,2 +7,2 @@\n two\n-three\n+THREE\n"), status: "modified", additions: 1, deletions: 1 }] } });
      break;
    case "patch":
      ran = await tool(id, { name: "patch", kind: "edit", ask: true, locations: [{ path: file }, { path: join(s.cwd, "b.txt") }], output: "Success. Updated the following files:\nM a.txt\nA b.txt",
        input: { patchText: "*** Begin Patch\n*** Update File: a.txt\n@@\n one\n-2\n+TWO\n*** Add File: b.txt\n+bee\n*** End Patch" },
        metadata: { files: [{ file: "a.txt", patch: patchOf(file, "@@ -1,2 +1,2 @@\n one\n-2\n+TWO\n"), status: "modified" }, { file: "b.txt", patch: patchOf(join(s.cwd, "b.txt"), "@@ -0,0 +1,1 @@\n+bee\n"), status: "added" }] } });
      break;
    case "todo": {
      const todos = [{ content: "First", status: "completed" }, { content: "Second", status: "in_progress" }, { content: "Third", status: "pending" }];
      await tool(id, { name: "todowrite", kind: "other", input: { todos: todos.map((t) => ({ ...t, priority: "high" })) }, output: "Todos updated: 1/3 completed", metadata: { todos } });
      break;
    }
    case "v1":
      await tool(id, { name: "bash", kind: "execute", title: "echo old", input: { command: "echo old", description: "Prints" }, output: "old\n", metadata: { exit: 0 } });
      await tool(id, { name: "edit", kind: "edit", input: { filePath: file, oldString: "one", newString: "ONE" }, output: "Edit applied successfully.", metadata: { diff: patchOf(file, "@@ -1,1 +1,1 @@\n-one\n+ONE\n") } });
      break;
    case "subagent": {
      const child = `ses_child${++n}`;
      const _meta = { [CHILD]: { id: child, parentID: id, title: "Look around" } };
      sessions.set(child, { cwd: s.cwd, title: "Look around", parent: id, updates: [] });
      await tool(id, { name: "subagent", kind: "think", input: { agent: "general", description: "Look around", prompt: "Look." }, output: `The subagent is working in the background (sessionID: ${child}).`, metadata: { sessionID: child, status: "running" } });
      update(id, { sessionUpdate: "agent_thought_chunk", messageId: "msg_kid:reasoning:0", content: { type: "text", text: "kid-thought" }, _meta });
      update(id, { ...chunk("msg_kid", "KID-TEXT"), _meta });
      say(id, "The ", "child is off.");
      after = () => say(id, "Done.");
      return { stopReason: "end_turn", after };
    }
    case "kid": {
      const child = `ses_child${++n}`;
      const kid = (u) => update(id, { ...u, _meta: { [CHILD]: { id: child, parentID: id, title: "Test it" } } });
      sessions.set(child, { cwd: s.cwd, title: "Test it", parent: id, updates: [] });
      await tool(id, { name: "subagent", kind: "think", input: { agent: "general", description: "Test it", prompt: "Test." }, output: `The subagent is working in the background (sessionID: ${child}).`, metadata: { sessionID: child, status: "running" } });
      const toolCallId = `call_${++n}`;
      const locations = [{ path: s.cwd }];
      const call = { toolCallId, kind: "execute", title: "npm test", locations, rawInput: { command: "npm test", cwd: s.cwd } };
      kid({ sessionUpdate: "tool_call", ...call, name: "shell", title: "shell", status: "pending", rawInput: { cwd: s.cwd } });
      kid({ sessionUpdate: "tool_call_update", ...call, status: "in_progress" });
      void request("session/request_permission", { sessionId: id, toolCall: { ...call, name: "shell", status: "pending" }, options: [{ optionId: "once", kind: "allow_once", name: "Allow once" }, { optionId: "reject", kind: "reject_once", name: "Reject" }] }).then((r) => {
        if (r?.outcome?.optionId === "once") kid({ sessionUpdate: "tool_call_update", ...call, status: "in_progress" });
        else kid({ sessionUpdate: "tool_call_update", ...call, status: "failed", rawOutput: { metadata: {}, error: "The user declined this tool call" } });
      });
      finishKid = () => kid({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", locations, content: [text("all passed\n")], rawOutput: { metadata: { status: "completed", truncated: false, exit: 0 } } });
      say(id, "It is ", "testing.");
      return { stopReason: "end_turn" };
    }
    case "finish":
      finishKid();
      break;
    case "overwrite":
      await tool(id, { name: "write", kind: "edit", locations: [{ path: file }], input: { path: file, content: "one\n2\n" }, output: "Wrote file successfully: a.txt",
        metadata: { files: [{ file: "a.txt", patch: patchOf("a.txt", "@@ -1,3 +1,2 @@\n one\n-two\n-three\n+2\n"), status: "modified", additions: 1, deletions: 2 }] } });
      break;
    case "/compact": {
      const compaction = (c) => update(id, { sessionUpdate: "session_info_update", _meta: { "opencode/compaction": { messageId: "msg_c", reason: "manual", ...c } } });
      compaction({ status: "started" });
      compaction({ status: "failed", error: { type: "compaction.failed", message: "Compaction summary did not match the required template" } });
      return { stopReason: "end_turn" };
    }
    case "chatty":
      chatty = true;
      say(id, "Started.");
      after = async () => {
        for (; chatty; await sleep(20)) update(id, chunk("msg_old", "old "));
      };
      return { stopReason: "end_turn", after };
    case "background":
      await shell("sleep 1; echo late", { input: { background: true }, call: { output: "Command moved to the background (shell ID: sh_1).", metadata: { status: "running", shellID: "sh_1", pid: 341 } } });
      say(id, "Started ", "it.");
      after = async () => {
        await sleep(300);
        update(id, chunk("msg_late", "Late "));
        await sleep(200);
        update(id, chunk("msg_late", "one."));
        await sleep(4000);
        update(id, chunk("msg_late", "And more."));
      };
      return { stopReason: "end_turn", after };
    default:
      say(id, "Echo: ", prompt);
      return { stopReason: "end_turn" };
  }
  if (!ran) return { stopReason: "cancelled" };
  say(id, "Done", ".");
  return { stopReason: "end_turn" };
}

async function handle(m) {
  const p = m.params ?? {};
  const reply = (result) => send({ id: m.id, result });
  const refuse = (code, message, data) => send({ id: m.id, error: { code, message, data } });
  switch (m.method) {
    case "initialize":
      return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true, image: true }, sessionCapabilities: { close: {}, list: {}, resume: {} }, _meta: { "opencode/child-session-updates": true } }, agentInfo: { name: "OpenCode", version: "2.7.0" } });
    case "session/new": {
      if (chatty) await sleep(200);
      chatty = false;
      const id = `ses_fake${sessions.size}`;
      sessions.set(id, { cwd: p.cwd, title: null, updates: [] });
      reply({ sessionId: id, ...sessionResult() });
      return update(id, { sessionUpdate: "available_commands_update", availableCommands: [{ name: "init", description: "guided AGENTS.md setup" }, { name: "compact", description: "Compact the session" }] });
    }
    case "session/load": {
      const s = sessions.get(p.sessionId);
      if (!s) return refuse(-32602, `Invalid params: session not found: ${p.sessionId}`, { sessionId: p.sessionId });
      if (s.cwd !== p.cwd) return refuse(-32602, `Invalid params: session ${p.sessionId} does not belong to cwd: ${p.cwd}`, { sessionId: p.sessionId, cwd: p.cwd, directory: s.cwd });
      for (const u of s.updates) update(p.sessionId, u);
      return reply(sessionResult());
    }
    case "session/list":
      return reply({ sessions: [...sessions].filter(([, s]) => !p.cwd || s.cwd === p.cwd).map(([sessionId, s]) => ({
        sessionId, cwd: s.cwd, title: s.title ?? "New session", updatedAt: new Date().toISOString(),
        ...(s.parent ? { _meta: { [CHILD]: { id: sessionId, parentID: s.parent, title: s.title } } } : {}),
      })) });
    case "session/prompt": {
      const { stopReason, after } = await runPrompt(p.sessionId, p.prompt.map((b) => b.text ?? "").join(""));
      update(p.sessionId, { sessionUpdate: "usage_update", used: 1230, size: 100000, cost: { amount: 0.02, currency: "USD" } });
      reply({ stopReason, usage: { inputTokens: 1200, outputTokens: 30, totalTokens: 1230 }, _meta: {} });
      return after?.();
    }
    case "session/set_config_option":
      current[p.configId] = p.value;
      return reply({ configOptions: configOptions() });
    case "session/set_mode":
      current.mode = p.modeId;
      return reply({});
    default:
      if (m.id !== undefined) refuse(-32601, `"Method not found": ${m.method}`, { method: m.method });
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.method === undefined) pending.get(m.id)?.(m.result);
  else void handle(m);
});
process.stdin.on("end", () => process.exit(0));
