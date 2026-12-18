// Reading an answer aloud (protocol.md "Speech"): a small model rewrites the
// answer for the ear (claude -p, streamed), its sentences are synthesized with
// macOS's `say` as they come and played one after the other. While a clip
// plays, `peek` gives the loudness of a few frequency bands at that moment,
// for the chat's equalizer. One reading at a time per chat.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

export type SpeechSettings = {
  voice: string | null; rate: number | null; rewrite: boolean; model: string;
  say: string; player: string; claude: string;
};

export type SpeechPhase = "idle" | "preparing" | "speaking" | "error";

const REWRITE_TIMEOUT_MS = 60_000;
const SAMPLE_RATE = 22050;
const FRAME_MS = 40;
/** The equalizer's bands, their center frequencies in Hz. */
const BANDS = [180, 320, 550, 900, 1500, 2400, 3800];
/** A band's range, in dB under its loudest moment in the clip. */
const BAND_RANGE_DB = 32;
/** Sentences go to `say` in chunks this long at least (the first one alone: it starts the reading). */
const CHUNK_CHARS = 160;

const PROMPT = `You turn a coding agent's written answer into text a speech synthesizer reads aloud to the person who asked.
Keep every piece of information (numbers, names, decisions, questions asked) and add none.
Short spoken sentences, joined as one speaks. No markdown, no lists, no URLs, no symbols read out.
Never read code, a diff, a table, a command or a long path: say in a few words what it holds and that it is on screen.
Keep the answer's language. Reply with the text to say, nothing else.`;

type Clip = { wav: string; frames: Float32Array[] };
type Run = {
  phase: SpeechPhase; error?: string; stopped: boolean; dir: string; procs: Set<ChildProcess>;
  playing: { clip: Clip; at: number } | null;
};

export class Speech {
  private settings: SpeechSettings | null;
  private dir: string;
  private run: Run | null = null;

  constructor(settings: SpeechSettings | null, dir: string) {
    this.settings = settings;
    this.dir = dir;
  }

  /** Starts reading `text` aloud, ending the reading before. Answers at once; `peek` follows it. */
  speak(text: string): {} {
    const s = this.settings;
    if (!s) throw new Error('Reading aloud is off: set "speech" in herdr-chat\'s settings.json');
    if (!text.trim()) throw new Error("Nothing to read");
    this.stop();
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const run: Run = { phase: "preparing", stopped: false, dir: mkdtempSync(join(this.dir, "say-")), procs: new Set(), playing: null };
    this.run = run;
    void this.read(run, s, text);
    return {};
  }

  /** Where the reading is, and while a clip plays, each band's loudness now (0 to 1). */
  peek(): { phase: SpeechPhase; bands: number[]; error?: string } {
    const run = this.run;
    if (!run) return { phase: "idle", bands: [] };
    const p = run.playing;
    const frame = p ? p.clip.frames[Math.floor((Date.now() - p.at) / FRAME_MS)] : undefined;
    return { phase: run.phase, bands: frame ? Array.from(frame, (v) => Math.round(v * 100) / 100) : BANDS.map(() => 0), ...(run.error ? { error: run.error } : {}) };
  }

  stop(): void {
    const run = this.run;
    this.run = null;
    if (run) end(run);
  }

  close(): void {
    this.stop();
  }

  private async read(run: Run, s: SpeechSettings, text: string): Promise<void> {
    const chunks = new Channel<string>();
    const clips = new Channel<Clip>();
    const writing = s.rewrite
      ? rewrite(run, s, forModel(text), chunks).catch(() => (chunks.pushed ? undefined : chunk(plain(text), chunks, true)))
      : Promise.resolve(chunk(plain(text), chunks, true));
    void writing.finally(() => chunks.end());
    const synthesizing = (async () => {
      let n = 0;
      for (let c = await chunks.next(); c !== null && !run.stopped; c = await chunks.next()) clips.push(await synthesize(run, s, c, n++));
    })().finally(() => clips.end());
    synthesizing.catch(() => {}); // awaited below; a reading that failed or stopped first leaves it
    try {
      for (let clip = await clips.next(); clip !== null && !run.stopped; clip = await clips.next()) {
        run.phase = "speaking";
        await play(run, s, clip);
      }
      await synthesizing;
      if (!run.stopped && this.run === run) this.run = null;
    } catch (e) {
      if (run.stopped) return;
      run.phase = "error";
      run.error = (e as Error).message;
      run.playing = null;
      setTimeout(() => {
        if (this.run === run) this.run = null;
        end(run);
      }, 6000).unref();
    } finally {
      if (this.run !== run) end(run);
    }
  }
}

function end(run: Run): void {
  run.stopped = true;
  run.playing = null;
  for (const p of run.procs) if (p.exitCode === null && p.signalCode === null) p.kill("SIGTERM");
  run.procs.clear();
  rmSync(run.dir, { recursive: true, force: true });
}

/** The model's text, streamed, cut into chunks for `say` as sentences end. */
function rewrite(run: Run, s: SpeechSettings, text: string, out: Channel<string>): Promise<void> {
  const args = ["-p", "--model", s.model, "--setting-sources", "", "--tools", "", "--strict-mcp-config", "--disable-slash-commands",
    "--no-session-persistence", "--system-prompt", PROMPT, "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
  const proc = spawn(s.claude, args, { cwd: run.dir, stdio: ["pipe", "pipe", "pipe"] });
  run.procs.add(proc);
  proc.stdin!.end(text);
  let buf = "";
  let first = true;
  const flush = (all: boolean) => {
    const cut = all ? buf.length : lastSentenceEnd(buf);
    if (cut <= 0 || (!all && !first && cut < CHUNK_CHARS)) return;
    const piece = buf.slice(0, cut).trim();
    buf = buf.slice(cut);
    if (piece) { out.push(piece); first = false; }
  };
  createInterface({ input: proc.stdout! }).on("line", (line) => {
    let d: any;
    try { d = JSON.parse(line); } catch { return; }
    const delta = d?.type === "stream_event" && d.event?.type === "content_block_delta" ? d.event.delta : null;
    if (delta?.type !== "text_delta" || typeof delta.text !== "string") return;
    buf += delta.text;
    flush(false);
  });
  const timer = setTimeout(() => proc.kill("SIGTERM"), REWRITE_TIMEOUT_MS);
  return new Promise((resolve, reject) => {
    proc.once("error", (e) => reject(e));
    proc.once("close", (code) => {
      clearTimeout(timer);
      run.procs.delete(proc);
      flush(true);
      if (code === 0 || out.pushed) resolve();
      else reject(new Error(`the rewrite exited with ${code}`));
    });
  });
}

/** Where the last full sentence in `s` ends (0: none yet). */
function lastSentenceEnd(s: string): number {
  let at = 0;
  for (const m of s.matchAll(/[.!?…:;]["»)\]]*\s+/g)) at = m.index! + m[0].length;
  return at;
}

function chunk(text: string, out: Channel<string>, end: boolean): void {
  let buf = "";
  for (const m of text.matchAll(/[^.!?…]+[.!?…]*\s*/g)) {
    buf += m[0];
    if (!out.pushed || buf.length >= CHUNK_CHARS) { out.push(buf.trim()); buf = ""; }
  }
  if (buf.trim()) out.push(buf.trim());
  if (end) out.end();
}

async function synthesize(run: Run, s: SpeechSettings, text: string, n: number): Promise<Clip> {
  const wav = join(run.dir, `${n}.wav`);
  const args = [...(s.voice ? ["-v", s.voice] : []), ...(s.rate ? ["-r", String(s.rate)] : []), "-o", wav, `--data-format=LEI16@${SAMPLE_RATE}`, "--", text];
  await exec(run, s.say, args, "Reading aloud needs macOS's say");
  return { wav, frames: bands(readFileSync(wav)) };
}

async function play(run: Run, s: SpeechSettings, clip: Clip): Promise<void> {
  await exec(run, s.player, [clip.wav], "Reading aloud needs a player", () => { run.playing = { clip, at: Date.now() }; });
  run.playing = null;
}

function exec(run: Run, cmd: string, args: string[], missing: string, onSpawn?: () => void): Promise<void> {
  if (run.stopped) return Promise.resolve();
  const proc = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
  run.procs.add(proc);
  let err = "";
  proc.stderr!.on("data", (b: Buffer) => (err += b.toString("utf8")));
  return new Promise((resolve, reject) => {
    proc.once("spawn", () => onSpawn?.());
    proc.once("error", (e: NodeJS.ErrnoException) => reject(new Error(e.code === "ENOENT" ? `${missing} (${cmd} not found)` : `${cmd}: ${e.message}`)));
    proc.once("close", (code) => {
      run.procs.delete(proc);
      if (code === 0 || run.stopped) resolve();
      else reject(new Error(`${cmd}: ${err.trim().split("\n").pop() || `exited with ${code}`}`));
    });
  });
}

/** Each 40 ms frame's loudness in BANDS (Goertzel, three bins a band), each band scaled to its own loudest moment. */
export function bands(wav: Buffer): Float32Array[] {
  const pcm = pcmOf(wav);
  if (!pcm) return [];
  const { data, rate } = pcm;
  const n = Math.round((rate * FRAME_MS) / 1000);
  const coeffs = BANDS.map((f) => [0.85, 1, 1.18].map((k) => 2 * Math.cos((2 * Math.PI * f * k) / rate)));
  const frames: Float32Array[] = [];
  const db: number[][] = BANDS.map(() => []);
  for (let start = 0; start + n <= data.length; start += n) {
    coeffs.forEach((band, b) => {
      let power = 0;
      for (const c of band) {
        let s1 = 0, s2 = 0;
        for (let i = start; i < start + n; i++) {
          const s0 = data[i]! + c * s1 - s2;
          s2 = s1;
          s1 = s0;
        }
        power += s1 * s1 + s2 * s2 - c * s1 * s2;
      }
      db[b]!.push(10 * Math.log10(power / 3 + 1e-9));
    });
  }
  const tops = db.map((v) => v.reduce((m, x) => Math.max(m, x), -Infinity));
  for (let f = 0; f < (db[0]?.length ?? 0); f++) {
    frames.push(Float32Array.from(db, (v, b) => Math.max(0, Math.min(1, 1 - (tops[b]! - v[f]!) / BAND_RANGE_DB))));
  }
  return frames;
}

/** A 16-bit PCM WAV's first channel, wherever its chunks are (say writes a JUNK chunk first). */
function pcmOf(wav: Buffer): { data: Int16Array; rate: number } | null {
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") return null;
  let rate = SAMPLE_RATE, channels = 1, bits = 16;
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString("ascii", at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (id === "fmt ") {
      channels = wav.readUInt16LE(at + 10);
      rate = wav.readUInt32LE(at + 12);
      bits = wav.readUInt16LE(at + 22);
    } else if (id === "data") {
      if (bits !== 16) return null;
      const len = Math.min(size, wav.length - at - 8);
      const count = Math.floor(len / 2 / channels);
      const data = new Int16Array(count);
      for (let i = 0; i < count; i++) data[i] = wav.readInt16LE(at + 8 + i * 2 * channels);
      return { data, rate };
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

/** What the model reads: the answer with each code block reduced to what it is. */
export function forModel(md: string): string {
  return md.replace(/```(\S*)\n([\s\S]*?)```/g, (_m, lang: string, body: string) =>
    `[code block${lang ? ` (${lang})` : ""}, ${body.split("\n").filter(Boolean).length} lines]`);
}

/** The answer without markdown, code, tables or URLs: what's read when the rewrite fails. */
export function plain(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

class Channel<T> {
  pushed = 0;
  private items: T[] = [];
  private waiting: ((v: T | null) => void) | null = null;
  private ended = false;

  push(v: T): void {
    if (this.ended) return;
    this.pushed++;
    if (this.waiting) { const w = this.waiting; this.waiting = null; w(v); } else this.items.push(v);
  }

  end(): void {
    this.ended = true;
    if (this.waiting) { const w = this.waiting; this.waiting = null; w(null); }
  }

  next(): Promise<T | null> {
    if (this.items.length) return Promise.resolve(this.items.shift()!);
    if (this.ended) return Promise.resolve(null);
    return new Promise((r) => (this.waiting = r));
  }
}
