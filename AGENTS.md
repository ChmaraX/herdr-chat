# herdr-chat

A native chat for coding agents (Pi, Claude Code, Codex, Antigravity) inside the
[Herdr](https://herdr.dev) desktop app. A chat is a tab that shows the agent's work as a timeline (messages,
tool cards, diffs, plans) with a composer, keys and pickers, while the agent runs as a herdr-core terminal, so
Herdr still lists it, notifies, and lets other agents `hc send` to it. What it does for a user:
[README.md](README.md).

## Where things are

| Path | What it is |
|---|---|
| `host/` | `herdr-chat-host`: one process per chat. A provider-neutral core (`chat.ts`, `timeline.ts`, `server.ts`, `render.ts`) over one adapter per agent |
| `host/providers/<agent>/` | The adapters (`pi`, `claude`, `codex`, `agy`). Each turns its agent's protocol into normalized events. The seam: `host/providers/types.ts` |
| `herdr-app/mods/chat/` | The chat view (JavaScript, Herdr's GPUI mod API). It draws what the host sends and sends back what you do; slow work goes to the host |
| `herdr-app/mods/new-chat/` | The launcher, Continue as chat, and the update question |
| `herdr-app/mods/chat-agents/`, `chat-menu/` | Herdr's own agents list and right-click menu with one change each (a chat sub-agent opens as a chat; Open as chat, Continue as chat). They wrap a copy of Herdr's shipped mod that `install/mods.ts` takes at install time |
| `install.sh`, `install/` | The install: release download, mods, layout, keys, `hc` templates, agent instruction files; `--uninstall` undoes exactly that |
| `bin/` | The `herdr-chat-host` and `herdr-chat-subagent` entries (sh, and `.mjs` for Windows) |
| `extension/` | A Pi extension: Pi's own TUI won't write a session a chat has open |
| `tests/host/` | `npm test`: the real host end to end against fake agents (`tests/fake-*`) and recorded sessions (`tests/fixtures/`) |
| `tests/e2e/`, `tests/box/` | The mods in a real Herdr app: a hidden private app (macOS), or the test box (Docker, Linux) |
| `docs/dev/` | Architecture, the wire protocol, the adapters, the visual spec, debugging, and the research behind the design |

The host and the mod talk over a local WebSocket (JSONL over TCP for Node clients), one JSON record per message,
found through the registry `<state dir>/chats/<chat>.json`. How the pieces fit, with a diagram:
[docs/dev/architecture.md](docs/dev/architecture.md).

## What belongs here
- **One chat for every agent.** Agent-specific behaviour lives in its adapter; the core and the mod read
  `capabilities`. A feature works for each agent that supports it, never as a per-agent branch elsewhere.
- **A chat view and what it needs from an agent.** Anything that only uses data Herdr or the agent already has
  (a status bar, a usage panel, a dashboard) is its own Herdr mod, not part of herdr-chat.
- **The host ships as one built file for Node 20.** Keep dependencies few: each one goes into that file.

## How to work here
- Setup, every test command, and releases: [CONTRIBUTING.md](CONTRIBUTING.md). The design docs:
  [docs/dev/README.md](docs/dev/README.md).
- The host is TypeScript that Node runs as-is (type stripping): no enums, no parameter properties, `.ts` in
  imports. A checkout has no build step.
- A change to the wire protocol changes the host and the mod together, and
  [docs/dev/protocol.md](docs/dev/protocol.md) with them.
- A mod can't import another mod or the host's code. Code they share is copied, with a comment naming the twin.
- Platform differences live in one place per side: `host/platform.ts` and `host/process.ts` in the host, `chat/platform.js` in
  the mods.

## How to verify a change
Prove a change the way a user meets it:
1. `npm run typecheck` and `npm test`.
2. In the real app: `tests/e2e/run.sh` (macOS) or the test box `tests/box/box` (Linux, in Docker, away from your
   screen; [tests/box/README.md](tests/box/README.md)). Run code you didn't write in the box, not on your machine.
3. New tests are end-to-end scenarios that check what a person sees.
   [tests/host/FAILURE-MODES.md](tests/host/FAILURE-MODES.md) maps each failure to the test that catches it.

## Pull requests
Use the [pull-request](.agents/skills/pull-request/SKILL.md) skill every time you open a pull request or write its
description: the sections, and the before/after proof from the test box.
