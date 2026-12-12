#!/usr/bin/env bash
# Scene: a Pi chat whose provider extension knows the account's usage limits. The extension sits in
# Pi's extensions folder, where a person installs one, and announces them on Pi's event bus
# (`usage:limits`, as pi-claude-code does) without knowing herdr-chat. The host's bridge extension
# hands them to the chat (protocol.md v3.11). After an answer, the footer under the composer shows
# them, with the 80 % week window coloured, and the tooltip names the source "via Pi".
#   tests/box/box scene <item> tests/box/scenes/pi-usage-limits.sh --run after
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq 150); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
PIDIR=${PI_CODING_AGENT_DIR:-$BASE/pi}
case ${1:?setup, play, check or crop} in
  setup)
    mkdir -p "$PIDIR/extensions"
    cat >"$PIDIR/extensions/fake-limits-provider.js" <<'EOF'
// A stand-in provider extension: its account's usage windows, after each answer, on pi.events.
export default function (pi) {
  pi.on("message_end", (event) => {
    if (event.message?.role !== "assistant") return;
    pi.events.emit("usage:limits", {
      source: "fake-plan",
      limits: [
        { id: "five_hour", label: "5h", usedPercent: 30, resetsAt: Date.now() + 2 * 3600_000 },
        { id: "seven_day", label: "week", usedPercent: 80, resetsAt: Date.now() + 4 * 86400_000 },
      ],
    });
  });
}
EOF
    app chat spacing pi >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ] && [ "$(app dbg "d[\"phase\"]")" = idle ]'
    app do chat.focus >/dev/null; sleep 0.3
    app move 900 400 900 400
    sleep 0.5
    ;;
  play)
    app type "first"; sleep 0.3; app key Return
    sleep 2.5
    ;;
  check) # the footer: the limits chip, its tooltip naming the provider extension, via Pi
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len(d[\"items\"])")" -gt 1 ]' \
      || { echo "FAIL the answer never came: phase $(app dbg 'd["phase"]')"; exit 1; }
    sleep 0.5
    lim=$(app dbg 'd.get("footerLimits")' | tr -d '\n')
    [ "$(app dbg '(d.get("footerLimits") or {}).get("text")')" = "5h 30% · week 80%" ] \
      || { echo "FAIL no usage limits chip \"5h 30% · week 80%\" under the composer (footer $(app dbg 'd.get("footerChips")' | tr -d '\n '), limits $lim)"; exit 1; }
    [ "$(app dbg '(d.get("footerLimits") or {}).get("tip", "").startswith("Usage limits from fake-plan, via Pi · 5h: 30% used, resets ")')" = true ] \
      || { echo "FAIL the chip's tooltip doesn't say where the numbers come from: $lim"; exit 1; }
    [ "$(app dbg 'any(s["key"].startswith("herdr-chat") for s in d["statuses"])')" = false ] \
      || { echo "FAIL the bridge's report shows as a status: $(app dbg 'd["statuses"]' | tr -d '\n')"; exit 1; }
    echo "ok: $lim"
    ;;
  crop) echo '900:420:330:380' ;;
esac
