// The footer's prompt-cache chip: each agent says how long its cache lives (capabilities.promptCacheTtlMs), and the
// mod counts down from the last finished reply.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PROVIDERS } from "../../host/providers/index.ts";
import { cacheTtlOf } from "../../host/providers/claude/adapter.ts";
import { cacheChip, cacheLabel, cacheLeft } from "../../herdr-app/mods/chat/cache.js";

const MIN = 60_000;

test("cache: every agent states its prompt cache's lifetime, or null when it has no fixed one", () => {
  const want: Record<string, number | null> = { claude: 5 * MIN, pi: null, codex: null, agy: null };
  assert.deepEqual(Object.keys(PROVIDERS).sort(), Object.keys(want).sort(), "a new agent states its cache lifetime here too");
  for (const [id, f] of Object.entries(PROVIDERS)) {
    const caps = f.create({ cwd: "/", command: "true", args: [], log: () => {} }).capabilities;
    assert.ok("promptCacheTtlMs" in caps, `${id} reports promptCacheTtlMs`);
    assert.equal(caps.promptCacheTtlMs, want[id], id);
  }
});

test("cache: Claude's usage says which cache a request wrote, 5 minutes or 1 hour", () => {
  const rec = (cache_creation: unknown) => ({ type: "assistant", message: { usage: { cache_creation } } });
  assert.equal(cacheTtlOf(rec({ ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1200 })), 60 * MIN);
  assert.equal(cacheTtlOf(rec({ ephemeral_5m_input_tokens: 800, ephemeral_1h_input_tokens: 0 })), 5 * MIN);
  assert.equal(cacheTtlOf(rec({ ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 })), null, "a pure cache read changes nothing");
  assert.equal(cacheTtlOf({ type: "result", usage: {} }), null);
});

const reply = (ts: number, extra: any = {}) => ({ kind: "assistant", ts, streaming: false, ...extra });

test("cache: counts from the last finished reply's start, not its run's carried duration", () => {
  // A run with tool calls: its last text item carries the whole run's 4 minutes.
  const items = [{ kind: "user", ts: 0 }, reply(240_000, { durationMs: 240_000 })];
  assert.equal(cacheLeft(items, 5 * MIN, 240_000 + MIN), 4 * MIN);
  assert.equal(cacheLeft([reply(1000), reply(5000, { streaming: true })], 5 * MIN, 1000), 5 * MIN, "a streaming reply is skipped");
  assert.equal(cacheLeft([{ kind: "user", ts: 1 }], 5 * MIN, 2), null, "no reply yet");
  assert.equal(cacheLeft([reply(1000)], null, 2000), null, "no known lifetime");
});

test("cache: the chip is drawn only with room, in the main view, and not while a run is on", () => {
  const view = (phase: string, sub = false) => ({
    sub, store: { items: [reply(0)], state: { phase, capabilities: { promptCacheTtlMs: 5 * MIN } }, working() { return phase === "working"; } },
  });
  assert.deepEqual(cacheChip(view("idle"), "full", 28_000), { sec: 272, warm: true, label: "4:32", ttlMs: 5 * MIN });
  assert.deepEqual(cacheChip(view("idle"), "md", 6 * MIN), { sec: 0, warm: false, label: "cold", ttlMs: 5 * MIN });
  assert.equal(cacheChip(view("working"), "full", 1000), null);
  assert.equal(cacheChip(view("idle", true), "full", 1000), null);
  assert.equal(cacheChip(view("idle"), "sm", 1000), null);
  assert.equal(cacheChip(view("idle"), "xs", 1000), null);
});

test("cache: the label is a countdown while warm and 'cold' from the first second after", () => {
  assert.equal(cacheLabel(272_000), "4:32");
  assert.equal(cacheLabel(61_000), "1:01");
  assert.equal(cacheLabel(1), "0:01");
  assert.equal(cacheLabel(0), "cold");
  assert.equal(cacheLabel(-5000), "cold");
});
