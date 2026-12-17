// Dictation (protocol.md "Dictation"): the composer's held Space records the
// microphone with sox's `rec` and transcribes it with whisper.cpp's
// `whisper-cli`, both on this computer. One recording at a time per chat.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { IS_WIN } from "./platform.ts";

export type DictationSettings = { model: string; language: string; rec: string; whisper: string };

/** A recording longer than this stops by itself (a lost key-up, a mod reloaded mid-hold). */
export const MAX_RECORD_SECONDS = 120;
const TRANSCRIBE_TIMEOUT_MS = 60_000;
const STOP_GRACE_MS = 3_000;
/** A WAV header and nothing else: no sound was recorded. */
const EMPTY_WAV_BYTES = 44;

type Recording = { proc: ChildProcess; dir: string; wav: string; exited: Promise<void>; stderr: string[] };

export class Dictation {
  private settings: DictationSettings | null;
  private dir: string;
  private current: Recording | null = null;

  /** `dir`: where recordings are kept until transcribed (the chat's state dir). */
  constructor(settings: DictationSettings | null, dir: string) {
    this.settings = settings;
    this.dir = dir;
  }

  /** Resolves once `rec` runs. Throws with a user-facing message. */
  async start(): Promise<void> {
    const s = this.settings;
    if (!s) throw new Error('Dictation is off: set "dictation" in herdr-chat\'s settings.json');
    if (IS_WIN) throw new Error("Dictation isn't supported on Windows yet");
    this.cancel();
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const dir = mkdtempSync(join(this.dir, "rec-"));
    const wav = join(dir, "in.wav");
    const proc = spawn(s.rec, ["-q", "-c", "1", "-r", "16000", "-b", "16", wav, "trim", "0", String(MAX_RECORD_SECONDS)], { stdio: ["ignore", "ignore", "pipe"] });
    const stderr: string[] = [];
    proc.stderr?.on("data", (b: Buffer) => stderr.push(b.toString("utf8")));
    const exited = new Promise<void>((resolve) => proc.once("close", () => resolve()));
    const rec: Recording = { proc, dir, wav, exited, stderr };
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
      const out = await transcribe(s, rec.wav);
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

  private drop(rec: Recording): void {
    if (rec.proc.pid !== undefined && rec.proc.exitCode === null && rec.proc.signalCode === null) rec.proc.kill("SIGTERM");
    rmSync(rec.dir, { recursive: true, force: true });
    if (this.current === rec) this.current = null;
  }
}

/** SIGINT lets sox write the WAV header; SIGTERM if it hasn't exited after a grace. */
async function ended(rec: Recording): Promise<void> {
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
