/** @module domain/templates/redaction — the cookie-value redaction of sealed template sessions (spec 13 §5.4, D-51): every value of a cookie in the template's browser (and every storage value of its sites) of at least 12 characters becomes `[sealed]` wherever it occurs in agent-facing text, unless it is one of the session's own identity values or matches a strict grammar of public forms (§5.4 "What counts as a secret": deny by default, review #88 H1); only the matching text is replaced. */

/** What a redacted value is replaced with. */
export const SEALED_MARK = '[sealed]';

/** Shorter values are too likely to occur by chance in page text to be redacted (spec 13 §5.4). */
export const MIN_SEALED_VALUE_LENGTH = 12;

/**
 * A number: up to 10 integer digits (counters, seconds timestamps) or a 13-digit millisecond
 * timestamp from 2001 to 2033, with at most 6 fraction digits. 11–15-digit ids redact.
 */
const PUBLIC_NUMBER = /^[+-]?(?:\d{1,10}|1\d{12})(?:\.\d{1,6})?$/;

/** An ISO 8601 date or date-time. */
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** A path or fragment segment of a public URL: a word, a number of ≤ 4 digits, or a short unit. */
const URL_SEGMENT = /^(?:[a-z]{1,20}|[A-Z][a-z]{1,19}|\d{1,4}|[a-z]{1,3}\d{1,3})$/;

/** Digits a public URL may carry outside its host. */
const URL_MAX_DIGITS = 8;

let zones: ReadonlySet<string> | null = null;

/** The IANA time-zone names this runtime knows (`Intl.supportedValuesOf`). */
function timeZones(): ReadonlySet<string> {
  if (zones === null) {
    let names: string[] = [];
    try {
      names = Intl.supportedValuesOf('timeZone');
    } catch {
      // A runtime without the list: no value is a time zone, so every one redacts.
    }
    zones = new Set(names);
  }
  return zones;
}

/** A real IANA time-zone name (an alias such as `Asia/Calcutta` too, when the runtime accepts it). */
function isTimeZone(value: string): boolean {
  if (timeZones().has(value)) return true;
  if (!/^[A-Z][A-Za-z_]+(?:\/[A-Z][A-Za-z0-9_+-]+){1,2}$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * An Accept-Language list: each entry a valid BCP-47 tag of language, optional script and optional
 * region (`en`, `en-US`, `zh-Hant-TW`), with an optional `q=` weight.
 */
function isLanguageList(value: string): boolean {
  return value.split(',').every((entry) => {
    const [tag, weight, ...rest] = entry.trim().split(';');
    if (tag === undefined || tag.length === 0 || tag.length > 12 || rest.length > 0) return false;
    if (weight !== undefined && !/^q=(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/.test(weight.trim())) {
      return false;
    }
    // language[-Script][-REGION] only: variants and extensions would let a letters token through.
    if (!/^[a-z]{2,3}(?:-[a-z]{4})?(?:-(?:[a-z]{2}|\d{3}))?$/i.test(tag)) return false;
    try {
      return Intl.getCanonicalLocales(tag).length === 1;
    } catch {
      return false;
    }
  });
}

/**
 * An http(s) URL with no user info and no query, whose every path and fragment segment is a
 * {@link URL_SEGMENT} and which carries at most {@link URL_MAX_DIGITS} digits outside its host.
 * A letters-only token as a path segment (`/reset/kqzvhxwpjtmrbnfd`) still passes: the known gap.
 */
function isPublicUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '' || url.search !== '') return false;
  if (!value.toLowerCase().startsWith(`${url.protocol}//${url.host}`)) return false;
  const segments = `${url.pathname}/${url.hash.replace(/^#/, '')}`
    .split(/[/\-_.]+/)
    .filter((s) => s.length > 0);
  if (!segments.every((s) => URL_SEGMENT.test(s))) return false;
  const digits = (s: string): number => (s.match(/\d/g) ?? []).length;
  return digits(value) - digits(url.host) <= URL_MAX_DIGITS;
}

/**
 * True when `value` is a known public form, never a secret: one of `identity` (the session's own
 * time zone, locale and languages, exactly), a {@link PUBLIC_NUMBER}, an ISO date, a real IANA
 * time zone, an Accept-Language list, or a public URL ({@link isPublicUrl}). Everything else of
 * {@link MIN_SEALED_VALUE_LENGTH} or more characters is redacted (deny by default).
 */
export function isPublicValue(value: string, identity: readonly string[] = []): boolean {
  if (identity.includes(value)) return true;
  return (
    PUBLIC_NUMBER.test(value) ||
    ISO_DATE.test(value) ||
    isTimeZone(value) ||
    isLanguageList(value) ||
    isPublicUrl(value)
  );
}

/**
 * True when a cookie or storage value could be a secret and is redacted: at least
 * {@link MIN_SEALED_VALUE_LENGTH} characters and not a public form ({@link isPublicValue}).
 */
export function couldBeSecret(value: string, identity: readonly string[] = []): boolean {
  return value.length >= MIN_SEALED_VALUE_LENGTH && !isPublicValue(value, identity);
}

/** `value` as it appears inside a JSON string (quotes, backslashes and control characters escaped). */
function jsonEscaped(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

/** `value` with all five HTML-special characters written as named entities. */
function htmlEscaped(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The named HTML entities a serializer writes (Chromium's `page.content()`, PHP, templating engines). */
const NAMED_ENTITIES: Readonly<Record<string, readonly string[]>> = {
  '&': ['&amp;'],
  '"': ['&quot;'],
  "'": ['&apos;'],
  '<': ['&lt;'],
  '>': ['&gt;'],
  '\u00a0': ['&nbsp;'],
  '/': ['&sol;'],
  '=': ['&equals;'],
};

/** An ASCII letter or digit: the only characters no encoding of a value rewrites. */
const PLAIN = /^[A-Za-z0-9]$/;

/** `form` in lower case and in upper case (the hex digits of an escape). */
function bothCases(form: string): readonly string[] {
  return [form.toLowerCase(), form.toUpperCase()];
}

/** The hex of each UTF-8 byte of the code point `char` (`null` for a lone surrogate). */
function utf8Bytes(char: string): readonly string[] | null {
  let encoded: string;
  try {
    encoded = encodeURIComponent(char);
  } catch {
    return null;
  }
  // `-_.!~*'()` stay as they are in `encodeURIComponent`, other encoders write them as `%XX`.
  if (encoded === char) return [(char.codePointAt(0) ?? 0).toString(16).padStart(2, '0')];
  return encoded.slice(1).split('%');
}

/** The one-layer encodings of the code point `char` (spec 13 §5.4: every escaped or encoded form). */
function baseForms(char: string): Set<string> {
  const forms = new Set<string>([char, jsonEscaped(char)]);
  if (char === '/') forms.add('\\/');
  // JSON and JS `\uXXXX` (a UTF-16 surrogate pair for an astral character), JS `\xXX`.
  let units = '';
  for (let i = 0; i < char.length; i += 1) {
    units += `\\u${char.charCodeAt(i).toString(16).padStart(4, '0')}`;
  }
  for (const form of bothCases(units)) forms.add(form.replace(/\\U/g, '\\u'));
  const cp = char.codePointAt(0) ?? 0;
  const hex = cp.toString(16);
  if (cp < 0x100) for (const h of bothCases(hex.padStart(2, '0'))) forms.add(`\\x${h}`);
  // Percent-encoding of the UTF-8 bytes, upper- or lower-case hex; `+` for a space (form encoding).
  const bytes = utf8Bytes(char);
  if (bytes !== null) for (const h of bothCases(bytes.join('%'))) forms.add(`%${h}`);
  if (char === ' ') forms.add('+');
  // HTML character references: named, decimal (also zero-padded: PHP's `&#039;`), hex.
  for (const named of NAMED_ENTITIES[char] ?? []) forms.add(named);
  forms.add(`&#${cp};`);
  if (cp < 100) forms.add(`&#${cp.toString().padStart(3, '0')};`);
  forms.add(`&#x${hex.toLowerCase()};`);
  forms.add(`&#x${hex.toUpperCase()};`);
  forms.add(`&#X${hex.toUpperCase()};`);
  return forms;
}

const charForms = new Map<string, readonly string[]>();

/**
 * Every form the code point `char` can take in a result, longest first: each one-layer encoding
 * ({@link baseForms}) as is, JSON-escaped once or twice (the JSON text block of a result; a YAML
 * `snapshot` inside JSON) and HTML-escaped (an encoded value inside an attribute). A value's
 * characters are matched independently, so a value whose `&` is escaped but whose `"` is not
 * (Chromium's text-node serializer) is matched too. ASCII letters and digits are matched only as
 * they are: an encoder that escapes them as well is not covered.
 */
function formsOf(char: string): readonly string[] {
  let forms = charForms.get(char);
  if (forms === undefined) {
    const all = new Set<string>();
    for (const base of baseForms(char)) {
      const once = jsonEscaped(base);
      for (const form of [base, once, jsonEscaped(once), htmlEscaped(base), htmlEscaped(once)]) {
        all.add(form);
      }
    }
    forms = [...all].sort((a, b) => b.length - a.length);
    charForms.set(char, forms);
  }
  return forms;
}

/**
 * Some whole forms of `value` in a result: as is, JSON-escaped (once and twice), URL-encoded (upper-
 * and lower-case hex), JSON with `\/`, HTML-escaped. {@link redactSealed} matches far more than these
 * (every per-character mix of the forms of {@link formsOf}); they are what it matches for a value
 * without an ASCII letter or digit, and what tests pin.
 */
export function sealedForms(value: string): readonly string[] {
  const once = jsonEscaped(value);
  let encoded = value;
  try {
    encoded = encodeURIComponent(value);
  } catch {
    // A lone surrogate cannot be URL-encoded; the other forms still apply.
  }
  return [
    ...new Set([
      value,
      once,
      jsonEscaped(once),
      once.replace(/\//g, '\\/'),
      encoded,
      encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()),
      htmlEscaped(value),
      jsonEscaped(htmlEscaped(value)),
    ]),
  ];
}

/**
 * The strings worth redacting for `values` (cookie and storage values): each value that could be a
 * secret ({@link couldBeSecret}, with the session's `identity` values public), once, longest first
 * so a value that contains another is replaced whole.
 */
export function sealedValues(
  values: Iterable<string>,
  identity: readonly string[] = [],
): readonly string[] {
  const kept = new Set<string>();
  for (const value of values) {
    if (couldBeSecret(value, identity)) kept.add(value);
  }
  return [...kept].sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * A value as a matcher: its runs of ASCII letters and digits (written the same in every form) and
 * its other code points (each matched by any of {@link formsOf}); `anchor` is the index of the
 * longest run, searched for literally, or -1 when the value has none.
 */
interface Matcher {
  readonly parts: readonly (readonly string[])[];
  readonly anchor: number;
  readonly forms: readonly string[];
}

function matcherOf(value: string): Matcher {
  const parts: (readonly string[])[] = [];
  let run = '';
  let anchor = -1;
  let longest = 0;
  const flush = (): void => {
    if (run.length === 0) return;
    if (run.length > longest) {
      longest = run.length;
      anchor = parts.length;
    }
    parts.push([run]);
    run = '';
  };
  for (const char of value) {
    if (PLAIN.test(char)) {
      run += char;
    } else {
      flush();
      parts.push(formsOf(char));
    }
  }
  flush();
  return { parts, anchor, forms: sealedForms(value) };
}

/**
 * The text positions reached from each of `from` by matching `parts` in order, forwards (`dir` 1)
 * or backwards (-1). A set of positions per step (not a backtracking regex), so a value of many
 * backslashes against a page of many backslashes stays linear in the value's length.
 */
function walk(
  text: string,
  from: number,
  parts: readonly (readonly string[])[],
  dir: 1 | -1,
): Set<number> {
  let at = new Set([from]);
  for (const forms of parts) {
    const next = new Set<number>();
    for (const p of at) {
      for (const form of forms) {
        const start = dir === 1 ? p : p - form.length;
        if (start >= 0 && text.startsWith(form, start))
          next.add(dir === 1 ? p + form.length : start);
      }
    }
    if (next.size === 0) return next;
    at = next;
  }
  return at;
}

/** `spans` sorted, overlapping or touching ones merged. */
function merged(spans: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [start, end] of spans.sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** The `[start, end)` spans of `text` that hold `m`'s value in some form, in order, merged. */
function spansOf(text: string, m: Matcher): [number, number][] {
  const spans: [number, number][] = [];
  if (m.anchor === -1) {
    // No letter or digit to anchor on: the whole forms only.
    for (const form of m.forms) {
      for (let i = text.indexOf(form); i !== -1; i = text.indexOf(form, i + form.length)) {
        spans.push([i, i + form.length]);
      }
    }
    return merged(spans);
  }
  const anchor = m.parts[m.anchor]?.[0] ?? '';
  const before = m.parts.slice(0, m.anchor).reverse();
  const after = m.parts.slice(m.anchor + 1);
  let i = text.indexOf(anchor);
  while (i !== -1) {
    const starts = walk(text, i, before, -1);
    const ends = starts.size === 0 ? starts : walk(text, i + anchor.length, after, 1);
    if (ends.size > 0) {
      const end = Math.max(...ends);
      spans.push([Math.min(...starts), end]);
      i = text.indexOf(anchor, end);
    } else {
      i = text.indexOf(anchor, i + 1);
    }
  }
  return merged(spans);
}

const matchers = new WeakMap<readonly string[], readonly Matcher[]>();

/**
 * Replaces every occurrence of each of `values` (from {@link sealedValues}) in `text` with
 * `[sealed]`, in any form: each character of the value as is or in any of its escaped or encoded
 * forms ({@link formsOf}), the ASCII letters and digits as they are. Values are taken longest first.
 */
export function redactSealed(text: string, values: readonly string[]): string {
  let compiled = matchers.get(values);
  if (compiled === undefined) {
    compiled = values.map(matcherOf);
    matchers.set(values, compiled);
  }
  let out = text;
  for (const m of compiled) {
    const spans = spansOf(out, m);
    if (spans.length === 0) continue;
    let next = '';
    let at = 0;
    for (const [start, end] of spans) {
      next += out.slice(at, start) + SEALED_MARK;
      at = end;
    }
    out = next + out.slice(at);
  }
  return out;
}
