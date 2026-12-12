// macOS's double-space period, which the system's own text fields do and GPUI's don't: a word
// (a letter or a digit), then two spaces typed one right after the other, reads "word. ". Only
// right after that first space, so a space typed into a double space that is already there,
// a paste, or a space after punctuation changes nothing. It follows PLATFORM.periodOnDoubleSpace.

import { PLATFORM } from "./platform.js";
import { editEnd } from "./util.js";

// Until the setting is read (platform.js reads it once per app): macOS's default.
let enabled = PLATFORM.mac;

// Whether `value` ends in a word (a letter or a digit) at `end`: by code point, so an astral
// letter counts, and a combining mark (Hindi, Thai, Arabic harakat, a decomposed accent) ends one.
const wordAt = (value, end) => end > 0 && /[\p{L}\p{N}\p{M}]$/u.test(value.slice(Math.max(0, end - 2), end));

// One per text field (a gpui-base InputState or TextareaState). `cx` may be null (a field made
// outside a context, as the dialogs' are): the composer, made first, has asked by then.
export class DoubleSpacePeriod {
  constructor(cx, field) {
    this.field = field;
    this.spaceAt = null; // where a space typed after a word left the cursor, for a second one
    this.last = field.value?.() ?? "";
    cx?.spawn(async () => {
      try {
        enabled = await PLATFORM.periodOnDoubleSpace();
      } catch {} // unreadable: the default stays
    });
  }

  // After the field's text went from `before` to `value`, the cursor at `at` (the edit's end).
  // `word: false`: what stands before the spaces is not text typed as a word (the composer's pill).
  // Returns the field's new text when it put the period in, else null.
  typed(before, value, at, { word: isWord = true } = {}) {
    if (!enabled) return null;
    if (value.length !== before.length + 1 || value[at - 1] !== " ") {
      this.spaceAt = null;
      return null;
    }
    if (this.spaceAt === at - 1 && value[at - 2] === " " && isWord && wordAt(value, at - 2)) {
      this.spaceAt = null;
      this.field.set_selected_range({ start: at - 2, end: at - 1 });
      this.field.replace(".");
      this.field.set_selected_range({ start: at, end: at });
      return this.field.value();
    }
    this.spaceAt = wordAt(value, at - 1) ? at : null;
    return null;
  }

  // For a field whose owner keeps no copy of its text: call from its "change" handler. Text set
  // from code (set_value) is not one typed space, so it never turns into a period.
  changed() {
    const before = this.last;
    const value = this.field.value();
    this.last = this.typed(before, value, editEnd(before, value)) ?? value;
  }
}
