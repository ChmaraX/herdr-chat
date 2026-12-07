// chat-agents: Herdr's agents list with one change. A sub-agent that is a chat
// host (bin/herdr-chat-subagent labels its terminal herdr-chat.chat) opens as the chat,
// in a dialog where and as large as the peek opens (0.8 × 0.8, dimmed, a click
// beside it closes it), instead of its TUI peek. And a chat's agent shows as
// focused while its chat has the keyboard (track() below). Every other row, and
// every other sub-agent, is the shipped list's.
//
// agents-base.js is the shipped mods/agents/main.js, copied at install time
// (a mod may import only files in its own folder): install/mods.ts checks that
// it still defines peek() and that a sub-agent row's click goes through it,
// and that render() hands agents() to track() before its rows read a.focused,
// else it installs nothing. The layout's agents slot points here (install.sh).

import Agents from "./agents-base.js";
import { closeOverlay, focused, nextCommand, openOverlay, panes, props, run, terminals } from "herdr";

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

export default class ChatAgents extends Agents {
  init(p, cx) {
    super.init(p, cx);
    if (props()?.sortMenu) return;
    // `chat-agents.peek:<address>`: what a sub-agent row's click runs (this.peek), for E2E and keys.
    // `chat-agents.menu:<address>`: the right-click menu (chat-menu) for that terminal, as a right-click opens it.
    cx.spawn(async () => {
      for (;;) {
        const c = await nextCommand();
        if (c.startsWith("peek:")) this.peek(c.slice(5));
        else if (c.startsWith("menu:")) openOverlay({ mod: "chat-menu", kind: "popup", width: 240, props: { tab: "pane", target: { terminal: c.slice(5) } } });
      }
    });
  }

  peek(addr) {
    if (!openChatPeek(addr)) super.peek(addr);
  }

  // Herdr marks an agent focused only while its own pane is, and a chat's host
  // pane is hidden: the person types in the chat's pane. So while a chat pane
  // has the keyboard, the chat host of its tab is marked focused, in this
  // render's copy of agents(); the rows then draw it as for any focused agent.
  // Two chats in one tab: neither (panes() doesn't say which chat a pane is).
  // track() is the one call render() makes with the list before any row reads it.
  track(list, now) {
    const f = focused();
    if (f?.pane && panes().find((p) => p.pane === f.pane)?.mod === "chat") {
      const chats = new Set(terminals().filter((t) => t.labels?.["herdr-chat.chat"]).map((t) => t.address));
      const hosts = list.filter((a) => a.tab === f.tab && chats.has(a.address));
      if (hosts.length === 1) hosts[0].focused = true;
    }
    super.track(list, now);
  }
}
