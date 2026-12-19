// What a chat runs an agent with: what install found (mods/chat/config.json:
// the host, node, hc and each agent's command) with the person's settings over
// it (<app home>/data/herdr-chat/settings.json, which install never writes).
// The chat mod reads the same two files the same way (herdr-app/mods/chat/connection.js
// readConfig); README "Configuration" documents the person's file.
//
//   {
//     "env": {"KEY": "value"},                  every agent's environment
//     "<agent>": {                              pi, claude, codex, agy, omp, devin
//       "command": "/path/to/agent",            instead of what install found
//       "args": ["--model", "…"],               after the agent's own arguments
//       "env": {"KEY": "value"},                this agent's environment
//       "tui": ["wrapper", "agent"]             the program /tui runs (its arguments kept)
//     },
//     "cost": false,                             the mod only: hide the cost (connection.js readConfig)
//     "limits": false,                           the mod only: hide the usage limits chip
//     "dictation": {                             hold Space to dictate (dictation.ts); on when `model` is set
//       "model": "~/models/ggml-base.bin",       a whisper.cpp model
//       "language": "auto",                      whisper's -l
//       "rec": "rec", "whisper": "whisper-cli",  the two programs, from PATH by default
//       "live": true, "server": "whisper-server" the text while speaking, through whisper.cpp's server
//     },
//     "speech": {                                read an answer aloud (speech.ts); on when present
//       "engine": "piper",                       piper (the default) or say (macOS)
//       "voices": {"fr": "fr_FR-siwis-medium"},  piper: the voice per language until one is chosen in the chat
//       "voicesDir": "~/.local/share/piper/voices", "piper": "piper", "lengthScale": 1.1
//       "voice": "Thomas", "rate": 190,          say's -v and -r (the system's voice and rate by default)
//       "rewrite": true, "model": "haiku",       rewritten for the ear by claude -p first (false: read as it is)
//       "say": "say", "player": "afplay",        the programs, from PATH by default
//       "claude": "claude"                       the rewrite's claude (install's by default)
//     }
//   }
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DictationSettings } from "./dictation.ts";
import type { SpeechSettings } from "./speech.ts";

export type AgentSettings = { command: string | null; args: string[]; env: Record<string, string>; tui: string[] | null };
export type ChatConfig = { host: string | null; node: string | null; hc: string | null; dictation: DictationSettings | null; speech: SpeechSettings | null; agent(id: string): AgentSettings };

type Rec = Record<string, any>;

function readJson(path: string): Rec {
  try {
    const v = JSON.parse(readFileSync(path, "utf8"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export const installConfigPath = (appHome: string) => join(appHome, "mods", "chat", "config.json");
export const settingsPath = (appHome: string) => join(appHome, "data", "herdr-chat", "settings.json");

const list = (v: unknown): string[] | null => (Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? [v] : null);
const strings = (v: unknown): Record<string, string> =>
  v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Rec).map(([k, x]) => [k, String(x)])) : {};

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const expandHome = (p: string, home: string) => (p === "~" || p.startsWith("~/") ? join(home, p.slice(1)) : p);

/** Pure: the person's "dictation", or null when it's off (no model). */
export function dictationSettings(mine: Rec, home = homedir()): DictationSettings | null {
  const d: Rec = mine.dictation && typeof mine.dictation === "object" ? mine.dictation : {};
  const model = str(d.model);
  if (!model) return null;
  return { model: expandHome(model, home), language: str(d.language) ?? "auto", rec: expandHome(str(d.rec) ?? "rec", home), whisper: expandHome(str(d.whisper) ?? "whisper-cli", home),
    server: d.live === true ? expandHome(str(d.server) ?? "whisper-server", home) : null };
}

/** Pure: the person's "speech", or null when it's off (absent). `claude`: install's, when the person names none. */
export function speechSettings(mine: Rec, claude: string | null, home = homedir()): SpeechSettings | null {
  const d: Rec | null = mine.speech && typeof mine.speech === "object" ? mine.speech : null;
  if (!d) return null;
  const rate = Number(d.rate);
  const scale = Number(d.lengthScale);
  const localPiper = join(home, ".local", "bin", "piper");
  return { engine: d.engine === "say" ? "say" : "piper",
    piper: expandHome(str(d.piper) ?? (existsSync(localPiper) ? localPiper : "piper"), home),
    voicesDir: expandHome(str(d.voicesDir) ?? "~/.local/share/piper/voices", home),
    voices: strings(d.voices), lengthScale: scale > 0 ? scale : null,
    voice: str(d.voice), rate: rate > 0 ? Math.round(rate) : null, rewrite: d.rewrite !== false, model: str(d.model) ?? "haiku",
    say: expandHome(str(d.say) ?? "say", home), player: expandHome(str(d.player) ?? "afplay", home),
    claude: expandHome(str(d.claude) ?? str(mine.claude?.command) ?? claude ?? "claude", home) };
}

/** Pure: the two files merged. */
export function chatConfig(install: Rec, mine: Rec): ChatConfig {
  return {
    host: str(install.host), node: str(install.node), hc: str(install.hc), dictation: dictationSettings(mine),
    speech: speechSettings(mine, str(install.claude)),
    agent(id) {
      const a: Rec = mine[id] && typeof mine[id] === "object" ? mine[id] : {};
      return { command: str(a.command) ?? str(install[id]), args: list(a.args) ?? [], env: { ...strings(mine.env), ...strings(a.env) }, tui: list(a.tui) };
    },
  };
}

export function readChatConfig(appHome: string): ChatConfig {
  return chatConfig(readJson(installConfigPath(appHome)), readJson(settingsPath(appHome)));
}
