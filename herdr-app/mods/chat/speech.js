// Reading an answer aloud (README "Configuration", protocol.md "Speech"): the
// host rewrites the answer for the ear and plays it; this follows where it is
// and draws the pill over the composer, an equalizer moving with the voice.
//
// `req(op, args)` is the chat's request to its host.

import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { alpha, hue, icon, spinner } from "./util.js";

const PEEK_EVERY_MS = 50;
/** A band falls by this much each peek: the bars drop smoothly between syllables. */
const FALL = 0.62;
const BAR_MAX = 16;

export class Speech {
  constructor({ req }) {
    this.req = req;
    this.state = null; // {phase: "preparing"|"speaking"|"error", id, bands, message}
  }

  get active() {
    return Boolean(this.state) && this.state.phase !== "error";
  }

  // Reads answer `id` (null: the last one); while that one is read, stops it instead.
  toggle(id, cx) {
    if (this.active && (id == null || this.state.id === id)) return this.stop(cx);
    const st = { phase: "preparing", id, bands: [] };
    this.state = st;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await this.req("speak", id == null ? {} : { item: id });
        if (res?.id) st.id = res.id;
      } catch (e) {
        return this.fail(st, e, cx);
      }
      this.poll(st, cx);
    });
  }

  // Follows a reading the host started on its own (a voice's sample, when it's chosen).
  watch(cx) {
    const st = { phase: "preparing", id: null, bands: [] };
    this.state = st;
    cx.notify();
    this.poll(st, cx);
  }

  poll(st, cx) {
    cx.spawn(async (cx) => {
      while (this.state === st) {
        let p;
        try {
          p = await this.req("speak_peek");
        } catch (e) {
          return this.fail(st, e, cx);
        }
        if (this.state !== st) return;
        if (p?.phase === "idle") { this.state = null; return cx.notify(); }
        if (p?.phase === "error") return this.fail(st, new Error(p.error ?? "Reading aloud failed"), cx);
        st.phase = p?.phase ?? st.phase;
        st.voice = p?.voice ?? st.voice;
        st.bands = (p?.bands ?? []).map((v, i) => Math.max(Number(v) || 0, (st.bands[i] ?? 0) * FALL));
        cx.notify();
        await cx.sleep(PEEK_EVERY_MS);
      }
    });
  }

  stop(cx) {
    const was = this.active;
    this.state = null;
    if (was) this.req("speak_stop").catch(() => {});
    cx?.notify();
  }

  fail(st, e, cx) {
    if (this.state !== st) return;
    const err = { phase: "error", id: st.id, message: String(e?.message ?? e).replace(/^Error: /, "") };
    this.state = err;
    cx.notify();
    cx.spawn(async (cx) => {
      await cx.sleep(6000);
      if (this.state === err) { this.state = null; cx.notify(); }
    });
  }

  // The pill: preparing (a spinner), reading (the equalizer and a stop square) or what failed. A click stops.
  pill(t, keyHint, cx) {
    const st = this.state;
    if (!st) return null;
    const base = h_flex().id("speech").h(28).px(12).gap(8).items_center().rounded(14).bg(t.popover).border_1().border_color(t.input)
      .text_size(12).shadow_md().cursor_pointer().hover((x) => x.bg(t.hover)).on_click((_e, cx) => this.stop(cx));
    if (st.phase === "error") return base.text_color(t.blocked).child(icon("alert", 12)).child(st.message);
    const tip = `Stop reading${keyHint ? ` (${keyHint})` : ""}`;
    if (st.phase === "preparing") {
      return base.text_color(t.muted).tooltip(tip).child(spinner(12, t.muted)).child("Preparing the reading…");
    }
    const what = st.phase === "waiting" ? "Waiting for the agent…" : "Reading aloud";
    return base.text_color(t.foreground).tooltip(tip).child(equalizer(st.bands, t)).child(st.voice ? `${what} · ${voiceName(st.voice)}` : what).child(div().text_color(t.dim).child(icon("square", 10)));
  }
}

// The composer's button, next to Send: auto-read on or off (each answer read as it's written). While a
// reading runs, its bars move; off, a click also ends the reading.
export function autoButton(speech, auto, t, onClick) {
  const st = speech.state;
  const reading = speech.active && st.phase !== "preparing";
  const inner = reading ? equalizer(st.bands, t, { max: 14, w: 2, only: [0, 2, 4, 6] })
    : speech.active ? spinner(14, auto ? t.accent : t.muted)
    : icon(auto ? "audio-lines" : "volume-x", 15);
  return h_flex().id("speak-btn").flex_none().w(30).h(30).rounded(10).items_center().justify_center().cursor_pointer()
    .bg(auto ? alpha(t.accent, 0.16) : t.raised).text_color(auto ? t.accent : t.dim)
    .when(auto, (e) => e.border_1().border_color(alpha(t.accent, 0.45)))
    .hover((x) => x.text_color(t.foreground).opacity(0.85))
    .tooltip(auto ? "Auto-read answers: on · click to turn off" : "Auto-read answers: off · click to read each answer aloud as it's written")
    .on_click((_e, cx) => onClick(cx))
    .child(inner);
}

// A Piper voice's short name: fr_FR-siwis-medium → siwis.
export const voiceName = (id) => String(id).split("-")[1] ?? String(id);

// One bar a band, growing from the middle, its color turning while the voice sounds.
function equalizer(bands, t, { max = BAR_MAX, w = 3, only = null } = {}) {
  const turn = (Date.now() / 1000) * 120;
  const all = bands.length ? bands : [0, 0, 0, 0, 0, 0, 0];
  const bars = (only ? only.map((i) => all[i] ?? 0) : all).map((v, i) => {
    const h = Math.max(3, Math.round(v * max));
    return div().w(w).h(h).rounded(2).bg(v < 0.08 ? alpha(t.muted, 0.6) : hue(turn + i * 24));
  });
  return h_flex().h(max).gap(2).items_center().children(bars);
}
