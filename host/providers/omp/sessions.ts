// Where omp keeps its sessions: <agent dir>/sessions/<project folder>/<time>_<id>.jsonl, the agent dir being
// $PI_CODING_AGENT_DIR, else ~/<$PI_CONFIG_DIR or .omp>/agent; on Linux and macOS, $XDG_DATA_HOME/omp/sessions once
// `omp config migrate` made $XDG_DATA_HOME/omp (omp's packages/utils/src/dirs.ts). The project folder's name is
// omp's own encoding of the cwd, so a session is found by its id, in any project folder, and a TUI's by the cwd in
// its header (the first line: {"type":"session","id","cwd",…}).
import { existsSync, openSync, readSync, closeSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";

export function ompSessionsDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PI_CODING_AGENT_DIR) return join(env.PI_CODING_AGENT_DIR, "sessions");
  const xdg = (process.platform === "linux" || process.platform === "darwin") && env.XDG_DATA_HOME ? join(env.XDG_DATA_HOME, "omp") : null;
  if (xdg && existsSync(xdg)) return join(xdg, "sessions");
  return join(env.HOME || homedir(), env.PI_CONFIG_DIR || ".omp", "agent", "sessions");
}

/** The session id in a session file's name (`<time>_<id>.jsonl`), or the ref itself when it is a bare id. */
export function ompSessionIdOf(ref: string): string {
  return basename(ref).replace(/\.jsonl$/, "").replace(/^.*_/, "");
}

const isSessionFile = (name: string) => /^[^_]+_[^_]+\.jsonl$/.test(name);

/** Every session file under the root: [path, mtime]. One folder deep, as omp keeps them. */
export function ompSessionFiles(root = ompSessionsDir()): { path: string; mtime: number }[] {
  const out: { path: string; mtime: number }[] = [];
  let folders: string[];
  try {
    folders = readdirSync(root);
  } catch {
    return out;
  }
  for (const f of folders) {
    let names: string[];
    try {
      names = readdirSync(join(root, f));
    } catch {
      continue;
    }
    for (const n of names) {
      if (!isSessionFile(n)) continue;
      try {
        out.push({ path: join(root, f, n), mtime: statSync(join(root, f, n)).mtimeMs });
      } catch {}
    }
  }
  return out;
}

/** A session's file by its id, null when omp has none on disk for it. */
export function ompSessionPath(id: string): string | null {
  return ompSessionFiles().find((s) => ompSessionIdOf(s.path) === id)?.path ?? null;
}

/** A session file's header (its first line), null when it isn't one. */
export function ompHeader(file: string): { id: string | null; cwd: string | null } | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(64 * 1024);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const line = buf.subarray(0, n).toString("utf8").split("\n")[0] ?? "";
    const h = JSON.parse(line);
    if (h?.type !== "session") return null;
    return { id: typeof h.id === "string" ? h.id : null, cwd: typeof h.cwd === "string" ? h.cwd : null };
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}
