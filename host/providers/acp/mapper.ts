// Pure translation of ACP `session/update` notifications (Antigravity, omp, Devin, OpenCode) into
// herdr-chat NormalizedEvents, used for both live runs and `session/load` replay.
import { isDeepStrictEqual } from "node:util";
import type {
  AssistantBlock,
  EventOf,
  ImageBlock,
  NormalizedEvent,
  PlanStep,
  StopReason,
  Usage,
} from "../types.ts";
import { num, str } from "../../tools.ts";

type Rec = Record<string, any>;

/** Rewrites an agent's reply text as it streams. `push` returns what can show now; `flush`, at the block's end, the rest. */
export type TextFilter = { push(text: string): string; flush(): string };

/** What an agent says in a tool call its own way (its `_meta`, its native result): its name for the tool, a call the person declined, a shell's exit code, the to-do list the call set (entries as ACP's `plan`), the sub-agent's session it started. */
export type ToolMeta = (u: Rec) => { name?: string; declined?: boolean; exitCode?: number; plan?: unknown[]; childSession?: string };

/** What a `session_info_update` says of a compaction its own way: it began, it's done, or why it failed. */
export type CompactionMeta = (u: Rec) => "started" | "done" | "aborted" | { failed: string } | undefined;

/** `messageIds`: a chunk with another `messageId` starts a message of its own. */
export type MapperOptions = { toolMeta?: ToolMeta; compaction?: CompactionMeta; replyText?: () => TextFilter; messageIds?: boolean };

/** `child`: the sub-agent's session the update is from. `own`: the agent works with no prompt running. */
type UpdateOptions = { replay?: boolean; model?: string; child?: string; own?: boolean };

/** `background`: it may outlive the run (a sub-agent's, or unprompted). `parent`: the call of the sub-agent that made it. */
type SeenTool = { name: string; args: unknown; ended: boolean; background: boolean; parent?: string };

/** Extract text and image blocks from ACP tool_call_update `content` and `rawOutput`. */
export function extractToolOutput(u: Rec): { output: string; images: ImageBlock[] } {
  const parts: string[] = [];
  const images: ImageBlock[] = [];
  if (Array.isArray(u.content)) {
    for (const entry of u.content) {
      if (!entry || typeof entry !== "object") continue;
      if (entry.type === "content" && entry.content && typeof entry.content === "object") {
        const inner = entry.content as Rec;
        if (inner.type === "text" && typeof inner.text === "string") parts.push(inner.text);
        else if (inner.type === "image" && typeof inner.data === "string" && typeof inner.mimeType === "string") {
          images.push({ data: inner.data, mimeType: inner.mimeType });
        }
      } else if (entry.type === "text" && typeof entry.text === "string") {
        parts.push(entry.text);
      } else if (entry.type === "image" && typeof entry.data === "string" && typeof entry.mimeType === "string") {
        images.push({ data: entry.data, mimeType: entry.mimeType });
      } else if (entry.type === "diff") {
        const path = str(entry.path) ?? "";
        const oldText = str(entry.oldText) ?? "";
        const newText = str(entry.newText) ?? "";
        if (oldText || newText) parts.push(`--- ${path}\n+++ ${path}\n-${oldText}\n+${newText}`);
      }
    }
  }
  if (!parts.length && u.rawOutput !== undefined && u.rawOutput !== null) {
    if (typeof u.rawOutput === "string") parts.push(u.rawOutput);
    else if (typeof u.rawOutput === "object") {
      const o = u.rawOutput as Rec;
      if (typeof o.output === "string") parts.push(o.output);
      else if (typeof o.content === "string") parts.push(o.content);
      else if (typeof o.error === "string") parts.push(o.error);
      else {
        try { parts.push(JSON.stringify(o, null, 2)); } catch {}
      }
    }
  }
  return { output: parts.join("\n"), images };
}

export function mapStopReason(raw: unknown): StopReason {
  switch (raw) {
    case "end_turn":
      return "stop";
    case "max_tokens":
    case "max_turn_requests":
      return "length";
    case "cancelled":
      return "aborted";
    case "refusal":
      return "error";
    default:
      return "stop";
  }
}

export function mapUsage(raw: unknown): Usage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Rec;
  const input = num(u.inputTokens) ?? num(u.input_tokens) ?? 0;
  const output = num(u.outputTokens) ?? num(u.output_tokens) ?? 0;
  const cacheRead = num(u.cachedReadTokens) ?? num(u.cache_read_tokens) ?? 0;
  const cacheWrite = num(u.cachedWriteTokens) ?? num(u.cache_write_tokens) ?? 0;
  if (!input && !output && !cacheRead && !cacheWrite) return undefined;
  return { input, output, cacheRead, cacheWrite, cost: null };
}

/** A finished tool call (`status` completed, failed or cancelled = declined), from a tool_call or its update. */
function toolEnded(u: Rec, status: string, callId: string, name: string, args: unknown, out: { output: string; images: ImageBlock[] }, meta: ReturnType<ToolMeta>): EventOf<"tool_ended"> {
  // A shell's exit code: where the agent puts it, in its raw output, or as the terminal extension's `_meta.terminal_exit`.
  const exitCode = meta.exitCode ?? num(u.rawOutput?.exit_code) ?? num(u._meta?.terminal_exit?.exit_code);
  const result = u.rawOutput !== undefined ? u.rawOutput : exitCode !== undefined ? { exit_code: exitCode } : undefined;
  return {
    type: "tool_ended",
    callId,
    name,
    args,
    isError: status === "failed" || (exitCode !== undefined && exitCode !== 0),
    ...(status === "cancelled" || meta.declined ? { declined: true } : {}),
    output: out.output,
    ...(out.images.length ? { images: out.images } : {}),
    ...(result !== undefined ? { result } : {}),
  };
}

/** A tool call's raw input; undefined when it has none or an empty one. */
function toolInput(u: Rec): unknown {
  const raw = u.args ?? u.rawInput;
  return raw && (typeof raw !== "object" || Object.keys(raw).length) ? raw : undefined;
}

/** A tool call's arguments: its raw input, else the file it works on (`locations`), as a read names only that. */
function toolArgs(u: Rec): unknown {
  const path = str(u.locations?.[0]?.path);
  return toolInput(u) ?? (path ? { path } : u.args ?? u.rawInput);
}

function mapPlanStatus(status: unknown): PlanStep["status"] {
  if (status === "completed" || status === "done") return "completed";
  if (status === "in_progress" || status === "active") return "in_progress";
  return "pending";
}

function planSteps(entries: unknown[]): PlanStep[] {
  return (entries as Rec[])
    .map((e) => ({ text: str(e?.content) ?? str(e?.text) ?? "", status: mapPlanStatus(e?.status) }))
    .filter((s) => s.text.length > 0);
}

export class AcpMapper {
  private opts: MapperOptions;
  private text: TextFilter | null;
  private inAssistant = false;
  /** The open message's id, with `messageIds`. */
  private messageId: string | null = null;
  private nextIndex = 0;
  private openBlock: { index: number; kind: "text" | "thinking" } | null = null;
  private blocks: (AssistantBlock | null)[] = [];
  private toolsSeen = new Map<string, SeenTool>();
  /** A sub-agent's session → the call that started it. */
  private childCalls = new Map<string, string>();
  /** What a sub-agent is writing, by its session: shown once it's whole, as a message under the sub-agent's card. */
  private childTexts = new Map<string, { id: string | undefined; blocks: { type: "text" | "thinking"; text: string }[] }>();
  /** A compaction the core was told of has not ended yet. */
  private compacting = false;
  private pendingUser: { text: string; images: ImageBlock[] } | null = null;
  private turnStartAt: number | null = null;

  /** A tool call seen in this turn, or still running from before it (a permission ask that names only its id). */
  tool(callId: string): Readonly<SeenTool> | undefined {
    return this.toolsSeen.get(callId);
  }

  /** The calls still running that outlive the run. */
  runningInBackground(): string[] {
    return [...this.toolsSeen].filter(([, t]) => t.background && !t.ended).map(([id]) => id);
  }

  constructor(opts: MapperOptions = {}) {
    this.opts = opts;
    this.text = opts.replyText?.() ?? null;
  }

  /** `keepRunning`: the session goes on, and a call that hasn't ended may still do so in the next turn. */
  reset(keepRunning = false): void {
    this.text = this.opts.replyText?.() ?? null;
    this.messageId = null;
    this.inAssistant = false;
    this.nextIndex = 0;
    this.openBlock = null;
    this.blocks = [];
    for (const [id, t] of this.toolsSeen) if (!keepRunning || t.ended) this.toolsSeen.delete(id);
    if (!keepRunning) {
      this.childCalls.clear();
      this.childTexts.clear();
    }
    this.compacting = false;
    this.pendingUser = null;
    this.turnStartAt = null;
  }

  private ensureAssistant(out: NormalizedEvent[]): void {
    if (this.inAssistant) return;
    this.inAssistant = true;
    this.nextIndex = 0;
    this.openBlock = null;
    this.blocks = [];
    this.turnStartAt = Date.now();
    out.push({ type: "assistant_start" });
  }

  private closeOpenBlock(out: NormalizedEvent[]): void {
    if (!this.openBlock) return;
    const { index, kind } = this.openBlock;
    const blk = this.blocks[index];
    const rest = kind === "text" ? this.text?.flush() : "";
    if (rest && blk?.type === "text") {
      blk.text += rest;
      out.push({ type: "assistant_delta", index, kind, delta: rest });
    }
    this.openBlock = null;
    out.push({
      type: "assistant_block_end",
      index,
      kind,
      ...(blk && (blk.type === "text" || blk.type === "thinking") ? { text: blk.text } : {}),
    });
  }

  private flushPendingUser(out: NormalizedEvent[]): void {
    if (!this.pendingUser) return;
    const u = this.pendingUser;
    this.pendingUser = null;
    out.push({
      type: "user_message",
      text: u.text,
      images: u.images.length,
      ...(u.images.length ? { imageBlocks: u.images } : {}),
      source: "composer",
    });
  }

  /** Flush any open replay/turn state when a turn ends or history replay completes. `at`: when it ended, if not now. */
  finishTurn(opts: { stopReason?: StopReason; error?: string; model?: string; usage?: Usage; at?: number } = {}): NormalizedEvent[] {
    const out: NormalizedEvent[] = [];
    this.flushPendingUser(out);
    if (!this.inAssistant) {
      if (opts.stopReason === "error" || opts.stopReason === "aborted") {
        out.push({ type: "assistant_start" });
        out.push({
          type: "assistant_end",
          content: [],
          stopReason: opts.stopReason,
          ...(opts.error ? { error: opts.error } : {}),
          ...(opts.model ? { model: opts.model } : {}),
          ...(opts.usage ? { usage: opts.usage } : {}),
        });
      }
      return out;
    }
    this.closeOpenBlock(out);
    const durationMs = this.turnStartAt !== null ? Math.max(0, (opts.at ?? Date.now()) - this.turnStartAt) : undefined;
    out.push({
      type: "assistant_end",
      content: this.blocks,
      stopReason: opts.stopReason ?? "stop",
      ...(opts.error ? { error: opts.error } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.usage ? { usage: opts.usage } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
    this.inAssistant = false;
    this.messageId = null;
    this.nextIndex = 0;
    this.openBlock = null;
    this.blocks = [];
    this.turnStartAt = null;
    return out;
  }

  private childChunk(child: string, type: "text" | "thinking", text: string, id: string | undefined): NormalizedEvent[] {
    const before = this.childTexts.get(child);
    const out = before && id !== before.id ? this.closeChild(child) : [];
    const t = this.childTexts.get(child) ?? { id, blocks: [] };
    this.childTexts.set(child, t);
    const last = t.blocks.at(-1);
    if (last?.type === type) last.text += text;
    else t.blocks.push({ type, text });
    return out;
  }

  /** A sub-agent's message is whole: it wrote another, called a tool, or is done. */
  closeChild(child: string): NormalizedEvent[] {
    const t = this.childTexts.get(child);
    const parent = this.childCalls.get(child);
    this.childTexts.delete(child);
    return t && parent ? [{ type: "assistant_end", content: t.blocks, parent }] : [];
  }

  /** The run is over with its compaction still open (Esc): the core would stay in it. */
  endCompaction(): NormalizedEvent[] {
    if (!this.compacting) return [];
    this.compacting = false;
    return [{ type: "compaction", phase: "end", outcome: "aborted" }];
  }

  /** A tool call's card. A sub-agent's isn't part of the message being written: it goes under the sub-agent's own. */
  private openTool(out: NormalizedEvent[], callId: string, name: string, args: unknown, opts: UpdateOptions): SeenTool {
    const nested = opts.child !== undefined;
    const parent = nested ? this.childCalls.get(opts.child!) : undefined;
    const p = parent ? { parent } : {};
    const tool: SeenTool = { name, args, ended: false, background: nested || opts.own === true, ...p };
    this.toolsSeen.set(callId, tool);
    if (nested) out.push(...this.closeChild(opts.child!), { type: "tool_call", callId, name, args, ...p });
    else {
      this.ensureAssistant(out);
      this.closeOpenBlock(out);
      const index = this.nextIndex++;
      this.blocks[index] = { type: "toolCall", callId, name, args };
      out.push({ type: "tool_call", index, callId, name, args });
    }
    out.push({ type: "tool_started", callId, name, args, ...p });
    return tool;
  }

  /** Map one ACP `session/update` payload to NormalizedEvents. */
  onUpdate(u: Rec, opts: UpdateOptions = {}): NormalizedEvent[] {
    const out: NormalizedEvent[] = [];
    const kind = str(u.sessionUpdate);
    if (!kind) return out;

    if (kind === "user_message_chunk") {
      if (this.inAssistant) out.push(...this.finishTurn({ stopReason: "stop", model: opts.model }));
      const c = u.content as Rec | undefined;
      if (!this.pendingUser) this.pendingUser = { text: "", images: [] };
      if (c?.type === "text" && typeof c.text === "string") {
        this.pendingUser.text += c.text;
      } else if (c?.type === "image" && typeof c.data === "string" && typeof c.mimeType === "string") {
        this.pendingUser.images.push({ data: c.data, mimeType: c.mimeType });
      }
      return out;
    }

    // Any non-user event flushes a buffered replay user message.
    if (opts.replay) this.flushPendingUser(out);

    switch (kind) {
      case "agent_thought_chunk":
      case "agent_message_chunk": {
        const blockKind = kind === "agent_thought_chunk" ? "thinking" : "text";
        const c = u.content as Rec | undefined;
        const raw = c?.type === "text" && typeof c.text === "string" ? c.text : "";
        if (!raw) break;
        // A thought's id is its message's with a suffix ("msg_1:reasoning:0").
        const id = this.opts.messageIds ? str(u.messageId)?.split(":")[0] : undefined;
        if (opts.child !== undefined) {
          out.push(...this.childChunk(opts.child, blockKind, raw, id));
          break;
        }
        if (id && this.messageId && id !== this.messageId) out.push(...this.finishTurn({ stopReason: "stop", model: opts.model }));
        if (id) this.messageId = id;
        this.ensureAssistant(out);
        if (this.openBlock && this.openBlock.kind !== blockKind) {
          this.closeOpenBlock(out);
        }
        // The block opens on the chunk even when the filter holds all of it back: its end flushes what was held.
        const delta = blockKind === "text" && this.text ? this.text.push(raw) : raw;
        if (!this.openBlock) {
          const index = this.nextIndex++;
          this.openBlock = { index, kind: blockKind };
          this.blocks[index] = { type: blockKind, text: "" };
          out.push({ type: "assistant_block_start", index, kind: blockKind });
        }
        if (!delta) break;
        const blk = this.blocks[this.openBlock.index];
        if (blk && (blk.type === "text" || blk.type === "thinking")) blk.text += delta;
        out.push({ type: "assistant_delta", index: this.openBlock.index, kind: blockKind, delta });
        break;
      }

      case "tool_call": {
        const callId = str(u.toolCallId) ?? `call_${this.nextIndex}`;
        const meta = this.opts.toolMeta?.(u) ?? {};
        const name = meta.name ?? str(u.name) ?? str(u.title) ?? "tool";
        const args = toolArgs(u) ?? {};
        const tool = this.openTool(out, callId, name, args, opts);
        const status = str(u.status);
        if (status === "completed" || status === "failed" || status === "cancelled") {
          tool.ended = true;
          out.push({ ...toolEnded(u, status, callId, name, args, extractToolOutput(u), meta), ...(tool.parent ? { parent: tool.parent } : {}) });
        }
        break;
      }

      case "tool_call_update": {
        const callId = str(u.toolCallId);
        if (!callId) break;
        const prev = this.toolsSeen.get(callId);
        const meta = this.opts.toolMeta?.(u) ?? {};
        const name = meta.name ?? str(u.name) ?? prev?.name ?? str(u.title) ?? "tool";
        // An update without input keeps the call's own (its `locations` may name only a file it touched).
        const args = prev ? (toolInput(u) ?? prev.args) : toolArgs(u);
        const tool = prev ?? this.openTool(out, callId, name, args ?? {}, opts);
        const p = tool.parent ? { parent: tool.parent } : {};
        if (prev && !prev.ended && !isDeepStrictEqual(args, prev.args)) {
          // The input came after the call (OpenCode opens a call without it): the card shows it now.
          prev.args = args;
          out.push({ type: "tool_started", callId, name, args, ...p });
        }
        if (meta.childSession) this.childCalls.set(meta.childSession, callId);
        const status = str(u.status);
        const { output, images } = extractToolOutput(u);
        if (status === "completed" || status === "failed" || status === "cancelled") {
          if (tool.ended) break;
          tool.ended = true;
          out.push({ ...toolEnded(u, status, callId, name, args, { output, images }, meta), ...p });
          // A sub-agent's to-do list isn't the chat's: it's a card under the sub-agent's.
          if (meta.plan && opts.child === undefined) out.push({ type: "plan", steps: planSteps(meta.plan) });
          else if (meta.plan && tool.parent) out.push({ type: "subagent_plan", key: `todos:${tool.parent}`, parent: tool.parent, steps: planSteps(meta.plan) });
        } else if (output) {
          out.push({ type: "tool_progress", callId, name, args, output, ...p });
        }
        break;
      }

      case "plan": {
        out.push({ type: "plan", steps: planSteps(Array.isArray(u.entries) ? u.entries : []) });
        break;
      }

      case "session_info_update": {
        const title = str(u.title);
        if (title) out.push({ type: "session", name: title });
        // A sub-agent's compaction isn't the chat's.
        const c = opts.child === undefined ? this.opts.compaction?.(u) : undefined;
        if (c === "started" && !opts.replay && !opts.own) {
          this.compacting = true;
          out.push({ type: "compaction", phase: "start", reason: "manual" });
        } else if (c && this.compacting) {
          this.compacting = false;
          out.push({ type: "compaction", phase: "end", ...(typeof c === "object" ? { outcome: "failed", error: c.failed } : { outcome: c === "aborted" ? "aborted" : "done" }) });
        }
        // A replay has only how it ended; with no prompt running, nothing would end the core's phase if the agent doesn't.
        else if (typeof c === "object") out.push({ type: "notice", level: "error", source: "compaction", text: `Compaction failed: ${c.failed}` });
        else if (c) out.push({ type: "notice", level: "info", source: "compaction", text: c === "aborted" ? "Compaction cancelled." : c === "done" ? "Compacted the conversation." : "Compacting the conversation…" });
        break;
      }

      case "current_mode_update": {
        const mode = str(u.currentModeId);
        if (mode) out.push({ type: "permission_mode", mode });
        break;
      }
    }
    return out;
  }
}
