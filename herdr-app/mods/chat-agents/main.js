// chat-agents: Herdr's agents list with two changes.
// - A sub-agent that is a chat host (bin/herdr-chat-subagent labels its terminal herdr-chat.chat)
//   opens as the chat, in a dialog where and as large as the peek opens (0.8 × 0.8, dimmed, a
//   click beside it closes it), instead of its TUI peek.
// - A chat kept running without a pane (README "Configuration" keepAgentsOnClose; its host is
//   labeled herdr-chat.kept) is listed like any agent, though Herdr's agents() leaves it out (it
//   lists panes): a click on its row shows its chat, or opens it again in a new tab once that
//   tab closed, on the same host; a right-click, chat-menu's Open chat and End agent.
// Every other row, and every other sub-agent, is the shipped list's.
//
// agents-base.js is the shipped mods/agents/main.js, copied at install time
// (a mod may import only files in its own folder): install/mods.ts checks that
// it still defines peek() and that a sub-agent row's click goes through it, and
// rewrites its list to come from this.agents() and an agent row's click and
// right-click to go through this.open(a) and this.rowMenu(a, cx), else it installs nothing. The layout's agents slot points
// here (install.sh).

import Agents from "./agents-base.js";
import { agents, closeOverlay, focused, nextCommand, openOverlay, panes, props, run, spaces, terminals } from "herdr";

let shown = null; // the chat dialog this list opened last

export function openChatPeek(addr) {
  const t = terminals().find((x) => x.address === addr);
  const chat = t?.labels?.["herdr-chat.chat"];
  if (!chat) return false;
  run("overlay.close", { id: "terminal-peek" }); // a Rust peek open meanwhile
  if (shown) closeOverlay(shown);
  const provider = t.labels["herdr-chat.provider"];
  shown = openOverlay({ mod: "chat", kind: "dialog", width: 0.8, height: 0.8, props: { chat, peek: addr, ...(provider ? { provider } : {}) } });
  return true;
}

const STATUS = { working: "working", blocked: "blocked", error: "blocked", done: "done", idle: "idle" };
const statusWord = (status) => (typeof status === "string" ? status : status?.state ?? null);
const folderName = (path) => String(path ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || String(path ?? "");

/** A kept chat's host as an agents() entry: in its chat's space and tab while they're open (the
 *  labels its chat writes, mods/chat labelKept), else in its space, or under its folder's name. */
export function keptAgent(t, allSpaces, allPanes, focus) {
  const labels = t.labels;
  const pane = allPanes.find((p) => p.pane === labels["herdr-chat.pane"] && p.mod === "chat") ?? null;
  const spaceOfPane = pane ? allSpaces.find((s) => s.tabs.some((c) => c.id === pane.tab)) ?? null : null;
  const space = spaceOfPane ?? allSpaces.find((s) => s.id === labels["herdr-chat.space"]) ?? null;
  const tab = spaceOfPane?.tabs.find((c) => c.id === pane.tab) ?? null;
  const cwd = t.cwd ?? null;
  return {
    address: t.address,
    pane: pane?.pane ?? null,
    space: space?.id ?? `kept:${cwd ?? ""}`,
    space_name: space?.name ?? folderName(cwd),
    tab: tab?.id ?? `kept:${t.address}`,
    tab_index: tab?.index ?? 0,
    tab_name: tab?.name ?? (t.title || ""),
    status: STATUS[statusWord(t.status)] ?? "idle",
    app: t.report?.app ?? t.status?.app ?? null,
    program: t.program,
    title: t.title ?? "",
    seq: 0,
    pinned: Boolean(labels["herdr.pinned"]),
    focused: Boolean(pane && focus?.pane === pane.pane),
    kept: { chat: labels["herdr-chat.chat"], cwd, space: space?.id ?? null },
  };
}

/** Herdr's agents, with each kept chat after its space's last agent (agents() is in space order). */
export function withKept(list, kept) {
  const out = [...list];
  for (const k of kept) {
    const at = out.findLastIndex((a) => a.space === k.space);
    out.splice(at < 0 ? out.length : at + 1, 0, k);
  }
  return out;
}

export default class ChatAgents extends Agents {
  init(p, cx) {
    super.init(p, cx);
    if (props()?.sortMenu) return;
    // `chat-agents.peek:<address>`: what a sub-agent row's click runs (this.peek), for E2E and keys.
    // `chat-agents.menu:<address>`: the right-click menu (chat-menu) for that terminal, as a right-click opens it.
    // `chat-agents.open:<address>`: what a kept chat's row's click runs (this.open), for chat-menu's Open chat.
    cx.spawn(async () => {
      for (;;) {
        const c = await nextCommand();
        if (c.startsWith("peek:")) this.peek(c.slice(5));
        else if (c.startsWith("open:")) { const a = this.agents().find((x) => x.address === c.slice(5)); if (a) this.open(a); }
        else if (c.startsWith("menu:")) openOverlay({ mod: "chat-menu", kind: "popup", width: 240, props: { tab: "pane", target: { terminal: c.slice(5) } } });
      }
    });
  }

  peek(addr) {
    if (!openChatPeek(addr)) super.peek(addr);
  }

  // The list's agents (the base's render reads them here, install/mods.ts).
  agents() {
    const list = agents();
    const listed = new Set(list.map((a) => a.address));
    const kept = terminals().filter((t) => t.state === "live" && !t.parent && t.labels?.["herdr-chat.kept"] && t.labels["herdr-chat.chat"] && !listed.has(t.address));
    if (!kept.length) return list;
    const allSpaces = spaces(), allPanes = panes(), f = focused();
    return withKept(list, kept.map((t) => keptAgent(t, allSpaces, allPanes, f)));
  }

  // A row's click (install/mods.ts): its pane; a kept chat's, its chat pane while open, else the chat
  // in a new tab (its space's, while it's open), which attaches to the running host.
  open(a) {
    if (!a.kept) return run("pane.focus", { pane: a.pane });
    if (a.pane) {
      this.reopening?.delete(a.kept.chat);
      run("tab.select", { id: a.tab });
      return run("pane.focus", { pane: a.pane });
    }
    const k = a.kept;
    // A tab this list opened for it whose chat hasn't labeled the host with its pane yet (then a.pane is
    // set): no second tab on the same host. (panes() has no mod props to find that chat pane by.)
    this.reopening ??= new Map();
    const at = this.reopening.get(k.chat);
    if (at && Date.now() - at < 10000) return;
    this.reopening.set(k.chat, Date.now());
    run("tab.new", { ...(k.space ? { space: k.space } : {}), name: a.title || "chat", mod: "chat", props: { chat: k.chat, ...(k.cwd ? { cwd: k.cwd } : {}) } });
  }

  // A row's right-click (install/mods.ts): a kept chat's menu (chat-menu: open it, end its agent).
  rowMenu(a, cx) {
    if (!a.kept) return;
    cx.stop_propagation();
    openOverlay({ mod: "chat-menu", kind: "popup", width: 240, props: { tab: "pane", target: { terminal: a.address } } });
  }
}
