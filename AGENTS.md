# herdr-chat

A native chat for coding agents (Pi, Claude Code, Codex, Antigravity, Devin) in the [Herdr](https://herdr.dev) desktop
app, in place of their terminal UIs. Each agent is the CLI the person already uses, with their login, settings and
sessions; the chat only draws it.

## Where things are

- `host/`: the host, one process per chat (TypeScript, Node). It drives the agent and keeps the timeline.
  `host/providers/<agent>/` is one adapter per agent, behind the seam in `host/providers/types.ts`.
- `herdr-app/mods/`: the Herdr mods (JS, GPUI): `chat` (the chat view), `chat-agents`, `chat-menu`, `new-chat`.
- `bin/`, `install/`, `install.sh`, `extension/`: entry points, the installer, the Pi extension.
- `tests/host/`: `npm test`, the real host against fake agents (`tests/fake-*`) and recorded sessions.
- `tests/e2e/`: the mods in a private Herdr app. `tests/box/`: the same in a Docker box, for any code.
- `docs/dev/`: [architecture.md](docs/dev/architecture.md) (start here), protocol.md, providers.md, debugging.md.

## What belongs here

- A chat view for agents: what the person reads and does in a chat.
- One UI for every agent. What an agent does differently goes in its adapter, behind the seam; nothing
  agent-specific outside `host/providers/`. A control shows only where the agent supports it.
- A feature that only shows data the host (Herdr) already has, like a status bar, is its own Herdr mod, not part
  of this one.

## How to work here

- [CONTRIBUTING.md](CONTRIBUTING.md) has the setup, the tests and the release.
- The host runs as TypeScript through Node's type stripping: no enums, no parameter properties, `.ts` in imports.
- A change to the wire protocol changes the host and the mod together, and
  [docs/dev/protocol.md](docs/dev/protocol.md) with them.
- Platform code (macOS, Linux, Windows) goes behind `host/process.ts` and `host/platform.ts`: callers never ask
  which OS it is.
- Conventional Commits for commits and PR titles.

## How to verify a change

```sh
npm run typecheck
npm test
tests/box/box scene <item> <scene.sh> --run after   # what the person sees, in the real app
```

- `npm test` checks the host end to end. For what the person sees in the app, write a scene and run it with
  `box scene` ([tests/box/README.md](tests/box/README.md)): it films the real app and checks it.
- Code you didn't write (someone else's PR, a fork) runs only in the box: `box test`, `box typecheck`,
  `box scene`. The box has no network and mounts the worktree read-only.

## Pull requests

Follow the [pull-request skill](.agents/skills/pull-request/SKILL.md): the PR text, and the before/after clips
from `box scene`.
