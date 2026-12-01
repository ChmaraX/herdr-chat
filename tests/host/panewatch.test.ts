// The host's pane watch (host/panewatch.ts) against fake-hc's `hc connect`: which hosts it watches. A
// watched host reads the layout document after it subscribes (and would end with its chat's pane); a
// kept host (herdr-chat.kept, README "Configuration" keepAgentsOnClose) and a sub-agent's turn it off,
// so closing their chat's tab never ends them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PaneWatch } from "../../host/panewatch.ts";

const FAKE_HC = join(import.meta.dirname, "..", "fake-hc", "hc.mjs");

async function watch(labels: Record<string, string>, parent: string | null = null) {
  const dir = mkdtempSync(join(tmpdir(), "panewatch-"));
  writeFileSync(join(dir, "t5.json"), JSON.stringify({ labels, parent }));
  const logs: string[] = [];
  let gone = false;
  process.env.FAKE_HC_DIR = dir;
  const w = new PaneWatch({ chat: "c-1", terminal: "t5", appHome: dir, hc: FAKE_HC, log: (m) => logs.push(m), onGone: () => { gone = true; } });
  w.start();
  const read = () => (existsSync(join(dir, "connect.log")) ? readFileSync(join(dir, "connect.log"), "utf8").trim().split("\n") : []);
  for (let i = 0; i < 50 && !logs.some((l) => /: off$/.test(l)) && !read().includes("doc.get"); i++) await new Promise((r) => setTimeout(r, 100));
  w.stop();
  return { logs, methods: read(), gone };
}

test("pane watch: a chat's host reads the layout; a kept host and a sub-agent's turn the watch off", async () => {
  const host = await watch({ "herdr-chat.chat": "c-1", "herdr-chat.role": "host" });
  assert.ok(host.methods.includes("doc.get"), `a host watches its chat's pane: ${host.methods}`);

  const kept = await watch({ "herdr-chat.chat": "c-1", "herdr-chat.role": "host", "herdr-chat.kept": "1" });
  assert.ok(kept.logs.includes("pane watch: a kept host (it outlives its chat's pane): off"), kept.logs.join("\n"));
  assert.ok(!kept.methods.includes("doc.get"), "a kept host never reads the layout, so it never ends with its chat's pane");
  assert.equal(kept.gone, false);

  const sub = await watch({ "herdr-chat.chat": "c-1", "herdr-chat.role": "subagent" }, "t1");
  assert.ok(sub.logs.includes("pane watch: a sub-agent's host (no pane of its own): off"), sub.logs.join("\n"));
});
