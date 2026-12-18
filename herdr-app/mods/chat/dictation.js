// Hold Space to dictate (README "Configuration", protocol.md "Dictation"): a
// Space held past HOLD_MS starts the host's recording, its release ends it and
// the text goes where Space was pressed. A short press types a space, as before.
// A live dictation holds a token where the text goes, drawn as what was heard so far.
//
// `req(op)` is the chat's request to its host; `enabled()` says whether the
// person turned dictation on.

const HOLD_MS = 400;
/** A release this soon after the recording starts is a long tap, not speech. */
const MIN_RECORD_MS = 300;
const STOP_TIMEOUT_MS = 70000;
/** X11 can repeat a held key as release + press pairs: a release is real once no press follows this soon. */
const RELEASE_SETTLE_MS = 80;
const PEEK_EVERY_MS = 80;
/** A level falls by this much each peek: the caret drops smoothly between words. */
const LEVEL_FALL = 0.6;
/** Where a live dictation's text goes: a zero-width token in the field, drawn by `liveTokenEl`. */
export const LIVE_TOKEN = { id: "dictation:live", text: "\u200b" };

export class Dictation {
  constructor({ req, enabled }) {
    this.req = req;
    this.enabled = enabled;
    this.state = null; // {phase: "starting"|"listening"|"transcribing"|"error", …}
    this.press = 0; // the Space press being held: a new number per press, 0 when up
    this.released = 0; // the release waiting to be sure it's the person's
    this.presses = 0;
    this.live = false; // the last start was live: its rows aren't shown
    this.holding = false; // the composer's box has the keyboard, not its field
  }

  get busy() {
    return Boolean(this.state) && this.state.phase !== "error";
  }

  // `canStart`: the composer's text takes a typed space now (no menu or card).
  keyDown(e, composer, canStart, cx) {
    if (e.key !== "space" && this.state?.live && this.busy) {
      if (e.key === "escape") this.cancel(cx);
      return cx.stop_propagation();
    }
    if (e.key !== "space" || anyModifier(e.modifiers)) return;
    this.released = 0; // the release just before was a repeat's, not the person's
    if (this.busy) return cx.stop_propagation(); // the held key's repeats
    if (e.is_held || this.press || !canStart || !this.enabled()) return;
    const press = this.press = ++this.presses;
    cx.spawn(async (cx) => {
      await cx.sleep(HOLD_MS);
      if (this.press === press && !this.busy) this.start(composer, cx);
    });
  }

  keyUp(e, composer, cx) {
    if (e.key !== "space") return;
    const release = this.released = ++this.presses;
    cx.spawn(async (cx) => {
      await cx.sleep(RELEASE_SETTLE_MS);
      if (this.released !== release) return;
      this.press = 0;
      const st = this.state;
      if (st?.phase === "starting") st.released = true;
      else if (st?.phase === "listening") this.stop(st, composer, cx);
    });
  }

  start(composer, cx) {
    // The spaces the held key typed before the recording: out, and the text goes where they began.
    const at = spacesStart(composer.ta.value(), composer.cursor);
    if (at < composer.cursor) {
      composer.ta.set_selected_range({ start: at, end: composer.cursor });
      composer.ta.replace("");
    }
    // The field's own value: the composer's copy follows on its change event.
    const st = { phase: "starting", at, base: composer.ta.value(), composer, partial: "" };
    this.state = st;
    cx.notify();
    cx.spawn(async (cx) => {
      let live;
      try {
        ({ live } = await this.req("dictation_start"));
      } catch (e) {
        return this.fail(st, e, cx);
      }
      if (this.state !== st) return void this.req("dictation_cancel").catch(() => {});
      st.phase = "listening";
      st.since = Date.now();
      if (st.released) return this.stop(st, composer, cx);
      this.live = Boolean(live);
      if (live) {
        st.lead = st.at > 0 && !/\s/.test(composer.ta.value()[st.at - 1]); // the space the final text will get
        composer.ta.set_selected_range({ start: st.at, end: st.at });
        composer.ta.replace_with_token(LIVE_TOKEN);
        st.live = this.live = true;
        this.holding = true;
        composer.box.focus(); // the field without the keyboard draws no caret: the token draws one

        this.peek(st, cx);
      }
      cx.notify();
    });
  }

  peek(st, cx) {
    cx.spawn(async (cx) => {
      while (this.state === st && st.phase === "listening") {
        try {
          const { text, level } = await this.req("dictation_peek");
          // Clicked away mid-hold: the release won't come here.
          if (this.state === st && !st.composer.box.is_focused()) return this.cancel(cx);
          if (this.state === st && st.phase === "listening") {
            st.partial = String(text ?? "");
            st.level = Math.max(Number(level) || 0, (st.level ?? 0) * LEVEL_FALL);
            cx.notify();
          }
        } catch {
          return;
        }
        await cx.sleep(PEEK_EVERY_MS);
      }
    });
  }

  stop(st, composer, cx) {
    if (Date.now() - st.since < MIN_RECORD_MS) return this.cancel(cx);
    st.phase = "transcribing";
    cx.notify();
    cx.spawn(async (cx) => {
      let text;
      try {
        ({ text } = await this.req("dictation_stop", { timeout: STOP_TIMEOUT_MS }));
      } catch (e) {
        return this.fail(st, e, cx);
      }
      if (this.state !== st) return;
      this.state = null;
      if (!replaceToken(String(text ?? "").trim(), composer)) insert(String(text ?? "").trim(), st, composer);
      this.giveBack(composer);
      cx.notify();
    });
  }

  // Ends a dictation without its text: the field lost focus, the composer was cleared or the chat closed.
  cancel(cx) {
    const was = this.busy;
    const st = this.state;
    if (st?.live) replaceToken("", st.composer);
    if (st?.composer?.box.is_focused()) this.giveBack(st.composer);
    this.holding = false;
    this.state = null;
    this.press = 0;
    if (was) this.req("dictation_cancel").catch(() => {});
    cx?.notify();
  }

  // The keyboard back to the field, where the box took it.
  giveBack(composer) {
    if (!this.holding) return;
    this.holding = false;
    composer.ta.focus();
  }

  fail(st, e, cx) {
    if (this.state !== st) return;
    if (st.live) replaceToken("", st.composer);
    this.giveBack(st.composer);
    const err = { phase: "error", message: String(e?.message ?? e).replace(/^Error: /, "") };
    this.state = err;
    cx.notify();
    cx.spawn(async (cx) => {
      await cx.sleep(6000);
      if (this.state === err) { this.state = null; cx.notify(); }
    });
  }
}

// At the hold's start if the text is as it was then, else at the cursor (the person typed or sent meanwhile).
function insert(text, st, composer) {
  if (!text) return;
  // Repeats of the held key that got through anyway: spaces at the hold's start, dropped.
  const now = composer.ta.value();
  const extra = now.length - st.base.length;
  if (extra > 0 && now === st.base.slice(0, st.at) + " ".repeat(extra) + st.base.slice(st.at)) {
    composer.ta.set_selected_range({ start: st.at, end: st.at + extra });
    composer.ta.replace("");
  }
  const v = composer.ta.value();
  const at = v === st.base ? st.at : Math.min(composer.cursor, v.length);
  const lead = at > 0 && !/\s/.test(v[at - 1]) ? " " : "";
  const trail = at < v.length && !/\s/.test(v[at]) ? " " : "";
  composer.ta.set_selected_range({ start: at, end: at });
  composer.ta.replace(lead + text + trail);
}

// The live token, if the field still holds it, becomes `text` (or goes, for ""). False: there's none.
function replaceToken(text, composer) {
  const span = composer.tokens().find((t) => t.token.id === LIVE_TOKEN.id);
  if (!span) return false;
  const v = composer.ta.value();
  const { start, end } = span.range;
  const lead = text && start > 0 && !/\s/.test(v[start - 1]) ? " " : "";
  const trail = text && end < v.length && !/\s/.test(v[end]) ? " " : "";
  composer.ta.set_selected_range({ start, end });
  composer.ta.replace(lead + text + trail);
  return true;
}

function spacesStart(value, cursor) {
  let at = Math.min(cursor, value.length);
  while (at > 0 && value[at - 1] === " ") at--;
  return at;
}

const anyModifier = (m) => Boolean(m && (m.control || m.alt || m.shift || m.platform || m.function));
