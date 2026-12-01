#!/usr/bin/env node
// fake-hc: the `hc get <terminal> --json` the host's hand-off watch calls, `hc label` (logged), and `hc connect` (the pane watch's).
// A terminal is $FAKE_HC_DIR/<address>.json (its `hc get` JSON, e.g.
// {"state":"live"}); a missing file is "no such terminal" (exit 3), as hc does.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_HC_DIR;
const argv = process.argv.slice(2);
// `hc label <terminal> k=v…` (the sub-agent launcher labels itself): one JSON line in $FAKE_HC_DIR/label.log.
if (dir && argv[0] === "label" && argv[1]) {
  appendFileSync(join(dir, "label.log"), JSON.stringify({ terminal: argv[1], labels: argv.slice(2) }) + "\n");
  process.exit(process.env.FAKE_HC_LABEL_FAIL ? 1 : 0);
}
// `hc connect` (the host's pane watch, host/panewatch.ts): the core's JSON-RPC over stdin/stdout. Answers
// events.subscribe with the terminals in $FAKE_HC_DIR/*.json, doc.get with $FAKE_HC_DIR/doc.json (an empty
// document if none), and logs each method as a line in $FAKE_HC_DIR/connect.log.
if (dir && argv[0] === "connect") {
  const { readdirSync } = await import("node:fs");
  const { createInterface } = await import("node:readline");
  const terminals = () => readdirSync(dir).filter((f) => /^t\w+\.json$/.test(f)).map((f) => ({ address: f.slice(0, -5), ...JSON.parse(readFileSync(join(dir, f), "utf8")) }));
  const doc = () => { try { return JSON.parse(readFileSync(join(dir, "doc.json"), "utf8")); } catch { return { spaces: [] }; } };
  for await (const line of createInterface({ input: process.stdin })) {
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    appendFileSync(join(dir, "connect.log"), m.method + "\n");
    const result = m.method === "events.subscribe" ? { terminals: terminals() } : m.method === "doc.get" ? { value: doc(), version: 1 } : {};
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\n");
  }
  process.exit(0);
}
if (!dir || argv[0] !== "get" || !argv[1]) {
  process.stderr.write("fake-hc: only `get <terminal> --json`\n");
  process.exit(2);
}
let t;
try {
  t = JSON.parse(readFileSync(join(dir, `${argv[1]}.json`), "utf8"));
} catch {
  process.stdout.write(JSON.stringify({ error: { kind: "not_found", message: `no terminal "${argv[1]}"` } }) + "\n");
  process.exit(3);
}
process.stdout.write(JSON.stringify({ address: argv[1], ...t }) + "\n");
