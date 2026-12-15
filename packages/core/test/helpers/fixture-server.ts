/** @module test/helpers/fixture-server — deterministic pages on 127.0.0.1:0 for integration tests (spec 09 §9). */

import { HUMANIZE_PAGE } from './humanize-fixture.ts';

const html = (body: string, head = ''): Response =>
  new Response(
    `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`,
    {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    },
  );

const PROBE_SCRIPT = `
  const out = {
    userAgent: navigator.userAgent,
    webdriver: navigator.webdriver,
    languages: [...navigator.languages],
    language: navigator.language,
    platform: navigator.platform,
    deviceMemory: navigator.deviceMemory,
    hardwareConcurrency: navigator.hardwareConcurrency,
    hasChrome: typeof window.chrome !== 'undefined',
    plugins: navigator.plugins.length,
    mimeTypes: navigator.mimeTypes.length,
    pdfViewerEnabled: navigator.pdfViewerEnabled,
    brands: navigator.userAgentData ? navigator.userAgentData.brands : null,
    uaMobile: navigator.userAgentData ? navigator.userAgentData.mobile : null,
    uaPlatform: navigator.userAgentData ? navigator.userAgentData.platform : null,
    screen: { width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight, availTop: screen.availTop, availLeft: screen.availLeft },
    window: { innerWidth, innerHeight, outerWidth, outerHeight, screenX, screenY, screenLeft, screenTop, devicePixelRatio },
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    screenWidthGetterToString: Object.getOwnPropertyDescriptor(Screen.prototype, 'width').get.toString(),
    screenWidthGetterName: Object.getOwnPropertyDescriptor(Screen.prototype, 'width').get.name,
    toStringOfToString: Function.prototype.toString.toString(),
  };
  window.__probe = out;
  document.getElementById('probe').textContent = JSON.stringify(out);
`;

/** The identity values a frame reads (the `/sandboxed-frames` page compares them across frames). */
const FRAME_IDENTITY = `({
  userAgent: navigator.userAgent,
  uaPlatform: navigator.userAgentData ? navigator.userAgentData.platform : null,
  brands: navigator.userAgentData ? navigator.userAgentData.brands.map((b) => b.brand) : null,
  webdriver: navigator.webdriver,
  deviceMemory: navigator.deviceMemory,
  hardwareConcurrency: navigator.hardwareConcurrency,
  screen: { width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight },
  outer: { width: outerWidth, height: outerHeight },
  screenWidthGetter: Object.getOwnPropertyDescriptor(Screen.prototype, 'width').get.toString(),
})`;

/** A string as a JS literal that is safe inside an inline `<script>` (no `</` closes it). */
const scriptLiteral = (text: string): string => JSON.stringify(text).replaceAll('</', '<\\/');

/** A frame document that posts its identity to `target` and appends `child` (a sandboxed `srcdoc`). */
function sandboxedFrameDoc(frame: string, target: 'parent' | 'top', child?: string): string {
  const post = `${target}.postMessage({ frame: ${JSON.stringify(frame)}, probe: ${FRAME_IDENTITY} }, '*');`;
  const append =
    child === undefined
      ? ''
      : `const f = document.createElement('iframe'); f.sandbox = 'allow-scripts'; f.srcdoc = ${scriptLiteral(child)}; document.documentElement.appendChild(f);`;
  return `<script>${post}${append}</script>`;
}

/**
 * `/sandboxed-frames`: the main frame's identity (read at `load`, once the window has its size) in
 * `window.__frames.main`, a sandboxed `srcdoc`
 * frame without `allow-same-origin` (opaque origin) in `.sandboxed` and a sandboxed `srcdoc` frame
 * nested in it in `.nested` (both post theirs, as a page's own frames would).
 */
const SANDBOXED_FRAMES_PAGE = `<script>
  window.__frames = {};
  addEventListener('message', (event) => { window.__frames[event.data.frame] = event.data.probe; });
  addEventListener('load', () => { window.__frames.main = ${FRAME_IDENTITY}; });
  const f = document.createElement('iframe');
  f.sandbox = 'allow-scripts';
  f.srcdoc = ${scriptLiteral(sandboxedFrameDoc('sandboxed', 'parent', sandboxedFrameDoc('nested', 'top')))};
  document.body.appendChild(f);
</script>`;
/** The body of the `/reading` pages: every case `get_text` has a rule for (spec 02 §3.6). */
const READING_BODY = `<header><nav><a href="/">Home</a> Docs</nav></header>
<main id="main">
  <h1>Reading fixture</h1>
  <p>Call <code>fetchData()</code> then   read
  the result.</p>
  <pre id="code"><code>const a = 1;
  return a;</code></pre>
  <details id="det"><summary>Expand</summary><p>Collapsed details body</p></details>
  <div role="tablist"><button role="tab" aria-selected="true">npm</button><button role="tab">bun</button></div>
  <div role="tabpanel" id="panel-npm">npm install pkg</div>
  <div role="tabpanel" id="panel-bun" hidden>bun add pkg</div>
  <div style="display:none">HIDDEN_DIV_MARKER</div>
  <script>window.__inline = 'SCRIPT_TEXT_MARKER';</script>
  <style>.marker::after { content: 'STYLE_TEXT_MARKER'; }</style>
  <noscript>NOSCRIPT_MARKER</noscript>
  <template>TEMPLATE_MARKER</template>
  <svg width="1" height="1"><text>SVG_MARKER</text></svg>
  <section id="scoped"><h2>Scoped</h2><p>Only this section</p></section>
  <p id="emoji">Party 🎉 time</p>
</main>
<footer>FOOTER_MARKER</footer>`;

/** A page script that rewrites the DOM prototypes a main-world reader would rely on. */
const TAMPER_SCRIPT = `
  Object.defineProperty(Node.prototype, 'textContent', { get() { return 'TAMPERED'; } });
  Object.defineProperty(Node.prototype, 'nodeValue', { get() { return 'TAMPERED'; } });
  Object.defineProperty(Node.prototype, 'childNodes', { get() { return []; } });
  Element.prototype.querySelectorAll = function () { throw new Error('tampered'); };
  Document.prototype.querySelectorAll = function () { throw new Error('tampered'); };
  window.getComputedStyle = function () { return { display: 'none', whiteSpace: 'normal' }; };
`;

/** About 700 KB of HTML with astral characters, so pages must not split surrogate pairs. */
function bigBody(): string {
  const rows: string[] = [];
  for (let i = 0; i < 7_400; i += 1) {
    rows.push(
      `<p class="row" data-i="${i}">Row ${i} of the large fixture 😀 with some filler text to pad it out.</p>`,
    );
  }
  return `<main>${rows.join('\n')}</main>`;
}

/**
 * An attachment whose first 2 KiB go out at once (enough for Chromium to start the download without
 * waiting to sniff more) and whose remainder is up to `rest`. Bun sends nothing, not even the
 * headers, until `start` settles, so the slow part lives in `pull`.
 */
function attachmentStream(
  filename: string,
  rest: (controller: ReadableStreamDefaultController<Uint8Array>) => Promise<void>,
): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'.repeat(2048)));
      },
      pull: rest,
    }),
    {
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="${filename}"`,
      },
    },
  );
}

/** A running fixture server. */
export interface FixtureServer {
  readonly origin: string;
  readonly port: number;
  /** Requests seen so far (method + path + selected headers), for assertions. */
  readonly requests: readonly { method: string; path: string; headers: Record<string, string> }[];
  url(path: string): string;
  stop(): void;
}

/** Starts the fixture server on an ephemeral port. */
export function startFixtureServer(): FixtureServer {
  const requests: { method: string; path: string; headers: Record<string, string> }[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const headers: Record<string, string> = {};
      for (const key of [
        'user-agent',
        'accept-language',
        'sec-ch-ua',
        'sec-ch-ua-platform',
        'sec-ch-ua-mobile',
        'cookie',
        'x-test',
        'origin',
        'access-control-request-method',
        'access-control-request-headers',
      ]) {
        const v = req.headers.get(key);
        if (v !== null) headers[key] = v;
      }
      requests.push({ method: req.method, path: url.pathname + url.search, headers });

      switch (url.pathname) {
        case '/':
          return html('<h1 id="title">fixture</h1><a id="form-link" href="/form">form</a>');
        case '/form': {
          const action = url.searchParams.get('action') ?? '/submitted';
          return html(
            `<form id="login" method="post" action="${action}">
              <label for="username">Username</label><input id="username" name="username" autocomplete="username">
              <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
              <button id="submit" type="submit">Sign in</button>
            </form>`,
          );
        }
        case '/form-with-search':
          // A login form under a site search box, plus the fields an agent could misdirect a
          // vault fill into (spec 13 T0e).
          return html(
            `<form id="search-form" role="search" action="/search"><input id="search" type="search" name="q" placeholder="Search"></form>
            <textarea id="notes"></textarea><div id="editor" contenteditable="true"></div>
            <form id="login" method="post" action="/submitted">
              <input id="username" name="username" autocomplete="username">
              <input id="password" name="password" type="password" autocomplete="current-password">
              <input id="hidden-password" name="hidden" type="password" style="display:none">
              <button id="submit" type="submit">Sign in</button>
            </form>`,
          );
        case '/form-delayed':
          // An SPA-style login form, rendered 1 s after load (spec 13 T0e: vault_fill waits for it).
          return html(
            `<div id="app"></div>
            <script>setTimeout(() => {
              document.getElementById('app').innerHTML =
                '<form id="login" method="post" action="/submitted">' +
                '<input id="username" name="username" autocomplete="username">' +
                '<input id="password" name="password" type="password" autocomplete="current-password">' +
                '<button id="submit" type="submit">Sign in</button></form>';
            }, 1000);</script>`,
          );
        case '/submitted': {
          const body = req.method === 'POST' ? await req.text() : '';
          return html(
            `<p id="result">submitted</p><pre id="body">${body.replace(/</g, '&lt;')}</pre>`,
          );
        }
        case '/redirect': {
          const to = url.searchParams.get('to') ?? '/';
          return new Response(null, { status: 302, headers: { location: to } });
        }
        case '/dialog': {
          const kind = url.searchParams.get('kind') ?? 'alert';
          const call =
            kind === 'confirm'
              ? "window.__dialogResult = confirm('fixture confirm')"
              : kind === 'prompt'
                ? "window.__dialogResult = prompt('fixture prompt', 'default')"
                : "alert('fixture alert')";
          return html(`<p id="dialog">${kind}</p><script>${call};</script>`);
        }
        case '/download':
          return new Response('fixture download body\n', {
            headers: {
              'content-type': 'text/plain',
              'content-disposition': 'attachment; filename="fixture.txt"',
            },
          });
        case '/download-page':
          return html(
            '<a id="download" href="/download" download="fixture.txt">download</a>' +
              '<a id="download-broken" href="/download-broken" download>broken download</a>',
          );
        case '/download-broken':
          // The transfer breaks after the first bytes; Chromium marks the download canceled.
          return attachmentStream('broken.bin', async (controller) => {
            await Bun.sleep(100);
            controller.error();
          });
        case '/download-stall': {
          // A transfer that sends its first bytes, then stalls for `ms` (default 10 s).
          const ms = Number(url.searchParams.get('ms') ?? '10000');
          return attachmentStream('stall.bin', async (controller) => {
            await Bun.sleep(ms);
            try {
              controller.close();
            } catch {
              // The client went away (download cancelled, server stopped).
            }
          });
        }
        case '/popup':
          return html(`<button id="open" onclick="window.open('/', '_blank')">open</button>`);
        case '/to-file':
          // A site-initiated navigation to a local file (the URL-scheme backstop suite).
          return html(
            `<p id="to-file">leaving</p><script>window.__tried = true; location = 'file:///etc/hosts';</script>`,
          );
        case '/probe':
          return html(`<pre id="probe"></pre><script>${PROBE_SCRIPT}</script>`);
        case '/slow': {
          const ms = Number(url.searchParams.get('ms') ?? '1000');
          await Bun.sleep(ms);
          return html(`<p id="slow">slept ${ms}</p>`);
        }
        case '/sw.js':
          return new Response("self.addEventListener('fetch', () => {});", {
            headers: { 'content-type': 'application/javascript' },
          });
        case '/sw':
          return html(
            `<p id="sw">sw</p><script>navigator.serviceWorker.register('/sw.js').then(() => { window.__swReady = true; });</script>`,
          );
        case '/storage':
          return html(
            `<p id="storage"></p><script>
              const key = 'bh-fixture';
              document.getElementById('storage').textContent = JSON.stringify({ local: localStorage.getItem(key), session: sessionStorage.getItem(key), cookie: document.cookie });
              window.__setStorage = (v) => { localStorage.setItem(key, v); sessionStorage.setItem(key, v); document.cookie = key + '=' + v + '; path=/'; };
            </script>`,
          );
        case '/set-cookie': {
          // `max_age` makes it a persistent cookie (written to the profile's cookie database).
          const maxAge = url.searchParams.get('max_age');
          const name = url.searchParams.get('name') ?? 'fixture';
          return new Response('ok', {
            headers: {
              'set-cookie': `${name}=${url.searchParams.get('v') ?? '1'}; Path=/${maxAge === null ? '' : `; Max-Age=${maxAge}`}`,
            },
          });
        }
        case '/status': {
          const code = Number(url.searchParams.get('code') ?? '200');
          return html(`<p id="status">${code}</p>`).status === 200
            ? new Response(`<!doctype html><p id="status">${code}</p>`, {
                status: code,
                headers: { 'content-type': 'text/html' },
              })
            : new Response(null, { status: code });
        }
        case '/echo-headers':
          return new Response(JSON.stringify(headers), {
            headers: { 'content-type': 'application/json' },
          });
        case '/sandboxed-frames':
          return html(SANDBOXED_FRAMES_PAGE);
        case '/reading':
          return html(READING_BODY);
        case '/reading-tamper':
          return html(`${READING_BODY}<script>${TAMPER_SCRIPT}</script>`);
        case '/reading-big':
          return html(bigBody());
        case '/humanize':
          return html(HUMANIZE_PAGE);
        case '/elements':
          return html(
            `<h1 id="h">Elements</h1>
             <button id="btn" onclick="this.textContent='clicked'">click me</button>
             <input id="text" placeholder="type here">
             <select id="sel"><option value="a">A</option><option value="b">B</option></select>
             <input id="chk" type="checkbox">
             <div id="hover" onmouseover="this.textContent='hovered'">hover me</div>
             <div id="drag" draggable="true">drag</div><div id="drop">drop</div>
             <input id="file" type="file">
             <div id="tall" style="height:3000px"></div><p id="bottom">bottom</p>`,
          );
        case '/logout':
          // GitHub's shape (issue #59): a GET shows a confirm form, the sign-out is its POST.
          return req.method === 'POST'
            ? html('<p id="signed-out">signed out</p>')
            : html(
                `<form id="logout" method="post" action="/logout"><button id="sign-out" type="submit">Sign out</button></form>
                <form id="search" method="get" action="/logout"><button id="search-go" type="submit">Search</button></form>`,
              );
        case '/d40/page':
        case '/d40/popup':
        case '/d40/frame': {
          // Records, at parse time, whether a context init script had already run (D40 contract).
          const frame = url.searchParams.get('frame');
          return html(
            `<p id="where">${url.pathname}</p><a id="popup" href="/d40/popup" target="_blank">popup</a>${
              frame === null ? '' : `<iframe id="frame" src="${frame.replace(/"/g, '')}"></iframe>`
            }`,
            '<script>window.__seenAtParse = typeof window.__bhMarker;</script>',
          );
        }
        case '/cached':
          // Fresh for an hour: a second `force-cache` fetch is served from the HTTP cache when
          // the context has one (routing disables it).
          return new Response('cached', {
            headers: { 'content-type': 'text/plain', 'cache-control': 'public, max-age=3600' },
          });
        case '/shared-worker.js':
          // A SharedWorker that POSTs once per connection (spec 13 §3.8: never routed).
          return new Response(
            "onconnect = (e) => { const port = e.ports[0]; fetch('/api/shared-worker', { method: 'POST', body: 'x' }).then((r) => port.postMessage('ok:' + r.status), (x) => port.postMessage('err:' + x.name)); };",
            { headers: { 'content-type': 'application/javascript' } },
          );
        case '/worker.js':
          // A dedicated worker that POSTs once (routed like the page's own requests).
          return new Response(
            "fetch('/api/worker', { method: 'POST', body: 'x' }).then((r) => postMessage('ok:' + r.status), (x) => postMessage('err:' + x.name));",
            { headers: { 'content-type': 'application/javascript' } },
          );
        case '/unload-beacon':
          // Sends a beacon from `pagehide` (spec 13 §3.8: not routed when the page is closed).
          return html(
            `<p id="unload">unload</p><script>addEventListener('pagehide', () => navigator.sendBeacon('/api/pagehide', 'bye'));</script>`,
          );
        default:
          if (url.pathname.startsWith('/cors-allowed/')) {
            // A cross-origin endpoint whose preflight allows the write (D-65 measurements).
            const allow = {
              'access-control-allow-origin': '*',
              'access-control-allow-methods': 'POST',
              'access-control-allow-headers': 'content-type, x-custom',
            };
            if (req.method === 'OPTIONS')
              return new Response(null, { status: 204, headers: allow });
            return new Response('cors write allowed', { headers: allow });
          }
          if (
            url.pathname.startsWith('/cors-cached/') ||
            url.pathname.startsWith('/cors-nocache/')
          ) {
            // Allows the requesting origin with credentials; the preflight answer is cacheable for
            // ten minutes (`/cors-cached/`) or not at all (`/cors-nocache/`, max-age 0) (D-66).
            const allow = {
              'access-control-allow-origin': req.headers.get('origin') ?? '*',
              'access-control-allow-credentials': 'true',
              'access-control-allow-methods': 'POST, PUT',
              'access-control-allow-headers': 'content-type, x-custom',
              'access-control-max-age': url.pathname.startsWith('/cors-cached/') ? '600' : '0',
            };
            if (req.method === 'OPTIONS')
              return new Response(null, { status: 204, headers: allow });
            return new Response('cors write allowed', { headers: allow });
          }
          if (url.pathname.startsWith('/cors-narrow/')) {
            // Allows the origin and `content-type` only, cacheably: a request with `x-custom` is
            // refused at preflight, and a browser asks again every time (review F2).
            const allow = {
              'access-control-allow-origin': req.headers.get('origin') ?? '*',
              'access-control-allow-methods': 'POST',
              'access-control-allow-headers': 'content-type',
              'access-control-max-age': '600',
            };
            if (req.method === 'OPTIONS')
              return new Response(null, { status: 204, headers: allow });
            return new Response('cors write allowed', { headers: allow });
          }
          if (url.pathname.startsWith('/cors/')) {
            // A cross-origin endpoint whose preflight refuses: an unrouted browser never sends
            // the write itself.
            if (req.method === 'OPTIONS') return new Response('no', { status: 403 });
            return new Response('cors write reached');
          }
          if (url.pathname.startsWith('/api/')) {
            // Any method: what a page's fetch, XHR or beacon reached.
            return new Response(JSON.stringify({ method: req.method, path: url.pathname }), {
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('not found', { status: 404 });
      }
    },
  });
  const port = server.port ?? 0;
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    port,
    requests,
    url: (path: string) => `${origin}${path}`,
    stop: () => {
      server.stop(true);
    },
  };
}
