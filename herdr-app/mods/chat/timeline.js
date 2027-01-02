// The timeline's own scroller. Only the rows on screen (plus some margin)
// are built, as ordinary elements, so cards can have their own click and
// hover handlers (rows of the app's virtual lists can't). Each row's height
// is measured with on_size_change once drawn; unmeasured rows use an
// estimate. While sticky, the last row's bottom is pinned to the viewport's
// bottom (absolute bottom 0), so a growing streamed answer needs no second
// layout pass. Scrolling up unsticks; reaching the bottom sticks again.
// A streaming reply is followed only until it fills the view: then the view holds
// with the reply's first line at the top, and the rest grows below (#121). Going to
// the bottom (↓ Latest, a scroll, a send) follows that reply to its end.
// A new row is drawn in the frame that makes room for it, with no fade: the
// rows above move at once, so a fade would show a blank hole first (#16).
//
// Every height and offset here is in layout px, the unit top() and bottom()
// take. What the window reports (on_size_change, a wheel's delta) is in window
// pt, layout px × the UI zoom: `scale()` (the mod's, util.js uiScale) converts
// each one where it's read (#28). A row's height in layout px doesn't change
// with the zoom (its text sizes are layout px), so a stored height stays right
// across a zoom change; the viewport's doesn't, so viewH is derived from its
// reported height at the current scale.

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";

const OVERSCAN = 400;
const EST = { user: 80, assistant: 120, thinking: 34, tool: 44, notice: 32, custom: 56, group: 40, footer: 32, activity: 38 };

export class Timeline {
  // scale(): window pt per layout px, read when a size or a wheel event comes in.
  constructor(id, scale) {
    this.id = id;
    this.scale = scale;
    this.heights = new Map();
    this.widths = new Map(); // row id → the width (layout px) its height was measured at
    this.offsets = new Map();
    this.sticky = true;
    this.held = null; // the row id of the reply the view holds at its top (then not sticky)
    this.followed = null; // the row id of the streaming reply the person chose to follow: not held again
    this.top = 0;
    this.total = 0;
    this.shown = [];
    this.viewPt = 0; // the viewport's height as reported (window pt)
    this.anchor = null; // history went in front: {rows: [{id, dy}] on screen then, laid: `laid` then}
    this.laid = null; // the last view()'s layout: {items, offs (layout px)}
    this.heightsSeen = null; // debug only (trace()): row id → [[ms, height]…], the heights it was measured at
  }

  get viewH() {
    return this.viewPt / this.scale();
  }

  h(r) {
    return this.heights.get(r.id) ?? EST[r.kind === "item" ? r.item.kind : r.kind] ?? 60;
  }

  scrollBy(dy) {
    if (this.sticky && dy > 0) {
      this.sticky = false;
      this.top = Math.max(0, this.total - this.viewH);
    }
    if (this.sticky) return;
    this.held = null;
    this.top -= dy;
    if (this.top < 0) this.top = 0;
    if (this.top >= this.total - this.viewH - 2) this.toBottom();
  }

  // Debug: the rows built, in order, each with its y in the viewport (layout px).
  rowsAt() {
    return [...this.offsets].map(([id, o]) => ({ id, y: Math.round(o - this.top) }));
  }

  trace(debug) {
    this.heightsSeen = debug.trace();
  }

  toBottom() {
    this.sticky = true;
    this.held = null;
    const items = this.laid?.items ?? [];
    const i = this.replyAt(items);
    if (this.fills(items, i)) this.followed = items[i].id;
  }

  // A snapshot replaced the items. `reply`: the held reply's item as it was. A restarted host gives it
  // another id (and its id to another item), so it's found by its text; gone (another session): the bottom.
  reloaded(reply, items) {
    const same = items.find((it) => it.id === reply.id && it.kind === "assistant" && it.text.startsWith(reply.text))
      ?? items.find((it) => it.kind === "assistant" && it.text === reply.text);
    this.held = same?.id ?? null;
    this.sticky = !same;
    const h = this.heights.get(reply.id);
    if (same && h !== undefined) this.heights.set(same.id, h); // the same text: as tall as it was
  }

  // The index of the streaming reply to hold once it fills the view, else -1.
  replyAt(items) {
    for (let i = items.length - 1; i >= 0; i--) {
      const r = items[i];
      if (r.kind === "item" && r.item.kind === "assistant" && r.item.streaming) return r.id === this.followed ? -1 : i;
    }
    return -1;
  }

  // Whether the rows from index `i` on are taller than the view.
  fills(items, i) {
    if (i < 0 || !this.viewH) return false;
    let used = 0;
    for (let k = i; k < items.length; k++) used += this.h(items[k]);
    return used > this.viewH;
  }

  // Starts, keeps or ends the hold for this layout. It ends by itself when its reply is gone
  // or fits the view again: the view is then at the bottom.
  hold(items, offs) {
    // Only while it streams: a restarted host counts its ids from 1, so a later reply can have the same one.
    if (this.followed && !items.some((r) => r.id === this.followed && r.item?.streaming)) this.followed = null;
    if (!this.sticky && !this.held) return;
    const i = this.held ? items.findIndex((r) => r.id === this.held) : this.replyAt(items);
    this.sticky = !this.fills(items, i);
    this.held = this.sticky ? null : items[i].id;
    if (this.held) this.top = offs[i];
  }

  // Items were put in front (history): keep what's on screen where it is. The
  // next view() finds one of the rows shown now and puts it back at the same
  // y. (The items themselves don't say how much room they take: tools and
  // thinking fold into groups, and some items draw nothing.) When none of them
  // is left (all regrouped), top moves by as much as the first row that was
  // there before did: the estimated height of the new rows in front of it.
  prepended() {
    if (this.sticky) return;
    this.anchor = { rows: this.shown.map((id) => ({ id, dy: (this.offsets.get(id) ?? 0) - this.top })), laid: this.laid };
  }

  // The view's top after a prepend, laid out at `offs` now (null: leave it).
  anchored(items, offs) {
    const index = new Map(items.map((it, i) => [it.id, i]));
    const kept = this.anchor.rows.find((x) => index.has(x.id));
    if (kept) return offs[index.get(kept.id)] - kept.dy;
    const was = this.anchor.laid;
    if (!was) return null;
    const before = new Map(was.items.map((it, i) => [it.id, i]));
    const i = items.findIndex((it) => before.has(it.id));
    return i < 0 ? null : this.top + offs[i] - was.offs[before.get(items[i].id)];
  }

  // items: the rows (rows.js); row(r): its element; onNearTop(): page older
  // items; thumb: the scrollbar's color (drawn at the pane's edge while scrolled up).
  view(items, row, { onNearTop, thumb } = {}) {
    let total = 0;
    const offs = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
      offs[i] = total;
      total += this.h(items[i]);
    }
    this.total = total;
    if (this.anchor) {
      const top = this.sticky ? null : this.anchored(items, offs);
      if (top != null) this.top = top;
      this.anchor = null;
    }
    this.laid = { items, offs };
    this.hold(items, offs);
    // Still followed: the reply that will be held when it fills the view.
    const reply = this.sticky ? this.replyAt(items) : -1;
    const rows = [];
    let place;
    if (this.sticky || total <= this.viewH) {
      let used = 0;
      let i = items.length - 1;
      while (i >= 0 && used < this.viewH + OVERSCAN) used += this.h(items[i--]);
      for (let k = i + 1; k < items.length; k++) rows.push(k);
      this.top = Math.max(0, total - this.viewH);
      place = (e) => (total <= this.viewH ? e.top(0) : e.bottom(0));
    } else {
      this.top = Math.max(0, Math.min(this.top, total - this.viewH));
      let i = 0;
      while (i < items.length && offs[i] + this.h(items[i]) < this.top - OVERSCAN) i++;
      const first = i < items.length ? offs[i] : 0;
      while (i < items.length && offs[i] < this.top + this.viewH + OVERSCAN) rows.push(i++);
      place = (e) => e.top(first - this.top);
    }
    this.offsets = new Map(rows.map((i) => [items[i].id, offs[i]]));
    this.shown = rows.map((i) => items[i].id);
    if (this.top < 300 && onNearTop && !this.sticky) onNearTop();
    else if (this.sticky && total < this.viewH && onNearTop) onNearTop();
    const measured = (it) => div().id(`row-${it.id}`).w_full()
      .child(row(it)).on_size_change((s, cx) => {
      const h = s.height / this.scale();
      const w = s.width / this.scale();
      const old = this.heights.get(it.id);
      const rewrapped = Math.abs((this.widths.get(it.id) ?? w) - w) >= 0.5; // the pane's width or the zoom changed
      this.widths.set(it.id, w);
      if (old !== undefined && Math.abs(old - h) < 0.01) return;
      const was = this.h(it); // the height it was laid out with: its last measure, else the estimate
      this.heights.set(it.id, h);
      this.heightsSeen?.add(it.id, Math.round(h));
      // The rows after it move by as much, so their offsets (a prepend's anchor) do too.
      const off = this.offsets.get(it.id);
      if (off !== undefined) {
        for (const [id, o] of this.offsets) if (o > off) this.offsets.set(id, o + h - was);
        // A row whose top is above the view changed size: keep what's on screen still.
        const entirelyAbove = off + was <= this.top;
        const straddles = off < this.top && !entirelyAbove;
        // A straddling row keeps its bottom (the view moves) when it shrank (a "Show less" stays
        // under the pointer), rewrapped to a new width (zoom, resize) or was first measured (its
        // estimate corrected). Only one whose content grew keeps its top: it grows downward, and
        // the text being read stays put (#91).
        const keepsBottom = straddles && (h < was || rewrapped || old === undefined);
        if (!this.sticky && (entirelyAbove || keepsBottom)) this.top += h - was;
      }
      // Sticky, a known row growing needs no redraw: it's pinned to the bottom, until the reply fills the view.
      if (!this.sticky || old === undefined || this.fills(items, reply)) cx.notify();
    });
    // The reply and what follows it get no taller than the view: in the frame where they outgrow it
    // (their height is known only after it), the first line already stops at the top.
    const split = reply < 0 ? rows.length : rows.filter((i) => i < reply).length;
    const drawn = rows.map((i) => measured(items[i]));
    const content = place(v_flex().absolute().left(0).right(0)).children(drawn.slice(0, split))
      .when(split < rows.length, (e) => e.child(div().w_full().max_h(this.viewH || OVERSCAN).overflow_hidden().children(drawn.slice(split))));
    return div().id(this.id).relative().flex_1().min_h(0).w_full().overflow_hidden()
      .on_size_change((s, cx) => {
        if (s.height === this.viewPt) return;
        this.viewPt = s.height;
        cx.notify();
      })
      .on_scroll_wheel((e, cx) => {
        const before = [this.top, this.sticky];
        this.scrollBy(e.delta.y / this.scale()); // window pt: the content follows the finger
        if (before[0] !== this.top || before[1] !== this.sticky) cx.notify();
      })
      .child(content)
      .when(!this.sticky && total > this.viewH && Boolean(thumb), (e) => {
        const h = Math.max(28, (this.viewH * this.viewH) / total);
        const y = ((this.viewH - h) * this.top) / Math.max(1, total - this.viewH);
        return e.child(div().absolute().right(3).top(y).w(5).h(h).rounded(3).bg(thumb));
      });
  }
}
