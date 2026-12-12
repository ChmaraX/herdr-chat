#!/usr/bin/env bash
# Scene: an extension pushes messages into the chat (Pi's sendUserMessage: source "extension"):
# a short one, a long one with an image, a long `hc send` report, then a 77-line subagent
# hand-back, and answers after them. The person scrolls up to the hand-back, opens it
# ("Show all") and scrolls through it. Long text folds into a card ("from an extension");
# a short message and one with an image stay bubbles (the card draws no images); the opened
# card measures once per row and keeps that height while it scrolls (no flicker).
#   tests/box/box scene <item> tests/box/scenes/long-extension-message.sh --run after
# side: app
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
until_() { for _ in $(seq "${2:-100}"); do eval "$1" && return 0; sleep 0.1; done; return 1; }
. /home/box/live/env
SCEN=$REPO/tests/fake-pi/scenarios/scene-long-extension.json # written by setup, in the box's copy
# The hand-back's row: its y in the viewport and its height (layout px).
row() { app dbg "next(([r['y'], (d['heightsSeen'].get(r['id']) or [[0,0]])[-1][1]] for r in d['rowsAt'] if r['id'] == '$1'), None)"; }
handback() { app dbg '[i["id"] for i in d["items"] if i["kind"] == "user" and i["text"].startswith("## Subagent t7")][0]'; }
case ${1:?setup, play, check or crop} in
  setup)
    python3 - "$SCEN" <<'PY'
import base64, json, struct, sys, zlib
def png(w, h):
    raw = b"".join(b"\0" + b"\xd0\x60\x30" * w for _ in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")
finding = lambda i: f"- Finding {i}: `src/module{i}.ts` line {i*3} reads the config before it is loaded; move the read after `init()`."
handback = "\n".join(["## Subagent t7 review: report", ""] + [finding(i) for i in range(1, 76)])
report = "\n".join(f"Line {i} of the t9 lint report." for i in range(1, 31))
shot = "\n".join(f"Screenshot note {i}." for i in range(1, 21))
img = {"type": "image", "data": base64.b64encode(png(160, 100)).decode(), "mimeType": "image/png"}
shot_msg = {"role": "user", "content": [{"type": "text", "text": shot}, img], "timestamp": 0}
answer = "\n\n".join(f"Paragraph {i} of the answer: the review found the config is read too early in several modules, so each one moves its read after init()." for i in range(1, 9))
fast = lambda text: {"assistant": {"text": text, "chunk": 400, "every": 1}}
run = [fast("Starting the subagents now."),
       {"user": "Short note from an extension."},
       {"emit": [{"type": "message_start", "message": shot_msg}, {"type": "message_end", "message": shot_msg}]},
       {"user": f'<hc from="t9 lint">{report}</hc>'},
       {"user": handback},
       fast(answer), fast(answer)]
json.dump({"description": "scene: long extension messages", "timers": [{"after": 300, "steps": [{"run": run}]}]}, open(sys.argv[1], "w"))
PY
    app chat scene-long-extension chat >/dev/null
    until_ '[ "$(app dbg "d[\"connection\"][\"status\"]")" = connected ]' 150
    until_ '[ "$(app dbg "d[\"phase\"]")" = idle ] && [ "$(app dbg "len([i for i in d[\"items\"] if i[\"kind\"] == \"assistant\"])")" -ge 3 ]' 150
    app move 900 450 900 450
    sleep 1
    ;;
  play)
    id=$(handback)
    # Scroll up until the folded hand-back is on screen, its "Show all" visible.
    for _ in $(seq 30); do
      r=$(row "$id"); y=$(echo "$r" | jq '.[0] // 9999'); h=$(echo "$r" | jq '.[1] // 0')
      [ "$y" -ge 20 ] && [ "$y" -le 250 ] && [ "$h" -gt 0 ] && break
      app scroll 900 450 2; sleep 0.25
    done
    sleep 0.5
    r=$(row "$id"); y=$(echo "$r" | jq '.[0]'); h=$(echo "$r" | jq '.[1]')
    # "Show all": the card's last line. The timeline starts 81 px down the window (the tab bar, the pane's title).
    at=$((81 + y + h - 18))
    app sequence "[[\"move\",900,450,434,$at,20],[\"sleep\",0.4],[\"click\",434,$at],[\"sleep\",0.8]]"
    # Read through the opened card, down and up again.
    for _ in $(seq 10); do app scroll 900 450 -3; sleep 0.2; done
    for _ in $(seq 6); do app scroll 900 450 3; sleep 0.2; done
    sleep 1
    ;;
  check)
    id=$(handback)
    items() { app dbg "[i['id'] for i in d['items'] if i['kind'] == 'user' and ($1)]"; }
    reports=$(app dbg 'd["reports"]')
    short=$(items 'i["text"] == "Short note from an extension."' | jq -r '.[0]')
    shot=$(items 'i["text"].startswith("Screenshot note")' | jq -r '.[0]')
    hc=$(items 'i["from"] == "t9 lint" or "t9 lint" in i["text"]' | jq -r '.[0]')
    has() { echo "$reports" | jq -e --arg x "$1" 'index($x) != null' >/dev/null; }
    has "$id" || { echo "FAIL the 77-line hand-back from an extension is a bubble, not a card"; exit 1; }
    has "$hc" || { echo "FAIL the 30-line hc send report is not a card"; exit 1; }
    has "$short" && { echo "FAIL a short message from an extension became a card"; exit 1; }
    has "$shot" && { echo "FAIL a long extension message with an image became a card, which draws no images"; exit 1; }
    [ "$(app dbg 'len(d["thumbsSeen"] or {})')" -ge 1 ] || { echo "FAIL the image in the extension message was never drawn"; exit 1; }
    app dbg 'd["expanded"]' | jq -e --arg k "report:$id" 'index($k) != null' >/dev/null || { echo "FAIL Show all did not open the hand-back"; exit 1; }
    # Opened, its rows each measured: the card's height grew once and then held while it scrolled.
    seen=$(app dbg "d['heightsSeen'].get('$id') or []")
    echo "hand-back $id heights: $(echo "$seen" | jq -c '[.[][1]]')"
    last=$(echo "$seen" | jq '.[-1][1]')
    [ "$last" -gt 1500 ] || { echo "FAIL the opened hand-back is only ${last} px: it did not open in full"; exit 1; }
    n=$(echo "$seen" | jq 'length')
    [ "$n" -le 4 ] || { echo "FAIL the hand-back's height changed $n times while it scrolled: $(echo "$seen" | jq -c '[.[][1]]')"; exit 1; }
    echo "ok: folded, opened and scrolled ($n heights); hc report a card; short and image messages bubbles"
    ;;
  crop) ;;
esac
