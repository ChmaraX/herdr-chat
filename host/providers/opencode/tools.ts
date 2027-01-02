// OpenCode's tools, by version 2's names (shell, patch, subagent; `path`) and version 1's (bash, apply_patch, task;
// `filePath`), which version 2 still replays from older sessions. Its native result is `{metadata}`: a shell's exit
// code is `exit`, an edit's real patch `files[].patch` (version 1: `diff`). The ones without a card of their own
// (todowrite, skill…) are generic cards.
import { diffFromEdits, firstLine, num, str, type ToolMap } from "../../tools.ts";

const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;

/** A patch call's text as a diff the chat can draw: its file lines stay as headers; an added file, which has no `@@`, gets one. */
function diffFromPatch(patch: string): string {
  return patch.split("\n")
    .filter((l) => !/^\*\*\* (Begin|End) Patch$/.test(l))
    .flatMap((l) => (l.startsWith("*** Add File: ") ? [l, "@@ -0,0 +1 @@"] : [l]))
    .join("\n");
}

export const OPENCODE_TOOLS: ToolMap = {
  names: {
    shell: "bash", bash: "bash",
    read: "read",
    edit: "edit", patch: "edit", apply_patch: "edit",
    write: "write",
    grep: "search", glob: "search", list: "search",
    webfetch: "web_fetch", websearch: "web_search",
    subagent: "agent", task: "agent",
  },
  present(name, a, rel) {
    if (name === "patch" || name === "apply_patch") {
      const patch = str(a.patchText) ?? "";
      const files = [...patch.matchAll(PATCH_FILE)].map((m) => m[1]!);
      const path = files[0] ?? "";
      const more = files.length > 1 ? ` (+${files.length - 1})` : "";
      return { title: `Edit ${rel(path)}${more}`, detail: { type: "edit", path, diff: patch ? diffFromPatch(patch) : null } };
    }
    if (name === "edit") {
      const path = str(a.path) ?? str(a.filePath) ?? "";
      const diff = str(a.diff) ?? diffFromEdits(rel(path), { old_string: a.oldString, new_string: a.newString });
      return { title: `Edit ${rel(path)}`, detail: { type: "edit", path, diff } };
    }
    if (name === "subagent") {
      const description = str(a.description) ?? str(a.prompt) ?? "";
      const agentType = str(a.agent);
      return { title: `Agent ${firstLine(description, 80)}`.trim(), detail: { type: "agent", description, ...(agentType ? { agentType } : {}) } };
    }
    return null;
  },
  exitCode(r) {
    if (r.metadata && "exit" in r.metadata) return num(r.metadata.exit) ?? null;
    return r.metadata?.status === "running" ? null : undefined; // moved to the background: no exit code yet
  },
  applyResult(detail, r) {
    const files: { patch?: unknown; status?: unknown }[] = Array.isArray(r.metadata?.files) ? r.metadata.files : [];
    const diff = str(r.metadata?.diff) ?? files.map((f) => str(f?.patch) ?? "").join("");
    if (!diff) return undefined;
    if (detail.type === "edit") return { ...detail, diff };
    // A write over an existing file is an edit, with its patch.
    return detail.type === "write" && files[0]?.status === "modified" ? { type: "edit", path: detail.path, diff } : undefined;
  },
};
