// OpenCode (`opencode acp`) through the real host and a real client, on tests/fake-opencode: a tool call whose input
// comes only after it opened, an approval with an empty input of its own, an edit's patch and a shell's exit code in
// the result's metadata, a rejected call that ends as a failed one. Its HOME is the test's temp dir, so the chat's
// locks (beside OpenCode's data dir) stay inside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Host, idle, sleep, ROOT } from "./harness.ts";
import { lockPath } from "../../host/registry.ts";

const FAKE_OPENCODE = join(ROOT, "tests", "fake-opencode", "fake-opencode.mjs");
chmodSync(FAKE_OPENCODE, 0o755);

const answered = (re: RegExp) => (x: any) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && re.test(i.text) && !i.streaming);
const errors = (c: any) => c.items.filter((i: any) => i.kind === "notice" && i.level === "error").map((i: any) => i.text);
const asked = (x: any) => x.state.dialog?.method === "permission";
const tools = (c: any) => c.items.filter((i: any) => i.kind === "tool");

async function start(name: string): Promise<Host> {
  const h = new Host({ name, provider: "opencode", agent: FAKE_OPENCODE });
  h.opts.env = { HOME: join(h.dir, "home"), XDG_DATA_HOME: "" };
  await h.start();
  await h.client.waitFor(idle, 10_000);
  return h;
}

test("opencode: approvals and cards show what a call does, though its input comes after it: a shell, its exit code, a rejected one, an edit's patch", async () => {
  const h = await start("opencode-tools");
  try {
    const c = h.client;
    assert.equal(c.state.providerName, "OpenCode");
    assert.equal(c.state.permissionMode, "build");
    assert.deepEqual(c.state.capabilities.permissionModes.map((m: any) => m.id), ["build", "plan"]);

    await c.req("send", { text: "ask echo out" });
    await c.waitFor(asked, 5000, "the shell's approval");
    assert.equal(c.state.dialog.tool.title, "$ echo out", "the approval names the command");
    await c.req("dialog_answer", { dialog: c.state.dialog.id, choice: "once" });
    await c.waitFor(answered(/Done\./), 5000, "allowed run answered");
    assert.equal(tools(c)[0].title, "$ echo out");
    assert.equal(tools(c)[0].status, "done");
    assert.equal(tools(c)[0].detail.exitCode, 0);
    await c.waitFor((x: any) => x.state.usage?.cost === 0.02, 3000, "the session's spend");

    await c.req("send", { text: "fail make test" });
    await c.waitFor((x: any) => idle(x) && tools(x).length === 2, 5000, "the failing shell ran");
    assert.equal(tools(c)[1].detail.exitCode, 2);
    assert.equal(tools(c)[1].status, "error", "a shell that fails is a failed card, though OpenCode completes the call");

    await c.req("send", { text: "ask rm -rf build" });
    await c.waitFor(asked, 5000, "the second approval");
    await c.req("dialog_answer", { dialog: c.state.dialog.id, choice: "reject" });
    await c.waitFor((x: any) => idle(x) && tools(x).length === 3, 5000, "the rejected run ended");
    assert.equal(tools(c)[2].title, "$ rm -rf build");
    assert.equal(tools(c)[2].status, "declined", "a declined call, not a failed one");

    await c.req("send", { text: "edit" });
    await c.waitFor(asked, 5000, "the edit's approval");
    assert.equal(c.state.dialog.tool.title, "Edit /w/a.txt");
    assert.equal(c.state.dialog.tool.detail.added, 1, "the approval shows the patch");
    await c.req("dialog_answer", { dialog: c.state.dialog.id, choice: "once" });
    await c.waitFor((x: any) => idle(x) && tools(x).length === 4, 5000, "the edit ran");
    assert.equal(tools(c)[3].title, "Edit /w/a.txt");
    assert.match(JSON.stringify(tools(c)[3].detail), /new line/);
    assert.deepEqual(errors(c), []);
    h.artifact("opencode-tools");
  } finally {
    await h.stop();
  }
});

test("opencode: the session is locked beside OpenCode's data; /resume reopens it with its cards; /tui runs `opencode --session <id>`", async () => {
  const h = await start("opencode-resume");
  try {
    const c = h.client;
    await c.req("send", { text: "fail make test" });
    await c.waitFor(answered(/Done\./), 5000, "answered");
    const first = c.state.sessionFile as string;
    assert.equal(first, join(h.opts.env!.HOME!, ".local", "share", "opencode", "herdr-chat", "ses_fake1"));
    assert.ok(existsSync(lockPath(first)), "the chat's lock is beside OpenCode's data");

    await c.req("new_session");
    await c.waitFor((x: any) => idle(x) && x.state.sessionFile === null && !tools(x).length, 5000, "new session");
    let list = await c.req("sessions", { scope: "cwd" });
    for (let i = 0; list.loading && i < 50; i++) {
      await sleep(50);
      list = await c.req("sessions", { scope: "cwd" });
    }
    assert.ok(list.sessions.some((s: any) => s.path === first), "the first session is listed");
    await c.req("switch_session", { path: first });
    await c.waitFor((x: any) => tools(x).length === 1, 5000, "history");
    assert.equal(tools(c)[0].title, "$ make test", "a replayed card has its command too");
    assert.equal(tools(c)[0].detail.exitCode, 2);
    assert.equal(tools(c)[0].status, "error", "and is still a failed one");
    assert.equal(c.state.sessionFile, first);

    const { argv } = await c.req("handoff");
    assert.deepEqual(argv.slice(-2), ["--session", "ses_fake1"], argv.join(" "));
    h.artifact("opencode-resume");
  } finally {
    await h.stop();
  }
});
