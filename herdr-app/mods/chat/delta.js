// A streaming item as a delta (host/delta.ts, protocol.md "Deltas"): what changed since the item the store holds.
export function applyDelta(old, d) {
  const { d: _d, textAppend, blocksFrom, unset, blocks, ...rest } = d;
  const it = { ...old, ...rest };
  if (textAppend !== undefined) it.text = (old.text ?? "") + textAppend;
  if (blocksFrom !== undefined) it.blocks = (old.blocks ?? []).slice(0, blocksFrom).concat(blocks ?? []);
  for (const k of unset ?? []) delete it[k];
  return it;
}
