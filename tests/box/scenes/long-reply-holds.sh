#!/usr/bin/env bash
# Scene (#121): a reply several views long streams in. The view follows it until it fills the view,
# then holds its first line near the top. ↓ Latest follows it again, and it isn't held a second time.
#   tests/box/box scene <item> tests/box/scenes/long-reply-holds.sh --run after
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
OUT=/home/box/out
SCEN=$REPO/tests/fake-pi/scenarios/scene-long-reply.json # written by setup, in the box's copy
# The newest reply: its length, its y in the view (layout px; None: not drawn), sticky, the phase,
# and whether the last row is drawn.
state() {
  app dbg '(lambda a: " ".join(map(str, [a.get("len", 0), next((r["y"] for r in d["rowsAt"] if r["id"] == a.get("id")), None), d["sticky"], d["phase"], "activity" in d["shown"]])))(([{}] + [i for i in d["items"] if i["kind"] == "assistant"])[-1])'
}
len() { state | cut -d' ' -f1; }
case ${1:?setup, play, check or crop} in
  setup)
    node -e '
      const notes = (what, n) => Array.from({ length: n }, (_, i) => `${what} ${i + 1}: the config is read before it is loaded, so the read moves after init.`).join("\n\n");
      process.stdout.write(JSON.stringify({ prompts: [
        { match: "report", steps: [{ assistant: { text: "The report starts here.\n\n" + notes("Finding", 300), chunk: 90, every: 200 } }] },
        { match: ".", steps: [{ assistant: { text: notes("Earlier note", 12), chunk: 400, every: 1 } }] },
      ] }));
    ' >"$SCEN"
    app chat scene-long-reply holds >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 200
    app do chat.focus >/dev/null; sleep 0.3
    app type "look around"; app key Return
    until_ '[ "$(len)" -gt 800 ] && [ "$(app dbg "d[\"phase\"]")" = idle ]' 200
    sleep 0.5
    ;;
  play)
    app type "write the report"; app key Return
    until_ '[ "$(app dbg "d[\"phase\"]")" = working ]'
    until_ '[ "$(len)" -gt 3500 ]' 300
    state >"$OUT/held"; app shot "$OUT/held.png" >/dev/null
    app do chat.click:latest >/dev/null; sleep 0.5
    n=$(len); until_ '[ "$(len)" -gt $((n + 1500)) ]' 200
    state >"$OUT/followed"; app shot "$OUT/followed.png" >/dev/null
    ;;
  check)
    read -r n y sticky phase _ <"$OUT/held"
    echo "at $n characters: first line at y $y, sticky $sticky, $phase"
    [ "$phase" = working ] || { echo "FAIL the reply was not streaming when looked at"; exit 1; }
    [ "$y" != None ] && [ "$y" -ge 0 ] && [ "$y" -lt 60 ] && [ "$sticky" = False ] \
      || { echo "FAIL the long reply's first line is not held at the top while it streams"; exit 1; }
    read -r n y sticky phase last <"$OUT/followed"
    echo "after ↓ Latest, at $n characters: first line at y $y, sticky $sticky, $phase, last row drawn $last"
    [ "$phase" = working ] && [ "$sticky" = True ] && [ "$last" = True ] || { echo "FAIL ↓ Latest doesn't follow the reply again"; exit 1; }
    echo "ok: the reply's start is held, and ↓ Latest follows it again"
    ;;
  crop) ;;
esac
