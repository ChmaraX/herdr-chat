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
//   only, no usage and no end;
// - a sub-agent's updates carry its mark and its id in their call ids. They are plain session/updates, and only while
//   the prompt that started it runs; a client that asks for them (`opencode/child-session-updates`) gets them as
//   `opencode/session/child_update` until the sub-agent is done. Its approvals come under the parent's session, always.
// FAKE_OPENCODE_LOG: every message the host sent, as JSONL.
// Prompts by their first word:
//   "shell <cmd>"  needs approval, exits 0        "fail <cmd>"  needs approval, exits 2
//   "push"         a shell a rule blocks          "locked"      a read that fails on the file's permissions
//   "edit", "patch" (two files)  need approval    "todo"        a to-do list
//   "v1"           version 1's bash and edit      "subagent"    one in the background; its "Done." comes with the reply
//   "kid"          a sub-agent whose shell asks for approval and outlives the turn; "finish" ends that shell
//   "asker"        a sub-agent that asks for approval only once the chat has gone on to a new session
//   "overwrite"    a write over an existing file  "/compact"    a compaction that fails; "/compact works": one that doesn't;
//                  "/compact hangs": one that goes on until session/cancel (not in the recordings);
//                  "/compact stops": the same, told as OpenCode tells it: failed, its error `aborted`
//   "kidcompact"   a sub-agent that compacts its own session, twice: the turn ends before the second is done
//   "chatty"       goes on writing by itself until session/new, which then takes 200 ms
//   "background"   a shell whose end wakes OpenCode: text, a long pause, more text
//   anything else: a text reply "Echo: <prompt>"
import { appendFileSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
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
let askLater = null; // the "asker" sub-agent's approval
let childUpdates = false; // the client asked for them
let turn = null; // the running prompt's request id
let cancel = () => {}; // what session/cancel ends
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

/** Starts a sub-agent: its call in the parent's session, and how its own updates are sent. */
async function subagent(id, title) {
  const child = `ses_child${++n}`;
  const mark = { id: child, parentID: id, depth: 1, title };
  const startedBy = turn;
  const { cwd } = sessions.get(id);
  const own = (o) => send({ method: "opencode/session/child_update", params: { rootSessionId: id, childSessionId: child, parentSessionId: id, depth: 1, title, ...o } });
  const kid = {
    status: (status) => childUpdates && own({ type: "status", status }),
    update(u) {
      const marked = { ...u, _meta: { ...u._meta, [CHILD]: mark } };
      if (childUpdates) own({ type: "update", update: marked });
      else if (turn === startedBy) update(id, marked);
    },
    /** A shell that asks first. Rejected, the sub-agent ends, and OpenCode goes on by itself. */
    shell(command) {
      const toolCallId = `${child}:call_${++n}`;
      const locations = [{ path: cwd }];
      const call = { toolCallId, kind: "execute", locations, rawInput: { command, description: "x", cwd } };
      kid.update({ sessionUpdate: "tool_call", ...call, name: "shell", title: `${title}: shell`, status: "pending", rawInput: { cwd } });
      const going = { sessionUpdate: "tool_call_update", ...call, title: `${title}: ${command}`, status: "in_progress" };
      kid.update(going);
      void request("session/request_permission", {
        sessionId: id,
        toolCall: { ...call, name: "shell", title: command, status: "pending", _meta: { [CHILD]: mark } },
        options: [{ optionId: "once", kind: "allow_once", name: "Allow once" }, { optionId: "always", kind: "allow_always", name: "Always allow" }, { optionId: "reject", kind: "reject_once", name: "Reject" }],
      }).then((r) => {
        if (r?.outcome?.optionId === "once") return kid.update(going);
        const error = "The user declined this tool call";
        kid.update({ ...going, status: "failed", content: [text(error)], rawOutput: { metadata: {}, error } });
        kid.status("completed");
        say(id, "Back.");
      });
      return () => {
        kid.update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", locations, content: [text("all passed\n")], rawOutput: { metadata: { status: "completed", truncated: false, exit: 0 } } });
        kid.status("completed");
      };
    },
  };
  sessions.set(child, { cwd, title, parent: id, updates: [] });
  await tool(id, { name: "subagent", kind: "think", input: { agent: "general", description: title, prompt: "Go." }, output: `The subagent is working in the background (sessionID: ${child}).`, metadata: { sessionID: child, status: "running" } });
  kid.status("running");
  return kid;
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
      const kid = await subagent(id, "Look around");
      kid.update({ sessionUpdate: "agent_thought_chunk", messageId: "msg_kid:reasoning:0", content: { type: "text", text: "kid-thought" } });
      kid.update(chunk("msg_kid", "KID-"));
      kid.update(chunk("msg_kid", "TEXT"));
      const todos = [{ content: "Look", status: "completed" }, { content: "Tell", status: "pending" }];
      const todo = { toolCallId: `kid:call_${++n}`, locations: [] };
      kid.update({ sessionUpdate: "tool_call", ...todo, name: "todowrite", title: "Look around: todowrite", kind: "other", status: "pending", rawInput: {} });
      kid.update({ sessionUpdate: "tool_call_update", ...todo, status: "completed", content: [text("Todos updated")], rawOutput: { metadata: { todos, truncated: false } } });
      kid.update(chunk("msg_kid2", "KID-END"));
      kid.status("completed");
      say(id, "The ", "child is off.");
      after = () => say(id, "Done.");
      return { stopReason: "end_turn", after };
    }
    case "kid": {
      finishKid = (await subagent(id, "Test it")).shell("npm test");
      say(id, "It is ", "testing.");
      return { stopReason: "end_turn" };
    }
    case "asker": {
      const kid = await subagent(id, "Late asker");
      askLater = () => kid.shell("echo leaked");
      say(id, "It is off.");
      return { stopReason: "end_turn" };
    }
    case "kidcompact": {
      const kid = await subagent(id, "Long one");
      const compaction = (status) => kid.update({ sessionUpdate: "session_info_update", _meta: { "opencode/compaction": { messageId: "msg_kc", reason: "auto", status } } });
      compaction("started");
      compaction("completed");
      compaction("started");
      say(id, "It is off.");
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
      const compaction = (c) => {
        const u = { sessionUpdate: "session_info_update", _meta: { "opencode/compaction": { messageId: "msg_c", reason: "manual", ...c } } };
        update(id, u);
        if (c.status !== "started") s.updates.push(u); // a replay has only how it ended
        save();
      };
      compaction({ status: "started" });
      if (rest[0] === "hangs" || rest[0] === "stops") {
        await new Promise((r) => (cancel = r));
        if (rest[0] === "stops") compaction({ status: "failed", error: { type: "aborted", message: "Compaction cancelled" } });
        return { stopReason: "cancelled" };
      }
      if (rest[0] === "works") compaction({ status: "completed" });
      else compaction({ status: "failed", error: { type: "compaction.failed", message: "Compaction summary did not match the required template" } });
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
      childUpdates = p.clientCapabilities?._meta?.["opencode/child-session-updates"] === true;
      return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true, image: true }, sessionCapabilities: { close: {}, list: {}, resume: {} }, _meta: { "opencode/child-session-updates": true } }, agentInfo: { name: "OpenCode", version: "2.7.0" } });
    case "session/new": {
      if (chatty) await sleep(200);
      chatty = false;
      const id = `ses_fake${sessions.size}`;
      sessions.set(id, { cwd: p.cwd, title: null, updates: [] });
      reply({ sessionId: id, ...sessionResult() });
      askLater?.();
      askLater = null;
      return update(id, { sessionUpdate: "available_commands_update", availableCommands: [{ name: "init", description: "guided AGENTS.md setup" }, { name: "compact", description: "Compact the session" }] });
    }
    case "session/load": {
      const s = sessions.get(p.sessionId);
      if (!s) return refuse(-32602, `Invalid params: session not found: ${p.sessionId}`, { sessionId: p.sessionId });
      if (s.cwd !== p.cwd) return refuse(-32602, `Invalid params: session ${p.sessionId} does not belong to cwd: ${p.cwd}`, { sessionId: p.sessionId, cwd: p.cwd, directory: s.cwd });
      for (const u of s.updates) update(p.sessionId, u);
      return reply(sessionResult());
    }
    case "session/cancel":
      return cancel();
    case "session/list": {
      // Pages of two; every page with a session in it names a next one.
      const from = Number(p.cursor ?? 0);
      const page = [...sessions].filter(([, s]) => !p.cwd || s.cwd === p.cwd).slice(from, from + 2);
      return reply({ ...(page.length ? { nextCursor: String(from + 2) } : {}), sessions: page.map(([sessionId, s]) => ({
        sessionId, cwd: s.cwd, title: s.title ?? "New session", updatedAt: new Date().toISOString(),
        ...(s.parent ? { _meta: { [CHILD]: { id: sessionId, parentID: s.parent, title: s.title } } } : {}),
      })) });
    }
    case "session/prompt": {
      turn = m.id;
      const { stopReason, after } = await runPrompt(p.sessionId, p.prompt.map((b) => b.text ?? "").join(""));
      update(p.sessionId, { sessionUpdate: "usage_update", used: 1230, size: 100000, cost: { amount: 0.02, currency: "USD" } });
      reply({ stopReason, usage: { inputTokens: 1200, outputTokens: 30, totalTokens: 1230 }, _meta: {} });
      turn = null;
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
  if (process.env.FAKE_OPENCODE_LOG) appendFileSync(process.env.FAKE_OPENCODE_LOG, line + "\n");
  const m = JSON.parse(line);
  if (m.method === undefined) pending.get(m.id)?.(m.result);
  else void handle(m);
});
process.stdin.on("end", () => process.exit(0));
