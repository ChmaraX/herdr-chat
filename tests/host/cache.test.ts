// The footer's prompt-cache chip: how long is left, for which agents, and how it reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CACHE_TTL_MS, cacheLabel, cacheLeft } from "../../herdr-app/mods/chat/cache.js";

const turn = (ts: number, extra: any = {}) => ({ kind: "assistant", ts, streaming: false, ...extra });
const TTL = CACHE_TTL_MS.claude;

test("cache: counts from the end of the last finished assistant turn (its start plus its duration)", () => {
  const items = [{ kind: "user", ts: 900 }, turn(1000, { durationMs: 2000 })];
  assert.equal(cacheLeft(items, "claude", 3000), TTL);
  assert.equal(cacheLeft(items, "claude", 3000 + 60_000), TTL - 60_000);
});

test("cache: a streaming reply is skipped, so the previous turn counts; no finished turn, or an agent with no known lifetime: nothing", () => {
  assert.equal(cacheLeft([turn(1000), turn(5000, { streaming: true })], "claude", 1000), TTL);
  assert.equal(cacheLeft([{ kind: "user", ts: 1 }, turn(5000, { streaming: true })], "claude", 6000), null);
  assert.equal(cacheLeft([], "claude"), null);
  assert.equal(cacheLeft([turn(1000)], "pi", 2000), null);
});

test("cache: the label is a countdown while warm and 'cold' from the first second after", () => {
  assert.equal(cacheLabel(272_000), "4:32");
  assert.equal(cacheLabel(61_000), "1:01");
  assert.equal(cacheLabel(1), "0:01");
  assert.equal(cacheLabel(0), "cold");
  assert.equal(cacheLabel(-5000), "cold");
});
