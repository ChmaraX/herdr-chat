// OpenCode (`opencode acp`): its profile for the shared ACP adapter (../acp/adapter.ts), OpenCode's own ways:
// - Every session lives in one database, so no file is a session's own: the chat locks a path of its own per session
//   (sessions.ts). Its TUI opens one with `opencode --session <id>`.
// - A tool call opens with the tool's name as its title and no input; the input comes with its updates.
// - A call the person rejected, or a rule of theirs blocked, is a failed one that says so in its error.
// - A shell that fails is a completed call, its exit code in the result's metadata.
// - Its modes are its primary agents (build, plan, the person's own), which come with the session, as its models do.
// - It reports the session's spend (`usage_update.cost`).
import type { AcpProfile } from "../acp/adapter.ts";
import { num } from "../../tools.ts";
import { OPENCODE_TOOLS } from "./tools.ts";
import { opencodeSessionIdOf, opencodeSessionPaths } from "./sessions.ts";

const DECLINED = /^The user (rejected permission|has specified a rule which prevents)/;

export const OPENCODE_PROFILE: AcpProfile = {
  id: "opencode",
  name: "OpenCode",
  modelProvider: "opencode",
  tools: OPENCODE_TOOLS,
  permissionModes: [],
  thinkingLevels: [],
  cost: true,
  sessionFiles: opencodeSessionPaths,
  sessionIdOf: opencodeSessionIdOf,
  tuiArgs: (id) => ["--session", id],
  toolMeta: (u) => ({
    declined: u.status === "failed" && DECLINED.test(String(u.rawOutput?.error ?? "")),
    exitCode: num(u.rawOutput?.metadata?.exit),
  }),
};
