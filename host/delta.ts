// Streaming items as deltas (protocol.md "Deltas"): a client that said `deltas: true` in its hello gets,
// for an assistant or thinking item it already has and that is still streaming, only what changed,
// instead of the whole item (text and blocks, highlighted lines included) on every flush.
import type { WireItem } from "./timeline.ts";

export type Delta = {
  id: string;
  kind: string;
  d: 1;
  /** `text` grew: what was appended. */
  textAppend?: string;
  /** `blocks` kept its first `blocksFrom` entries; `blocks` here is the rest. */
  blocksFrom?: number;
  /** Fields that changed (new value), `text` and `blocks` only when not covered above. */
  [key: string]: unknown;
  unset?: string[];
};

/** Items worth sending as deltas: the ones whose text grows. */
export const deltaKind = (it: { kind: string; streaming?: boolean }): boolean =>
  (it.kind === "assistant" || it.kind === "thinking") && it.streaming === true;

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** What turns `prev` (as the client has it) into `next`. */
export function makeDelta(prev: Record<string, any>, next: Record<string, any>): Delta {
  const d: Delta = { id: next.id, kind: next.kind, d: 1 };
  for (const k of Object.keys(next)) {
    if (k === "id" || k === "kind") continue;
    const a = prev[k], b = next[k];
    if (k === "text" && typeof a === "string" && typeof b === "string" && a.length > 0 && b.startsWith(a)) {
      if (b.length > a.length) d.textAppend = b.slice(a.length);
    } else if (k === "blocks" && Array.isArray(a) && Array.isArray(b)) {
      let i = 0;
      while (i < a.length && i < b.length && same(a[i], b[i])) i++;
      if (i < a.length || i < b.length) {
        d.blocksFrom = i;
        d.blocks = b.slice(i);
      }
    } else if (!same(a, b)) d[k] = b;
  }
  const gone = Object.keys(prev).filter((k) => !(k in next));
  if (gone.length) d.unset = gone;
  return d;
}

/** The item a client holds after `d`. */
export function applyDelta(old: Record<string, any>, d: Record<string, any>): Record<string, any> {
  const { d: _d, textAppend, blocksFrom, unset, blocks, ...rest } = d;
  const it: Record<string, any> = { ...old, ...rest };
  if (textAppend !== undefined) it.text = (old.text ?? "") + textAppend;
  if (blocksFrom !== undefined) it.blocks = (old.blocks ?? []).slice(0, blocksFrom).concat(blocks ?? []);
  for (const k of unset ?? []) delete it[k];
  return it;
}

export type { WireItem };
