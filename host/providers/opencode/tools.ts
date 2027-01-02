// OpenCode's tools, by its own names (lowercase; camelCase args: filePath, oldString, newString). Its native result is
// `{output, metadata}`: a shell's exit code is `metadata.exit`, an edit's real patch `metadata.diff`. An edit's approval
// carries the patch too (`filepath`, `diff`). The ones without a card of their own (todowrite, skill…) are generic cards.
import { diffFromEdits, num, str, type ToolMap } from "../../tools.ts";

const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m;

export const OPENCODE_TOOLS: ToolMap = {
  names: {
    bash: "bash",
    read: "read",
    edit: "edit", apply_patch: "edit",
    write: "write",
    grep: "search", glob: "search", list: "search",
    webfetch: "web_fetch", websearch: "web_search",
    task: "agent",
  },
  present(name, a, rel) {
    if (name !== "edit" && name !== "apply_patch") return null;
    const path = str(a.filePath) ?? PATCH_FILE.exec(str(a.patchText) ?? "")?.[1] ?? str(a.filepath) ?? "";
    const diff = str(a.diff) ?? diffFromEdits(rel(path), { old_string: a.oldString, new_string: a.newString });
    return { title: `Edit ${rel(path)}`, detail: { type: "edit", path, diff } };
  },
  exitCode(r) {
    return r.metadata && "exit" in r.metadata ? num(r.metadata.exit) ?? null : undefined;
  },
  applyResult(detail, r) {
    const diff = str(r.metadata?.diff);
    return diff && detail.type === "edit" ? { ...detail, diff } : undefined;
  },
};
