// The platform's key facts, in one place. macOS has Cmd for the app's own
// keys; on Linux (and Windows) Ctrl does that work, Super belongs to the
// desktop, and Ctrl+C and the other Ctrl editing keys are a text field's.

import os from "os";
import { appHome, exec, readTextFile } from "herdr";
import { firstKeystroke } from "./chord.js";

// The app's runtime says "macos" (not Node's "darwin").
const mac = os.platform() === "macos";

// GPUI's text fields' Ctrl editing keys off macOS (gpui-kit crates/base/src/input/base/state.rs).
// On macOS the defaults use none of the fields' ⌘ keys, and a chord you bind there wins, as it always has.
const FIELD_KEYS = ["ctrl-a", "ctrl-c", "ctrl-x", "ctrl-v", "ctrl-z", "ctrl-y", "ctrl-f", "ctrl-h", "ctrl-.", "ctrl-[", "ctrl-]",
  "ctrl-left", "ctrl-right", "ctrl-home", "ctrl-end", "ctrl-shift-left", "ctrl-shift-right", "ctrl-shift-home", "ctrl-shift-end",
  "ctrl-backspace", "ctrl-delete"];
const fieldKeys = new Set(mac ? [] : FIELD_KEYS);

// macOS's "Add period with double-space" (System Settings → Keyboard → Text Input): on unless the
// person turned it off, off elsewhere. The file debug/period-on-double-space turns it on anywhere
// (the Linux test box; it is connection.js's stateDir, not imported: this module stays a leaf). Read once per app.
let periodSetting = null;
async function readPeriodSetting() {
  if ((await readTextFile(`${appHome()}/data/herdr-chat/debug/period-on-double-space`).catch(() => null)) !== null) return true;
  if (!mac) return false;
  try {
    const r = await exec("defaults", ["read", "-g", "NSAutomaticPeriodSubstitutionEnabled"]);
    return !(r.code === 0 && r.stdout.trim() === "0");
  } catch {
    return true; // unreadable: macOS's default, on
  }
}

export const PLATFORM = {
  mac,
  /** Windows: no sh, /bin/pwd or kill for exec. The runtime's name for it: "windows" as its "macos", or Node's "win32". */
  win: ["windows", "win32"].includes(os.platform()),
  /** The chords that differ from keys.default.json here (shortcuts.js merges them over it); null on macOS. */
  keyOverrides: mac ? null : "keys.default.linux.json",
  /** Submits the editor dialog, where Enter is a new line. */
  submitChord: mac ? "cmd-enter" : "ctrl-enter",
  /**
   * More keys the composer pastes on, besides the field's own. Linux: a terminal app's paste keys, since
   * dictation tools and clipboard managers paste into a terminal app's window with Ctrl+Shift+V or
   * Shift+Insert, whatever its pane shows. Both paste the clipboard here, as GTK and Qt apps do
   * (an X11 terminal's Shift+Insert pastes the PRIMARY selection instead).
   */
  pasteChords: mac ? [] : ["ctrl-shift-v", "shift-insert"],
  /** How the viewer's hint writes "zoom with the modifier and the wheel". */
  zoomScroll: mac ? "⌘ scroll" : "Ctrl+scroll",
  /** Whether a chord's first key is a text field's own (copy, select all…): the chat leaves it to the field. */
  fieldOwns: (chord) => fieldKeys.has(firstKeystroke(chord, mac)),
  /** Whether two spaces after a word type ". " in text fields (macOS's setting): a promise, read once per app. */
  periodOnDoubleSpace: () => (periodSetting ??= readPeriodSetting()),
};
