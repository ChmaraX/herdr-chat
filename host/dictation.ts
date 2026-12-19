// Dictation (protocol.md "Dictation"): the composer's held Space records the
// microphone with sox's `rec` and transcribes it with whisper.cpp's
// `whisper-cli`, both on this computer. One recording at a time per chat.
// With `live`, a `whisper-server` transcribes the recording so far while it
// runs (`peek`), and the final text too.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { IS_WIN } from "./platform.ts";

export type DictationSettings = { model: string; language: string; rec: string; whisper: string; server: string | null };

/** A recording longer than this stops by itself (a lost key-up, a mod reloaded mid-hold). */
export const MAX_RECORD_SECONDS = 120;
const TRANSCRIBE_TIMEOUT_MS = 60_000;
const STOP_GRACE_MS = 3_000;
/** A WAV header and nothing else: no sound was recorded. */
const EMPTY_WAV_BYTES = 44;
const PARTIAL_EVERY_MS = 400;
/** whisper makes text up on a clip this short. */
const PARTIAL_MIN_BYTES = EMPTY_WAV_BYTES + 32_000;
const SERVER_READY_MS = 30_000;
/** The server holds the model in memory: it ends once dictation is unused this long. */
const SERVER_IDLE_MS = 120_000;
/** The level is the loudness of the last 50 ms, from this quiet (0) to this loud (1), in dBFS. */
const LEVEL_BYTES = 1600;
const LEVEL_FLOOR_DB = -55;
const LEVEL_CEIL_DB = -15;

type Recording = { proc: ChildProcess; dir: string; wav: string; exited: Promise<void>; stderr: string[]; partial: string; timer?: NodeJS.Timeout };

export class Dictation {
  private settings: DictationSettings | null;
  private dir: string;
  private current: Recording | null = null;
  private server: WhisperServer | null = null;

  /** `dir`: where recordings are kept until transcribed (the chat's state dir). */
  constructor(settings: DictationSettings | null, dir: string) {
    this.settings = settings;
    this.dir = dir;
  }

  /** Resolves once `rec` runs; `live`: `peek` follows the speech. Throws with a user-facing message. */
  async start(): Promise<{ live?: true }> {
    const s = this.settings;
    if (!s) throw new Error('Dictation is off: set "dictation" in herdr-chat\'s settings.json');
    if (IS_WIN) throw new Error("Dictation isn't supported on Windows yet");
    this.cancel();
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const dir = mkdtempSync(join(this.dir, "rec-"));
    const wav = join(dir, "in.wav");
    const proc = spawn(s.rec, ["-q", "-c", "1", "-r", "16000", "-b", "16", wav, "--buffer", "1024", "trim", "0", String(MAX_RECORD_SECONDS)], { stdio: ["ignore", "ignore", "pipe"] });
    const stderr: string[] = [];
    proc.stderr?.on("data", (b: Buffer) => stderr.push(b.toString("utf8")));
    const exited = new Promise<void>((resolve) => proc.once("close", () => resolve()));
    const rec: Recording = { proc, dir, wav, exited, stderr, partial: "" };
    this.current = rec;
    try {
      await new Promise<void>((resolve, reject) => {
        proc.once("spawn", resolve);
        proc.once("error", (e: NodeJS.ErrnoException) =>
          reject(new Error(e.code === "ENOENT" ? `Dictation needs sox's rec (${s.rec} not found)` : `Dictation: ${s.rec}: ${e.message}`)));
      });
    } catch (e) {
      this.drop(rec);
      throw e;
    }
    if (!s.server) return {};
    this.server ??= new WhisperServer(s);
    this.server.touch();
    this.follow(rec, this.server);
    return { live: true };
  }

  /** The text of the recording so far (live only), "" until there is some, and how loud it is now (0 to 1). */
  peek(): { text: string; level: number } {
    const rec = this.current;
    return { text: rec?.partial ?? "", level: rec ? level(rec.wav) : 0 };
  }

  /** One partial at a time, each on the recording so far, until the recording ends. */
  private follow(rec: Recording, server: WhisperServer): void {
    let heard = 0;
    const tick = async () => {
      const n = size(rec.wav);
      if (n >= PARTIAL_MIN_BYTES && n > heard) {
        heard = n;
        try {
          const text = clean(await server.transcribe(sofar(rec.wav)));
          if (this.current === rec) rec.partial = text;
        } catch {
          // The final transcription says what's wrong.
        }
      }
      if (this.current === rec) rec.timer = setTimeout(tick, PARTIAL_EVERY_MS);
    };
    rec.timer = setTimeout(tick, PARTIAL_EVERY_MS);
  }

  /** Stops the recording and answers its text ("" when nothing was said). */
  async stop(): Promise<{ text: string }> {
    const rec = this.current;
    const s = this.settings;
    if (!rec || !s) throw new Error("Dictation: not recording");
    this.current = null;
    try {
      await ended(rec);
      if (size(rec.wav) <= EMPTY_WAV_BYTES) throw new Error(`Dictation: nothing was recorded${lastLine(rec.stderr.join("")) ? ` (${lastLine(rec.stderr.join(""))})` : ""}`);
      const server = this.server?.ready ? this.server : null;
      const out = server ? await server.transcribe(readFileSync(rec.wav)).catch(() => transcribe(s, rec.wav)) : await transcribe(s, rec.wav);
      server?.touch();
      return { text: clean(out) };
    } finally {
      rmSync(rec.dir, { recursive: true, force: true });
    }
  }

  /** Ends a recording without transcribing it. */
  cancel(): void {
    const rec = this.current;
    this.current = null;
    if (rec) this.drop(rec);
  }

  /** Ends any recording and the server: the chat closes. */
  close(): void {
    this.cancel();
    this.server?.close();
    this.server = null;
  }

  private drop(rec: Recording): void {
    clearTimeout(rec.timer);
    if (rec.proc.pid !== undefined && rec.proc.exitCode === null && rec.proc.signalCode === null) rec.proc.kill("SIGTERM");
    rmSync(rec.dir, { recursive: true, force: true });
    if (this.current === rec) this.current = null;
  }
}

/** SIGINT lets sox write the WAV header; SIGTERM if it hasn't exited after a grace. */
async function ended(rec: Recording): Promise<void> {
  clearTimeout(rec.timer);
  if (rec.proc.exitCode !== null || rec.proc.signalCode !== null) return rec.exited;
  rec.proc.kill("SIGINT");
  const late = setTimeout(() => rec.proc.kill("SIGTERM"), STOP_GRACE_MS);
  await rec.exited;
  clearTimeout(late);
}

function transcribe(s: DictationSettings, wav: string): Promise<string> {
  const args = ["-m", s.model, "-f", wav, "-l", s.language, "-nt", "-np"];
  return new Promise((resolve, reject) => {
    execFile(s.whisper, args, { timeout: TRANSCRIBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const e = err as NodeJS.ErrnoException & { killed?: boolean };
      if (e.code === "ENOENT") return reject(new Error(`Dictation needs whisper.cpp's whisper-cli (${s.whisper} not found)`));
      if (e.killed) return reject(new Error(`Dictation: the transcription took over ${TRANSCRIBE_TIMEOUT_MS / 1000} s`));
      reject(new Error(`Dictation: ${lastLine(stderr) || e.message}`));
    });
  });
}

/** whisper.cpp's server, started on the first live dictation, its model loaded once for all that follow. */
class WhisperServer {
  ready = false;
  private proc?: ChildProcess;
  private url: Promise<string>;
  private idle?: NodeJS.Timeout;
  private language: string;

  constructor(s: DictationSettings) {
    this.language = s.language;
    this.url = freePort().then((port) => {
      const proc = this.proc = spawn(s.server!, ["-m", s.model, "-l", s.language, "--host", "127.0.0.1", "--port", String(port)], { stdio: "ignore" });
      proc.once("error", () => this.close());
      proc.once("close", () => (this.ready = false));
      return waitReady(`http://127.0.0.1:${port}`, proc).then((url) => ((this.ready = true), url));
    });
    this.url.catch(() => this.close());
  }

  touch(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), SERVER_IDLE_MS);
    this.idle.unref();
  }

  async transcribe(wav: Buffer): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "in.wav");
    form.append("response_format", "text");
    form.append("language", this.language);
    const res = await fetch(`${await this.url}/inference`, { method: "POST", body: form, signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Dictation: whisper-server answered ${res.status}`);
    return res.text();
  }

  close(): void {
    clearTimeout(this.idle);
    this.ready = false;
    if (this.proc && this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill("SIGTERM");
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitReady(url: string, proc: ChildProcess): Promise<string> {
  const end = Date.now() + SERVER_READY_MS;
  while (Date.now() < end && proc.exitCode === null && proc.signalCode === null) {
    if (await fetch(url, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false)) return url;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Dictation: whisper-server didn't start");
}

/** The WAV `rec` is still writing, its sizes set to what it holds now (sox fills them in at the end). */
function sofar(wav: string): Buffer {
  const b = readFileSync(wav);
  const data = b.length - EMPTY_WAV_BYTES;
  if (b.toString("ascii", 36, 40) !== "data" || data <= 0) return b;
  const even = data - (data % 2);
  const out = b.subarray(0, EMPTY_WAV_BYTES + even);
  out.writeUInt32LE(36 + even, 4);
  out.writeUInt32LE(even, 40);
  return out;
}

function level(wav: string): number {
  let fd: number | undefined;
  try {
    fd = openSync(wav, "r");
    const n = statSync(wav).size - EMPTY_WAV_BYTES;
    const len = Math.min(LEVEL_BYTES, n - (n % 2));
    if (len <= 0) return 0;
    const b = Buffer.alloc(len);
    readSync(fd, b, 0, len, EMPTY_WAV_BYTES + n - (n % 2) - len);
    let sum = 0;
    for (let i = 0; i < len; i += 2) sum += b.readInt16LE(i) ** 2;
    const db = 20 * Math.log10(Math.sqrt(sum / (len / 2)) / 32768 || 1e-9);
    return Math.max(0, Math.min(1, (db - LEVEL_FLOOR_DB) / (LEVEL_CEIL_DB - LEVEL_FLOOR_DB)));
  } catch {
    return 0;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function size(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

const lastLine = (s: string) => s.trim().split("\n").pop()?.trim().slice(0, 200) ?? "";

/** whisper.cpp's markers for silence and noise, and what it makes up on a near-silent clip. */
const MARKERS = /\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE)[^\]]*\]|\((music|musique|silence)\)/gi;
const MADE_UP = /^(merci\.?|sous-titr.*|thank you\.?|thanks for watching.*|\.+)$/i;

export function clean(out: string): string {
  const text = out.replace(MARKERS, "").replace(/\s+/g, " ").trim();
  return MADE_UP.test(text) ? "" : text;
}
