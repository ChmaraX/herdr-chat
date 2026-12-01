#!/usr/bin/env bash
# side: app
# Scene (#82, README "Configuration" keepAgentsOnClose): with the setting on, a chat whose agent is
# mid-answer. The person closes the chat's tab (its ×), clicks the agent's row in the agents list, and the
# chat is back on the same agent, its answer still streaming.
#   tests/box/box scene <item> tests/box/scenes/keep-on-close.sh --run after
# setup also closes another kept chat's tab, restarts the app's window, and lets a second chat's orphan
# sweep run twice (60 s), so the check covers what a kept agent lives through. check: the agent lived
# through the close, the restart and the sweeps; its row's click opened its chat on that agent with the
# answer it had; End agent (the row's right-click menu) ends the other one.
# On main (no setting): the close ends the agent and the row goes ("closing the chat's tab ended its agent").
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
OUT=/home/box/out
SETTINGS=$HERDR_APP_HOME/data/herdr-chat/settings.json
alive() { hc ls --json | jq -e --arg a "$1" '.terminals[] | select(.address == $a)' >/dev/null; }
dump() { cat "$HERDR_APP_HOME/data/herdr-chat/debug/$1.json"; }
case ${1:?setup, play, check or crop} in
  setup)
    # The layout's agents list is chat-agents, as install.sh sets it (install/layout.ts).
    node "$REPO/install/layout.ts" install "$HERDR_APP_HOME" --app "$APP" >/dev/null 2>&1
    until_ '[ "$("$APP" status | jq -r .layout)" = main-copy ]' 100
    jq '. + {keepAgentsOnClose: true}' "$SETTINGS" >"$SETTINGS.tmp" && mv "$SETTINGS.tmp" "$SETTINGS"
    # A second kept chat, its tab closed (End agent ends it in check).
    app chat tools other >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ]' 200
    app dbg 'd["host"]["address"]' >"$OUT/other"
    "$APP" do tab.close "{\"id\":\"$(app dbg 'd["place"]["tab"]')\"}" >/dev/null
    # The chat the person watches: a long answer (~1 min), still streaming when its tab closes.
    app chat long-stream c1 >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 200
    app do chat.focus >/dev/null; sleep 0.3
    app type "write a long answer"; app key Return
    until_ '[ "$(app dbg "d[\"phase\"]")" = working ]' 100
    sleep 1
    app dbg 'd["host"]["address"]' >"$OUT/host"
    cat /home/box/live/chat >"$OUT/chat"
    # The window restarts (the agents run on in the core), then a third chat's view sweeps orphans twice.
    app restart >/dev/null 2>&1
    app chat tools sweeper >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ]' 200
    sleep 65
    # Back on c1's tab for the film.
    "$APP" do tab.select "{\"id\":\"$(dump "$(cat "$OUT/chat")" | jq -r .place.tab)\"}" >/dev/null
    app move 900 400 900 400
    sleep 0.5
    ;;
  play)
    # Close the chat's tab and run its row's click (tab.close, and chat-agents.open: what the row's on_click
    # runs; the tab's × and the row move with the tabs and rows the setup made: the issue's own scene
    # clicks them with the pointer).
    app sequence '[["move",900,400,500,20,25],["sleep",0.6]]'
    "$APP" do tab.close "{\"id\":\"$(dump "$(cat "$OUT/chat")" | jq -r .place.tab)\"}" >/dev/null
    sleep 2.5
    date +%s%3N >"$OUT/clicked"
    "$APP" do "chat-agents.open:$(cat "$OUT/host")" >/dev/null
    sleep 3
    ;;
  check)
    H=$(cat "$OUT/host"); C=$(cat "$OUT/chat"); T=$(cat "$OUT/clicked"); O=$(cat "$OUT/other")
    alive "$H" || { echo "FAIL closing the chat's tab ended its agent: $H is gone (keepAgentsOnClose on)"; exit 1; }
    reopened() { dump "$C" | jq -e --argjson t "$T" --arg h "$H" '.at > $t and .host.address == $h and .connection.status == "connected" and ([.items[] | select(.kind == "assistant")] | length) >= 1' >/dev/null; }
    until_ reopened 50 || { echo "FAIL the agent kept running ($H), but its row didn't open its chat again on it with its answer"; exit 1; }
    alive "$O" || { echo "FAIL the other kept agent $O didn't live through the app restart and two orphan sweeps"; exit 1; }
    "$APP" do "chat-agents.menu:$O" >/dev/null; sleep 0.5
    "$APP" do chat-menu.pick:1 >/dev/null # End agent
    until_ '! alive "$O"' 50 || { echo "FAIL End agent didn't end $O"; exit 1; }
    echo "ok: $H lived through the tab close, the app restart and two sweeps; its row opened chat $C on it; End agent ended $O"
    ;;
  crop) ;;
esac
