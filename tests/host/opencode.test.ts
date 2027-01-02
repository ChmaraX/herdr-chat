// OpenCode (`opencode acp`) through the real host and a real client, on tests/fake-opencode, which sends the frames
// recorded from OpenCode 2.7.0. Its HOME is the test's temp dir, so the chat's locks (beside OpenCode's data dir)
// stay inside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Host, idle, sleep, strip, ROOT } from "./harness.ts";
import { lockPath } from "../../host/registry.ts";

const FAKE_OPENCODE = join(ROOT, "tests", "fake-opencode", "fake-opencode.mjs");
if (process.platform !== "win32") chmodSync(FAKE_OPENCODE, 0o755);

const errors = (c: any) => c.items.filter((i: any) => i.kind === "notice" && i.level === "error").map((i: any) => i.text);
const asked = (x: any) => x.state.dialog?.method === "permission";
const tools = (c: any) => c.items.filter((i: any) => i.kind === "tool");
const answers = (c: any) => c.items.filter((i: any) => i.kind === "assistant" && i.text && !i.parent).map((i: any) => i.text);
const own = (c: any) => c.items.filter((i: any) => i.kind === "notice" && /working on its own/.test(i.text));

async function start(name: string): Promise<Host> {
  const h = new Host({ name, provider: "opencode", agent: FAKE_OPENCODE });
  h.opts.env = { HOME: join(h.dir, "home"), XDG_DATA_HOME: "", FAKE_OPENCODE_LOG: join(h.dir, "opencode-rpc.jsonl") };
  await h.start();
  await h.client.waitFor(idle, 10_000);
  return h;
}

/** How the host answered each approval, in order: the option, or "cancelled". Waits for `count` of them. */
async function outcomes(h: Host, count: number): Promise<string[]> {
  for (let i = 0; ; i++) {
    const sent = readFileSync(h.opts.env!.FAKE_OPENCODE_LOG!, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const out = sent.filter((m) => m.result?.outcome).map((m) => m.result.outcome.optionId ?? m.result.outcome.outcome);
    if (out.length >= count || i === 60) return out;
    await sleep(50);
  }
}

/** Sends a prompt, answers its approval (when `choice` is given), and returns what the approval showed and the call's card. */
async function run(c: any, text: string, choice?: string): Promise<{ tool: any; card: any }> {
  const before = tools(c).length;
  await c.req("send", { text });
  let tool: any = null;
  if (choice) {
    await c.waitFor(asked, 5000, `the approval of "${text}"`);
    tool = c.state.dialog.tool;
    await c.req("dialog_answer", { dialog: c.state.dialog.id, choice });
  }
  await c.waitFor((x: any) => idle(x) && tools(x).length > before, 5000, `"${text}" ran`);
  return { tool, card: tools(c)[before] };
}

test("opencode: approvals and cards say what a call does: a shell and its exit code, an edit, a patch of two files, a sub-agent, version 1's tools", async () => {
  const h = await start("opencode-tools");
  try {
    const c = h.client;
    assert.equal(c.state.providerName, "OpenCode");

    let r = await run(c, "shell echo out", "once");
    assert.equal(r.tool.title, "$ echo out");
    assert.deepEqual([r.card.title, r.card.status, r.card.detail.exitCode], ["$ echo out", "done", 0]);
    r = await run(c, "fail make test", "once");
    assert.deepEqual([r.card.title, r.card.status, r.card.detail.exitCode], ["$ make test", "error", 2]);

    r = await run(c, "edit", "once");
    assert.equal(r.tool.title, "Edit a.txt");
    assert.deepEqual([r.tool.detail.added, r.tool.detail.removed], [1, 1], "the approval shows the change");
    assert.equal(r.card.title, "Edit a.txt");
    assert.match(r.card.detail.diff, /@@ -7,2 \+7,2 @@/, "the real patch, with its place in the file");

    r = await run(c, "patch", "once");
    assert.equal(r.tool.title, "Edit a.txt (+1)", "the approval says there is another file");
    assert.deepEqual([r.tool.detail.added, r.tool.detail.removed], [2, 1], "and shows both files' changes");
    assert.match(JSON.stringify(r.tool.detail.diffLines), /b\.txt.*bee/);
    assert.equal(r.card.title, "Edit a.txt (+1)");
    assert.match(r.card.detail.diff, /TWO[^]*b\.txt[^]*bee/);

    r = await run(c, "overwrite");
    assert.deepEqual([r.card.title, r.card.detail.type, r.card.detail.removed], ["Write a.txt", "edit", 2], "a write over a file shows what it replaced");

    r = await run(c, "subagent");
    assert.equal(r.card.title, "Agent Look around");
    assert.equal(r.card.detail.agentType, "general");

    r = await run(c, "v1");
    assert.equal(r.card.title, "$ echo old");
    const edit = tools(c).at(-1);
    assert.equal(edit.title, "Edit a.txt");
    assert.match(edit.detail.diff, /ONE/);
    assert.deepEqual(errors(c), []);
    h.artifact("opencode-tools");
  } finally {
    await h.stop();
  }
});

test("opencode: a call the person rejects, or a rule blocks, is declined; a file's own permission error is a failure", async () => {
  const h = await start("opencode-declined");
  try {
    const c = h.client;
    const rejected = (await run(c, "shell rm -rf build", "reject")).card;
    assert.deepEqual([rejected.title, rejected.status], ["$ rm -rf build", "declined"]);
    const blocked = (await run(c, "push")).card;
    assert.deepEqual([blocked.title, blocked.status], ["$ git push origin", "declined"]);
    assert.equal((await run(c, "locked")).card.status, "error");
  } finally {
    await h.stop();
  }
});

test("opencode: model (picked, and typed by its own id), effort and mode change; a to-do list is the chat's plan", async () => {
  const h = await start("opencode-settings");
  try {
    const c = h.client;
    assert.equal(c.state.model?.id, "fake/fast");
    await c.req("set_model", { model: "opencode/fake/slow" }); // the picker's
    await c.waitFor((x: any) => x.state.model?.id === "fake/slow", 3000, "picked");
    await c.req("set_model", { model: "fake/fast" }); // /model fake/fast
    await c.waitFor((x: any) => x.state.model?.id === "fake/fast", 3000, "typed");
    assert.deepEqual(c.state.capabilities.thinkingLevels, ["low", "high", "default"]);
    await assert.rejects(c.req("set_model", { model: "fake/nope" }), /OpenCode has no model fake\/nope/);
    assert.equal(c.state.model?.id, "fake/fast", "an unknown model changes nothing");
    await c.req("set_thinking", { level: "high" });
    await c.waitFor((x: any) => x.state.thinking === "high", 3000, "effort");
    assert.deepEqual(c.state.capabilities.permissionModes.map((m: any) => m.id), ["build", "plan"]);
    await c.req("set_permission_mode", { mode: "plan" });
    await c.waitFor((x: any) => x.state.permissionMode === "plan", 3000, "mode");

    await run(c, "todo");
    assert.deepEqual(strip(c), [["First", "completed"], ["Second", "in_progress"], ["Third", "pending"]]);
    await c.waitFor((x: any) => x.state.usage?.cost === 0.02, 3000, "the session's spend");
  } finally {
    await h.stop();
  }
});

test("opencode: a sub-agent's words and to-do list are under its card, not in the answer, and what OpenCode says by itself right after the turn is a message of its own", async () => {
  const h = await start("opencode-subagent");
  try {
    const c = h.client;
    await c.req("send", { text: "subagent" });
    await c.waitFor((x: any) => idle(x) && answers(x).includes("Done."), 5000, "the late message");
    assert.deepEqual(answers(c), ["The child is off.", "Done."]);
    const nested = c.items.filter((i: any) => i.parent === tools(c)[0].id);
    assert.deepEqual(nested.filter((i: any) => i.text).map((i: any) => [i.kind, i.text]), [["thinking", "kid-thought"], ["assistant", "KID-TEXT"], ["assistant", "KID-END"]]);
    assert.match(JSON.stringify(nested.filter((i: any) => i.kind === "plan")), /Look.*completed.*Tell.*pending/);
    assert.equal(strip(c), null, "the sub-agent's list isn't the chat's");
    const first = c.state.sessionFile as string;
    await c.req("new_session");
    await c.waitFor((x: any) => idle(x) && !tools(x).length, 5000, "new session");
    await c.req("switch_session", { path: first });
    await c.waitFor((x: any) => tools(x).length === 1, 5000, "history");
    assert.deepEqual(answers(c), ["The child is off.", "Done."], "the same after /resume");
  } finally {
    await h.stop();
  }
});

test("opencode: a sub-agent's shell that outlives the turn: under the sub-agent's card, its approval waits for the person, it runs on through the next prompts, and keeps its command", async () => {
  const h = await start("opencode-kid");
  try {
    const c = h.client;
    await c.req("send", { text: "kid" });
    await c.waitFor((x: any) => idle(x) && answers(x).includes("It is testing."), 5000, "the turn ended");
    const [agent, shell] = tools(c);
    assert.deepEqual([agent.title, shell.title, shell.parent], ["Agent Test it", "$ npm test", agent.id]);
    assert.ok(asked(c), "the approval is still there");
    assert.equal(shell.status, "running");
    await c.req("dialog_answer", { dialog: c.state.dialog.id, choice: "once" });

    await c.req("send", { text: "hello" });
    await c.waitFor((x: any) => idle(x) && answers(x).includes("Echo: hello"), 5000, "a prompt meanwhile");
    assert.deepEqual([tools(c)[1].title, tools(c)[1].status], ["$ npm test", "running"]);
    await c.req("send", { text: "finish" });
    await c.waitFor((x: any) => idle(x) && tools(x)[1].status === "done", 5000, "the shell ended");
    assert.deepEqual([tools(c).length, tools(c)[1].title, tools(c)[1].detail.exitCode], [2, "$ npm test", 0]);
    assert.match(tools(c)[1].output, /all passed/);
    h.artifact("opencode-kid");
  } finally {
    await h.stop();
  }
});

test("opencode: a sub-agent's shell rejected after the turn: its card ends, with no prompt to bring the news", async () => {
  const h = await start("opencode-kid-rejected");
  try {
    const c = h.client;
    await c.req("send", { text: "kid" });
    await c.waitFor((x: any) => idle(x) && asked(x) && answers(x).includes("It is testing."), 5000, "asked, and the turn ended");
    await c.req("dialog_answer", { dialog: c.state.dialog.id, choice: "reject" });
    await c.waitFor((x: any) => tools(x)[1].status === "declined", 3000, "the card ended");
    await c.waitFor((x: any) => answers(x).includes("Back."), 3000, "OpenCode goes on");
  } finally {
    await h.stop();
  }
});

test("opencode: an approval never crosses into another session: asked by the one left, or open when it is left, it is cancelled and not shown", async () => {
  const h = await start("opencode-other-session");
  try {
    const c = h.client;
    await c.req("send", { text: "asker" });
    await c.waitFor((x: any) => idle(x) && answers(x).includes("It is off."), 5000, "the turn ended");
    const first = c.state.sessionFile as string;
    await c.req("new_session"); // the old session's sub-agent asks now
    assert.deepEqual(await outcomes(h, 1), ["cancelled"], "answered without the person");
    assert.equal(c.state.dialog, null);
    assert.equal(c.items.length, 0, "the new chat is empty");

    await c.req("send", { text: "kid" });
    await c.waitFor((x: any) => idle(x) && asked(x), 5000, "an approval open in this one");
    await c.req("switch_session", { path: first });
    await c.waitFor((x: any) => answers(x).includes("It is off.") && !x.state.dialog, 5000, "gone with its session");
    assert.deepEqual(await outcomes(h, 2), ["cancelled", "cancelled"]);

    await c.req("send", { text: "kid" });
    await c.waitFor((x: any) => idle(x) && asked(x), 5000, "its own approval still shows");
    await c.req("new_session");
    await c.waitFor((x: any) => !x.state.dialog && !x.items.length, 5000, "gone on /new too");
    assert.deepEqual(await outcomes(h, 3), ["cancelled", "cancelled", "cancelled"]);
    assert.deepEqual(errors(c), []);
    h.artifact("opencode-other-session");
  } finally {
    await h.stop();
  }
});

test("opencode: /new while it writes by itself: nothing of the old session gets into the new chat", async () => {
  const h = await start("opencode-new");
  try {
    const c = h.client;
    await c.req("send", { text: "chatty" });
    await c.waitFor((x: any) => answers(x).some((t: string) => t.startsWith("old")), 5000, "it writes by itself");
    await c.req("new_session");
    await c.waitFor((x: any) => idle(x) && !x.items.length, 5000, "an empty chat");
    await c.req("send", { text: "hello" });
    await c.waitFor((x: any) => idle(x) && answers(x).includes("Echo: hello"), 5000, "answered");
    assert.deepEqual(answers(c), ["Echo: hello"]);
  } finally {
    await h.stop();
  }
});

test("opencode: a compaction is one line that ends with how it went, also on Esc and after /resume", async () => {
  const h = await start("opencode-compact");
  try {
    const c = h.client;
    await c.req("send", { text: "/compact" });
    await c.waitFor((x: any) => idle(x) && errors(x).length > 0, 5000, "the failure");
    const said = () => c.items.filter((i: any) => i.source === "compaction").map((i: any) => i.text);
    const ended = ["Compaction failed: Compaction summary did not match the required template", "Compacted the conversation."];
    assert.deepEqual(said(), ended.slice(0, 1));
    await c.req("send", { text: "/compact works" });
    await c.waitFor((x: any) => idle(x) && said().length === 2, 5000, "the one that works");
    assert.deepEqual(said(), ended);

    await c.req("send", { text: "/compact hangs" });
    await c.waitFor((x: any) => x.state.phase === "compacting", 5000, "compacting");
    await c.req("abort");
    await c.waitFor(idle, 5000, "Esc ends it");
    assert.deepEqual(said(), [...ended, "Compaction cancelled."]);

    const first = c.state.sessionFile as string;
    await c.req("new_session");
    await c.waitFor((x: any) => idle(x) && !x.items.length, 5000, "new session");
    await c.req("switch_session", { path: first });
    await c.waitFor((x: any) => idle(x) && said().length > 0, 5000, "history");
    assert.deepEqual(said(), ended);
  } finally {
    await h.stop();
  }
});

test("opencode: Esc during /compact reads as cancelled, not as a failure, also after /resume", async () => {
  const h = await start("opencode-compact-esc");
  try {
    const c = h.client;
    const said = () => c.items.filter((i: any) => i.source === "compaction").map((i: any) => [i.level, i.text]);
    await c.req("send", { text: "/compact stops" });
    await c.waitFor((x: any) => x.state.phase === "compacting", 5000, "compacting");
    await c.req("abort");
    await c.waitFor(idle, 5000, "Esc ends it");
    assert.deepEqual(said(), [["info", "Compaction cancelled."]]);

    const first = c.state.sessionFile as string;
    await c.req("new_session");
    await c.waitFor((x: any) => idle(x) && !x.items.length, 5000, "new session");
    await c.req("switch_session", { path: first });
    await c.waitFor((x: any) => idle(x) && said().length > 0, 5000, "history");
    assert.deepEqual(said(), [["info", "Compaction cancelled."]]);
  } finally {
    await h.stop();
  }
});

test("opencode: a sub-agent's compaction isn't shown as the chat's own", async () => {
  const h = await start("opencode-compact-kid");
  try {
    const c = h.client;
    await c.req("send", { text: "kidcompact" });
    await c.waitFor((x: any) => idle(x) && answers(x).includes("It is off."), 5000, "the turn ended");
    assert.deepEqual(c.items.filter((i: any) => i.source === "compaction"), []);
  } finally {
    await h.stop();
  }
});

test("opencode: work it goes on with by itself after a background shell: the chat says so once, closes the message, loses no later text, and takes the next prompt", async () => {
  const h = await start("opencode-background");
  try {
    const c = h.client;
    const { card } = await run(c, "background");
    assert.equal(card.detail.exitCode, null, "still running: no exit code");
    await c.waitFor((x: any) => x.items.some((i: any) => i.text === "Late one." && i.streaming), 3000, "it writes by itself");
    assert.equal(own(c).length, 1);
    await c.waitFor((x: any) => x.items.some((i: any) => i.text === "Late one." && !i.streaming), 5000, "closed with no prompt after it");
    await h.waitTranscript(/Late one\./);
    await c.waitFor((x: any) => answers(x).includes("And more."), 5000, "text after a pause longer than the limit");
    assert.equal(own(c).length, 1, "said once");
    assert.equal(c.state.phase, "idle");

    await c.req("send", { text: "hello" });
    await c.waitFor((x: any) => idle(x) && answers(x).includes("Echo: hello"), 5000, "the next prompt");
    assert.deepEqual(answers(c), ["Started it.", "Late one.", "And more.", "Echo: hello"]);
    assert.ok(c.items.every((i: any) => !i.streaming));
    assert.deepEqual(errors(c), []);
    h.artifact("opencode-background");
  } finally {
    await h.stop();
  }
});

test("opencode: the session is locked beside OpenCode's data; /resume lists no sub-agent's and names another folder's; /tui runs `opencode --session <id>`", async () => {
  const h = await start("opencode-resume");
  try {
    const c = h.client;
    await run(c, "subagent");
    await run(c, "fail make test", "once");
    const first = c.state.sessionFile as string;
    const dir = join(h.opts.env!.HOME!, ".local", "share", "opencode", "herdr-chat");
    assert.equal(first, join(dir, "ses_fake1"));
    assert.ok(existsSync(lockPath(first)), "the chat's lock is beside OpenCode's data");

    await c.req("new_session");
    await c.waitFor((x: any) => idle(x) && x.state.sessionFile === null && !tools(x).length, 5000, "new session");
    let list = await c.req("sessions", { scope: "all" });
    for (let i = 0; list.loading && i < 50; i++) {
      await sleep(50);
      list = await c.req("sessions", { scope: "all" });
    }
    const paths = list.sessions.map((s: any) => s.path);
    assert.ok(paths.includes(join(dir, "ses_elsewhere")) && paths.includes(c.state.sessionFile ?? join(dir, "ses_fake3")), `every page: ${JSON.stringify(paths)}`);
    assert.ok(paths.includes(first) && !paths.some((p: string) => p.includes("ses_child")), JSON.stringify(paths));

    await assert.rejects(c.req("switch_session", { path: join(dir, "ses_elsewhere") }), /belongs to \/somewhere\/else: open a chat in that folder/);
    await c.req("send", { text: "still here" });
    await c.waitFor((x: any) => idle(x) && answers(x).includes("Echo: still here"), 5000, "the chat goes on");

    await c.req("switch_session", { path: first });
    await c.waitFor((x: any) => tools(x).length === 2, 5000, "history");
    const card = tools(c)[1];
    assert.deepEqual([card.title, card.status, card.detail.exitCode], ["$ make test", "error", 2], "a replayed card is the live one");
    assert.equal(c.state.sessionFile, first);
    assert.equal(own(c).length, 0, "a replay isn't work of its own");

    const { argv } = await c.req("handoff");
    assert.deepEqual(argv.slice(-2), ["--session", "ses_fake1"], argv.join(" "));
    h.artifact("opencode-resume");
  } finally {
    await h.stop();
  }
});
