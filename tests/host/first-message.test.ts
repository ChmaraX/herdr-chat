// A new chat's first message (the chat's `prompt` prop, the host's --prompt):
// sent once the agent is up, only on the chat's first start, and back to the
// composer when the agent fails to start.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startHost, idle, sleep } from "./harness.ts";
import type { Host } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";
import { codexHost } from "../fake-codex/host.ts";

const TASK = "--fix the build\nthen run the tests";
const flag = [`--prompt=${TASK}`];
const users = (h: Host) => h.items("user").map((i) => `${i.source}:${i.text}`);
const answered = (x: any) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && !i.streaming);

test("first message: sent once; the chat's next host, given it again, doesn't send it", async () => {
  const a = await startHost({ name: "first-once", hostArgs: flag });
  try {
    await a.client.waitFor(answered, 10_000, "answered");
    assert.deepEqual(users(a), [`composer:${TASK}`]);
    assert.deepEqual(a.client.state.queue, { steering: [], followUp: [] });
    a.artifact("first-message-once");
  } finally {
    await a.stop();
  }
  const b = await startHost({ name: "first-once-b", dir: a.dir, hostArgs: flag });
  try {
    await b.client.waitFor(answered, 10_000, "the session's history");
    await sleep(500);
    assert.equal(b.items("user").length, 1, "the history's own, no second one");
    assert.equal(b.piCommands().filter((c) => c.type === "prompt").length, 1, "Pi got it once, over both hosts");
    assert.equal(b.client.state.editorText, null);
    b.artifact("first-message-restart");
  } finally {
    await b.stop();
  }
});

test("first message: a slow start keeps it in the queue, then sends it once", async () => {
  const h = await startClaude({ name: "first-slow", scenario: { initialize: { delayMs: 2500 } }, hostArgs: flag });
  try {
    assert.equal(h.client.state.phase, "starting");
    assert.deepEqual(h.client.state.queue.followUp, [TASK], "shown while the agent starts");
    assert.deepEqual(users(h), []);
    await assert.rejects(h.client.req("queue_move", { message: h.client.state.queue.followUpIds![0], to: "steer" }), /still starting/);
    assert.deepEqual(h.client.state.queue.followUp, [TASK], "a refused move leaves it held");
    await h.client.waitFor(answered, 15_000, "answered");
    assert.deepEqual(users(h), [`composer:${TASK}`]);
    assert.equal(h.inputs().filter((r) => r.type === "user").length, 1);
    assert.deepEqual(h.client.state.queue, { steering: [], followUp: [] });
    h.artifact("first-message-slow");
  } finally {
    await h.stop();
  }
});

test("first message: its leading skills run as skills (the agent's list is read first)", async () => {
  const skills = ["greet", "tdd"].map((name) => ({ name, description: name, path: `/skills/${name}/SKILL.md`, scope: "user", enabled: true, pluginId: null }));
  const h = await codexHost({ name: "first-skills", scenario: { skills, default: [{ text: "done" }] }, hostArgs: ["--prompt=/greet /tdd fix it"] });
  try {
    await h.client.waitFor(answered, 10_000, "answered");
    const input = h.requests("turn/start").at(-1).params.input;
    assert.equal(input[0].text, "$greet $tdd fix it");
    assert.deepEqual(input.slice(1).map((i: any) => [i.type, i.name]), [["skill", "greet"], ["skill", "tdd"]]);
    assert.deepEqual(h.items("user").map((u) => [u.text, u.skills.map((s: any) => s.name)]), [["fix it", ["greet", "tdd"]]]);
    h.artifact("first-message-skills");
  } finally {
    await h.stop();
  }
});

test("first message: a failed start gives it back to the composer, unsent", async () => {
  // The agent exits at startup.
  const gone = await startHost({ name: "first-exit", scenario: { startupBlocksStdin: true, startup: [{ crash: 1 }] }, hostArgs: flag });
  // The agent answers its startup with an error and stays alive (as on Claude Code's initialize timeout).
  const refused = await startClaude({ name: "first-refused", scenario: { initialize: { fail: "not now" } }, hostArgs: flag });
  try {
    for (const h of [gone, refused]) {
      await h.client.waitFor((x) => x.state.phase === "error" && x.state.editorText === TASK, 10_000, "the text back");
      assert.deepEqual(users(h), []);
      assert.deepEqual(h.client.state.queue, { steering: [], followUp: [] });
      const late = await h.connect("late");
      await late.waitFor((x) => x.state.editorText === TASK, 5000, "a client that connects later gets it too");
      h.artifact(`first-message-${h.opts.name}`);
    }
  } finally {
    await gone.stop();
    await refused.stop();
  }
});
