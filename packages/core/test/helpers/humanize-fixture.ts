/** @module test/helpers/humanize-fixture — the `/humanize` fixture page (D-89): a long article with a hover menu, a titled link, a lazy-load sentinel, an autocomplete field, form controls, a drag pair and a far-below button, and a main-world event log of everything a page can observe of input. */

const PARAGRAPH =
  'Reading a long page is slow work. The eye moves along each line, sometimes returning to a ' +
  'word it missed, and the hand on the mouse drifts with it, resting, then moving again. ';

const article = Array.from(
  { length: 40 },
  (_, i) => `<p id="p${i}">${PARAGRAPH.repeat(2)}Paragraph ${i}.</p>`,
).join('');

/** The page's main-world event log (read back with `evaluate`). */
const LOG_SCRIPT = `
window.__log = [];
window.__counts = { menuEnter: 0, loads: 0 };
const stamp = (type, extra) => window.__log.push({ type, t: performance.now(), ...extra });
const target = (e) => {
  const el = e.target;
  if (!(el instanceof Element)) return el === document ? 'document' : String(el && el.nodeName);
  return el.id ? el.localName + '#' + el.id : el.localName;
};
for (const type of ['mousemove','mousedown','mouseup','click','keydown','keyup','focusin','focusout','input','change','dragstart','drop']) {
  document.addEventListener(type, (e) => stamp(type, { target: target(e), key: e.key, x: e.clientX, y: e.clientY }), true);
}
document.addEventListener('pointermove', (e) => stamp('pointermove', { coalesced: e.getCoalescedEvents ? e.getCoalescedEvents().length : 1 }), true);
document.addEventListener('wheel', (e) => stamp('wheel', { dy: e.deltaY, dx: e.deltaX, mode: e.deltaMode }), { capture: true, passive: true });
document.addEventListener('scroll', () => stamp('scroll', { y: scrollY }), { capture: true, passive: true });
document.addEventListener('selectionchange', () => stamp('selectionchange', { text: String(getSelection()) }));
document.getElementById('menu').addEventListener('mouseenter', () => { window.__counts.menuEnter++; });
new IntersectionObserver((entries) => {
  for (const entry of entries) if (entry.isIntersecting) window.__counts.loads++;
}).observe(document.getElementById('sentinel'));
const auto = document.getElementById('auto');
const list = document.getElementById('auto-list');
auto.addEventListener('focus', () => { list.hidden = false; auto.setAttribute('aria-expanded', 'true'); });
`;

/** The `/humanize` page. */
export const HUMANIZE_PAGE = `
<style>
  body { font: 16px/1.5 sans-serif; margin: 0 40px; }
  nav { height: 40px; }
  /* A hover list that opens over the button below its trigger (the humanized press check). */
  #trap { position: relative; height: 130px; }
  #trap-list { display: none; position: absolute; z-index: 1; left: 0; top: 16px; width: 320px; height: 104px; background: #eee; }
  #trap-trigger:hover + #trap-list, #trap-list:hover { display: block; }
  #trap-item { display: block; height: 104px; }
  #under { position: absolute; left: 20px; top: 55px; }
  #menu { position: relative; display: inline-block; padding: 4px 12px; }
  #menu-list { display: none; position: absolute; top: 100%; left: 0; width: 160px; padding: 6px; background: #eee; }
  #menu-item { display: block; padding: 6px; }
  #menu:hover #menu-list { display: block; }
  #far { margin-top: 400px; }
</style>
<nav><span id="menu">Menu<span id="menu-list"><a id="menu-item" href="#item">Item</a></span></span></nav>
<a id="titled" href="#t" title="A tooltip">a titled link</a>
<div id="trap"><span id="trap-trigger">Products</span><div id="trap-list"><a id="trap-item" href="#trap">Trap item</a></div>
  <button id="under" onclick="this.textContent='under clicked'">Under</button></div>
<div>
  <input id="auto" aria-expanded="false" autocomplete="off">
  <ul id="auto-list" role="listbox" hidden><li role="option">one</li><li role="option">two</li></ul>
  <input id="name" value="old value"><input id="when" type="date">
  <form id="line-form" action="/submitted"><input id="line" name="line"></form>
  <input id="num" type="number">
  <select id="pick"><option value="a">A</option><option value="b">B</option></select>
  <div id="src" draggable="true" style="display:inline-block;width:80px;height:30px;background:#cde">drag</div>
  <div id="dst" style="display:inline-block;width:80px;height:30px;background:#edc">drop</div>
</div>
<article>${article}</article>
<button id="far" onclick="this.textContent='far clicked'">far button</button>
<div style="height:600px"></div>
<div id="sentinel">end</div>
<script>
${LOG_SCRIPT}
document.getElementById('dst').addEventListener('dragover', (e) => e.preventDefault());
document.getElementById('dst').addEventListener('drop', (e) => { e.preventDefault(); e.target.textContent = 'dropped'; });
</script>`;
