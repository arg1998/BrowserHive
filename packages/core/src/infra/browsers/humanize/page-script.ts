/** @module infra/browsers/humanize/page-script — the one in-page function of humanized input (D-89): what idle reading may look at (text lines, calm, the scroll offset), the checks before a reading selection, clearing it, and where a wheel reaches a scroller. Runs in Patchright's isolated world, so page scripts can neither see nor alter it. */

/** A rectangle in viewport coordinates. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** One line of plain text on screen that idle reading may follow. */
export interface IdleLine extends Rect {
  /** The wheel over this line scrolls the main scroller (no other scroller in between). */
  readonly main: boolean;
  /** A reading selection may start on this line (inside one `<p>`/`<li>` of plain text). */
  readonly selectable: boolean;
}

/** What idle reading sees of the page (read before every glance). */
export interface IdleView {
  /** `readyState` is not `loading`. */
  readonly ready: boolean;
  readonly visible: boolean;
  readonly focused: boolean;
  /** Nothing expanded, no menu/listbox/tooltip/dialog visible, no editable focused. */
  readonly calm: boolean;
  /** `document.activeElement` is the body (or none). */
  readonly activeIsBody: boolean;
  /** No text is selected. */
  readonly selectionEmpty: boolean;
  /** `location.href` + `performance.timeOrigin`: changes with every navigation or reload. */
  readonly documentKey: string;
  readonly viewport: { readonly width: number; readonly height: number };
  /** The main scroller's offset (the document, else the largest visible scrollable element). */
  readonly scroll: {
    readonly target: 'window' | 'element';
    /** Which scroller: `window`, or an id the isolated world gave that element (stable per document). */
    readonly key: string;
    readonly x: number;
    readonly y: number;
  };
  /** At most 24 lines, spread over the viewport. */
  readonly lines: readonly IdleLine[];
  /** The box of the element under the pointer, shrunk by 2 px (`null`: no pointer or no element). */
  readonly pointerBox: Rect | null;
}

/** Arguments of {@link humanizePageScript}. JSON-plain: they cross into the page. */
export type PageScriptArg =
  | { readonly op: 'view'; readonly pointer: { readonly x: number; readonly y: number } | null }
  | {
      readonly op: 'probe-selection';
      readonly from: { readonly x: number; readonly y: number };
      readonly to: { readonly x: number; readonly y: number };
    }
  | { readonly op: 'clear-selection' }
  /** Resolves after `frames` animation frames (at most `capMs`): see {@link afterFrames}. */
  | { readonly op: 'frames'; readonly frames: number; readonly capMs: number }
  | {
      readonly op: 'wheel-point';
      /** `document`: a point whose wheel scrolls the document; `main`: the main scroller. */
      readonly scroller: 'document' | 'main';
      readonly pointer: { readonly x: number; readonly y: number } | null;
    };

/**
 * Waiting for the page to render before reading where a wheel left it. A CDP wheel's scroll runs on
 * the compositor and reaches the main thread (`getBoundingClientRect`, `scrollY`) only with the next
 * main frame. On a slow host frames come late and irregularly (macOS CI, measured: rAF median 33 ms,
 * max 217 ms), so two reads 34 ms apart could both be stale and agree; two animation frames after
 * the wheel's acknowledgement include its scroll (measured 6 of 6 there). Capped, for a page that
 * renders no frames (hidden): the reads that follow still have to agree.
 */
export const FRAME_SETTLE = { frames: 2, capMs: 600 } as const;

/**
 * Runs on an element (a `locator.evaluate`, isolated world, the element's own frame): resolves
 * `true` after `frames` animation frames, `false` when `capMs` passed first. Self-contained.
 */
export function afterFrames(
  _el: Element,
  arg: { readonly frames: number; readonly capMs: number },
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let left = arg.frames;
    const cap = setTimeout(() => resolve(false), arg.capMs);
    const step = (): void => {
      left--;
      if (left > 0) requestAnimationFrame(step);
      else {
        clearTimeout(cap);
        resolve(true);
      }
    };
    requestAnimationFrame(step);
  });
}

/** Answer of `wheel-point` (and of {@link wheelTargetOf}). */
export interface WheelPoint {
  readonly point: { readonly x: number; readonly y: number } | null;
}

/**
 * Runs in the page (self-contained: serialized into an expression). Reads only, except
 * `clear-selection`, which empties the selection a reading selection left.
 */
export function humanizePageScript(arg: PageScriptArg): unknown {
  if (arg.op === 'frames') {
    // Same as `afterFrames` (this function is serialized whole, so it cannot call it).
    return new Promise<boolean>((resolve) => {
      let left = arg.frames;
      const cap = setTimeout(() => resolve(false), arg.capMs);
      const step = (): void => {
        left--;
        if (left > 0) requestAnimationFrame(step);
        else {
          clearTimeout(cap);
          resolve(true);
        }
      };
      requestAnimationFrame(step);
    });
  }
  // Elements a pointer must not rest on, press on, or read from: interactive, navigational,
  // media, editable, or titled (a tooltip).
  const DENY =
    'a,button,input,textarea,select,option,label,summary,video,audio,canvas,iframe,svg,nav,header,footer,[contenteditable],[draggable="true"],[tabindex],[onclick],[onmouseover],[onmouseenter],[onmousedown],[aria-haspopup],[aria-expanded],[role=button],[role=link],[role=menuitem],[role=menu],[role=menubar],[role=tab],[role=option],[role=switch],[role=checkbox],[role=radio],[role=slider],[role=combobox],[role=textbox],[role=navigation],[role=banner],[role=tooltip],[role=listbox],[role=tree],[role=treeitem],[role=grid],[role=dialog],[title]';
  const BUSY_CURSORS = new Set(['pointer', 'grab', 'grabbing', 'move']);
  const vw = innerWidth;
  const vh = innerHeight;
  const doc = document.scrollingElement ?? document.documentElement;

  const visibleEl = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    return (
      el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ??
      getComputedStyle(el).visibility === 'visible'
    );
  };
  const editable = (el: Element | null): boolean => {
    if (el === null) return false;
    const tag = el.localName;
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    return el instanceof HTMLElement && el.isContentEditable;
  };
  const calm = (): boolean => {
    if (editable(document.activeElement)) return false;
    const open = document.querySelectorAll(
      '[aria-expanded="true"],[role=menu],[role=listbox],[role=tooltip],[role=dialog],[role=alertdialog],dialog[open],[aria-modal="true"]',
    );
    for (let i = 0; i < open.length && i < 200; i++) {
      const el = open[i];
      if (el !== undefined && visibleEl(el)) return false;
    }
    return true;
  };
  const activeIsBody = (): boolean => {
    const active = document.activeElement;
    return active === null || active === document.body || active === document.documentElement;
  };
  const selectionEmpty = (): boolean => {
    const sel = getSelection();
    return sel === null || sel.rangeCount === 0 || sel.isCollapsed;
  };
  const scrollsY = (el: Element): boolean => {
    const o = getComputedStyle(el).overflowY;
    return (
      (o === 'auto' || o === 'scroll' || o === 'overlay') && el.scrollHeight - el.clientHeight > 1
    );
  };
  const parentOf = (el: Element): Element | null => {
    if (el.parentElement !== null) return el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  /** The nearest scrollable (on y) ancestor of `el` short of the document, or `null`. */
  const scrollerOf = (el: Element | null): Element | null => {
    for (
      let at = el;
      at !== null && at !== document.documentElement && at !== document.body;
      at = parentOf(at)
    ) {
      if (scrollsY(at)) return at;
    }
    return null;
  };
  const documentScrolls = (): boolean => {
    let overflow = getComputedStyle(document.documentElement).overflowY;
    if (overflow === 'visible' && document.body !== null) {
      overflow = getComputedStyle(document.body).overflowY;
    }
    if (overflow === 'hidden' || overflow === 'clip') return false;
    return doc.scrollHeight - doc.clientHeight > 1;
  };
  /** The main scroller: `null` for the document, else the largest visible scrollable element. */
  const mainScroller = (): Element | null => {
    if (documentScrolls()) return null;
    const centre = document.elementFromPoint(vw / 2, vh / 2);
    const near = scrollerOf(centre);
    if (near !== null) return near;
    let best = 0;
    let found: Element | null = null;
    const all = document.querySelectorAll('*');
    for (let i = 0; i < all.length && i < 20_000; i++) {
      const el = all[i];
      if (el === undefined || !scrollsY(el)) continue;
      const r = el.getBoundingClientRect();
      const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      if (w * h > best) {
        best = w * h;
        found = el;
      }
    }
    return found;
  };
  const restingOk = (el: Element | null): boolean => {
    if (el === null || el.closest(DENY) !== null) return false;
    return !BUSY_CURSORS.has(getComputedStyle(el).cursor);
  };
  const textAt = (x: number, y: number): Text | null => {
    const caret = document.caretPositionFromPoint?.(x, y);
    const node = caret?.offsetNode ?? null;
    return node !== null && node.nodeType === Node.TEXT_NODE ? (node as Text) : null;
  };

  if (arg.op === 'clear-selection') {
    const sel = getSelection();
    if (sel !== null && sel.rangeCount > 0) sel.removeAllRanges();
    return true;
  }

  if (arg.op === 'probe-selection') {
    if (!activeIsBody() || !selectionEmpty() || !calm()) return false;
    const start = document.elementFromPoint(arg.from.x, arg.from.y);
    const end = document.elementFromPoint(arg.to.x, arg.to.y);
    if (start === null || end === null || !restingOk(start) || !restingOk(end)) return false;
    const block = start.closest('p,li');
    if (block === null || !block.contains(end) || block.closest(DENY) !== null) return false;
    // A press that is not on text (padding, an image) selects nothing and only clicks.
    for (const el of [start, end]) {
      const cursor = getComputedStyle(el).cursor;
      if (cursor !== 'auto' && cursor !== 'text') return false;
    }
    if (getComputedStyle(block).userSelect === 'none') return false;
    const a = textAt(arg.from.x, arg.from.y);
    const b = textAt(arg.to.x, arg.to.y);
    return a !== null && b !== null && block.contains(a) && block.contains(b);
  }

  if (arg.op === 'wheel-point') {
    const target = arg.scroller === 'document' ? null : mainScroller();
    const candidates: { x: number; y: number }[] = [];
    if (arg.pointer !== null) candidates.push(arg.pointer);
    const area =
      target === null
        ? { left: 0, top: 0, right: vw, bottom: vh }
        : (() => {
            const r = target.getBoundingClientRect();
            return {
              left: Math.max(r.left, 0),
              top: Math.max(r.top, 0),
              right: Math.min(r.right, vw),
              bottom: Math.min(r.bottom, vh),
            };
          })();
    for (const fy of [0.5, 0.35, 0.65, 0.2, 0.8]) {
      for (const fx of [0.5, 0.3, 0.7, 0.15, 0.85]) {
        candidates.push({
          x: Math.round(area.left + (area.right - area.left) * fx),
          y: Math.round(area.top + (area.bottom - area.top) * fy),
        });
      }
    }
    for (const point of candidates) {
      if (
        point.x < area.left ||
        point.x >= area.right ||
        point.y < area.top ||
        point.y >= area.bottom
      ) {
        continue;
      }
      const hit = document.elementFromPoint(point.x, point.y);
      if (hit === null || hit.closest(DENY) !== null) continue;
      if (scrollerOf(hit) !== target) continue;
      return { point } satisfies WheelPoint;
    }
    return { point: null } satisfies WheelPoint;
  }

  // op === 'view'
  const scroller = mainScroller();
  const lines: IdleLine[] = [];
  const body = document.body;
  if (body !== null) {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let visited = 0;
    const found: IdleLine[] = [];
    for (let node = walker.nextNode(); node !== null && visited < 2_000; node = walker.nextNode()) {
      visited++;
      const text = node.nodeValue ?? '';
      if (text.trim().length < 20) continue;
      const parent = node.parentElement;
      if (parent === null || !restingOk(parent) || !visibleEl(parent)) continue;
      range.selectNodeContents(node);
      const rects = range.getClientRects();
      const block = parent.closest('p,li');
      const cursor = getComputedStyle(parent).cursor;
      const selectable =
        block !== null &&
        block.closest(DENY) === null &&
        (cursor === 'auto' || cursor === 'text') &&
        getComputedStyle(block).userSelect !== 'none';
      const main = scrollerOf(parent) === scroller;
      for (let i = 0; i < rects.length && found.length < 120; i++) {
        const r = rects[i];
        if (r === undefined || r.width < 40 || r.height < 8 || r.height > 80) continue;
        if (r.left < 24 || r.top < 24 || r.right > vw - 24 || r.bottom > vh - 24) continue;
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (hit === null || !(parent.contains(hit) || hit.contains(parent))) continue;
        found.push({ x: r.left, y: r.top, w: r.width, h: r.height, main, selectable });
      }
      if (found.length >= 120) break;
    }
    const step = Math.max(1, Math.ceil(found.length / 24));
    for (let i = 0; i < found.length && lines.length < 24; i += step) {
      const line = found[i];
      if (line !== undefined) lines.push(line);
    }
  }
  let pointerBox: Rect | null = null;
  if (arg.pointer !== null) {
    const under = document.elementFromPoint(arg.pointer.x, arg.pointer.y);
    if (under !== null) {
      const r = under.getBoundingClientRect();
      const left = Math.max(r.left, 0) + 2;
      const top = Math.max(r.top, 0) + 2;
      const right = Math.min(r.right, vw) - 2;
      const bottom = Math.min(r.bottom, vh) - 2;
      if (right > left && bottom > top)
        pointerBox = { x: left, y: top, w: right - left, h: bottom - top };
    }
  }
  // Ids live in the isolated world (the page cannot see or forge them) and last as long as the
  // document.
  const store = globalThis as unknown as {
    __bhIdleScrollers?: { ids: WeakMap<Element, string>; next: number };
  };
  store.__bhIdleScrollers ??= { ids: new WeakMap(), next: 1 };
  const registry = store.__bhIdleScrollers;
  const keyOf = (el: Element): string => {
    let id = registry.ids.get(el);
    if (id === undefined) {
      id = `el${registry.next++}`;
      registry.ids.set(el, id);
    }
    return id;
  };
  const view: IdleView = {
    ready: document.readyState !== 'loading',
    visible: document.visibilityState === 'visible',
    focused: document.hasFocus(),
    calm: calm(),
    activeIsBody: activeIsBody(),
    selectionEmpty: selectionEmpty(),
    documentKey: `${location.href}|${performance.timeOrigin}`,
    viewport: { width: vw, height: vh },
    scroll:
      scroller === null
        ? { target: 'window', key: 'window', x: scrollX, y: scrollY }
        : {
            target: 'element',
            key: keyOf(scroller),
            x: scroller.scrollLeft,
            y: scroller.scrollTop,
          },
    lines,
    pointerBox,
  };
  return view;
}

/** The expression that runs {@link humanizePageScript} with `arg`. */
export function pageScriptExpression(arg: PageScriptArg): string {
  return `(${humanizePageScript.toString()})(${JSON.stringify(arg)})`;
}

/**
 * Runs on an element (a `locator.evaluate`, isolated world): the nearest ancestor that scrolls on
 * the axes asked and clips the element, else the document, and a point whose wheel reaches it (not
 * on an interactive element; the pointer first when it qualifies). `point: null`: none found.
 */
export function wheelTargetOf(
  el: Element,
  arg: { readonly axes: readonly ('x' | 'y')[]; readonly pointer: { x: number; y: number } | null },
): WheelPoint {
  const DENY =
    'a,button,input,textarea,select,option,label,summary,video,audio,canvas,iframe,[contenteditable],[draggable="true"],[onclick],[aria-haspopup],[role=button],[role=link],[role=menuitem],[role=tab],[role=option],[role=slider],[role=combobox],[role=textbox]';
  const vw = innerWidth;
  const vh = innerHeight;
  const scrolls = (node: Element, axis: 'x' | 'y'): boolean => {
    const style = getComputedStyle(node);
    const o = axis === 'y' ? style.overflowY : style.overflowX;
    const room =
      axis === 'y' ? node.scrollHeight - node.clientHeight : node.scrollWidth - node.clientWidth;
    return (o === 'auto' || o === 'scroll' || o === 'overlay') && room > 1;
  };
  const parentOf = (node: Element): Element | null => {
    if (node.parentElement !== null) return node.parentElement;
    const root = node.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  const top = (node: Element): boolean =>
    node === document.documentElement || node === document.body;
  const scrollerOf = (node: Element | null): Element | null => {
    for (let at = node; at !== null && !top(at); at = parentOf(at)) {
      if (arg.axes.some((axis) => scrolls(at, axis))) return at;
    }
    return null;
  };
  const box = el.getBoundingClientRect();
  let target: Element | null = null;
  for (let at = parentOf(el); at !== null && !top(at); at = parentOf(at)) {
    if (!arg.axes.some((axis) => scrolls(at, axis))) continue;
    const r = at.getBoundingClientRect();
    const clipsY = box.top < r.top || box.bottom > r.bottom;
    const clipsX = box.left < r.left || box.right > r.right;
    if ((arg.axes.includes('y') && clipsY) || (arg.axes.includes('x') && clipsX)) {
      target = at;
      break;
    }
  }
  const area =
    target === null
      ? { left: 0, top: 0, right: vw, bottom: vh }
      : (() => {
          const r = target.getBoundingClientRect();
          return {
            left: Math.max(r.left, 0),
            top: Math.max(r.top, 0),
            right: Math.min(r.right, vw),
            bottom: Math.min(r.bottom, vh),
          };
        })();
  const candidates: { x: number; y: number }[] = [];
  if (arg.pointer !== null) candidates.push(arg.pointer);
  for (const fy of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    for (const fx of [0.5, 0.3, 0.7, 0.15, 0.85]) {
      candidates.push({
        x: Math.round(area.left + (area.right - area.left) * fx),
        y: Math.round(area.top + (area.bottom - area.top) * fy),
      });
    }
  }
  for (const point of candidates) {
    if (
      point.x < area.left ||
      point.x >= area.right ||
      point.y < area.top ||
      point.y >= area.bottom
    ) {
      continue;
    }
    const hit = document.elementFromPoint(point.x, point.y);
    if (hit === null || hit.closest(DENY) !== null) continue;
    if (scrollerOf(hit) !== target) continue;
    return { point };
  }
  return { point: null };
}
