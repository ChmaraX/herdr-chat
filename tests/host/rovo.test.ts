// The real host and client, with a stand-in for the standalone Rovo CLI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Host, ROOT, idle } from "./harness.ts";
import { lockPath } from "../../host/registry.ts";

const id = "3eff3366-34ba-4872-a32b-581a9a585ddb";
function rovoHost(session?: string) {
  const h = new Host({ name: "rovo", provider: "rovo", agent: join(ROOT, "tests", "fake-rovo", "fake-rovo.mjs"), session });
  h.opts.env = { HOME: join(h.dir, "home") };
  return h;
}

test("rovo: the chat sends a prompt over ACP and hands the same session to the Rovo CLI", async () => {
  const h = rovoHost();
  try {
    await h.start();
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.providerName, "Rovo CLI");
    await c.req("send", { text: "hello" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "Hello from Rovo."), 5000);
    const file = join(h.dir, "home", ".rovo", "herdr-chat", id);
    assert.equal(c.state.sessionFile, file);
    assert.ok(existsSync(lockPath(file)));
    assert.deepEqual((await c.req("handoff")).argv.slice(-3), ["run", "--restore", id]);
  } finally {
    await h.stop();
  }
});

test("rovo: reopening a chat loads its saved session and replays its messages", async () => {
  const h = rovoHost(join(ROOT, id));
  try {
    await h.start();
    const c = h.client;
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "Hello from Rovo."), 10_000);
    assert.ok(c.items.some((i) => i.kind === "user" && i.text === "hello"));
    await assert.rejects(c.req("sessions"), /Rovo CLI does not offer a session list/);
    assert.equal(c.state.phase, "idle");
  } finally {
    await h.stop();
  }
});
