// The account's usage limits (state.limits) through the real host: Claude Code's
// rate_limit_event windows and Codex's account/rateLimits/updated, as the chat's
// footer chip shows them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { idle, startHost } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";
import { codexHost } from "../fake-codex/host.ts";

const RESET_5H = 1796040000; // epoch seconds, as both CLIs send them
const RESET_WEEK = 1796061600;

const answered = (text: string) => (x: any) => idle(x) && x.items.some((i: any) => i.kind === "assistant" && i.text === text && !i.streaming);

// A rate_limit_event as Claude Code 2.1 sends it: the limiting window on top, every window it tracks in unifiedWindows.
const rateLimit = (windows: object | undefined, status = "allowed") => ({
  emit: {
    type: "rate_limit_event",
    rate_limit_info: { status, resetsAt: RESET_WEEK, rateLimitType: "seven_day", overageStatus: "rejected", isUsingOverage: false, ...(windows ? { unifiedWindows: windows } : {}) },
  },
});

test("claude: rate_limit_event windows become state.limits; each report replaces the last, one without windows keeps it, a rejected one still warns", async () => {
  const h = await startClaude({
    name: "claude-limits",
    speed: 4,
    scenario: {
      turns: [
        {
          match: "first",
          steps: [
            rateLimit({ five_hour: { utilization: 0.12, resetsAt: RESET_5H, status: "allowed" }, seven_day: { utilization: 0.57, resetsAt: RESET_WEEK, status: "allowed" } }),
            { text: "one" },
          ],
        },
        // The 5-hour window is gone from the account state: gone from the chat too.
        { match: "second", steps: [rateLimit({ seven_day: { utilization: 0.6, resetsAt: RESET_WEEK, status: "allowed_warning", surpassedThreshold: 0.5 } }), { text: "two" }] },
        // An older Claude Code (or an API key): no windows, nothing to replace the last report with.
        { match: "third", steps: [rateLimit(undefined), { text: "three" }] },
        // Windows, but none with a readable utilization: nothing to replace it with either (not a clear).
        { match: "unreadable", steps: [rateLimit({ seven_day: { status: "allowed" } }), { text: "three and a half" }] },
        { match: "fourth", steps: [rateLimit({ seven_day: { utilization: 1.02, resetsAt: RESET_WEEK, status: "rejected", surpassedThreshold: 1 } }, "rejected"), { text: "four" }] },
      ],
    },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.limits, null, "nothing reported before the first response");

    await c.req("send", { text: "first" });
    await c.waitFor(answered("one"), 10_000);
    assert.deepEqual(c.state.limits, [
      { id: "five_hour", label: "5h", usedPercent: 12, resetsAt: RESET_5H * 1000 },
      { id: "seven_day", label: "week", usedPercent: 57, resetsAt: RESET_WEEK * 1000 },
    ]);

    await c.req("send", { text: "second" });
    await c.waitFor(answered("two"), 10_000);
    assert.deepEqual(c.state.limits, [{ id: "seven_day", label: "week", usedPercent: 60, resetsAt: RESET_WEEK * 1000 }]);

    const before = c.state.sessionFile;
    await c.req("new_session");
    await c.waitFor((x) => idle(x) && x.state.sessionFile !== before, 10_000, "a new session");
    assert.deepEqual(c.state.limits, [{ id: "seven_day", label: "week", usedPercent: 60, resetsAt: RESET_WEEK * 1000 }], "a new session keeps them: they're the account's");

    await c.req("send", { text: "third" });
    await c.waitFor(answered("three"), 10_000);
    assert.deepEqual(c.state.limits, [{ id: "seven_day", label: "week", usedPercent: 60, resetsAt: RESET_WEEK * 1000 }]);
    assert.ok(!c.items.some((i) => i.kind === "notice" && /rate limited/.test(i.text)), "allowed and allowed_warning don't warn");

    await c.req("send", { text: "unreadable" });
    await c.waitFor(answered("three and a half"), 10_000);
    assert.deepEqual(c.state.limits, [{ id: "seven_day", label: "week", usedPercent: 60, resetsAt: RESET_WEEK * 1000 }], "unreadable windows keep the last report");

    await c.req("send", { text: "fourth" });
    await c.waitFor(answered("four"), 10_000);
    assert.deepEqual(c.state.limits, [{ id: "seven_day", label: "week", usedPercent: 102, resetsAt: RESET_WEEK * 1000 }], "past the cap reads over 100");
    assert.ok(c.items.some((i) => i.kind === "notice" && /^Claude Code is rate limited \(seven_day\) until /.test(i.text)));
    h.artifact("claude-limits");
  } finally {
    await h.stop();
  }
});

test("codex: account/rateLimits/updated becomes state.limits, its windows named by their length; another bucket's leaves them", async () => {
  const h = await codexHost({
    name: "cx-limits",
    scenario: {
      prompts: [{
        match: "limits",
        steps: [
          {
            emit: {
              method: "account/rateLimits/updated",
              params: {
                rateLimits: {
                  limitId: "codex", limitName: null, planType: "plus", credits: { hasCredits: false, unlimited: false, balance: "0" },
                  primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: RESET_5H },
                  secondary: { usedPercent: 57, windowDurationMins: 10080, resetsAt: RESET_WEEK },
                },
              },
            },
          },
          { text: "ok" },
        ],
      }, {
        match: "other bucket",
        steps: [
          { emit: { method: "account/rateLimits/updated", params: { rateLimits: { limitId: "codex_other", limitName: "Other model", primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: RESET_5H } } } } },
          { text: "still ok" },
        ],
      }],
    },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "limits please" });
    await c.waitFor(answered("ok"), 10_000);
    assert.deepEqual(c.state.limits, [
      { id: "primary", label: "5h", usedPercent: 12, resetsAt: RESET_5H * 1000 },
      { id: "secondary", label: "week", usedPercent: 57, resetsAt: RESET_WEEK * 1000 },
    ]);
    assert.ok(!c.state.statuses.some((s: any) => s.key === "codex-limits"), "no longer a status nobody sees");
    const limits = c.state.limits;

    await c.req("send", { text: "the other bucket" });
    await c.waitFor(answered("still ok"), 10_000);
    assert.deepEqual(c.state.limits, limits, "a per-model bucket doesn't replace the account's numbers");
    h.artifact("codex-limits");
  } finally {
    await h.stop();
  }
});

// A provider extension that knows its account's windows (as pi-claude-code does) and announces them on Pi's
// event bus, knowing nothing of herdr-chat. Installed where a person installs one ($PI_CODING_AGENT_DIR/extensions);
// fake-pi loads it like Pi, next to the host's bridge extension (-e). The answer's `report:<name>` picks what it
// reports, at message_end, where pi-claude-code reports them.
const REPORTS = {
  first: { source: "claude-code", limits: [
    { id: "five_hour", label: "5h", usedPercent: 12.3, resetsAt: RESET_5H * 1000 },
    { id: "seven_day", label: "week", usedPercent: 57, resetsAt: RESET_WEEK * 1000 },
  ] },
  // Another provider extension: its windows join the first's.
  other: { source: "other-plan", limits: [{ id: "daily", label: "day", usedPercent: 40, resetsAt: null }] },
  // Malformed entries are dropped, never mended; past 100 stays (usage past the cap).
  messy: { source: "claude-code", limits: [
    { id: "seven_day", label: "week", usedPercent: 101.5, resetsAt: RESET_WEEK * 1000 },
    { id: "five_hour", label: "5h", usedPercent: "12" },
    { id: "", label: "x", usedPercent: 1, resetsAt: null },
    { id: "neg", label: "neg", usedPercent: -3, resetsAt: null },
    { id: "when", label: "when", usedPercent: 5, resetsAt: "tomorrow" },
    // Epoch seconds, not ms: it would read as a reset in 1970 (the chip would drop it as passed).
    { id: "secs", label: "secs", usedPercent: 5, resetsAt: RESET_5H },
    null,
  ] },
  // Every entry malformed: the source's last report stands.
  junk: { source: "claude-code", limits: [{ label: "5h" }] },
  // Not a report at all.
  nosource: { limits: [{ id: "a", label: "a", usedPercent: 1, resetsAt: null }] },
  // An empty list clears that source only.
  clear: { source: "claude-code", limits: [] },
};
const PROVIDER_EXT = `
const REPORTS = ${JSON.stringify(REPORTS)};
export default function (pi) {
  pi.on("message_end", (event) => {
    const m = event.message;
    if (m?.role !== "assistant") return;
    const name = /report:(\\w+)/.exec((m.content ?? []).map((b) => b.text ?? "").join(""))?.[1];
    if (name) pi.events.emit("usage:limits", REPORTS[name]);
  });
}
`;

test("pi: a provider extension's usage:limits on Pi's event bus become state.limits through the bridge, checked, merged by source, never a status", async () => {
  const agentDir = join(process.env.TMPDIR ?? "/tmp", `pich-limits-${process.pid}-${Date.now()}`);
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(join(agentDir, "extensions", "fake-limits-provider.js"), PROVIDER_EXT);
  const h = await startHost({
    name: "pi-limits", speed: 4, env: { PI_CODING_AGENT_DIR: agentDir },
    scenario: { prompts: Object.keys(REPORTS).map((k) => ({ match: `^report:${k}$`, once: false, steps: [{ assistant: { text: `report:${k}` } }] })) },
  });
  const c = h.client;
  const say = async (name: string) => {
    const n = c.items.filter((i: any) => i.kind === "assistant").length;
    await c.req("send", { text: `report:${name}` });
    await c.waitFor((x) => idle(x) && x.items.filter((i: any) => i.kind === "assistant" && !i.streaming).length > n, 10_000, name);
  };
  try {
    await c.waitFor(idle, 10_000);
    assert.equal(c.state.limits, null, "nothing reported before the first answer");
    // What the chat gets: each window with the source that reported it (the tooltip names it).
    const from = (source: string, limits: object[]) => limits.map((l) => ({ ...l, source }));
    const first = from("claude-code", REPORTS.first.limits);
    const other = from("other-plan", REPORTS.other.limits);
    const messy = [...from("claude-code", [REPORTS.messy.limits[0]!]), ...other];

    await say("first");
    await c.waitFor((x) => x.state.limits != null, 3000, "the first report");
    assert.deepEqual(c.state.limits, first);

    await say("other");
    await c.waitFor((x) => x.state.limits?.length === 3, 3000, "the second source");
    assert.deepEqual(c.state.limits, [...first, ...other], "each source's windows, in the order the sources first reported");

    await say("messy");
    await c.waitFor((x) => x.state.limits?.[0]?.usedPercent === 101.5, 3000, "the messy report");
    assert.deepEqual(c.state.limits, messy, "the malformed entries dropped, 101.5 kept");

    await say("junk");
    await say("nosource");
    assert.deepEqual(c.state.limits, messy, "a report with nothing valid in it leaves the last");

    const before = c.state.sessionFile;
    await c.req("new_session");
    await c.waitFor((x) => idle(x) && x.state.sessionFile !== before, 10_000, "a new session");
    assert.deepEqual(c.state.limits, messy, "a new session keeps them: they're the account's");

    await say("clear");
    await c.waitFor((x) => x.state.limits?.length === 1, 3000, "claude-code's cleared");
    assert.deepEqual(c.state.limits, other, "an empty list clears that source only");

    assert.ok(!c.state.statuses.some((s: any) => s.key.startsWith("herdr-chat")), `the bridge's key is never a status: ${JSON.stringify(c.state.statuses)}`);
    const argv: string[] = h.piCommands()[0].argv;
    assert.match(argv[argv.indexOf("-e") + 1] ?? "", /herdr-chat-limits\.ts$/, `Pi starts with the bridge: ${argv.join(" ")}`);
    h.artifact("pi-limits");
  } finally {
    await h.stop();
  }
});
