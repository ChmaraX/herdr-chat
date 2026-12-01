// omp (oh-my-pi, `omp acp`): the shared ACP adapter (../acp/adapter.ts) with omp's own ways. Its sessions are
// JSONL files under its agent dir (sessions.ts), written from the first message on; its TUI opens one with
// `omp --resume <id>`; it reports the session's spend (`usage_update.cost`). Its thinking option's id is
// `thinking` (category thought_level), its modes Default and Plan.
import { AcpAdapter, type AcpProfile } from "../acp/adapter.ts";
import { OMP_TOOLS } from "./tools.ts";
import { ompSessionIdOf, ompSessionPath } from "./sessions.ts";
import type { AdapterOptions } from "../types.ts";

export const OMP_PROFILE: AcpProfile = {
  id: "omp",
  name: "omp",
  modelProvider: "omp",
  tools: OMP_TOOLS,
  permissionModes: [
    { id: "default", label: "Default", description: "Ask before edits and commands" },
    { id: "plan", label: "Plan", description: "Plan only, then propose" },
  ],
  thinkingLevels: [],
  cost: true,
  sessionFile: ompSessionPath,
  sessionIdOf: ompSessionIdOf,
  tuiArgs: (id) => ["--resume", id],
};

export class OmpAdapter extends AcpAdapter {
  constructor(opts: AdapterOptions) {
    super(opts, OMP_PROFILE);
  }
}
