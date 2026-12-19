// The standalone Rovo CLI accepts a session id with both session/load and run --restore.
// The persistence directory is configurable. Keep the lock on a stable per-id ref,
// independent of Rovo's session files, as the Devin profile does.
import { basename, join } from "node:path";
import { homedir } from "node:os";
import type { AcpProfile } from "../acp/adapter.ts";
import type { TuiSession } from "../tui.ts";

export const ROVO_PROFILE: AcpProfile = {
  id: "rovo",
  name: "Rovo CLI",
  modelProvider: "rovo",
  tools: { names: {} },
  permissionModes: [],
  thinkingLevels: [],
  cost: false,
  requireListCapability: true,
  sessionFiles: (ids) => new Map(ids.filter((id) => /^[\w-]+$/.test(id)).map((id) => [id, join(process.env.HOME || homedir(), ".rovo", "herdr-chat", id)])),
  sessionIdOf: (ref) => basename(ref),
  tuiArgs: (id) => ["run", "--restore", id],
};

export function rovoTuiSession(): TuiSession {
  throw new Error("The chat cannot identify the active Rovo CLI session without hooks.");
}
