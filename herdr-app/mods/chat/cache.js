// The prompt cache of an agent's API: how long it stays warm after a request. Only agents whose lifetime is known are
// listed (no chip for the others). Claude Code: 5 minutes (a 1-hour cache would be 60 * 60 * 1000).
export const CACHE_TTL_MS = { claude: 5 * 60 * 1000 };

/** ms left of the cache after the last finished assistant turn (<= 0: cold), or null: unknown agent or no finished turn yet. */
export function cacheLeft(items, provider, now = Date.now()) {
  const ttl = CACHE_TTL_MS[provider];
  if (ttl == null) return null;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== "assistant" || it.streaming || it.ts == null) continue;
    return it.ts + (it.durationMs ?? 0) + ttl - now;
  }
  return null;
}

/** "4:32" while warm, "cold" after. */
export function cacheLabel(leftMs) {
  const sec = Math.ceil(leftMs / 1000);
  return sec > 0 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}` : "cold";
}
