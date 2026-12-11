// The composer takes the keyboard when the chat's tab is switched to, and keeps out of the way otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import { enteredTab, mayTakeKeyboard } from "../../herdr-app/mods/chat/focus.js";

const ok = { shown: true, active: true, focusedPane: 7, myPane: 7, busy: false };

test("entering the tab is the first tick it is shown, not every tick", () => {
  assert.equal(enteredTab(false, true), true);
  assert.equal(enteredTab(undefined, true), true); // a chat opened in front
  assert.equal(enteredTab(true, true), false);
  assert.equal(enteredTab(true, false), false);
  assert.equal(enteredTab(false, false), false);
});

test("the composer takes the keyboard when the chat's own pane has the focus", () => {
  assert.equal(mayTakeKeyboard(ok), true);
});

test("a chat in a background tab, or a window that is not active, never takes it", () => {
  assert.equal(mayTakeKeyboard({ ...ok, shown: false }), false);
  assert.equal(mayTakeKeyboard({ ...ok, active: false }), false);
});

test("the person moved the focus to another pane of the tab: keep out", () => {
  assert.equal(mayTakeKeyboard({ ...ok, focusedPane: 9 }), false);
  assert.equal(mayTakeKeyboard({ ...ok, focusedPane: null }), false);
});

test("an open card, menu, picker, hand-off or editor keeps its own focus", () => {
  assert.equal(mayTakeKeyboard({ ...ok, busy: true }), false);
});

test("no pane for the chat yet: nothing to focus", () => {
  assert.equal(mayTakeKeyboard({ ...ok, myPane: null, focusedPane: null }), false);
});
