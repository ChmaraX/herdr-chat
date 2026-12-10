#!/usr/bin/env bash
# side: app
# Scene: in a Claude Code chat, a run with a tool call ends; the footer then shows the prompt cache's countdown
# (a clock and "4:59"…) next to the context meter, and it ticks down by the second.
#   tests/box/box scene <item> tests/box/scenes/cache-chip.sh --run before
# (Warm turning "cold" takes the cache's 5 minutes: tests/host/cache.test.ts covers it.)
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { local n=${2:-100}; for _ in $(seq "$n"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
chips() { app dbg 'json.dumps(d["footerChips"])'; }
case ${1:?setup, play, check or crop} in
  setup)
    . /home/box/live/env
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" openc e2e claude >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 200
    app do chat.focus >/dev/null; sleep 0.3
    app move 900 400 900 400
    sleep 0.5
    ;;
  play) # a run with a tool call, then the person looks at the footer
    app type "run the tests"
    app key Return
    # Claude asks before the command: allow it once (1).
    if until_ '[ "$(app dbg "d[\"dialog\"] is not None")" = true ]' 60; then sleep 0.6; app type 1; fi
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "[i[\"kind\"] for i in d[\"items\"]].count(\"tool\")")" -ge 1 ]' 200
    sleep 3.5
    ;;
  check)
    until_ '[ "$(app dbg "\"cache\" in (d[\"footerChips\"] or [])")" = true ]' 30 ||
      { echo "FAIL after Claude's run ended, the footer has no prompt-cache countdown chip (footer chips: $(chips))"; exit 1; }
    app shot /home/box/out/a.png >/dev/null; sleep 2.2; app shot /home/box/out/b.png >/dev/null
    # The chip's region of the two frames: the countdown moved on.
    diff=$(compare -metric AE -crop 120x30+740+715 /home/box/out/a.png /home/box/out/b.png null: 2>&1 || true)
    [ "${diff%% *}" != 0 ] || { echo "FAIL the cache countdown doesn't tick: the chip is the same 2 s later"; exit 1; }
    echo "ok: footer chips $(chips), the countdown ticks ($diff px changed)"
    ;;
  crop) echo '900:240:360:560' ;;
esac
