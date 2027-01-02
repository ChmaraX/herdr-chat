// OpenCode (`opencode acp`): its profile for the shared ACP adapter (../acp/adapter.ts), OpenCode's own ways, as
// version 2.7.0 sends them:
// - Every session lives in one database, so no file is a session's own: the chat locks a path of its own per session
//   (sessions.ts). Its TUI opens one with `opencode --session <id>`. It loads a session only in the session's folder.
// - A tool call opens with little or no input; the input comes with its updates.
// - A call the person rejected, or a rule of theirs blocked, is a failed one that says so in its error.
// - A shell that fails is a completed call, its exit code in the result's metadata; a to-do list is there too
//   (`todowrite`), never an ACP `plan`.
// - Its modes are its primary agents (build, plan, the person's own), which come with the session, as its models do.
// - Sub-agents and background shells outlive the turn that started them. When one ends, OpenCode goes on by itself:
//   plain updates with no prompt running, and nothing that says it is done. session/cancel stops only a prompt.
// - A sub-agent's updates and sessions carry its session's id, which the result of the call that started it has too.
//   As plain `session/update`s they stop with the prompt that started the sub-agent; asked for by a capability
//   (clientMeta), they come as a notification of OpenCode's own until the sub-agent is done.
// - A compaction is told in `session_info_update`'s _meta: started, completed, failed.
// - It reports the session's spend (`usage_update.cost`).
import type { AcpProfile } from "../acp/adapter.ts";
import { num, str } from "../../tools.ts";
import { OPENCODE_TOOLS } from "./tools.ts";
import { opencodeSessionIdOf, opencodeSessionPaths } from "./sessions.ts";

// "Permission denied: shell" is a rule's (the action's bare name); with a path it is a file's error, not a refusal.
// The first two are version 1's, in its sessions.
const DECLINED = /^(The user (rejected permission|has specified a rule which prevents|declined this tool call)|Permission denied: [\w-]+$)/;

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
  toolMeta: (u) => {
    const todos = u.rawOutput?.metadata?.todos;
    return {
      declined: u.status === "failed" && DECLINED.test(String(u.rawOutput?.error ?? "")),
      exitCode: num(u.rawOutput?.metadata?.exit),
      ...(Array.isArray(todos) ? { plan: todos } : {}),
      childSession: str(u.rawOutput?.metadata?.sessionID),
    };
  },
  compaction: (u) => {
    const c = u._meta?.["opencode/compaction"];
    if (c?.status === "failed" && ["aborted", "compaction.interrupted"].includes(c.error?.type)) return "aborted";
    if (c?.status === "failed") return { failed: str(c.error?.message) ?? "unknown error" };
    return c?.status === "started" ? "started" : c?.status === "completed" ? "done" : undefined;
  },
  sessionFolder: (data) => str(data.directory),
  childKey: "opencode/child-session",
  clientMeta: { "opencode/child-session-updates": true },
  childUpdate: (method, p) => {
    if (method !== "opencode/session/child_update") return undefined;
    if (p.type === "update") return { sessionId: p.rootSessionId, update: p.update };
    const ended = p.type === "status" && ["completed", "failed", "interrupted"].includes(p.status);
    return ended ? { sessionId: p.rootSessionId, ended: str(p.childSessionId) } : undefined;
  },
  messageIds: true,
  worksUnprompted: true,
};
