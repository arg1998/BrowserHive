#!/usr/bin/env node
// @ts-check
/**
 * @module scripts/registry-sign — the site-pack registry's signing step (spec 13 §10.2, §10.7). It
 * runs in the `registry-signing` environment without installing dependencies (`node` and the
 * checked-out commit only), recomputes from the commit's `registry/` (archive included) every pack
 * file and the unsigned index the build job produced, refuses on any difference, checks the
 * published layout (D-81: verified against the pinned roots and the commit's online keys, its
 * version not below what `registry/state.json` and GitHub's copy of the last signature know and
 * within the fast-forward bound, issued within 15 days unless it is that last signature, its
 * published versions unchanged), and only then signs `index.json` with the online key from
 * `REGISTRY_ONLINE_KEY`. `resign` is the weekly re-sign (the TUF timestamp role, D-90), run without
 * approval in the `registry-timestamp` environment: it signs GitHub's copy of the last signature
 * again, changing only the index's `version`, `issued_at` and `expires`, and refuses anything else.
 * Commands:
 *
 *   sign  --artefact <dir> --out <dir> --previous <dir> [--last-signed <dir>] [--first-publish]
 *         [--allow-jump] [--checksums <file>]
 *   resign --out <dir> --previous <dir> --last-signed <dir> [--checksums <file>]
 *                                                           the last signature's content, fresh;
 *                                                           no other flag (see resignCommand)
 *   sign  --artefact <dir> --out <dir> --test-keys <dir>    pull-request previews: a throwaway root
 *                                                           and online key no release trusts
 *   fetch --url <base> --out <dir> [--packs]                download the published layout
 *   carry --from <dir> --out <dir> [--last-signed <dir>]    the registry a deploy that does not sign
 *                                                           ships: the live one if this commit stands
 *                                                           behind it, else GitHub's last signature,
 *                                                           else refuse (see carryCommand)
 *   pending --artefact <dir> --from <dir>                   prints whether the published layout
 *                                                           lags this commit's build (D76): a push
 *                                                           to main then asks for a signature
 *
 * Every command takes `--repo <dir>` (default: this script's repository).
 */
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalJson,
  collectRegistry,
  DAY_MS,
  fsReader,
  generateKey,
  INDEX_FAST_FORWARD,
  INDEX_LIFETIME_MS,
  INDEX_MAX_BYTES,
  instant,
  PACK_MAX_BYTES,
  privateKeyFromPkcs8,
  rawPublicKey,
  readRootKeys,
  readState,
  SECRET_PREFIX,
  sha256Hex,
  signatureFile,
  verifiedBy,
} from './registry-common.mjs';

const LAYOUT_FILES = ['keys.json', 'keys.json.sig', 'index.json', 'index.json.sig'];
const NOTHING_PUBLISHED = '.nothing-published';
const PACK_PATH_RE = /^packs\/[a-z0-9.-]{4,253}\/[0-9a-f]{64}\.json$/;

class Refused extends Error {}

/** @param {string} message @returns {never} */
function refuse(message) {
  throw new Refused(message);
}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, string | true>} */
  const flags = {};
  const [command, ...rest] = argv;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] ?? '';
    if (!arg.startsWith('--')) refuse(`unexpected argument ${arg}`);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) flags[arg.slice(2)] = true;
    else {
      flags[arg.slice(2)] = next;
      i += 1;
    }
  }
  return { command, flags };
}

/** @param {Record<string, string | true>} flags @param {string} name @returns {string} */
function required(flags, name) {
  const value = flags[name];
  if (typeof value !== 'string') refuse(`--${name} <value> is required`);
  return value;
}

/** Every file under `dir`, relative, POSIX. @param {string} dir @returns {string[]} */
function filesUnder(dir) {
  /** @type {string[]} */
  const out = [];
  const walk = (/** @type {string} */ at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(relative(dir, full).split('\\').join('/'));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

/** @param {string} dir */
function requireEmpty(dir) {
  if (existsSync(dir) && readdirSync(dir).length > 0) refuse(`${dir} is not empty`);
}

/** @param {string} path @param {string | Uint8Array} data */
function writeOut(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

/** @param {string} line */
function summary(line) {
  const file = process.env['GITHUB_STEP_SUMMARY'];
  if (file !== undefined && file !== '') appendFileSync(file, `${line}\n`);
}

/** @param {string} repo */
function rootsOf(repo) {
  const roots = readRootKeys(join(repo, 'registry', 'keys'));
  if (roots.placeholder) {
    refuse(
      'registry/keys/root-*.pub are placeholders: the key ceremony has not run (docs/contributing/registry.md)',
    );
  }
  if (roots.problems.length > 0) refuse(`registry/keys: ${roots.problems.join('; ')}`);
  if (roots.test)
    refuse('registry/keys holds a test root key; a published registry needs the real ones');
  if (roots.keys.length !== 2) refuse('registry/keys needs root-1.pub and root-2.pub');
  return new Map(roots.keys.map((k) => [k.key_id, k.public_key]));
}

/**
 * @typedef {{ version: number, expires: string, online: { key_id: string, public_key: string,
 *   not_after: string }[] }} KeysDoc
 * @typedef {{ version: number, issued_at: string, expires: string, packs: { id: string,
 *   versions: { v: number, sha256: string, size: number, path: string, min_client: string,
 *   max_client?: string }[] }[] }} IndexDoc
 */

/**
 * A layout file, refused unless it is a regular file (verification #99 N4: no symlink of an
 * unpacked artefact or a fetched folder is ever followed).
 *
 * @param {string} dir @param {string} name @param {string} what
 */
function readRegular(dir, name, what) {
  const path = join(dir, ...name.split('/'));
  if (!existsSync(path)) refuse(`${what} ${name} is missing`);
  if (!lstatSync(path).isFile()) refuse(`${what} ${name} is not a regular file`);
  return readFileSync(path);
}

/** @param {Buffer} bytes @param {string} what @returns {any} */
function jsonOf(bytes, what) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return refuse(`${what} is not JSON`);
  }
}

/** The commit's `registry/keys/keys.json`, verified against the roots. @param {string} repo */
function commitKeys(repo) {
  const roots = rootsOf(repo);
  const path = join(repo, 'registry', 'keys', 'keys.json');
  if (!existsSync(path))
    refuse('registry/keys/keys.json is missing: run registry-keys.mjs online-key');
  const bytes = readFileSync(path);
  const sig = existsSync(`${path}.sig`) ? readFileSync(`${path}.sig`, 'utf8') : '';
  if (verifiedBy(bytes, sig, roots) === null)
    refuse('registry/keys/keys.json: no root signature verifies');
  /** @type {KeysDoc} */
  const keys = jsonOf(bytes, 'registry/keys/keys.json');
  if (!Number.isSafeInteger(keys.version) || !Array.isArray(keys.online))
    refuse('registry/keys/keys.json: not a keys file');
  return { roots, bytes, sig, keys };
}

/** @param {string} repo */
function recordedVersion(repo) {
  const state = readState(fsReader(repo));
  if (state === null) refuse('registry/state.json is missing or malformed');
  return state.index_version;
}

/** A published index older than this may be a replayed old copy (14 days of life + a day). */
const STALE_MS = 15 * DAY_MS;
/** The most an owner's `index_jump` follows past the known floor (D89, verification #99 Low). */
const INDEX_JUMP_MAX = 1000;

/**
 * @typedef {{ keysBytes: Buffer, keys: KeysDoc, index: IndexDoc, signedBy: string,
 *   supersededSigner: boolean }} Published
 */

/**
 * A published layout in `dir` (the live site's, or GitHub's copy of the last signature), checked
 * as the signing and carry steps need it (review #97 M1, M4, R2): `keys.json` signed by a root and
 * not newer than the commit's, `index.json` signed by an online key **the commit's** `keys.json`
 * lists, or, with `allowSuperseded`, by one the published `keys.json` lists when the commit's
 * `keys.json` is newer (a rotation or an emergency revocation the commit carries), a safe-integer
 * version not below `floor` and within the fast-forward bound.
 *
 * @param {string} dir
 * @param {ReturnType<typeof commitKeys>} commit
 * @param {number} floor the highest index version known to be published
 * @param {{ allowSuperseded?: boolean, what?: string }} [options]
 * @returns {Published}
 */
function verifyPublished(dir, commit, floor, options = {}) {
  const what = options.what ?? 'the published';
  const read = (/** @type {string} */ name) => readRegular(dir, name, what);
  const keysBytes = read('keys.json');
  if (verifiedBy(keysBytes, read('keys.json.sig').toString('utf8'), commit.roots) === null) {
    refuse(`${what} keys.json: no root signature verifies`);
  }
  /** @type {KeysDoc} */
  const keys = jsonOf(keysBytes, `${what} keys.json`);
  if (
    !Number.isSafeInteger(keys.version) ||
    !Array.isArray(keys.online) ||
    keys.version > commit.keys.version
  ) {
    refuse(`${what} keys.json is version ${keys.version}, this commit's ${commit.keys.version}`);
  }
  const indexBytes = read('index.json');
  if (indexBytes.byteLength > INDEX_MAX_BYTES) refuse(`${what} index.json is too large`);
  const indexSig = read('index.json.sig').toString('utf8');
  const current = new Map(commit.keys.online.map((k) => [k.key_id, k.public_key]));
  let signedBy = verifiedBy(indexBytes, indexSig, current);
  let supersededSigner = false;
  if (signedBy === null && options.allowSuperseded === true && keys.version < commit.keys.version) {
    const older = new Map(keys.online.map((k) => [k.key_id, k.public_key]));
    signedBy = verifiedBy(indexBytes, indexSig, older);
    supersededSigner = signedBy !== null;
  }
  if (signedBy === null) {
    refuse(
      `${what} index.json is signed by no online key this commit's keys.json lists (a revoked key, or not ours): see docs/contributing/registry.md "If the published registry cannot be verified"`,
    );
  }
  /** @type {IndexDoc} */
  const index = jsonOf(indexBytes, `${what} index.json`);
  if (!Number.isSafeInteger(index.version) || index.version < 1 || !Array.isArray(index.packs)) {
    refuse(`${what} index.json has no valid version`);
  }
  // A superseded (revoked) signer's number is not trusted at all: the caller ignores it (N3).
  if (supersededSigner) return { keysBytes, keys, index, signedBy, supersededSigner };
  if (index.version < floor) {
    refuse(
      `${what} index.json is version ${index.version}, below version ${floor} known to be published (a rollback)`,
    );
  }
  if (index.version > floor + INDEX_FAST_FORWARD) {
    refuse(
      `${what} index.json is version ${index.version}, more than ${INDEX_FAST_FORWARD} above version ${floor} known to be published (a fast-forward)`,
    );
  }
  return { keysBytes, keys, index, signedBy, supersededSigner };
}

/**
 * GitHub's copy of the last signature (the `registry-signed` artefact of the newest run on
 * `main`, downloaded by the workflow; review #97 M1): the floor the live site cannot lower.
 * `null` when `dir` holds none. Its chain must verify under the commit's roots.
 *
 * @param {string | true | undefined} dir
 * @param {ReturnType<typeof commitKeys>} commit
 */
function lastSignedOf(dir, commit) {
  if (typeof dir !== 'string' || !existsSync(join(resolve(dir), 'index.json'))) return null;
  const read = (/** @type {string} */ name) => readRegular(resolve(dir), name, 'the last signed');
  const keysBytes = read('keys.json');
  if (verifiedBy(keysBytes, read('keys.json.sig').toString('utf8'), commit.roots) === null) {
    refuse('the last signed layout (GitHub artefact): no root signature verifies');
  }
  /** @type {KeysDoc} */
  const keys = jsonOf(keysBytes, 'the last signed keys.json');
  const online = new Map((keys.online ?? []).map((k) => [k.key_id, k.public_key]));
  const indexBytes = read('index.json');
  const signedBy = verifiedBy(indexBytes, read('index.json.sig').toString('utf8'), online);
  if (signedBy === null)
    refuse('the last signed layout (GitHub artefact): its index does not verify');
  /** @type {IndexDoc} */
  const index = jsonOf(indexBytes, 'the last signed index.json');
  if (!Number.isSafeInteger(index.version) || index.version < 1)
    refuse('the last signed index.json has no valid version');
  return { dir: resolve(dir), keysBytes, keys, index, signedBy };
}

/** A published version may never change (M3): same sha, size and client range. @param {IndexDoc} live @param {import('./registry-common.mjs').UnsignedIndex} next */
function requireUnchangedVersions(live, next) {
  const now = new Map(next.packs.flatMap((p) => p.versions.map((v) => [`${p.id} v${v.v}`, v])));
  for (const pack of live.packs) {
    for (const was of pack.versions ?? []) {
      const is = now.get(`${pack.id} v${was.v}`);
      if (is === undefined) continue;
      if (
        is.sha256 !== was.sha256 ||
        is.size !== was.size ||
        is.min_client !== was.min_client ||
        is.max_client !== was.max_client
      ) {
        refuse(
          `${pack.id} v${was.v} is published with other content; a published version never changes`,
        );
      }
    }
  }
}

/** Every listed pack file of `dir` against its index entry. @param {string} dir @param {IndexDoc} index */
function verifyPackFiles(dir, index) {
  /** @type {string[]} */
  const paths = [];
  for (const pack of index.packs) {
    for (const entry of pack.versions) {
      if (
        !PACK_PATH_RE.test(entry.path) ||
        entry.path !== `packs/${pack.id}/${entry.sha256}.json`
      ) {
        refuse(`the published index.json: bad path ${entry.path}`);
      }
      const file = join(dir, entry.path);
      if (!existsSync(file)) refuse(`the published ${entry.path} is missing`);
      const bytes = readFileSync(file);
      if (bytes.byteLength !== entry.size || sha256Hex(bytes) !== entry.sha256) {
        refuse(`the published ${entry.path}: size or SHA-256 differs from the index`);
      }
      paths.push(entry.path);
    }
  }
  return paths;
}

/** The online key from `REGISTRY_ONLINE_KEY` (`bhreg1.<key id>.<base64 PKCS#8>`), removed from the environment once read. */
function onlineKeyFromEnv() {
  const value = (process.env['REGISTRY_ONLINE_KEY'] ?? '').trim();
  delete process.env['REGISTRY_ONLINE_KEY'];
  if (value === '')
    refuse(
      'REGISTRY_ONLINE_KEY is not set (the registry-signing and registry-timestamp environment secret)',
    );
  const [prefix, keyId, b64] = value.split('.');
  if (prefix !== SECRET_PREFIX || keyId === undefined || b64 === undefined) {
    refuse('REGISTRY_ONLINE_KEY is not a value written by registry-keys.mjs online-key');
  }
  const privateKey = privateKeyFromPkcs8(Buffer.from(b64, 'base64'));
  return { privateKey, publicKey: rawPublicKey(privateKey), keyId };
}

/**
 * Diffs the build job's artefact against what the commit yields, file by file.
 *
 * @param {string} repo
 * @param {string} artefact
 */
function checkArtefact(repo, artefact) {
  const expected = collectRegistry(fsReader(repo));
  if (expected.problems.length > 0) refuse(`registry/: ${expected.problems.join('; ')}`);
  const indexText = canonicalJson(expected.index);
  const artefactIndex = join(artefact, 'index.json');
  if (!existsSync(artefactIndex) || readFileSync(artefactIndex, 'utf8') !== indexText) {
    refuse('the artefact index.json differs from the one this commit yields');
  }
  const keyFiles = ['keys.json', 'keys.json.sig'].filter((f) =>
    existsSync(join(repo, 'registry', 'keys', f)),
  );
  const allowed = new Set(['index.json', ...keyFiles, ...expected.files.keys()]);
  for (const file of filesUnder(artefact)) {
    if (!allowed.has(file)) refuse(`the artefact holds ${file}, which this commit does not yield`);
  }
  for (const [path, bytes] of expected.files) {
    const file = join(artefact, path);
    if (!existsSync(file) || !readFileSync(file).equals(bytes)) {
      refuse(`the artefact ${path} differs from registry/archive at this commit`);
    }
  }
  for (const name of keyFiles) {
    if (
      !readFileSync(join(artefact, name)).equals(readFileSync(join(repo, 'registry', 'keys', name)))
    ) {
      refuse(`the artefact ${name} differs from registry/keys/${name}`);
    }
  }
  return expected;
}

/**
 * The online key from `REGISTRY_ONLINE_KEY`, checked against the commit's `keys.json`: listed, and
 * neither it nor `keys.json` about to expire (a warning before, a refusal one day before).
 *
 * @param {ReturnType<typeof commitKeys>} commit @param {number} now
 */
function onlineSigner(commit, now) {
  const expires = Date.parse(commit.keys.expires);
  if (!(expires > now + DAY_MS))
    refuse(`keys.json expires ${commit.keys.expires}: re-sign it (registry-keys.mjs sign-keys)`);
  if (expires < now + 21 * DAY_MS)
    console.warn(`::warning::keys.json expires ${commit.keys.expires}; re-sign it soon`);
  const online = onlineKeyFromEnv();
  const listed = commit.keys.online.find((k) => k.key_id === online.keyId);
  if (listed === undefined || listed.public_key !== online.publicKey) {
    refuse(`the online key ${online.keyId} is not listed in keys.json`);
  }
  const notAfter = Date.parse(listed.not_after);
  if (!(notAfter > now + DAY_MS))
    refuse(`the online key is valid until ${listed.not_after}: rotate it`);
  if (notAfter < now + 14 * DAY_MS)
    console.warn(`::warning::the online key is valid until ${listed.not_after}; rotate it`);
  return { online, notAfter };
}

/** 14 days after `now`, never past the online key's `not_after`. @param {number} now @param {number} notAfter */
function indexExpiry(now, notAfter) {
  return instant(Math.min(now + INDEX_LIFETIME_MS, notAfter - 1000));
}

/**
 * Signs `index` with the online key, checks the signature, and writes the layout to `out` (and
 * the checksums file the attestation reads, when `--checksums` names one).
 *
 * @param {string} out
 * @param {Record<string, string | true>} flags
 * @param {{ keysBytes: Buffer, keysSig: string | Buffer, index: object,
 *   online: { privateKey: import('node:crypto').KeyObject, publicKey: string, keyId: string },
 *   files: Map<string, Buffer> }} layout
 */
function writeSigned(out, flags, layout) {
  const indexBytes = Buffer.from(canonicalJson(layout.index));
  if (indexBytes.byteLength > INDEX_MAX_BYTES)
    refuse(`index.json is ${indexBytes.byteLength} bytes`);
  const indexSig = signatureFile(indexBytes, [layout.online]);
  if (
    verifiedBy(indexBytes, indexSig, new Map([[layout.online.keyId, layout.online.publicKey]])) ===
    null
  ) {
    refuse('the new signature does not verify');
  }
  writeOut(join(out, 'keys.json'), layout.keysBytes);
  writeOut(join(out, 'keys.json.sig'), layout.keysSig);
  writeOut(join(out, 'index.json'), indexBytes);
  writeOut(join(out, 'index.json.sig'), indexSig);
  for (const [path, bytes] of layout.files) writeOut(join(out, path), bytes);
  const checksums = flags['checksums'];
  if (typeof checksums === 'string') {
    const lines = filesUnder(out).map((f) => `${sha256Hex(readFileSync(join(out, f)))}  ${f}`);
    writeOut(resolve(checksums), `${lines.join('\n')}\n`);
  }
}

/** @param {Record<string, string | true>} flags @param {string} repo */
function signCommand(flags, repo) {
  const artefact = resolve(required(flags, 'artefact'));
  const out = resolve(required(flags, 'out'));
  requireEmpty(out);
  const expected = checkArtefact(repo, artefact);
  const now = Date.now();
  const testDir = flags['test-keys'];
  /** @type {{ keysBytes: Buffer, keysSig: string, online: { privateKey: import('node:crypto').KeyObject, publicKey: string, keyId: string }, notAfter: number, version: number }} */
  let chain;
  if (typeof testDir === 'string') {
    const root = generateKey();
    const online = generateKey();
    const notAfter = now + 7 * DAY_MS;
    const keys = {
      schema: 1,
      version: 1,
      expires: instant(now + 7 * DAY_MS),
      online: [
        { key_id: online.keyId, public_key: online.publicKey, not_after: instant(notAfter) },
      ],
    };
    const keysBytes = Buffer.from(canonicalJson(keys));
    writeOut(
      join(resolve(testDir), 'test-root.pub'),
      canonicalJson({
        schema: 1,
        role: 'root',
        slot: 1,
        key_id: root.keyId,
        public_key: root.publicKey,
        test: true,
        note: 'A throwaway test root of a pull-request preview. No release trusts it.',
      }),
    );
    chain = { keysBytes, keysSig: signatureFile(keysBytes, [root]), online, notAfter, version: 1 };
  } else {
    const commit = commitKeys(repo);
    const { online, notAfter } = onlineSigner(commit, now);
    const recorded = recordedVersion(repo);
    const last = lastSignedOf(flags['last-signed'], commit);
    const floor = Math.max(recorded, last?.index.version ?? 0);
    if (last !== null) requireUnchangedVersions(last.index, expected.index);
    const previous = resolve(required(flags, 'previous'));
    const present = LAYOUT_FILES.filter((f) => existsSync(join(previous, f)));
    let version;
    if (present.length === LAYOUT_FILES.length) {
      const published = verifyPublished(previous, commit, floor, { allowSuperseded: true });
      if (published.supersededSigner) {
        // The live index was signed by a key the commit's newer keys.json dropped (a rotation or an
        // emergency revocation): its version is not trusted, the counter goes on from the floor.
        console.warn(
          `::warning::the published index is signed by ${published.signedBy}, which this commit's keys.json no longer lists (a rotation or revocation); it is replaced now, as version ${floor + 1}`,
        );
        version = floor + 1;
      } else {
        // An old, validly signed copy must not set the counter back (review #97 M1).
        const live = published.index.version;
        const issued = Date.parse(published.index.issued_at);
        const confirmed = live === recorded || live === last?.index.version;
        if (!(issued > now - STALE_MS) && !confirmed) {
          refuse(
            `the published index.json (version ${live}) was issued ${published.index.issued_at}, more than 15 days ago, and is not the last signature GitHub or registry/state.json knows: it may be an old copy. If it really is the latest, record ${live} in registry/state.json and run again`,
          );
        }
        requireUnchangedVersions(published.index, expected.index);
        // Never more than one step past what is known (verification #99 N3); a larger gap needs
        // the owner's explicit index_jump, and stays inside every client's fast-forward bound.
        if (live > floor && flags['allow-jump'] !== true) {
          refuse(
            `the published index.json is version ${live}, above version ${floor}, the highest registry/state.json or GitHub's last signature knows: if ${live} is genuine, record it in registry/state.json, or run the website workflow with index_jump`,
          );
        }
        // Even with index_jump, at most INDEX_JUMP_MAX past the floor (D89): an install whose
        // stored floor is below CI's still accepts the next index inside its fast-forward bound.
        if (live > floor + INDEX_JUMP_MAX) {
          refuse(
            `the published index.json is version ${live}, more than ${INDEX_JUMP_MAX} above version ${floor}, the highest registry/state.json or GitHub's last signature knows; index_jump follows at most ${INDEX_JUMP_MAX}: record the genuine version in registry/state.json first`,
          );
        }
        if (live + 1 > floor + INDEX_FAST_FORWARD - 1) {
          refuse(`the published index.json is version ${live}, too far above ${floor} to follow`);
        }
        version = Math.max(live, floor) + 1;
      }
    } else if (present.length === 0 && flags['first-publish'] === true) {
      console.warn(`::warning::nothing is published; publishing as version ${floor + 1}`);
      version = floor + 1;
    } else if (present.length === 0) {
      refuse(
        `nothing is published${floor > 0 ? `, but version ${floor} is known to be published (registry/state.json or GitHub's last signature): the site lost its registry; restore it, or re-publish deliberately with first_publish` : ' yet: run the website workflow with first_publish for the first publication'}`,
      );
    } else {
      refuse(`the site publishes only ${present.join(', ')}`);
    }
    chain = { keysBytes: commit.bytes, keysSig: commit.sig, online, notAfter, version };
  }
  const index = {
    schema: 1,
    version: chain.version,
    issued_at: instant(now),
    expires: indexExpiry(now, chain.notAfter),
    packs: expected.index.packs,
  };
  writeSigned(out, flags, {
    keysBytes: chain.keysBytes,
    keysSig: chain.keysSig,
    index,
    online: chain.online,
    files: expected.files,
  });
  const versions = expected.index.packs.reduce((n, p) => n + p.versions.length, 0);
  const mode =
    typeof testDir === 'string' ? 'a throwaway test key' : `online key ${chain.online.keyId}`;
  const line = `Signed index.json version ${index.version} (${expected.index.packs.length} packs, ${versions} versions) with ${mode}; expires ${index.expires}.`;
  console.log(line);
  summary(
    `### Site-pack registry\n\n${line}${typeof testDir === 'string' ? '' : ` Record it: set \`index_version\` in registry/state.json to ${index.version} in a later pull request.`}`,
  );
}

/** The flags `resign` takes; any other (an artefact, first_publish, index_jump, test keys) is refused. */
const RESIGN_FLAGS = new Set(['out', 'previous', 'last-signed', 'checksums', 'repo']);
/** The only index fields a re-sign changes (the TUF timestamp role, D-90). */
const RESIGN_FIELDS = new Set(['version', 'issued_at', 'expires']);
const APPROVED_PATH =
  "content, key and version changes go through the website workflow with sign (the owner's approval)";

/**
 * The new index of a re-sign against the last signed one: the same fields, each unchanged but
 * `version` (one more), `issued_at` (not earlier; instants are to the second) and `expires` (at
 * most 14 days after it). The check the mode rests on, made on the exact objects that are signed.
 *
 * @param {Record<string, unknown>} was @param {Record<string, unknown>} next
 */
function requireOnlyFreshness(was, next) {
  const names = new Set([...Object.keys(was), ...Object.keys(next)]);
  for (const name of names) {
    if (RESIGN_FIELDS.has(name)) continue;
    if (
      !(name in was) ||
      !(name in next) ||
      canonicalJson(was[name]) !== canonicalJson(next[name])
    ) {
      refuse(`a re-sign would change the index's ${name}; ${APPROVED_PATH}`);
    }
  }
  const issued = Date.parse(String(next['issued_at']));
  if (
    next['version'] !== Number(was['version']) + 1 ||
    !(issued >= Date.parse(String(was['issued_at']))) ||
    !(Date.parse(String(next['expires'])) > issued) ||
    Date.parse(String(next['expires'])) - issued > INDEX_LIFETIME_MS
  ) {
    refuse(
      'a re-sign takes the next version, an issued_at not before the last one and at most 14 days of life',
    );
  }
}

/**
 * The weekly re-sign (spec 13 §10.7, D-90): GitHub's copy of the last signature, signed again with
 * a new `version`, `issued_at` and `expires` and nothing else, in the `registry-timestamp`
 * environment, which has no reviewer. It refuses, so the owner's approved path is the only way to
 * change what is published, unless:
 * - GitHub's copy of the last signature (`--last-signed`) exists and verifies under the pinned roots;
 * - its `keys.json` and `keys.json.sig` are this commit's `registry/keys/` files, byte for byte (no
 *   key change rides on a re-sign);
 * - the site serves exactly that signature, all four files byte for byte (`--previous`), so nothing
 *   signed outside GitHub's record is followed and the counter goes on from it;
 * - that index verifies under an online key the commit lists and is not below `registry/state.json`;
 * - every listed pack file of the last signature matches its size and SHA-256;
 * - the online key in `REGISTRY_ONLINE_KEY` is listed and valid (as for `sign`).
 * The new index is the last one's fields with only those three changed (`requireOnlyFreshness`),
 * and the output holds the last signature's own key and pack files. When the commit's `registry/`
 * yields other content, that content waits for the owner's approval: the run warns and re-signs the
 * last signed content.
 *
 * @param {Record<string, string | true>} flags @param {string} repo
 */
function resignCommand(flags, repo) {
  for (const name of Object.keys(flags)) {
    if (!RESIGN_FLAGS.has(name)) {
      refuse(
        `resign takes no --${name}: it re-signs the last signed content only; ${APPROVED_PATH}`,
      );
    }
  }
  const out = resolve(required(flags, 'out'));
  requireEmpty(out);
  const previous = resolve(required(flags, 'previous'));
  const lastDir = required(flags, 'last-signed');
  const commit = commitKeys(repo);
  const last = lastSignedOf(lastDir, commit);
  if (last === null) {
    refuse(
      `GitHub's copy of the last signature is not in ${lastDir}: a re-sign only refreshes it; ${APPROVED_PATH}`,
    );
  }
  const keysDir = join(repo, 'registry', 'keys');
  for (const name of ['keys.json', 'keys.json.sig']) {
    if (!readRegular(last.dir, name, 'the last signed').equals(readFileSync(join(keysDir, name)))) {
      refuse(
        `the last signed ${name} is not this commit's registry/keys/${name}; ${APPROVED_PATH}`,
      );
    }
  }
  if (existsSync(join(previous, NOTHING_PUBLISHED))) {
    refuse(`the site serves no registry; ${APPROVED_PATH}`);
  }
  for (const name of LAYOUT_FILES) {
    const live = readRegular(previous, name, 'the published');
    if (!live.equals(readRegular(last.dir, name, 'the last signed'))) {
      refuse(
        `the published ${name} is not GitHub's copy of the last signature (version ${last.index.version}); ${APPROVED_PATH}`,
      );
    }
  }
  const floor = Math.max(recordedVersion(repo), last.index.version);
  // The live layout is the last signature, so this checks it against the commit's online keys
  // and registry/state.json (a version below the recorded one is refused as a rollback).
  verifyPublished(previous, commit, floor);
  /** @type {Map<string, Buffer>} */
  const files = new Map();
  for (const path of verifyPackFiles(last.dir, last.index)) {
    files.set(path, readRegular(last.dir, path, 'the last signed'));
  }
  const now = Date.now();
  const { online, notAfter } = onlineSigner(commit, now);
  /** @type {Record<string, unknown>} */
  const was = jsonOf(readRegular(last.dir, 'index.json', 'the last signed'), 'index.json');
  const index = {
    ...was,
    version: last.index.version + 1,
    issued_at: instant(now),
    expires: indexExpiry(now, notAfter),
  };
  requireOnlyFreshness(was, index);
  const built = collectRegistry(fsReader(repo));
  const waiting =
    built.problems.length > 0 || canonicalJson(built.index.packs) !== canonicalJson(was['packs']);
  writeSigned(out, flags, {
    keysBytes: readFileSync(join(keysDir, 'keys.json')),
    keysSig: readFileSync(join(keysDir, 'keys.json.sig')),
    index,
    online,
    files,
  });
  const line = `Re-signed index.json version ${last.index.version} as version ${index.version} (the same ${last.index.packs.length} packs, ${files.size} versions) with online key ${online.keyId}; expires ${index.expires}.`;
  console.log(line);
  const pending =
    'registry/ at this commit yields other content than the last signature: it is not published until the owner approves a signing run (the website workflow with sign); this run re-signed the last signed content';
  if (waiting) console.warn(`::warning::${pending}`);
  summary(`### Site-pack registry\n\n${line}${waiting ? `\n\n**${pending}.**` : ''}`);
}

/** @param {string} url @param {number} max @returns {Promise<Buffer | null>} */
async function get(url, max) {
  const response = await fetch(url, {
    headers: { 'user-agent': 'BrowserHive registry publishing' },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return null;
  if (response.status !== 200) refuse(`${url} answered ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  if (body.byteLength > max) refuse(`${url} is larger than ${max} bytes`);
  return body;
}

/** @param {Record<string, string | true>} flags */
async function fetchCommand(flags) {
  const base = required(flags, 'url');
  if (!base.startsWith('https://') || !base.endsWith('/'))
    refuse('--url must be https:// and end with /');
  const out = resolve(required(flags, 'out'));
  requireEmpty(out);
  mkdirSync(out, { recursive: true });
  const found = [];
  for (const name of LAYOUT_FILES) {
    const body = await get(new URL(name, base).href, INDEX_MAX_BYTES);
    if (body !== null) {
      writeOut(join(out, name), body);
      found.push(name);
    }
  }
  if (found.length === 0) {
    // Every file answered 404: the site serves no registry (as opposed to a fetch that failed).
    writeOut(join(out, NOTHING_PUBLISHED), `${base}\n`);
    console.log(`nothing is published at ${base} yet`);
    return;
  }
  if (found.length !== LAYOUT_FILES.length) refuse(`${base} publishes only ${found.join(', ')}`);
  if (flags['packs'] !== true) return;
  const index = jsonOf(readFileSync(join(out, 'index.json')), 'index.json');
  for (const pack of index.packs ?? []) {
    for (const entry of pack.versions ?? []) {
      if (typeof entry.path !== 'string' || !PACK_PATH_RE.test(entry.path))
        refuse(`bad path ${entry.path}`);
      const body = await get(new URL(entry.path, base).href, PACK_MAX_BYTES);
      if (body === null) refuse(`${entry.path} is listed but not published`);
      writeOut(join(out, entry.path), body);
    }
  }
  console.log(`fetched the layout published at ${base}`);
}

/** Copies a verified layout to `out`. @param {string} from @param {string} out @param {IndexDoc} index */
function copyLayout(from, out, index) {
  const packFiles = verifyPackFiles(from, index);
  for (const name of [...LAYOUT_FILES, ...packFiles])
    writeOut(join(out, name), readFileSync(join(from, name)));
}

/**
 * The registry a website deploy that does not sign ships (review #97 M4, R1), the first of:
 * 1. the live layout, when it is exactly this commit's (its `keys.json` byte for byte, a still
 *    valid online key of it): carried;
 * 2. the live layout, when it verifies with an online key the commit's `keys.json` still lists
 *    (an expired key, or a rotation whose re-sign is still waiting): kept as deployed, with a
 *    warning that a re-sign is needed;
 * 3. GitHub's copy of the last signature, when the site's copy cannot be fetched or verified and
 *    it verifies the same way: re-deployed;
 * 4. nothing, only when the site serves no registry and GitHub holds no signature.
 * Anything else refuses, and the deploy fails rather than ship the site without its registry or
 * with a layout the commit revoked.
 *
 * @param {Record<string, string | true>} flags @param {string} repo
 */
function carryCommand(flags, repo) {
  const from = resolve(required(flags, 'from'));
  const out = resolve(required(flags, 'out'));
  requireEmpty(out);
  const fetched = LAYOUT_FILES.every((f) => existsSync(join(from, f)));
  const nothing = existsSync(join(from, NOTHING_PUBLISHED));
  if (!fetched && nothing && flags['last-signed'] === undefined) {
    console.log('nothing is published yet; the site deploys without a registry');
    return;
  }
  // Before the key ceremony nothing can be published or trusted (verification #99 N2).
  if (readRootKeys(join(repo, 'registry', 'keys')).placeholder) {
    if (fetched)
      refuse("the site publishes a registry, but this commit's root keys are placeholders");
    console.log(
      'the key ceremony has not run (placeholder root keys): the site deploys without a registry',
    );
    return;
  }
  const commit = commitKeys(repo);
  /** @type {string[]} */
  const reasons = [];
  /** @type {ReturnType<typeof lastSignedOf>} */
  let last = null;
  try {
    last = lastSignedOf(flags['last-signed'], commit);
  } catch (error) {
    // An unverifiable artefact is ignored here (it never stops every deploy); signing refuses it.
    if (!(error instanceof Refused)) throw error;
    console.warn(`::warning::GitHub's copy of the last signature is ignored: ${error.message}`);
  }
  const floor = Math.max(recordedVersion(repo), last?.index.version ?? 0);
  if (fetched) {
    try {
      const live = verifyPublished(from, commit, floor);
      const signer = commit.keys.online.find((k) => k.key_id === live.signedBy);
      const current =
        live.keysBytes.equals(commit.bytes) &&
        signer !== undefined &&
        Date.parse(signer.not_after) > Date.now();
      copyLayout(from, out, live.index);
      if (current) {
        console.log(
          `carried index.json version ${live.index.version} over (expires ${live.index.expires})`,
        );
        summary(
          `### Site-pack registry\n\nCarried the published index.json version ${live.index.version} over unchanged (expires ${live.index.expires}).`,
        );
      } else {
        console.warn(
          `::warning::kept the published registry (index.json version ${live.index.version}) as deployed; it is not this commit's current signature: re-sign (run the website workflow with sign)`,
        );
        summary(
          `### Site-pack registry\n\nKept the published index.json version ${live.index.version} as deployed. **A re-sign is needed** (its keys.json or online key is not this commit's current one).`,
        );
      }
      if (Date.parse(live.index.expires) < Date.now() + 3 * DAY_MS) {
        console.warn(
          `::warning::the published index.json expires ${live.index.expires}; approve a re-sign (registry-resign)`,
        );
      }
      return;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      reasons.push(`the live layout: ${error.message}`);
    }
  } else if (!nothing) {
    reasons.push('the live layout could not be fetched');
  }
  if (last !== null) {
    try {
      verifyPublished(last.dir, commit, floor, { what: 'the last signed' });
      copyLayout(last.dir, out, last.index);
      console.warn(
        `::warning::re-deployed GitHub's copy of the last signature (index.json version ${last.index.version}): ${reasons.join('; ') || 'the site serves no registry'}`,
      );
      summary(
        `### Site-pack registry\n\nRe-deployed the last signed index.json version ${last.index.version} from GitHub (${reasons.join('; ') || 'the site served none'}).`,
      );
      return;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      reasons.push(`GitHub's last signature: ${error.message}`);
    }
  }
  if (!fetched && nothing && last === null) {
    console.log('nothing is published yet; the site deploys without a registry');
    return;
  }
  refuse(
    `no registry can be deployed unchanged, so the deploy stops (the site keeps what it serves): ${reasons.join('; ')}. Re-sign: run the website workflow with sign`,
  );
}

/**
 * Whether a push to `main` must ask for a signature although `registry/` did not change in it
 * (review #97 L1, D76): a registry merge whose signing run was rejected, cancelled or timed out
 * would otherwise stay unsigned until the weekly re-sign. Prints `true` when the published index
 * lists other packs or versions than this commit's build, or the published `keys.json` is not the
 * commit's (a rotation still to sign); `false` when they match, when nothing is published (the
 * first publication is a manual run with first_publish) or when the live layout could not be
 * fetched whole (a signing run would stop at the same fetch). Only a decision to request the
 * owner's approval: nothing is verified or trusted here, the signing job checks everything.
 *
 * @param {Record<string, string | true>} flags @param {string} repo
 */
function pendingCommand(flags, repo) {
  const artefact = resolve(required(flags, 'artefact'));
  const from = resolve(required(flags, 'from'));
  /** @param {boolean} value @param {string} why */
  const answer = (value, why) => {
    console.error(`registry-sign pending: ${why}`);
    console.log(String(value));
  };
  if (existsSync(join(from, NOTHING_PUBLISHED))) return answer(false, 'nothing is published yet');
  if (!LAYOUT_FILES.every((f) => existsSync(join(from, f))))
    return answer(false, 'the published layout could not be fetched whole');
  /** @param {string} dir @param {string} what */
  const packsOf = (dir, what) => {
    try {
      return canonicalJson(jsonOf(readFileSync(join(dir, 'index.json')), what).packs ?? null);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return null;
    }
  };
  const built = packsOf(artefact, 'the built index.json');
  if (built === null) refuse('the built index.json cannot be read');
  if (packsOf(from, 'the published index.json') !== built)
    return answer(true, "the published index lists other packs than this commit's build");
  const commitKeysFile = join(repo, 'registry', 'keys', 'keys.json');
  if (
    existsSync(commitKeysFile) &&
    !readFileSync(join(from, 'keys.json')).equals(readFileSync(commitKeysFile))
  ) {
    return answer(true, "the published keys.json is not this commit's");
  }
  return answer(false, "the published index lists this commit's packs");
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const here = dirname(fileURLToPath(import.meta.url));
  const repo = resolve(typeof flags['repo'] === 'string' ? flags['repo'] : join(here, '..'));
  if (command === 'sign') signCommand(flags, repo);
  else if (command === 'resign') resignCommand(flags, repo);
  else if (command === 'fetch') await fetchCommand(flags);
  else if (command === 'carry') carryCommand(flags, repo);
  else if (command === 'pending') pendingCommand(flags, repo);
  else
    refuse(
      'usage: registry-sign.mjs sign|resign|fetch|carry|pending … (see the header of this file)',
    );
}

main().catch((error) => {
  const message = error instanceof Refused ? error.message : String(error?.stack ?? error);
  console.error(`registry-sign: refused: ${message}`);
  process.exit(1);
});
