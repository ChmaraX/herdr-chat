// An omp TUI's session (Continue as chat): the session file its process tree has open, else the newest session
// in its folder (the header's cwd) written since it started, as Codex's. omp writes a new session's file at its
// first message, so a TUI with none yet has nothing to continue.
import { realpathSync } from "node:fs";
import { openFiles, processStart, processTree } from "../../process.ts";
import { ompHeader, ompSessionFiles, ompSessionsDir } from "./sessions.ts";
import type { TuiQuery, TuiSession } from "../tui.ts";

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

export function ompTuiSession(q: TuiQuery): TuiSession {
  const root = real(ompSessionsDir());
  const open = [...new Set((openFiles(processTree(q.pid)) ?? []).filter((f) => f.startsWith(root + "/") && /_[^/_]+\.jsonl$/.test(f) && ompHeader(f)))];
  if (open.length > 1) throw new Error(`this omp has ${open.length} sessions open: use /resume in a new omp chat`);
  let file = open[0];
  if (!file) {
    const since = (processStart(q.pid) ?? Date.now() - 86_400_000) - 5000;
    const cwd = real(q.cwd);
    let best: { path: string; mtime: number } | null = null;
    for (const s of ompSessionFiles()) {
      if (s.mtime < since || (best && s.mtime <= best.mtime)) continue;
      const h = ompHeader(s.path);
      if (h?.cwd && real(h.cwd) === cwd) best = s;
    }
    file = best?.path;
  }
  if (!file) throw new Error("no omp session in this folder since it started: send it a message first");
  return { session: file };
}
