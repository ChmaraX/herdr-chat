// Where the chat keeps an OpenCode session's place. OpenCode keeps every session in one SQLite database in its data
// dir, keyed by id ("ses_…"), so no file is a session's own. The chat's session ref is a path of its own instead,
// <data dir>/herdr-chat/<id>: never a file, only where the chat's lock goes (`<ref>.herdr-chat.lock`,
// host/registry.ts), beside OpenCode's data and never in the project.
// The data dir is OpenCode's: $XDG_DATA_HOME/opencode, else ~/.local/share/opencode, on every OS.
import { basename, join } from "node:path";
import { homedir } from "node:os";

export function opencodeDataDir(env: NodeJS.ProcessEnv = process.env, home = env.HOME || homedir()): string {
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode");
}

/** A session's ref (the chat's path for it), by id: every id has one, saved or not. */
export function opencodeSessionPaths(ids: string[]): Map<string, string> {
  const dir = join(opencodeDataDir(), "herdr-chat");
  return new Map(ids.map((id) => [id, join(dir, id)]));
}

/** The session id of a ref (or of a bare id the core resolved against the chat's folder). */
export function opencodeSessionIdOf(ref: string): string {
  return basename(ref);
}
