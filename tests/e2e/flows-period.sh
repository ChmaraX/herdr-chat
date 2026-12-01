# The double-space period (macOS's "Add period with double-space"), sourced by run.sh: flow
# `period`. It follows the system setting on macOS and is off elsewhere, so the flow turns it on
# with the test switch debug/period-on-double-space (read once per app: a restart around it).
#
# What could go wrong: no period after a word; a period after punctuation, at the start, after a
# skill pill, or for a space typed into a double space already there; the period lands in the
# composer but not in the dialogs' fields; one undo doesn't give back the two spaces; the switch
# left on changes the flows after it. (A paste is never one typed space: the flows keep off the
# person's clipboard, so it isn't pasted here.)

composer() { d 'd["composer"]["text"]'; }
# Empty the composer as a person does (select all, Backspace).
period_empty() {
  keys 0:$PK backspace
  until_ '[ "$(composer)" = "" ]' 3 || { keys 0:$PK backspace; until_ '[ "$(composer)" = "" ]' 3; } || fail "the composer didn't empty"
}
# Type $1 into the empty composer: it must read $2 ($3: what's checked).
typed_reads() {
  local typed=$1 want=$2
  period_empty
  keys "text:$typed"
  until_ '[ "$(composer)" = "$want" ]' 3 && ok "$3: \"$typed\" reads \"$want\"" || fail "$3: \"$typed\" reads \"$(composer)\", not \"$want\""
}

if want period; then
  step "period: two spaces after a word type a period, in the composer and the dialogs' fields"
  touch "$STATE/debug/period-on-double-space"
  restart_app
  CHAT=$(open_chat period skills)
  ready
  typed_reads "hello  there,  " "hello. there,  " "after a word a period; after a comma two spaces"
  typed_reads "  " "  " "at the start nothing"
  typed_reads "hello   " "hello.  " "a third space after the period stays a space"
  typed_reads "x 9  " "x 9. " "a digit is a word"
  period_empty; keys "text:ab cd" left left "text: "
  expect '[ "$(composer)" = "ab  cd" ]' "a second space added later (not typed right after the first): nothing" 3
  keys "text: "
  expect '[ "$(composer)" = "ab   cd" ]' "a space typed into a double space already there: nothing" 3
  shot period-1-composer 0.4

  step "period: undo, and a skill pill"
  period_empty; keys "text:undo  "
  until_ '[ "$(composer)" = "undo. " ]' 3 || fail "undo: no period to undo"
  keys 6:$PK
  expect '[ "$(composer)" = "undo  " ]' "one undo gives the two spaces back" 3
  period_empty; type_text "/skill:diagnose "; keys "text: "
  expect '[ "$(composer)" = "/skill:diagnose  " ] && [ "$(d "len(d[\"composer\"][\"pills\"])")" = 1 ]' "after a skill pill: two spaces, the pill kept" 3
  period_empty

  step "period: the input dialog's field"
  CHAT=$(open_chat period-dialogs dialogs)
  ready
  send_text "/rpc-input"
  expect '[ "$(d "(d[\"dialog\"] or {}).get(\"method\")")" = input ]' "/rpc-input opens the input dialog" 10
  keys "text:Ann  Lee"
  expect '[ "$(d "d[\"dialog\"][\"value\"]")" = "Ann. Lee" ]' "the dialog's field: \"Ann  Lee\" reads \"Ann. Lee\"" 3
  shot period-2-dialog 0.4
  keys esc

  step "period: the switch off again (the flows after this one type as before)"
  rm -f "$STATE/debug/period-on-double-space"
  restart_app
fi
