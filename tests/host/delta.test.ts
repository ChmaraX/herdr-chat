// Streaming deltas (host/delta.ts): what a client rebuilds from them equals the item the host holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDelta, applyDelta } from "../../host/delta.ts";
import { applyDelta as modApply } from "../../herdr-app/mods/chat/delta.js";
import { ChatClient } from "../../host/client.ts";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";

const item = (text: string, blocks: any[], extra = {}) => ({ id: "a1", kind: "assistant", ts: 1, text, streaming: true, blocks, ...extra });

test("delta: text appends, closed blocks stay, the open one is resent", () => {
  const prev = item("one\n\n```js\nlet a", [{ type: "markdown", text: "one" }, { type: "code", lang: "js", code: "let a", open: true }]);
  const next = item("one\n\n```js\nlet a = 1;\n```\n\ntwo", [{ type: "markdown", text: "one" }, { type: "code", lang: "js", code: "let a = 1;", open: false }, { type: "markdown", text: "two" }]);
  const d = makeDelta(prev, next);
  assert.equal(d.textAppend, " = 1;\n```\n\ntwo");
  assert.equal(d.blocksFrom, 1);
  assert.equal((d.blocks as any[]).length, 2);
  assert.ok(!("text" in d) && !("streaming" in d) && !("ts" in d));
  assert.deepEqual(applyDelta(prev, d), next);
  assert.deepEqual(modApply(prev, d), next, "the mod's applyDelta agrees with the host's");
});

test("delta: finishing, rewritten text, removed blocks and removed fields", () => {
  const prev = item("abc", [{ type: "markdown", text: "abc" }], { error: "x" });
  for (const next of [
    { ...prev, streaming: false, usage: { input: 1 } },
    item("ZZZ", [{ type: "markdown", text: "ZZZ" }]), // not a prefix: the text goes whole
    item("abc", []), // blocks removed
    item("abc", [{ type: "markdown", text: "abc" }]), // no change at all
  ]) {
    const d = makeDelta(prev, next);
    assert.deepEqual(applyDelta(prev, d), next);
    assert.deepEqual(modApply(prev, d), next);
  }
});

test("delta: a client with deltas ends with the same items as one without, in fewer bytes", async () => {
  const text = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} with **bold** words.\n\n${i % 5 === 2 ? "```ts\nconst x = " + i + ";\n```\n\n" : ""}`).join("");
  const h = await startClaude({ name: "delta", speed: 1, scenario: { turns: [{ match: "go", steps: [{ text }] }] }, args: ["--model", "haiku"] });
  try {
    const full = h.client;
    await full.waitFor(idle, 15_000, "started");
    ChatClient.deltas = true;
    const lean = await h.connect().finally(() => { ChatClient.deltas = false; });
    await full.req("send", { text: "go" });
    await full.waitFor((c: any) => c.state.phase === "idle" && c.items.some((i: any) => i.kind === "assistant" && !i.streaming), 60_000, "done");
    await lean.waitFor((c: any) => c.state.phase === "idle" && c.items.some((i: any) => i.kind === "assistant" && !i.streaming), 60_000, "done");
    assert.deepEqual(lean.items, full.items);
    assert.deepEqual(lean.seqErrors, []);
    const bytes = (c: ChatClient) => c.records.filter((r: any) => r.t === "patch").reduce((a: number, r: any) => a + JSON.stringify(r).length, 0);
    assert.ok(bytes(lean) < bytes(full) / 2, `${bytes(lean)} vs ${bytes(full)}`);
  } finally {
    await h.stop();
  }
});
