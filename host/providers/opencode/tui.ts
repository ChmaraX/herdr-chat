// Continue as chat for OpenCode: not offered. OpenCode's TUI keeps its sessions in one database (sessions.ts), so no
// open file says which session a running TUI has, and two OpenCode TUIs in one folder can't be told apart.
import type { TuiQuery, TuiSession } from "../tui.ts";

export function opencodeTuiSession(_q: TuiQuery): TuiSession {
  throw new Error("Continue as chat isn't supported for OpenCode: start an OpenCode chat and use /resume instead");
}
