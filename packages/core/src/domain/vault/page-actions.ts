/** @module domain/vault/page-actions — page-level helpers of the fill: fill-target gate (D-58) with its pinned element handles, form-action defence, best-effort clear, safe url read. */

import { checkOrigin } from './origin.ts';
import type { VaultField, VaultFillRequest, VaultPage } from './types.ts';

/**
 * Form-action mutation defence: the `action` of the form owning the password field, when a
 * concrete cross-origin http(s) URL, means the form was rewired to exfiltrate. No action,
 * same-page/relative/`javascript:` actions, or a page without `$eval` pass through.
 */
export async function formActionAllowed(
  page: VaultPage,
  passwordSelector: string,
  allowedOrigins: readonly string[],
): Promise<boolean> {
  if (typeof page.$eval !== 'function') return true;
  let action: string | null;
  try {
    action = await page.$eval(passwordSelector, (el) => {
      // Runs in the browser: no closures, no DOM types; walk the shape defensively.
      if (typeof el !== 'object' || el === null || !('form' in el)) return null;
      const form = el.form;
      if (typeof form !== 'object' || form === null || !('action' in form)) return null;
      return typeof form.action === 'string' ? form.action : null;
    });
  } catch {
    return true;
  }
  if (action === null || action.length === 0) return true;
  const check = checkOrigin(action, allowedOrigins);
  if (check.outcome === 'pass') return true;
  return check.reason === 'bad_scheme' || check.reason === 'no_host';
}

/** What the page and the browser report about one element a vault selector matched. */
export interface FieldFacts {
  /** An HTML `<input>` element (not a `textarea`, a `contenteditable` or anything else). */
  readonly input: boolean;
  /** The normalised `type` property (`''` when not an input). */
  readonly type: string;
  /** `:disabled`, including through a disabled `<fieldset>`. */
  readonly disabled: boolean;
  readonly readOnly: boolean;
  /** A non-empty box and not `visibility: hidden` (Playwright's notion of visible). */
  readonly visible: boolean;
  /**
   * The URL of the document the element lives in, as the browser tracks it (the element's owner
   * frame): the page's own URL for the main frame, the frame's URL for an element a frame-crossing
   * selector reached.
   */
  readonly url: string;
}

/** Why a selector is not an acceptable fill target. Audit detail only; the agent sees one reason. */
export type FillTargetProblem =
  | 'no_match'
  | 'multiple_matches'
  | 'not_password_input'
  | 'not_text_input'
  | 'disabled'
  | 'readonly'
  | 'hidden'
  | 'unverifiable'
  /** The page, or the element's document, is not on the entry's allowed origins. */
  | 'off_origin';

/** A refused fill target: which field (or the page itself) and why. */
export interface FillTargetRefusal {
  readonly field: 'username' | 'password' | 'page';
  readonly problem: FillTargetProblem;
  /** For `off_origin`: the origin of the offending document (audit detail `field_origin`). */
  readonly origin?: string;
}

/**
 * The gate's answer. `ok` carries the element each field resolved to, pinned: the broker types into
 * exactly these handles, so the value goes to the element that was checked and nowhere else. The
 * caller releases them ({@link releaseTargets}).
 */
export type FillTargetVerdict =
  | { readonly ok: false; readonly refusal: FillTargetRefusal }
  | { readonly ok: true; readonly password: VaultField; readonly username: VaultField | null };

/** `<input>` types that never take a typed username (D-58). */
const NON_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  'password',
  'hidden',
  'file',
  'checkbox',
  'radio',
  'submit',
  'button',
  'image',
  'reset',
]);

/** The in-page part of {@link FieldFacts}. */
type ElementFacts = Omit<FieldFacts, 'url'>;

/**
 * Runs inside the page against one matched element. Self-contained (Playwright serialises it):
 * no closures and no DOM types, so it walks the shape defensively like `formActionAllowed`.
 */
function describeElement(el: unknown): ElementFacts {
  const none = { input: false, type: '', disabled: false, readOnly: false, visible: false };
  if (typeof el !== 'object' || el === null) return none;
  const input =
    'localName' in el &&
    el.localName === 'input' &&
    'namespaceURI' in el &&
    el.namespaceURI === 'http://www.w3.org/1999/xhtml';
  const type = input && 'type' in el && typeof el.type === 'string' ? el.type.toLowerCase() : '';
  const disabled =
    ('disabled' in el && el.disabled === true) ||
    ('matches' in el && typeof el.matches === 'function' && el.matches(':disabled') === true);
  const readOnly = 'readOnly' in el && el.readOnly === true;
  let visible = false;
  if ('getBoundingClientRect' in el && typeof el.getBoundingClientRect === 'function') {
    const rect: unknown = el.getBoundingClientRect();
    visible =
      typeof rect === 'object' &&
      rect !== null &&
      'width' in rect &&
      'height' in rect &&
      typeof rect.width === 'number' &&
      typeof rect.height === 'number' &&
      rect.width > 0 &&
      rect.height > 0;
  }
  if (visible && 'checkVisibility' in el && typeof el.checkVisibility === 'function') {
    visible = el.checkVisibility({ visibilityProperty: true }) === true;
  }
  return { input, type, disabled, readOnly, visible };
}

function isElementFacts(value: unknown): value is ElementFacts {
  return (
    typeof value === 'object' &&
    value !== null &&
    'input' in value &&
    typeof value.input === 'boolean' &&
    'type' in value &&
    typeof value.type === 'string' &&
    'disabled' in value &&
    typeof value.disabled === 'boolean' &&
    'readOnly' in value &&
    typeof value.readOnly === 'boolean' &&
    'visible' in value &&
    typeof value.visible === 'boolean'
  );
}

/** One matched element: its pinned handle and its facts. */
export interface InspectedField {
  readonly field: VaultField;
  readonly facts: FieldFacts;
}

/** Disposes handles, best effort (a handle whose document is gone may reject). */
async function release(fields: readonly (VaultField | null)[]): Promise<void> {
  await Promise.all(fields.map((f) => f?.dispose().catch(() => undefined)));
}

/**
 * Resolves `selector` once and describes every match, or `null` when the page cannot answer (no
 * `$$`, a selector the engine rejects, a document that navigated or detached mid-inspection, a
 * malformed answer). Each element is read through its own handle; its document URL is read last,
 * from the browser, after the in-page read.
 */
export async function inspectTarget(
  page: VaultPage,
  selector: string,
): Promise<readonly InspectedField[] | null> {
  if (typeof page.$$ !== 'function') return null;
  let fields: readonly VaultField[];
  try {
    fields = await page.$$(selector);
  } catch {
    return null;
  }
  if (!Array.isArray(fields)) return null;
  const inspected: InspectedField[] = [];
  try {
    for (const field of fields) {
      const facts: unknown = await field.evaluate(describeElement);
      const frame = await field.ownerFrame();
      if (!isElementFacts(facts) || frame === null) throw new Error('uninspectable field');
      inspected.push({ field, facts: { ...facts, url: frame.url() } });
    }
  } catch {
    await release(fields);
    return null;
  }
  return inspected;
}

/** The password target must be exactly one visible, enabled, writable `<input type="password">`. */
export function passwordTargetProblem(facts: readonly FieldFacts[]): FillTargetProblem | null {
  const [only, ...rest] = facts;
  if (only === undefined) return 'no_match';
  if (rest.length > 0) return 'multiple_matches';
  if (!only.input || only.type !== 'password') return 'not_password_input';
  if (only.disabled) return 'disabled';
  if (only.readOnly) return 'readonly';
  if (!only.visible) return 'hidden';
  return null;
}

/** The username target must be exactly one `<input>` whose type takes typed text. */
export function usernameTargetProblem(facts: readonly FieldFacts[]): FillTargetProblem | null {
  const [only, ...rest] = facts;
  if (only === undefined) return 'no_match';
  if (rest.length > 0) return 'multiple_matches';
  if (!only.input || NON_TEXT_INPUT_TYPES.has(only.type)) return 'not_text_input';
  return null;
}

/**
 * The URL of the first matched element whose document is not on the entry's allowed origins, or
 * `null`. The origin gate (4) reads the page URL once, before the field wait and the confirm; a page
 * that navigated since, or a selector that crosses into a frame
 * (`iframe >> internal:control=enter-frame >> input`), would otherwise receive the credential on an
 * origin the binding never named.
 */
export function offOriginUrl(
  facts: readonly FieldFacts[],
  allowedOrigins: readonly string[],
): string | null {
  return facts.find((f) => checkOrigin(f.url, allowedOrigins).outcome !== 'pass')?.url ?? null;
}

/**
 * The origin of `url` for the audit row (`https://host:port`), never its path or query; the scheme
 * alone for a URL without an origin (`about:`, `data:`), `''` when it does not parse.
 */
export function auditOrigin(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.origin === 'null' ? parsed.protocol : parsed.origin;
  } catch {
    return '';
  }
}

/** Judges one field's matches: its kind problem first, then where it lives. */
function fieldRefusal(
  field: 'username' | 'password',
  matches: readonly InspectedField[],
  kindProblem: (facts: readonly FieldFacts[]) => FillTargetProblem | null,
  allowedOrigins: readonly string[],
): FillTargetRefusal | null {
  const facts = matches.map((m) => m.facts);
  const problem = kindProblem(facts);
  if (problem !== null) return { field, problem };
  const offOrigin = offOriginUrl(facts, allowedOrigins);
  return offOrigin === null
    ? null
    : { field, problem: 'off_origin', origin: auditOrigin(offOrigin) };
}

/**
 * How the username target is judged: `required` when a username is about to be typed;
 * `if_present` before the credential is fetched (whether the entry has a username is not known
 * yet, so a selector that matches nothing is left to the pre-entry check, which runs only when a
 * username will be typed); `skip` when only the password is about to be typed.
 */
export type UsernameTargetMode = 'required' | 'if_present' | 'skip';

/**
 * The fill-target gate (D-58, spec 13 T0e): the page must still be on an allowed origin, the
 * password selector must name exactly one password input and the username selector exactly one
 * text-like input, each in a document on an allowed origin, so the agent cannot direct the
 * credential into a field it can read back (a search box, a `textarea`, a `contenteditable`) or
 * onto another origin. Each selector is resolved once; an accepted verdict carries the handles it
 * checked, and the broker types into those handles, never into a fresh resolution of the selector.
 *
 * It FAILS CLOSED: a page that cannot be inspected (no `$$`, an evaluation error) refuses the
 * fill. `formActionAllowed` fails open on purpose and this gate must not: the form-action check
 * guards against the page rewiring its own form, after the origin gate has already vouched for
 * that page, so "could not tell" there leaves a fill the operator authorized; this gate guards
 * against the *agent's* selector, and the action it would let through is writing the secret into
 * an element the agent chose, so "could not tell" must mean "do not type".
 */
export async function checkFillTargets(
  page: VaultPage,
  request: Pick<VaultFillRequest, 'usernameSelector' | 'passwordSelector'>,
  username: UsernameTargetMode,
  allowedOrigins: readonly string[],
): Promise<FillTargetVerdict> {
  const pageUrl = safeUrl(page);
  if (checkOrigin(pageUrl, allowedOrigins).outcome !== 'pass') {
    return refuse({ field: 'page', problem: 'off_origin', origin: auditOrigin(pageUrl) });
  }
  const password = await inspectTarget(page, request.passwordSelector);
  if (password === null) return refuse({ field: 'password', problem: 'unverifiable' });
  const passwordRefusal = fieldRefusal('password', password, passwordTargetProblem, allowedOrigins);
  const pinned = password[0]?.field;
  if (passwordRefusal !== null || pinned === undefined) {
    await release(password.map((m) => m.field));
    return refuse(passwordRefusal ?? { field: 'password', problem: 'no_match' });
  }
  if (username === 'skip') return { ok: true, password: pinned, username: null };
  const user = await inspectTarget(page, request.usernameSelector);
  if (user === null) {
    await release([pinned]);
    return refuse({ field: 'username', problem: 'unverifiable' });
  }
  if (username === 'if_present' && user.length === 0) {
    return { ok: true, password: pinned, username: null };
  }
  const userRefusal = fieldRefusal('username', user, usernameTargetProblem, allowedOrigins);
  const pinnedUser = user[0]?.field;
  if (userRefusal !== null || pinnedUser === undefined) {
    await release([pinned, ...user.map((m) => m.field)]);
    return refuse(userRefusal ?? { field: 'username', problem: 'no_match' });
  }
  return { ok: true, password: pinned, username: pinnedUser };
}

function refuse(refusal: FillTargetRefusal): FillTargetVerdict {
  return { ok: false, refusal };
}

/** Releases the handles an accepted verdict pinned (best effort). */
export async function releaseTargets(verdict: FillTargetVerdict): Promise<void> {
  if (verdict.ok) await release([verdict.password, verdict.username]);
}

/** Best-effort clear of the filled inputs; the page may have navigated. */
export async function clearInputs(page: VaultPage, request: VaultFillRequest): Promise<void> {
  await page.fill(request.passwordSelector, '', { timeout: 1000 }).catch(() => undefined);
  await page.fill(request.usernameSelector, '', { timeout: 1000 }).catch(() => undefined);
}

/** `page.url()` or `''` when the page is gone. */
export function safeUrl(page: VaultPage): string {
  try {
    return page.url();
  } catch {
    return '';
  }
}
