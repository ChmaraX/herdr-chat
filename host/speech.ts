// Reading an answer aloud (protocol.md "Speech"): a small model rewrites the
// answer for the ear (claude -p, streamed) and says its language, its sentences
// are synthesized as they come, with Piper in the voice chosen for that language
// (or macOS's `say`), and played one after the other. While a clip plays, `peek`
// gives the loudness of a few frequency bands at that moment, for the chat's
// equalizer. One reading at a time per chat.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

export type SpeechSettings = {
  engine: "piper" | "say"; piper: string; voicesDir: string; voices: Record<string, string>; lengthScale: number | null;
  voice: string | null; rate: number | null; rewrite: boolean; model: string;
  say: string; player: string; claude: string;
};

/** A Piper voice in `voicesDir`: `id` is its file name without `.onnx`, `lang` its language family ("fr"). */
export type Voice = { id: string; lang: string; language: string; name: string; quality: string };

export type SpeechPhase = "idle" | "preparing" | "speaking" | "waiting" | "error";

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
Keep the answer's language. Start with its ISO 639-1 code in brackets, as [fr] or [en], then the text to say, nothing else.`;

const LIVE_PROMPT = `You turn a coding agent's answer into text a speech synthesizer reads aloud to the person who asked, while the agent is still writing it.
You get it in parts, in order: rewrite each part as it comes, carrying on from the parts before (no greeting, no recap, nothing repeated).
The parts are the agent's own words: never comment on them, on this task or on what comes next.
Keep every piece of information (numbers, names, decisions, questions asked) and add none.
Short spoken sentences, joined as one speaks. No markdown, no lists, no URLs, no symbols read out.
Never read code, a diff, a table, a command or a long path: say in a few words what it holds and that it is on screen.
Keep the answer's language. Start each reply with its ISO 639-1 code in brackets, as [fr] or [en], then the text to say, nothing else.`;

/** A part waits for this much text, or a paragraph's end, before it goes to the rewrite. */
const PART_CHARS = 300;

/** What a voice says when it's chosen, by language. */
const SAMPLES: Record<string, string> = {
  fr: "Bonjour, c'est la voix que tu as choisie pour lire les réponses en français.",
  en: "Hello, this is the voice you picked to read answers in English.",
};

type Clip = { wav: string; frames: Float32Array[] };
type Run = {
  phase: SpeechPhase; error?: string; stopped: boolean; dir: string; procs: Set<ChildProcess>;
  playing: { clip: Clip; at: number } | null;
  /** The answer's language, once the rewrite said it (or guessed from the text), and the voice it got. */
  lang: string | null; voice: string | null;
  /** Fed as the agent writes (auto-read): between parts, the reading waits for more. */
  live?: boolean;
};

export class Speech {
  private settings: SpeechSettings | null;
  private dir: string;
  private current: Run | null = null;
  private prefsFile: string | null;
  /** Auto-read: each answer is read as it's written. */
  auto = false;
  /** Stopped by the person: the rest of this turn stays quiet. */
  private muted = false;
  /** Per answer, how much of its text went to the reading. */
  private fed = new Map<string, number>();
  private live: { run: Run; chunks: Channel<string>; rewriter: Rewriter | null } | null = null;
  /** A reading started or ended (the chat's `speaking`). */
  onActive: (on: boolean) => void = () => {};

  private get run(): Run | null {
    return this.current;
  }

  private set run(r: Run | null) {
    const was = this.current !== null;
    this.current = r;
    if (was !== (r !== null)) this.onActive(r !== null);
  }

  /** `prefsFile`: the voices the person chose, one per language, shared by every chat. */
  constructor(settings: SpeechSettings | null, dir: string, prefsFile: string | null = null) {
    this.settings = settings;
    this.dir = dir;
    this.prefsFile = prefsFile;
  }

  /** Starts reading `text` aloud, ending the reading before. Answers at once; `peek` follows it.
   *  `voice`: this voice, whatever the language; `rewrite: false`: the text as it is. */
  speak(text: string, { voice = null, rewrite = true }: { voice?: string | null; rewrite?: boolean } = {}): {} {
    const s = this.settings;
    if (!s) throw new Error('Reading aloud is off: set "speech" in herdr-chat\'s settings.json');
    if (!text.trim()) throw new Error("Nothing to read");
    if (this.live) this.muted = true; // a reading asked for: this turn's auto-read gives way
    this.stop();
    const run = this.newRun(voice);
    void this.read(run, { ...s, rewrite: s.rewrite && rewrite }, text);
    return {};
  }

  private newRun(voice: string | null, live = false): Run {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const run: Run = { phase: "preparing", stopped: false, dir: mkdtempSync(join(this.dir, "say-")), procs: new Set(), playing: null, lang: null, voice, live };
    this.run = run;
    return run;
  }

  /** Auto-read on or off. On: what `items` hold now is not read, only what comes. */
  setAuto(on: boolean, items: { id: string; text: string }[]): void {
    if (on && !this.settings) throw new Error('Reading aloud is off: set "speech" in herdr-chat\'s settings.json');
    this.auto = on;
    this.muted = false;
    this.fed = new Map(items.map((it) => [it.id, it.text.length]));
    if (!on && this.live) this.stop();
  }

  /** An answer's text as it streams: each part that's complete goes to the reading. */
  feed(id: string, text: string, streaming: boolean): void {
    const s = this.settings;
    if (!this.auto || this.muted || !s) return;
    const from = this.fed.get(id) ?? 0;
    const end = readyEnd(text, from, !streaming);
    if (end <= from) return;
    this.fed.set(id, end);
    const part = text.slice(from, end);
    if (!part.trim()) return;
    const live = this.live && !this.live.run.stopped && this.run === this.live.run ? this.live : this.startLive(s);
    if (live.rewriter && !live.rewriter.failed) live.rewriter.send(forModel(part), part);
    else chunk(plain(part), live.chunks, false);
  }

  private startLive(s: SpeechSettings): NonNullable<Speech["live"]> {
    this.stop();
    const run = this.newRun(null, true);
    const chunks = new Channel<string>();
    const rewriter = s.rewrite ? new Rewriter(run, s, chunks, LIVE_PROMPT) : null;
    this.live = { run, chunks, rewriter };
    void this.perform(run, s, chunks);
    return this.live;
  }

  /** The agent's turn ended: what's left of `items` is read, then the reading ends. */
  turnEnd(items: { id: string; text: string }[]): void {
    // An answer not fed yet came whole between two flushes (a short one): it's new since auto-read began, read it.
    if (!this.muted) for (const it of items) this.feed(it.id, it.text, false);
    for (const it of items) this.fed.set(it.id, it.text.length); // a stopped turn's rest is never read later
    const l = this.live;
    this.live = null;
    this.muted = false;
    if (!l) return;
    if (l.rewriter && !l.rewriter.failed) {
      l.rewriter.end();
      void l.rewriter.done.catch(() => {}).finally(() => l.chunks.end());
    } else l.chunks.end();
  }

  /** The person spoke or stopped the reading: quiet until the agent's next turn. */
  silence(): void {
    if (this.live || this.run) this.muted = this.auto;
    this.stop();
  }

  /** The person sent a message: the reading ends, and the next turn is read. */
  interrupt(): void {
    this.muted = false;
    this.stop();
  }

  /** The Piper voices installed, and the one each language reads with. */
  voices(): { engine: string; voices: Voice[]; chosen: Record<string, string> } {
    const s = this.settings;
    if (!s) throw new Error('Reading aloud is off: set "speech" in herdr-chat\'s settings.json');
    const voices = s.engine === "piper" ? listVoices(s.voicesDir) : [];
    return { engine: s.engine, voices, chosen: this.chosen(voices) };
  }

  /** `id` reads its language from now on, in every chat; it says so in its own voice. */
  choose(id: string): { chosen: Record<string, string> } {
    const all = this.voices().voices;
    const v = all.find((x) => x.id === id);
    if (!v) throw new Error(`No voice ${id} in ${this.settings!.voicesDir}`);
    const prefs = { ...this.prefs(), [v.lang]: v.id };
    if (this.prefsFile) {
      mkdirSync(dirname(this.prefsFile), { recursive: true });
      writeFileSync(this.prefsFile, JSON.stringify({ voices: prefs }, null, 2) + "\n");
    }
    this.speak(SAMPLES[v.lang] ?? SAMPLES.en!, { voice: v.id, rewrite: false });
    return { chosen: this.chosen(all) };
  }

  private prefs(): Record<string, string> {
    if (!this.prefsFile) return {};
    try {
      const v = JSON.parse(readFileSync(this.prefsFile, "utf8"))?.voices;
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  }

  /** Per language: the person's choice, else settings.json's, else the first medium voice, else the first. */
  private chosen(voices: Voice[]): Record<string, string> {
    const prefs = this.prefs();
    const out: Record<string, string> = {};
    for (const lang of new Set(voices.map((v) => v.lang))) {
      const mine = voices.filter((v) => v.lang === lang);
      const pick = [prefs[lang], this.settings?.voices[lang]].find((id) => id && mine.some((v) => v.id === id))
        ?? mine.find((v) => v.quality === "medium")?.id ?? mine[0]!.id;
      out[lang] = pick;
    }
    return out;
  }

  /** The voice for a reading in `lang`: the language's, else the first language's. */
  private voiceFor(lang: string | null): string | null {
    const { voices, chosen } = this.voices();
    if (!voices.length) return null;
    return (lang && chosen[lang]) || chosen[voices[0]!.lang] || null;
  }

  /** Where the reading is, and while a clip plays, each band's loudness now (0 to 1). */
  peek(): { phase: SpeechPhase; bands: number[]; voice?: string; error?: string } {
    const run = this.run;
    if (!run) return { phase: "idle", bands: [] };
    const p = run.playing;
    const frame = p ? p.clip.frames[Math.floor((Date.now() - p.at) / FRAME_MS)] : undefined;
    return { phase: run.phase, bands: frame ? Array.from(frame, (v) => Math.round(v * 100) / 100) : BANDS.map(() => 0),
      ...(run.voice ? { voice: run.voice } : {}), ...(run.error ? { error: run.error } : {}) };
  }

  stop(): void {
    const run = this.run;
    if (this.live?.run === run) this.live = null;
    this.run = null;
    if (run) end(run);
  }

  close(): void {
    this.stop();
  }

  private read(run: Run, s: SpeechSettings, text: string): Promise<void> {
    const chunks = new Channel<string>();
    if (s.rewrite) {
      const r = new Rewriter(run, s, chunks, PROMPT);
      r.send(forModel(text), text);
      r.end();
      void r.done.catch(() => {}).finally(() => chunks.end());
    } else chunk(plain(text), chunks, true);
    return this.perform(run, s, chunks);
  }

  private async perform(run: Run, s: SpeechSettings, chunks: Channel<string>): Promise<void> {
    const clips = new Channel<Clip>();
    const synthesizing = (async () => {
      let n = 0;
      for (let c = await chunks.next(); c !== null && !run.stopped; c = await chunks.next()) {
        if (s.engine === "piper" && !run.voice) {
          run.voice = this.voiceFor(run.lang ?? guessLang(c));
          if (!run.voice) throw new Error(`No Piper voice in ${s.voicesDir}`);
        }
        clips.push(await synthesize(run, s, c, n++));
      }
    })().finally(() => clips.end());
    synthesizing.catch(() => {}); // awaited below; a reading that failed or stopped first leaves it
    try {
      for (let clip = await clips.next(); clip !== null && !run.stopped; clip = await clips.next()) {
        run.phase = "speaking";
        await play(run, s, clip);
        if (run.live && !run.stopped) run.phase = "waiting";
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

/** A claude -p session that rewrites what it's sent, one message after the other (stream-json in and out),
 *  its text cut into chunks as sentences end. Messages sent while one is rewritten go together next.
 *  A rewrite that fails reads the messages it didn't rewrite as they are (`plain`). */
class Rewriter {
  failed = false;
  done: Promise<void>;
  private proc: ChildProcess;
  private queue: { text: string; raw: string }[] = [];
  private current: { text: string; raw: string; said: boolean } | null = null;
  private ended = false;
  private timer?: NodeJS.Timeout;
  private out: Channel<string>;

  constructor(run: Run, s: SpeechSettings, out: Channel<string>, prompt: string) {
    this.out = out;
    const args = ["-p", "--model", s.model, "--setting-sources", "", "--tools", "", "--strict-mcp-config", "--disable-slash-commands",
      "--no-session-persistence", "--system-prompt", prompt, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
    const proc = this.proc = spawn(s.claude, args, { cwd: run.dir, stdio: ["pipe", "pipe", "pipe"] });
    run.procs.add(proc);
    proc.stdin!.on("error", () => {});
    let buf = "";
    let first = true;
    let tagged = false;
    const flush = (all: boolean) => {
      if (!tagged) {
        const m = /^\s*\[([a-z]{2})\]\s*/i.exec(buf);
        if (m) { run.lang ??= m[1]!.toLowerCase(); buf = buf.slice(m[0].length); tagged = true; }
        else if (all || buf.trimStart().length > 6) tagged = true;
        else return;
      }
      const cut = all ? buf.length : lastSentenceEnd(buf);
      if (cut <= 0 || (!all && !first && cut < CHUNK_CHARS)) return;
      const piece = buf.slice(0, cut).trim();
      buf = buf.slice(cut);
      if (piece) { out.push(piece); first = false; if (this.current) this.current.said = true; }
    };
    createInterface({ input: proc.stdout! }).on("line", (line) => {
      let d: any;
      try { d = JSON.parse(line); } catch { return; }
      if (d?.type === "stream_event" && d.event?.type === "message_start") { buf = ""; first = true; tagged = false; return; }
      if (d?.type === "result") {
        flush(true);
        clearTimeout(this.timer);
        this.current = null;
        return this.pump();
      }
      const delta = d?.type === "stream_event" && d.event?.type === "content_block_delta" ? d.event.delta : null;
      if (delta?.type !== "text_delta" || typeof delta.text !== "string") return;
      buf += delta.text;
      flush(false);
    });
    this.done = new Promise((resolve, reject) => {
      const fail = (e: Error) => {
        this.failed = true;
        const left = [...(this.current && !this.current.said ? [this.current] : []), ...this.queue];
        this.current = null;
        this.queue = [];
        for (const m of left) chunk(plain(m.raw), out, false);
        reject(e);
      };
      proc.once("error", fail);
      proc.once("close", (code) => {
        clearTimeout(this.timer);
        run.procs.delete(proc);
        flush(true);
        if (code === 0 && !this.current && !this.queue.length) resolve();
        else if (!run.stopped) fail(new Error(`the rewrite exited with ${code}`));
        else resolve();
      });
    });
  }

  /** `text` to rewrite; `raw`, what's read if the rewrite fails. */
  send(text: string, raw: string): void {
    this.queue.push({ text, raw });
    this.pump();
  }

  /** Nothing more to send: the session ends once it's rewritten all. */
  end(): void {
    this.ended = true;
    this.pump();
  }

  private pump(): void {
    if (this.current || this.failed) return;
    if (this.queue.length) {
      const all = this.queue;
      this.queue = [];
      this.current = { text: all.map((m) => m.text).join("\n\n"), raw: all.map((m) => m.raw).join("\n\n"), said: false };
      this.proc.stdin!.write(JSON.stringify({ type: "user", message: { role: "user", content: this.current.text } }) + "\n");
      this.timer = setTimeout(() => this.proc.kill("SIGTERM"), REWRITE_TIMEOUT_MS);
    } else if (this.ended) this.proc.stdin!.end();
  }
}

/** Where the text from `from` on is ready to read: the end of its last paragraph (blank line, outside a
 *  code block), or of a sentence once PART_CHARS are waiting; all of it when `done`. */
export function readyEnd(text: string, from: number, done: boolean): number {
  if (done) return text.length;
  let fence = false;
  let end = from;
  let at = from;
  for (;;) {
    const nl = text.indexOf("\n", at);
    if (nl < 0) break;
    const line = text.slice(at, nl);
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence && !line.trim() && nl > from) end = nl + 1;
    at = nl + 1;
  }
  if (!fence && text.length - end > PART_CHARS) {
    const tail = lastSentenceEnd(text.slice(end));
    if (tail > 0) end += tail;
  }
  return end;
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
  if (s.engine === "piper") {
    const args = ["-m", join(s.voicesDir, `${run.voice}.onnx`), "-f", wav, ...(s.lengthScale ? ["--length-scale", String(s.lengthScale)] : []), "--", text];
    await exec(run, s.piper, args, "Reading aloud needs Piper (uv tool install piper-tts)");
  } else {
    const args = [...(s.voice ? ["-v", s.voice] : []), ...(s.rate ? ["-r", String(s.rate)] : []), "-o", wav, `--data-format=LEI16@${SAMPLE_RATE}`, "--", text];
    await exec(run, s.say, args, "Reading aloud needs macOS's say");
  }
  return { wav, frames: bands(readFileSync(wav)) };
}

/** The voices in `dir`: each `<id>.onnx` with its `<id>.onnx.json` (Piper's own layout). */
export function listVoices(dir: string): Voice[] {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  const out: Voice[] = [];
  for (const f of files.filter((x) => x.endsWith(".onnx")).sort()) {
    try {
      const c = JSON.parse(readFileSync(join(dir, `${f}.json`), "utf8"));
      const id = f.slice(0, -".onnx".length);
      const lang = String(c.language?.family ?? id.slice(0, 2)).toLowerCase();
      out.push({ id, lang, language: String(c.language?.name_native ?? lang), name: String(c.dataset ?? id), quality: String(c.audio?.quality ?? "") });
    } catch {
      // A model without its config isn't a voice Piper can run.
    }
  }
  return out;
}

const FR_WORDS = new Set("le la les des est et une un pour que qui dans pas sur avec je tu il elle ce du au sont mais ou donc plus tout fait".split(" "));
const EN_WORDS = new Set("the is and a to of in that it for with you this on are be not i was have but or so all what".split(" "));

/** French or English, by their commonest words: when the rewrite didn't say. */
export function guessLang(text: string): string {
  let fr = 0, en = 0;
  for (const w of text.toLowerCase().match(/[a-zàâçéèêëîïôûùüÿœ']+/g) ?? []) {
    if (FR_WORDS.has(w)) fr++;
    if (EN_WORDS.has(w)) en++;
  }
  return fr > en ? "fr" : "en";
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
