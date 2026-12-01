// Devin runs through the real host (fake-devin over ACP): a turn, a tool, an approval, abort, follow-up, resume.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { idle } from "./harness.ts";
import { devinHost } from "../fake-devin/host.ts";

const answered = (text: RegExp) => (x: any) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && text.test(i.text) && !i.streaming);

test("devin: a prompt streams a reply and the chat goes idle", async () => {
  const h = await devinHost({ name: "dv-basic" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.provider, "devin");
    await c.req("send", { text: "hello" });
    await c.waitFor(answered(/Echo: hello/), 5000);
    assert.ok(c.items.some((i: any) => i.kind === "user" && /hello/.test(i.text)));
  } finally {
    await h.stop();
  }
});

test("devin: a command runs as a tool card with its output", async () => {
  const h = await devinHost({ name: "dv-tool" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "run echo out" });
    await c.waitFor(answered(/Done\./), 5000);
    const tool = c.items.find((i: any) => i.kind === "tool");
    assert.equal(tool.title, "$ echo out");
    assert.equal(tool.status, "done");
    assert.match(tool.output, /out/);
  } finally {
    await h.stop();
  }
});

test("devin: an approval is asked, and Allow / Deny reach the agent", async () => {
  const h = await devinHost({ name: "dv-ask" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const asked = (x: any) => x.state.dialog?.method === "permission";
    await c.req("send", { text: "ask echo out" });
    await c.waitFor(asked, 5000, "first approval");
    let d = c.state.dialog;
    assert.equal(d.tool.title, "$ echo out");
    assert.deepEqual(d.choices.map((x: any) => x.id), ["allow_once", "allow_always", "reject_once"]);
    await c.req("dialog_answer", { dialog: d.id, choice: "allow_once" });
    await c.waitFor(answered(/Done\./), 5000);
    await c.req("send", { text: "ask echo no" });
    await c.waitFor((x: any) => asked(x) && x.state.dialog.id !== d.id, 5000, "second approval");
    d = c.state.dialog;
    await c.req("dialog_answer", { dialog: d.id, choice: "reject_once" });
    await c.waitFor(answered(/Denied\./), 5000);
  } finally {
    await h.stop();
  }
});

test("devin: Esc cancels a run and restores the queued follow-up", async () => {
  const h = await devinHost({ name: "dv-abort" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "slow please" });
    await c.waitFor((x: any) => x.state.phase !== "idle", 3000, "working");
    assert.equal((await c.req("send", { text: "then this", mode: "followUp" })).disposition, "queued");
    const r = await c.req("abort");
    assert.deepEqual(r.restored, ["then this"]);
    await c.waitFor(idle, 5000, "idle after abort");
    assert.equal(h.requests("session/cancel").length, 1);
    assert.equal(h.requests("session/prompt").length, 1);
  } finally {
    await h.stop();
  }
});

test("devin: model and mode come from the agent's config options, and /resume lists sessions", async () => {
  const h = await devinHost({ name: "dv-settings" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.model?.id, "fake-fast");
    await c.req("set_model", { model: "devin/fake-slow" });
    await c.waitFor((x: any) => x.state.model?.id === "fake-slow", 3000, "model fake-slow");
    assert.deepEqual(h.requests("session/set_config_option").map((m) => [m.params.configId, m.params.value]), [["model", "fake-slow"]]);
    assert.equal(c.state.permissionMode, "accept-edits");
    assert.deepEqual(c.state.capabilities.permissionModes.map((m: any) => m.id), ["accept-edits", "ask", "plan", "bypass"]);
    await c.req("send", { text: "hello there" });
    await c.waitFor(answered(/Echo: hello there/), 5000);
    await c.req("set_permission_mode", { mode: "ask" });
    await c.waitFor((x: any) => x.state.permissionMode === "ask", 3000, "mode ask");
    assert.equal(h.requests("session/set_mode").length, 1);
    const r = await c.req("sessions", { scope: "cwd" });
    assert.ok(JSON.stringify(r).includes("hello there"), "the session is listed by its title");
  } finally {
    await h.stop();
  }
});

test("devin: a devin without session/set_config_option (-32601) gets the model by session/set_model", async () => {
  const h = await devinHost({ name: "dv-set-model", noConfigOption: true });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("set_model", { model: "devin/fake-slow" });
    await c.waitFor((x: any) => x.state.model?.id === "fake-slow", 3000, "model fake-slow");
    assert.deepEqual(h.requests("session/set_model").map((m) => m.params.modelId), ["fake-slow"]);
  } finally {
    await h.stop();
  }
});

test("devin: devin exits mid-turn: the run closes with the exit, a held message comes back, the next send restarts it", async () => {
  const h = await devinHost({ name: "dv-crash" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "crash now" });
    await c.waitFor((x: any) => x.state.phase === "working", 3000, "working");
    assert.equal((await c.req("send", { text: "held one" })).disposition, "queued");
    await c.waitFor((x: any) => x.state.phase === "exited", 8000, "exited");
    assert.match(c.state.error ?? "", /crashing mid-turn|exited/);
    assert.ok(c.items.every((i: any) => !i.streaming), "nothing left streaming");
    await c.waitFor((x: any) => /held one/.test(x.state.editorText ?? ""), 3000, "the held message back in the composer");
    assert.equal(h.requests("session/prompt").length, 1, "the held message was not sent to the dead agent");
    const r = await c.req("send", { text: "back again" });
    assert.ok(["started", "pending"].includes(r.disposition));
    await c.waitFor(answered(/Echo: back again/), 10_000, "answered after the restart");
  } finally {
    await h.stop();
  }
});

test("devin: /new during a run: the old run's late reply doesn't settle the next run", async () => {
  const h = await devinHost({ name: "dv-new-mid-run" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "late reply" });
    await c.waitFor((x: any) => x.state.phase === "working", 3000, "working");
    await c.req("new_session");
    await c.waitFor(idle, 3000, "idle on the new session");
    await c.req("send", { text: "slow next" });
    await c.waitFor((x: any) => x.state.phase === "working", 3000, "the next run works");
    // The first run's reply comes 800 ms after it started: well before this.
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(c.state.phase, "working", "the next run is still working");
    await c.req("abort");
    await c.waitFor(idle, 5000, "idle after abort");
  } finally {
    await h.stop();
  }
});

test("devin: stopping the host ends a `devin acp` that ignores EOF (it would hold the session for the next host)", async () => {
  const h = await devinHost({ name: "dv-stop", ignoreEof: true });
  let pid = 0;
  try {
    await h.client.waitFor(idle, 10_000);
    pid = Number(readFileSync(h.devinPidFile, "utf8"));
    assert.ok(pid > 0);
  } finally {
    await h.stop();
  }
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (const t0 = Date.now(); alive() && Date.now() - t0 < 3000;) await new Promise((r) => setTimeout(r, 50));
  assert.equal(alive(), false, "the agent process is gone");
});

test("devin: resuming a session handed over as a path (the core resolves it against the folder) loads its bare id and shows the history", async () => {
  const h = await devinHost({ name: "dv-resume", seed: "popular-puck", session: "/some/folder/popular-puck" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(h.requests("session/load")[0].params.sessionId, "popular-puck");
    assert.equal(h.requests("session/new").length, 0, "no new session was started");
    await c.waitFor((x: any) => x.items.some((i: any) => i.kind === "assistant" && /first answer/.test(i.text)), 5000, "history shown");
    assert.ok(c.items.some((i: any) => i.kind === "user" && /first question/.test(i.text)));
    await c.req("send", { text: "and now?" });
    await c.waitFor(answered(/Echo: and now\?/), 5000);
  } finally {
    await h.stop();
  }
});

test("devin: <ref_file> and <ref_snippet> tags become links, even when a chunk ends inside one", async () => {
  const h = await devinHost({ name: "dv-refs" });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "refs" });
    await c.waitFor(answered(/done/), 5000);
    const text = c.items.filter((i: any) => i.kind === "assistant").map((i: any) => i.text).join("");
    assert.equal(text, "See [review.md](</a b/review.md>) and [y.py:3-9](</x/y.py>), then [z.md](</z.md>) done <b>bold</b>.");
  } finally {
    await h.stop();
  }
});
