// An Antigravity TUI's conversation: the SQLite file it has open,
// <home>/.gemini/antigravity-cli/conversations/<id>.db (or one of SQLite's
// files beside it: -wal, -shm, -journal). agy writes the file at its first
// turn, so a TUI with no message yet has none.
//
// No fallback to "the newest conversation", as Codex has: the folder a
// conversation belongs to is inside agy's own database, so a guess could take
// another TUI's conversation over, and agy has no "active writer" error to
// catch that. Where open files can't be read (Windows), it says so.
import { basename, dirname } from "node:path";
import { openFiles, processTree } from "../../process.ts";
import { agySessionPath } from "./adapter.ts";
import type { TuiQuery, TuiSession } from "../tui.ts";

/** The conversation id of an open file, when it is one of agy's conversations (its .db or a SQLite file beside it). */
function conversationOf(file: string): string | null {
  const m = /^(.+)\.db(?:-wal|-shm|-journal)?$/.exec(basename(file));
  const dir = dirname(file).split(/[\\/]/);
  return m && dir.at(-1) === "conversations" && dir.at(-2) === "antigravity-cli" ? m[1]! : null;
}

export function agyTuiSession(q: TuiQuery): TuiSession {
  const files = openFiles(processTree(q.pid));
  if (!files) throw new Error("this computer can't tell which conversation Antigravity has open: use /resume in a new Antigravity chat");
  const ids = new Set(files.map(conversationOf).filter((id): id is string => id !== null));
  if (ids.size > 1) throw new Error(`this Antigravity has ${ids.size} conversations open (${[...ids].join(", ")}): use /resume in a new Antigravity chat`);
  const [id] = ids;
  if (!id) throw new Error("this Antigravity has no conversation open: send it a message first");
  return { session: agySessionPath(id) };
}
