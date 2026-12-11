// When the chat takes the keyboard on its own: the switch to its tab (the
// composer, so the person can type at once). Plain logic, no Herdr API:
// main.js feeds it what the app and the chat show, and tests check it.

// The chat's tab has just become the shown one (false on the tick before).
export function enteredTab(wasShown, shown) {
  return Boolean(shown) && !wasShown;
}

// May the composer take the keyboard now? Only while the person's focus is
// still on this chat's own pane (not moved to another pane of the tab since
// the switch), the window is active, and no menu, picker, hand-off or zoomed editor is
// open in the chat: those keep their own focus. (A card takes the keyboard too:
// its keys go through the composer, or its field.)
export function mayTakeKeyboard({ shown, active, focusedPane, myPane, busy }) {
  if (!shown || !active || busy) return false;
  return myPane != null && focusedPane === myPane;
}
