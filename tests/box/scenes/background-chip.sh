#!/usr/bin/env bash
# side: app
# Scene: a Claude Code run leaves a Monitor and a background agent running and ends. Under the
# composer, left of the branch, a chip says "2 running in the background" with a clock; a click
# lists both.
#   tests/box/box scene <item> tests/box/scenes/background-chip.sh --run before
# The fake Claude's "start background" turn (tests/e2e/claude/e2e.json) sends Claude Code's
# background_tasks_changed and task_started records. Parts: tests/box/README.md "The scene".
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq 150); do eval "$1" && return 0; sleep 0.1; done; return 1; }
case ${1:?setup, play, check or crop} in
  setup)
    . /home/box/live/env
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" openc e2e claude >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]'
    app do chat.focus >/dev/null; sleep 0.3
    app move 900 400 900 400
    sleep 0.5
    ;;
  play)
    app type "start background tasks"
    sleep 0.3
    app key Return
    sleep 1.5 # the run (under a second with the fake)
    end=$((SECONDS + 8))
    until [ "$(app dbg 'd["phase"]')" = idle ] || [ $SECONDS -ge $end ]; do sleep 0.2; done
    sleep 5 # the run is over (its toast goes); the Monitor and the agent still run
    # The chip: the hint line's right end, left of the branch.
    app sequence '[["move",900,400,960,769,20],["sleep",0.4],["click",960,769],["sleep",1.5]]'
    ;;
  check) # after the run, the chat lists both tasks, and the click opened the list
    want="Monitor: Watch the prod deploys until both are ACTIVE | Explore agent: Find where the sitemap is built"
    bg=$(app dbg "' | '.join(f'{k}: {l}' for k, l in (d.get('background') or []))")
    [ "$bg" = "$want" ] || { echo "FAIL the run is over and the chat shows '${bg}' running in the background, not the Monitor and the agent"; exit 1; }
    [ "$(app dbg 'd.get("backgroundOpen")')" = True ] || [ "$(app dbg 'd.get("backgroundOpen")')" = true ] \
      || { echo "FAIL a click on the background chip didn't open its list"; exit 1; }
    echo "ok: $bg, the list open"
    ;;
  crop) echo '1000:280:278:540' ;;
esac
