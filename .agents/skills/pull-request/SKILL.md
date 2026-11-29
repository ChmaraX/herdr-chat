---
name: pull-request
description: How to open a pull request in herdr-chat and write its description, with before/after proof from the test
  box. Use every time you open a PR, push to a branch that has one, or write or change a PR's title or description.
---

# Pull request

## Before you open it
- `npm run typecheck` and `npm test` pass. CI runs both.
- The title is a Conventional Commit, under 72 characters: `fix(chat): …`, `feat(host): …`. CI checks it, and the
  changelog and the version come from it.
- In the description, `Fixes #<n>` for an issue it closes.

## The description
Use these sections, and only these. Keep it under about 400 words, not counting the diagram. The diff has the details.

### What
Describe in a few short sentences what changes, not how the code does it. Make it easy to read and understand.
Write in ASD-STE100 Simplified Technical English.

### Why
Explain why this change was made and why it's beneficial. Try to explain it with an actual user example: before,
the user did this and got this error; now the user does this and gets this, and that's good because...
Or: before, a new chat took 2 s to be ready; now it takes 300 ms.

### Visual
Try to add one visual artifact, whichever suits the change best:
- a Mermaid diagram (state, flow, hierarchy, whatever fits best);
- a before/after chart if the change is about a difference in speed, size and so on;
- a screenshot if it relates to what the user sees;
- anything else that would be absolutely useful in that specific case.

### Verification & proof
Verify the change at runtime, the way a user reaches it: the real Herdr app, its keys and clicks.

The output is a before/after artifact: a screenshot if the change is simple, otherwise a video. What matters is to
show how it behaves from the user's point of view, so anyone watching sees the exact problem before and the result
after. Write one line above each image or video saying what to look at.

Never attach a video that only shows a terminal running scripts. If the change has no runtime effect (a refactor,
types, CI), say how it was checked.

- One artifact: a video, or a before/after image or table, not several. List tests one line each, with no commands.
- One-off scripts and scenes made for the proof aren't part of the PR.
- Never show a token, a password or a key in the description, a screenshot or a video. PR attachments are public.

## Making the proof with the test box
The box runs the real Herdr app on Linux in Docker, offline and away from your screen
([tests/box/README.md](../../../tests/box/README.md)). Run the same steps on `main` (before) and on your branch
(after), so your change is the only difference:

```sh
tests/box/box build                                  # once
git worktree add ../herdr-chat-main origin/main      # the code without your change
tests/box/box up before ../herdr-chat-main
tests/box/box up after .                             # commit first: the box copies the committed state
```

**A screenshot:** drive the live app to the state, then save its frame. On each box:

```sh
tests/box/box app up after
tests/box/box chat after tools                       # a chat on a fake agent (tests/fake-pi/scenarios)
tests/box/box click after 480 700                    # window pixels; also type, key, scroll, drag
tests/box/box shot after /tmp/after.png
tests/box/box app down after
```

**A video:** write a scene, a short script with three parts: `setup` builds the state (not filmed), `play` does
what the user does (filmed, a few seconds), and `crop` is the region. Start from
[tests/box/scenes/model-picker.sh](../../../tests/box/scenes/model-picker.sh), keep yours outside the repo, and film
it on both boxes:

```sh
for b in before after; do
  tests/box/box app up $b && tests/box/box record $b /tmp/my-scene.sh --run clip; tests/box/box app down $b
done
# ~/.cache/herdr-chat-box/before/clip/box/clip.mp4 and ~/.cache/herdr-chat-box/after/clip/box/clip.mp4
```

Watch both clips before you attach them. Before and after that look the same are a finding, not proof: check
that the scene drives the path you changed.

No Docker: on macOS, `tests/e2e/run.sh` drives a private, hidden app and saves screenshots (`herdr-app shot`).
Otherwise show it in your own app.

When you're done: `tests/box/box down before`, `tests/box/box down after`, `git worktree remove ../herdr-chat-main`.

## Attaching it
Reference each file in the description as `![before](./before.png)`, or a video alone on its line as
`./before.mp4`, then upload with `gh`, which puts the uploaded file in its place:

```sh
gh pr create --title "fix(chat): …" --body-file body.md --attach ./before.mp4 --attach ./after.mp4
gh pr edit <n> --body-file body.md --attach ./before.png     # to change it later
```
