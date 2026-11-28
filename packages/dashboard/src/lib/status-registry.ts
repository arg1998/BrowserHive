/** @module lib/status-registry — every domain state → { label, tone, icon, pulse? }; no string tones anywhere else (spec 04 §8) */
import type {
  BlockedSource,
  ClosedReason,
  LogLevel,
  NotificationActionOutcome,
  NotificationChannelStatus,
  NotificationDeliveryStatus,
  NotificationListenerState,
  NotificationState,
  NotificationType,
  OperatorRequestStatus,
  SessionStatus,
  TemplateHealthState,
  TemplateHostState,
  TemplateStatus,
  UrlCategory,
} from '@browserhive/contracts/enums';
import type {
  OriginCheck,
  PublicUrlOutcome,
  SessionSummary,
  VaultAccessResult,
} from '@browserhive/contracts/http';
import type { IconName } from './icons.ts';

/** Closed union of tones (spec 04 §7). */
export type Tone =
  | 'accent'
  | 'success'
  | 'warn'
  | 'danger'
  | 'vault'
  | 'info'
  | 'neutral'
  | 'muted';

/** One registry entry. */
export interface StatusEntry {
  readonly label: string;
  readonly tone: Tone;
  readonly icon?: IconName;
  readonly pulse?: boolean;
  /** Explanatory text shown in tooltips. */
  readonly hint?: string;
}

/** Session display states: the enum states plus the derived ones the UI shows (spec 04 §8). */
export type SessionDisplayState =
  | SessionStatus
  | 'attention'
  | 'streaming'
  | 'lease_expired'
  | 'interrupted'
  | 'shutdown'
  | 'not_started'
  | 'archived';

/** Session state registry. */
export const SESSION_STATE: { readonly [K in SessionDisplayState]: StatusEntry } = {
  reserved: { label: 'reserved', tone: 'info' },
  launching: { label: 'launching', tone: 'info', pulse: true },
  live: { label: 'live', tone: 'success', pulse: true },
  attention: { label: 'attention', tone: 'warn', pulse: true, icon: 'attention' },
  paused: { label: 'paused', tone: 'warn' },
  streaming: { label: 'live view', tone: 'success', pulse: true, icon: 'play' },
  draining: { label: 'closing', tone: 'info', pulse: true },
  closed: { label: 'closed', tone: 'neutral' },
  lease_expired: { label: 'expired', tone: 'neutral' },
  crashed: { label: 'crashed', tone: 'danger', icon: 'danger' },
  interrupted: { label: 'interrupted', tone: 'danger' },
  shutdown: { label: 'shutdown', tone: 'neutral' },
  // A launch that was refused (a template signed out, busy or unavailable) or failed before the
  // browser opened: nothing ran, so it is not a crash (release check 2026-11-28).
  not_started: {
    label: 'not started',
    tone: 'neutral',
    hint: 'The launch was refused or failed before the session opened; nothing ran in it.',
  },
  archived: { label: 'archived', tone: 'neutral', icon: 'archive' },
};

/** Map a closed reason to the display state of a closed session. */
export const CLOSED_REASON_STATE: { readonly [K in ClosedReason]: SessionDisplayState } = {
  user: 'closed',
  operator: 'closed',
  lease_expired: 'lease_expired',
  crash: 'crashed',
  shutdown: 'shutdown',
  interrupted: 'interrupted',
  launch_failed: 'not_started',
};

/** Derive the one state a session row shows (attention > live view > paused > live; closed by reason). */
export function sessionDisplayState(session: SessionSummary): SessionDisplayState {
  if (session.archived_at !== null) return 'archived';
  switch (session.state) {
    case 'live':
      if (session.counts.attention_open > 0) return 'attention';
      if (session.has_live_viewers) return 'streaming';
      return 'live';
    case 'paused':
      return session.counts.attention_open > 0 ? 'attention' : 'paused';
    case 'closed':
      return session.closed_reason === null ? 'closed' : CLOSED_REASON_STATE[session.closed_reason];
    case 'crashed':
    case 'reserved':
    case 'launching':
    case 'draining':
      return session.state;
    default:
      return assertNever(session.state);
  }
}

/** Attention / vault-confirm outcome registry. */
export const REQUEST_STATUS: { readonly [K in OperatorRequestStatus]: StatusEntry } = {
  pending: { label: 'pending', tone: 'warn', pulse: true },
  resolved: { label: 'resolved', tone: 'success' },
  rejected: { label: 'rejected', tone: 'danger' },
  timeout: { label: 'timeout', tone: 'warn' },
  cancelled: { label: 'cancelled', tone: 'neutral' },
};

/** Vault fill result registry. */
export const VAULT_RESULT: { readonly [K in VaultAccessResult]: StatusEntry } = {
  success: { label: 'success', tone: 'success' },
  origin_mismatch: { label: 'origin mismatch', tone: 'danger' },
  auth_failed: { label: 'auth failed', tone: 'danger' },
  blocked: { label: 'blocked', tone: 'warn' },
  denied: { label: 'denied', tone: 'danger' },
};

/** Vault origin-check registry. */
export const ORIGIN_CHECK: { readonly [K in OriginCheck]: StatusEntry } = {
  pass: { label: 'origin ok', tone: 'success' },
  fail: { label: 'origin fail', tone: 'danger' },
  skipped: { label: 'origin skipped', tone: 'neutral' },
};

/** URL category registry with tooltip hints. */
export const URL_CATEGORY: { readonly [K in UrlCategory]: StatusEntry } = {
  public: { label: 'Public', tone: 'neutral', icon: 'globe', hint: 'http(s) to a domain name' },
  ip: {
    label: 'IP address',
    tone: 'warn',
    icon: 'ip',
    hint: 'addressed a host by raw IP, not a domain',
  },
  local: { label: 'Local', tone: 'warn', icon: 'local', hint: 'file://, localhost, loopback' },
  ftp: { label: 'FTP', tone: 'info', icon: 'ftp', hint: 'ftp:// transfer' },
  other: {
    label: 'Other',
    tone: 'neutral',
    icon: 'other',
    hint: 'data:, blob:, chrome:, about:, …',
  },
};

/** Blocked-request source registry. */
export const BLOCKED_SOURCE: { readonly [K in BlockedSource]: StatusEntry } = {
  tool: { label: 'tool call', tone: 'neutral' },
  request: { label: 'in-page navigation', tone: 'neutral' },
};

/** Notification type registry. */
export const NOTIFICATION_TYPE: { readonly [K in NotificationType]: StatusEntry } = {
  attention: { label: 'attention', tone: 'warn', icon: 'attention' },
  error: { label: 'error', tone: 'danger', icon: 'danger' },
  vault: { label: 'vault', tone: 'vault', icon: 'vault' },
  lifecycle: { label: 'lifecycle', tone: 'info', icon: 'lifecycle' },
  system: { label: 'system', tone: 'info', icon: 'system' },
};

/** Report kinds shown with their own icon and tone in the inbox, the bell and the Reports tab (D-45). */
export const REPORT_KIND: {
  readonly 'digest.daily': StatusEntry;
  readonly 'digest.weekly': StatusEntry;
  readonly 'report.anomaly': StatusEntry;
} = {
  'digest.daily': { label: 'daily digest', tone: 'accent', icon: 'digest' },
  'digest.weekly': { label: 'weekly digest', tone: 'accent', icon: 'digest' },
  'report.anomaly': { label: 'anomaly alert', tone: 'warn', icon: 'anomaly' },
};

/** Template kinds (spec 13 §8.6): their own icon in the inbox, the bell and the delivery log. */
export const TEMPLATE_KIND: {
  readonly 'template.signed_out': StatusEntry;
  readonly 'template.challenged': StatusEntry;
  readonly 'template.relogin_failed': StatusEntry;
  readonly 'template.host_failed': StatusEntry;
} = {
  'template.signed_out': { label: 'signed out', tone: 'warn', icon: 'signIn' },
  'template.challenged': { label: 'site check', tone: 'warn', icon: 'warn' },
  'template.relogin_failed': { label: 're-login failed', tone: 'danger', icon: 'failure' },
  'template.host_failed': { label: 'template browser failed', tone: 'danger', icon: 'templates' },
};

/** The entry a notification row shows: its report or template kind's, else its type's. */
export function notificationEntry(n: {
  readonly type: NotificationType;
  readonly kind: string;
}): StatusEntry {
  if (n.kind in REPORT_KIND) return REPORT_KIND[n.kind as keyof typeof REPORT_KIND];
  if (n.kind in TEMPLATE_KIND) return TEMPLATE_KIND[n.kind as keyof typeof TEMPLATE_KIND];
  return NOTIFICATION_TYPE[n.type];
}

/**
 * Notification lifecycle (D-32). The inbox shows a pill only once a request's notification is no
 * longer open (`acted`, `resolved`, `expired`, and `final` as "closed" for a cancelled request);
 * `open` and one-shot `final` facts show nothing.
 */
export const NOTIFICATION_STATE: { readonly [K in NotificationState]: StatusEntry } = {
  open: { label: 'open', tone: 'warn' },
  acted: { label: 'in progress', tone: 'accent' },
  resolved: { label: 'resolved', tone: 'success', icon: 'check' },
  expired: { label: 'expired', tone: 'muted' },
  final: { label: 'closed', tone: 'muted' },
};

/** Notification channel status (D-34): `paused` by the operator, `broken` by the circuit breaker. */
export const CHANNEL_STATUS: { readonly [K in NotificationChannelStatus]: StatusEntry } = {
  active: { label: 'active', tone: 'success', hint: 'Delivering notifications' },
  paused: { label: 'paused', tone: 'muted', icon: 'pause', hint: 'Paused: nothing is sent' },
  broken: {
    label: 'failing',
    tone: 'danger',
    icon: 'danger',
    hint: 'Five deliveries failed in a row; resume to retry',
  },
};

/** Delivery job status (D-34). */
export const DELIVERY_STATUS: { readonly [K in NotificationDeliveryStatus]: StatusEntry } = {
  pending: { label: 'pending', tone: 'info', pulse: true },
  sending: { label: 'sending', tone: 'info', pulse: true },
  sent: { label: 'sent', tone: 'success', icon: 'check' },
  retrying: { label: 'retrying', tone: 'warn', icon: 'retry' },
  dead: { label: 'failed', tone: 'danger', icon: 'failure' },
  suppressed: { label: 'not sent', tone: 'muted' },
  superseded: { label: 'superseded', tone: 'neutral' },
};

/** Outcome of an act-button press (D-41). */
export const ACTION_OUTCOME: { readonly [K in NotificationActionOutcome]: StatusEntry } = {
  done: { label: 'done', tone: 'success', icon: 'check' },
  failed: { label: 'failed', tone: 'danger', icon: 'failure' },
  not_allowed: { label: 'not allowed', tone: 'warn', icon: 'lock' },
  used: { label: 'already used', tone: 'warn' },
  expired: { label: 'expired', tone: 'warn', icon: 'clock' },
  stale: { label: 'no longer waiting', tone: 'warn' },
  wrong_channel: { label: 'wrong chat', tone: 'warn' },
  disabled: { label: 'switched off', tone: 'warn' },
};

/** Press listener state of a channel with act buttons (D-41). */
export const LISTENER_STATE: { readonly [K in NotificationListenerState]: StatusEntry } = {
  connected: { label: 'connected', tone: 'success' },
  connecting: { label: 'connecting', tone: 'warn', pulse: true },
  reconnecting: { label: 'reconnecting', tone: 'warn', pulse: true },
  offline: { label: 'offline', tone: 'danger' },
};

/** Outcome of the `publicUrl` check (spec 08 §5.8). */
export const PUBLIC_URL_OUTCOME: { readonly [K in PublicUrlOutcome]: StatusEntry } = {
  ok: { label: 'Points to this BrowserHive', tone: 'success', icon: 'success' },
  elsewhere: { label: 'Points to a different server', tone: 'danger', icon: 'danger' },
  login: { label: 'Behind a login', tone: 'warn', icon: 'lock' },
  unreachable: { label: 'Not reachable from here', tone: 'warn', icon: 'offline' },
  unset: { label: 'Not set', tone: 'muted' },
};

/** Log level registry. */
export const LOG_LEVEL: { readonly [K in LogLevel]: StatusEntry } = {
  error: { label: 'error', tone: 'danger' },
  warn: { label: 'warn', tone: 'warn' },
  info: { label: 'info', tone: 'neutral' },
  debug: { label: 'debug', tone: 'muted' },
  trace: { label: 'trace', tone: 'muted' },
};

/** Session template status (spec 13 §11.4, spec 04 §8). */
export const TEMPLATE_STATUS: { readonly [K in TemplateStatus]: StatusEntry } = {
  recording: {
    label: 'Setting up',
    tone: 'warn',
    hint: 'Not signed in yet: finish the sign-in so agents can use it',
  },
  ready: { label: 'Ready', tone: 'success' },
  disabled: { label: 'Disabled', tone: 'neutral', hint: 'Agents cannot launch it' },
};

/** A template's browser (the host, spec 13 §3.2); the UI says "Browser". */
export const TEMPLATE_HOST: { readonly [K in TemplateHostState]: StatusEntry } = {
  stopped: { label: 'Stopped', tone: 'neutral', hint: 'Starts on the next launch or sign-in' },
  starting: { label: 'Starting', tone: 'info', pulse: true },
  running: { label: 'Running', tone: 'success' },
  draining: { label: 'Restarting', tone: 'warn', pulse: true, hint: 'New launches wait' },
  crashed: { label: 'Crashed', tone: 'danger', hint: 'Restarting with backoff' },
  failed: { label: 'Failed', tone: 'danger', hint: 'Needs you: restart it from the template' },
};

/** A site's sign-in health (spec 13 §8.1). */
export const SITE_HEALTH: { readonly [K in TemplateHealthState]: StatusEntry } = {
  signed_in: { label: 'Signed in', tone: 'success' },
  signed_out: { label: 'Signed out', tone: 'danger' },
  challenged: { label: 'Check needed', tone: 'warn' },
  inconclusive: { label: "Couldn't tell", tone: 'neutral' },
  unknown: { label: 'Not checked', tone: 'muted' },
};

/** Socket state registry (health pill). */
export const SOCKET_STATE = {
  connected: { label: 'daemon · /mcp', tone: 'success', icon: 'online', pulse: true },
  connecting: { label: 'reconnecting…', tone: 'warn', icon: 'refresh', pulse: true },
  offline: { label: 'offline', tone: 'danger', icon: 'offline' },
  idle: { label: 'not connected', tone: 'neutral', icon: 'offline' },
} as const satisfies Record<string, StatusEntry>;

/** Lease thresholds (spec 04 §8). */
export const LEASE_WARN_MS = 10 * 60_000;
/** Lease danger threshold. */
export const LEASE_DANGER_MS = 2 * 60_000;
/** Disk usage warning ratio. */
export const DISK_WARN = 0.8;
/** Disk usage danger ratio. */
export const DISK_DANGER = 0.9;

/** Tone for a remaining lease. */
export function leaseTone(remainingMs: number): Tone {
  if (remainingMs < LEASE_DANGER_MS) return 'danger';
  if (remainingMs < LEASE_WARN_MS) return 'warn';
  return 'neutral';
}

/** Tone for a disk usage ratio. */
export function diskTone(ratio: number): Tone {
  if (ratio >= DISK_DANGER) return 'danger';
  if (ratio >= DISK_WARN) return 'warn';
  return 'neutral';
}

/** Registry domains addressable by name (used by `StatusBadge`). */
export const REGISTRIES = {
  session: SESSION_STATE,
  request: REQUEST_STATUS,
  vaultResult: VAULT_RESULT,
  originCheck: ORIGIN_CHECK,
  urlCategory: URL_CATEGORY,
  blockedSource: BLOCKED_SOURCE,
  notification: NOTIFICATION_TYPE,
  notificationState: NOTIFICATION_STATE,
  logLevel: LOG_LEVEL,
  socket: SOCKET_STATE,
  channel: CHANNEL_STATUS,
  delivery: DELIVERY_STATUS,
  actionOutcome: ACTION_OUTCOME,
  listener: LISTENER_STATE,
  publicUrl: PUBLIC_URL_OUTCOME,
  templateStatus: TEMPLATE_STATUS,
  templateHost: TEMPLATE_HOST,
  siteHealth: SITE_HEALTH,
} as const;

/** Registry domain name. */
export type RegistryDomain = keyof typeof REGISTRIES;
/** Valid value of one domain. */
export type RegistryValue<D extends RegistryDomain> = keyof (typeof REGISTRIES)[D] & string;

/** Look up an entry; a falsy result is a programming error, so callers may rely on the label. */
export function statusEntry<D extends RegistryDomain>(
  domain: D,
  value: RegistryValue<D>,
): StatusEntry {
  const registry: Record<string, StatusEntry> = REGISTRIES[domain];
  return registry[value] ?? { label: value, tone: 'neutral' };
}

function assertNever(value: never): never {
  throw new Error(`unhandled state ${String(value)}`);
}
