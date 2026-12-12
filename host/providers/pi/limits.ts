// The account's usage limits from Pi (protocol.md v3.11, "The Pi bridge").
// Pi has none of its own; a provider extension that knows them announces them
// on Pi's event bus (`usage:limits`). The bridge extension the adapter starts
// Pi with (extension/herdr-chat-limits.ts) passes each report on as a
// `setStatus` under LIMITS_STATUS_KEY, its text the report as JSON. Any
// extension can emit the event, so what arrives is checked here, entry by entry.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT_DIR } from "../../build.ts";
import type { UsageLimit } from "../types.ts";

/** The status key the bridge extension reports under; never shown as a status. */
export const LIMITS_STATUS_KEY = "herdr-chat:usage-limits";

/** The bridge extension (the clone's or the release's `extension/`), or null when it isn't there. */
export function limitsBridge(): string | null {
  const path = join(ROOT_DIR, "extension", "herdr-chat-limits.ts");
  return existsSync(path) ? path : null;
}

/** A `resetsAt` below this (Sep 2001 in ms) is epoch seconds, not ms: dropped, not read as a reset in 1970. */
const MIN_RESET_MS = 1e12;

export type LimitsReport = { source: string; limits: UsageLimit[]; dropped: number };

/**
 * One `usage:limits` report: `{source, limits: [{id, label, usedPercent, resetsAt}]}`. Null when
 * it isn't one at all (not JSON, no `source`, no `limits` list). An entry that isn't a usage limit
 * is dropped (and counted), never mended: an empty `id` or `label`, a `usedPercent` that isn't a
 * finite number of at least 0, a `resetsAt` that isn't ms since the epoch (seconds included) or null. A percentage
 * past 100 stays: usage that ran past the cap.
 */
export function parseLimitsReport(text: string): LimitsReport | null {
  let r: unknown;
  try {
    r = JSON.parse(text);
  } catch {
    return null;
  }
  if (!r || typeof r !== "object") return null;
  const { source, limits } = r as { source?: unknown; limits?: unknown };
  if (typeof source !== "string" || !source.trim() || !Array.isArray(limits)) return null;
  const ok: UsageLimit[] = [];
  for (const l of limits as unknown[]) {
    const e = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
    const { id, label, usedPercent, resetsAt } = e;
    const valid =
      typeof id === "string" && id.trim() !== "" &&
      typeof label === "string" && label.trim() !== "" &&
      typeof usedPercent === "number" && Number.isFinite(usedPercent) && usedPercent >= 0 &&
      (resetsAt === null || resetsAt === undefined || (typeof resetsAt === "number" && Number.isFinite(resetsAt) && resetsAt >= MIN_RESET_MS));
    if (valid) ok.push({ id, label: label.trim(), usedPercent, resetsAt: typeof resetsAt === "number" ? resetsAt : null, source: source.trim() });
  }
  return { source: source.trim(), limits: ok, dropped: limits.length - ok.length };
}

/**
 * Each source's last report, merged into the chat's one list: sources in the order they first
 * reported, each one's windows in its order. A report replaces that source's last; an empty one
 * removes it.
 */
export class PiLimits {
  private bySource = new Map<string, UsageLimit[]>();

  update(report: LimitsReport): UsageLimit[] {
    if (report.limits.length) this.bySource.set(report.source, report.limits);
    else this.bySource.delete(report.source);
    return [...this.bySource.values()].flat();
  }

  clear(): void {
    this.bySource.clear();
  }
}
