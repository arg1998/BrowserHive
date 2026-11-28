/** @module app/site-packs/registry-errors — the registry's typed refusals with the error registry's public texts (spec 13 §11.1, §12). */

import { ERROR_REGISTRY, renderMessage } from '@browserhive/contracts/errors';
import { issuesText } from '../../domain/site-packs/load.ts';
import type { PackIssue } from '../../domain/site-packs/refine.ts';
import { AppError } from '../../kernel/errors/app-error.ts';

/** `SITE_PACK_NOT_FOUND`. */
export function packNotFound(packId: string): AppError<'SITE_PACK_NOT_FOUND'> {
  const details = { pack_id: packId };
  return new AppError('SITE_PACK_NOT_FOUND', details, {
    publicMessage: renderMessage(ERROR_REGISTRY.SITE_PACK_NOT_FOUND.message, details),
  });
}

/** `SITE_PACK_UPDATE_NOT_PENDING`. */
export function notPending(
  packId: string,
  version: number,
): AppError<'SITE_PACK_UPDATE_NOT_PENDING'> {
  const details = { pack_id: packId, version };
  return new AppError('SITE_PACK_UPDATE_NOT_PENDING', details, {
    publicMessage: renderMessage(ERROR_REGISTRY.SITE_PACK_UPDATE_NOT_PENDING.message, details),
  });
}

/** `SITE_PACK_INVALID` with its issues (`issues_text` fills the message slot). */
export function packInvalid(
  source: string,
  issues: readonly PackIssue[],
): AppError<'SITE_PACK_INVALID'> {
  const list = issues.length === 0 ? [{ path: '', message: 'invalid' }] : issues;
  const details = {
    source,
    issues: list.map((i) => ({ path: i.path, message: i.message })),
    issues_text: issuesText(list),
  };
  return new AppError('SITE_PACK_INVALID', details, {
    publicMessage: renderMessage(ERROR_REGISTRY.SITE_PACK_INVALID.message, details),
  });
}

/** `CONFLICT` with an operator-facing message. */
export function packConflict(message: string): AppError<'CONFLICT'> {
  return new AppError('CONFLICT', {}, { publicMessage: message });
}

/** `VALIDATION_FAILED` on one field. */
export function packValidation(
  path: string,
  message: string,
  code: string,
): AppError<'VALIDATION_FAILED'> {
  return new AppError(
    'VALIDATION_FAILED',
    { issues: [{ path, message, code }] },
    { publicMessage: message },
  );
}

/** `SITE_PACK_DOMAIN_TAKEN`: content claims a domain another pack covers (spec 13 §9.10). */
export function domainTaken(
  packId: string,
  domain: string,
  owner: string,
): AppError<'SITE_PACK_DOMAIN_TAKEN'> {
  const details = { pack_id: packId, domain, owner };
  return new AppError('SITE_PACK_DOMAIN_TAKEN', details, {
    publicMessage: renderMessage(ERROR_REGISTRY.SITE_PACK_DOMAIN_TAKEN.message, details),
  });
}

/** `SITE_PACK_NO_PREVIOUS`. */
export function noPrevious(packId: string): AppError<'SITE_PACK_NO_PREVIOUS'> {
  const details = { pack_id: packId };
  return new AppError('SITE_PACK_NO_PREVIOUS', details, {
    publicMessage: renderMessage(ERROR_REGISTRY.SITE_PACK_NO_PREVIOUS.message, details),
  });
}

/** `SITE_PACK_NO_LOCAL_FILE`. */
export function noLocalFile(packId: string): AppError<'SITE_PACK_NO_LOCAL_FILE'> {
  const details = { pack_id: packId };
  return new AppError('SITE_PACK_NO_LOCAL_FILE', details, {
    publicMessage: renderMessage(ERROR_REGISTRY.SITE_PACK_NO_LOCAL_FILE.message, details),
  });
}

/** `SITE_PACK_APPROVAL_REQUIRED` with the offer the operator must review (spec 13 §9.6). */
export function approvalRequired(
  siteId: string,
  packId: string,
  offer: { readonly version: number; readonly sha256: string; readonly release: string | null },
): AppError<'SITE_PACK_APPROVAL_REQUIRED'> {
  const details = {
    site_id: siteId,
    pack_id: packId,
    version: offer.version,
    sha256: offer.sha256,
    source: 'bundled',
    release: offer.release,
  };
  return new AppError('SITE_PACK_APPROVAL_REQUIRED', details, {
    publicMessage: renderMessage(ERROR_REGISTRY.SITE_PACK_APPROVAL_REQUIRED.message, details),
  });
}

/**
 * `SITE_PACK_BELOW_FLOOR`: the version's `stealth-profile` floor is above templates that use the
 * pack (T3b lead decision 4); `templates_text` names them with what each lacks.
 */
export function belowFloor(
  packId: string,
  version: number,
  templates: readonly {
    readonly template_id: string;
    readonly name: string;
    readonly issues: readonly { readonly code: string; readonly message: string }[];
  }[],
): AppError<'SITE_PACK_BELOW_FLOOR'> {
  const details = {
    pack_id: packId,
    version,
    templates: templates.map((t) => ({
      template_id: t.template_id,
      name: t.name,
      issues: t.issues.map((i) => ({ code: i.code, message: i.message })),
    })),
    templates_text: templates
      .map((t) => `'${t.name}' ${t.issues.map((i) => i.message).join(' and ')}`)
      .join('; '),
  };
  return new AppError('SITE_PACK_BELOW_FLOOR', details, {
    publicMessage: renderMessage(ERROR_REGISTRY.SITE_PACK_BELOW_FLOOR.message, details),
  });
}

/** `SITE_PACK_NOT_LISTED`: the version is not the one the verified index lists as available. */
export function notListed(packId: string, version: number): AppError<'SITE_PACK_NOT_LISTED'> {
  const details = { pack_id: packId, version };
  return new AppError('SITE_PACK_NOT_LISTED', details, {
    publicMessage: renderMessage(ERROR_REGISTRY.SITE_PACK_NOT_LISTED.message, details),
  });
}

/** Why a download failed: the transfer (worth another try) or the file itself (never). */
export type DownloadFailure = 'network' | 'verification';

const FAILURE_TEXT: Readonly<Record<DownloadFailure, string>> = {
  network: 'could not be downloaded; try again later',
  verification:
    'did not verify against the signed index; the file never changes, so trying again fails the same way',
};

/**
 * `SITE_PACK_DOWNLOAD_FAILED`: not fetched (`network`, retryable `backoff`), or the file is not the
 * one the index lists (`verification`, retryable `never`: content-addressed, it never changes; D88).
 */
export function downloadFailed(
  packId: string,
  version: number,
  reason: string,
  detail: string,
  failure: DownloadFailure,
): AppError<'SITE_PACK_DOWNLOAD_FAILED'> {
  const details = {
    pack_id: packId,
    version,
    reason,
    detail,
    failure,
    failure_text: FAILURE_TEXT[failure],
  };
  return new AppError('SITE_PACK_DOWNLOAD_FAILED', details, {
    publicMessage: renderMessage(ERROR_REGISTRY.SITE_PACK_DOWNLOAD_FAILED.message, details),
    retryable: failure === 'verification' ? 'never' : 'backoff',
  });
}

/** Why the registry cannot be used. */
export type RegistryUnavailableReason =
  | 'packs_off'
  | 'update_check_off'
  | 'no_trust_root'
  | 'no_index'
  | 'stale';

const UNAVAILABLE_TEXT: Readonly<Record<RegistryUnavailableReason, string>> = {
  packs_off: 'site packs are turned off (sitePacks=false).',
  update_check_off:
    'the update check is off (sitePacksUpdateCheck=false), so BrowserHive makes no request to the registry.',
  no_trust_root:
    'this build pins no registry keys yet, so no registry index can verify (the key ceremony is pending).',
  no_index: 'no registry index has verified yet; check for updates first.',
  stale:
    'the registry index BrowserHive holds has expired (SITE_PACKS_STALE) and is never used for new content.',
};

/** `SITE_PACKS_REGISTRY_UNAVAILABLE`. */
export function registryUnavailable(
  reason: RegistryUnavailableReason,
): AppError<'SITE_PACKS_REGISTRY_UNAVAILABLE'> {
  const details = { reason, reason_text: UNAVAILABLE_TEXT[reason] };
  return new AppError('SITE_PACKS_REGISTRY_UNAVAILABLE', details, {
    publicMessage: renderMessage(ERROR_REGISTRY.SITE_PACKS_REGISTRY_UNAVAILABLE.message, details),
  });
}
