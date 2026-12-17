// Dictation through the real host: settings.json in a scratch app home names stand-ins for
// sox's `rec` and whisper.cpp's `whisper-cli`, so no microphone or model is used. The stand-in
// rec writes a WAV once it gets SIGINT, as sox does; the stand-in whisper-cli prints what its
// folder's `whisper.out` holds and logs its arguments.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startHost, idle, sleep } from "./harness.ts";

type Tools = { dir: string; appHome: string; recPid: () => number; whisperArgs: () => string[]; say: (text: string) => void };

const POLL_MS = 20;

/** A scratch app home whose settings.json turns dictation on with stand-in tools (`dictation` overrides keys). */
function tools(dictation: Record<string, unknown> = {}): Tools {
  const dir = mkdtempSync(join(tmpdir(), "herdr-chat-dictation-"));
  const f = (name: string) => join(dir, name);
  writeFileSync(f("rec"), `#!/bin/sh
trap 'head -c 3244 /dev/zero > "$8"; exit 0' INT
trap 'exit 143' TERM
echo $$ > '${f("rec.pid")}'
while :; do /bin/sleep 0.05; done
`, { mode: 0o755 });
  writeFileSync(f("whisper-cli"), `#!/bin/sh
printf '%s\\n' "$@" > '${f("whisper.args")}'
/bin/cat '${f("whisper.out")}'
`, { mode: 0o755 });
  writeFileSync(f("whisper.out"), "\n Hello from the fake mic.\n");
  const appHome = join(dir, "app");
  mkdirSync(join(appHome, "data", "herdr-chat"), { recursive: true });
  const settings = { dictation: { model: f("model.bin"), language: "fr", rec: f("rec"), whisper: f("whisper-cli"), ...dictation } };
  writeFileSync(join(appHome, "data", "herdr-chat", "settings.json"), JSON.stringify(settings));
  return {
    dir, appHome,
    recPid: () => Number(readFileSync(f("rec.pid"), "utf8")),
    whisperArgs: () => readFileSync(f("whisper.args"), "utf8").trim().split("\n"),
    say: (text) => writeFileSync(f("whisper.out"), text),
  };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(POLL_MS);
  }
}

/** dictation_start, then the stand-in's pid once it runs (its traps set, as sox's handlers are by the time a person speaks). */
async function record(c: { req: (op: string) => Promise<unknown> }, t: Tools): Promise<number> {
  rmSync(join(t.dir, "rec.pid"), { force: true });
  assert.deepEqual(await c.req("dictation_start"), {});
  await until(() => existsSync(join(t.dir, "rec.pid")) && t.recPid() > 0);
  return t.recPid();
}

const POSIX_ONLY = process.platform === "win32" && "POSIX only: the stand-ins are shell scripts, and Windows has no dictation yet";
const recordings = (stateDir: string) => {
  const dir = join(stateDir, "dictation", "c-test");
  return existsSync(dir) ? readdirSync(dir) : [];
};

test("dictation: start, then stop answers the transcript, with the model and language from settings", { skip: POSIX_ONLY }, async () => {
  const t = tools();
  const h = await startHost({ name: "dictation", hostArgs: ["--app-home", t.appHome] });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const pid = await record(c, t);
    assert.equal(recordings(h.stateDir).length, 1, "one recording while it runs");
    assert.deepEqual(await c.req("dictation_stop"), { text: "Hello from the fake mic." });
    assert.equal(alive(pid), false, "rec ended");
    const args = t.whisperArgs();
    assert.deepEqual(args.slice(0, 2), ["-m", join(t.dir, "model.bin")]);
    assert.equal(args[args.indexOf("-l") + 1], "fr");
    assert.deepEqual(recordings(h.stateDir), [], "the recording is removed");

    t.say("[BLANK_AUDIO]\n");
    await record(c, t);
    assert.deepEqual(await c.req("dictation_stop"), { text: "" }, "silence: no text");
    t.say(" Sous-titres réalisés par la communauté d'Amara.org\n");
    await record(c, t);
    assert.deepEqual(await c.req("dictation_stop"), { text: "" }, "what whisper makes up on silence: no text");
    await assert.rejects(c.req("dictation_stop"), /Dictation: not recording/);
  } finally {
    await h.stop();
  }
});

test("dictation: cancel and the host's exit end rec and remove the recording", { skip: POSIX_ONLY }, async () => {
  const t = tools();
  const h = await startHost({ name: "dictation-cancel", hostArgs: ["--app-home", t.appHome] });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const first = await record(c, t);
    assert.deepEqual(await c.req("dictation_cancel"), {});
    await until(() => !alive(first));
    await until(() => recordings(h.stateDir).length === 0);

    const second = await record(c, t);
    await h.stop();
    await until(() => !alive(second));
    assert.deepEqual(recordings(h.stateDir), [], "nothing left after the host exits");
  } finally {
    await h.stop();
  }
});

test("dictation: off without a model, and a missing program says which", { skip: POSIX_ONLY }, async () => {
  const off = tools({ model: "" });
  const h = await startHost({ name: "dictation-off", hostArgs: ["--app-home", off.appHome] });
  try {
    await h.client.waitFor(idle, 10_000);
    await assert.rejects(h.client.req("dictation_start"), /Dictation is off: set "dictation" in herdr-chat's settings\.json/);
  } finally {
    await h.stop();
  }

  const noRec = tools({ rec: "/nonexistent/rec" });
  const h2 = await startHost({ name: "dictation-norec", hostArgs: ["--app-home", noRec.appHome] });
  try {
    await h2.client.waitFor(idle, 10_000);
    await assert.rejects(h2.client.req("dictation_start"), /Dictation needs sox's rec \(\/nonexistent\/rec not found\)/);
    assert.deepEqual(recordings(h2.stateDir), []);
  } finally {
    await h2.stop();
  }

  const noWhisper = tools({ whisper: "/nonexistent/whisper-cli" });
  const h3 = await startHost({ name: "dictation-nowhisper", hostArgs: ["--app-home", noWhisper.appHome] });
  try {
    await h3.client.waitFor(idle, 10_000);
    await record(h3.client, noWhisper);
    await assert.rejects(h3.client.req("dictation_stop"), /Dictation needs whisper\.cpp's whisper-cli \(\/nonexistent\/whisper-cli not found\)/);
    assert.deepEqual(recordings(h3.stateDir), []);
  } finally {
    await h3.stop();
  }
});
