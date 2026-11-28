/** @module contracts/ws/feed-events — payload schema per feed event name, and the topic → events map (spec 03 §6.6) */
import { z } from 'zod';
import { ClosedReason, DegradationSeverity } from '../enums/index.ts';
import { ScreenshotRow } from '../http/artifacts.ts';
import { OperatorRequestRow } from '../http/attention.ts';
import { BlockedRequestRow } from '../http/blocklist.ts';
import { ActionRow, ChannelView, DeliveryRow } from '../http/channels.ts';
import { Count, EpochMs } from '../http/common.ts';
import { LogRecord } from '../http/logs.ts';
import { Notification } from '../http/notifications.ts';
import { PageRow } from '../http/pages.ts';
import { SessionSummary } from '../http/sessions.ts';
import {
  SitePackClassification,
  SitePackRegistryStatus,
  SitePackView,
} from '../http/site-packs.ts';
import { SystemEvent } from '../http/system.ts';
import { TemplateProbeRow } from '../http/template-health.ts';
import { ReloginView } from '../http/template-relogin-view.ts';
import {
  TemplateOperationKind,
  TemplateOperationState,
  TemplateVersionRow,
} from '../http/template-versions.ts';
import { HostView, TemplateSiteView, TemplateSummary } from '../http/templates.ts';
import { ToolCallRow } from '../http/tool-calls.ts';
import { VaultAccessRow, VaultHandle } from '../http/vault-bindings.ts';
import { SessionId } from '../ids/index.ts';
import type { WsStaticTopic } from './topics.ts';

const ev = <T extends string>(type: T) => ({ type: z.literal(type) });

// sessions ---------------------------------------------------------------------------------------
/** A session row was created (`reserved`/`launching`). */
export const SessionOpenedEvent = z.object({ ...ev('session.opened'), session: SessionSummary });
/** State, url, lease or counts changed (coalesced 250 ms). */
export const SessionUpdatedEvent = z.object({ ...ev('session.updated'), session: SessionSummary });
/** A session reached a terminal state. */
export const SessionClosedEvent = z.object({
  ...ev('session.closed'),
  session_id: SessionId,
  closed_at: EpochMs,
  reason: ClosedReason,
});
/** A session left a list (archived/unarchived/deleted). */
export const SessionRemovedEvent = z.object({
  ...ev('session.removed'),
  session_id: SessionId,
  action: z.enum(['archived', 'unarchived', 'deleted']),
  at: EpochMs,
});
/** Non-fatal per-session warning (e.g. stealth fallback, evaluate disabled fill). */
export const SessionWarningEvent = z.object({
  ...ev('session.warning'),
  session_id: SessionId,
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});

// session facts ----------------------------------------------------------------------------------
/** A tool call was recorded; `has_detail` = args/result available via REST. */
export const ToolCalledEvent = z.object({
  ...ev('tool.called'),
  row: ToolCallRow,
  has_detail: z.boolean(),
});
/** A page visit was recorded. */
export const PageVisitedEvent = z.object({ ...ev('page.visited'), row: PageRow });
/** A screenshot was stored. */
export const ScreenshotCapturedEvent = z.object({
  ...ev('screenshot.captured'),
  row: ScreenshotRow,
});
/** A vault access audit row was written (never a secret). */
export const VaultAccessEvent = z.object({ ...ev('vault.access'), row: VaultAccessRow });
/** A request was blocked by the blocklist. */
export const BlocklistHitEvent = z.object({ ...ev('blocklist.hit'), row: BlockedRequestRow });

// operator requests ------------------------------------------------------------------------------
/** An attention request opened. */
export const AttentionCreatedEvent = z.object({
  ...ev('attention.created'),
  request: OperatorRequestRow,
});
/** An attention request settled (any terminal status). */
export const AttentionResolvedEvent = z.object({
  ...ev('attention.resolved'),
  request: OperatorRequestRow,
});
/** A vault fill awaits confirmation. */
export const VaultConfirmCreatedEvent = z.object({
  ...ev('vault.confirm.created'),
  request: OperatorRequestRow,
});
/** A vault confirm settled; deny reason included for operators. */
export const VaultConfirmResolvedEvent = z.object({
  ...ev('vault.confirm.resolved'),
  request: OperatorRequestRow,
});

// vault config -----------------------------------------------------------------------------------
/** A binding was created/updated/removed. */
export const VaultBindingChangedEvent = z.object({
  ...ev('vault.binding.changed'),
  handle: VaultHandle,
  action: z.enum(['created', 'updated', 'removed']),
});
/** A group policy changed (`group_id: null` = ungrouped). */
export const VaultPolicyChangedEvent = z.object({
  ...ev('vault.policy.changed'),
  group_id: z.string().nullable(),
});
/** The backend lock state changed. */
export const VaultLockStateEvent = z.object({ ...ev('vault.lock_state'), unlocked: z.boolean() });

// blocklist --------------------------------------------------------------------------------------
/** The blocklist file was reloaded. */
export const BlocklistReloadedEvent = z.object({
  ...ev('blocklist.reloaded'),
  patterns: Count,
  skipped: Count,
  loaded_at: EpochMs,
});

// auth states ------------------------------------------------------------------------------------
/** A saved login was saved (or replaced) or deleted; the dashboard refetches `GET /auth-states`. */
export const AuthStateChangedEvent = z.object({
  ...ev('auth_state.changed'),
  owner: z.string(),
  name: z.string(),
  action: z.enum(['saved', 'deleted']),
});

// system -----------------------------------------------------------------------------------------
/** A degradation was recorded or its count grew. */
export const SystemDegradedEvent = z.object({ ...ev('system.degraded'), event: SystemEvent });
/** A degradation was resolved. */
export const SystemRecoveredEvent = z.object({ ...ev('system.recovered'), event: SystemEvent });
/** Keep-alive sent every 30 s (spec 03 §6.4). */
export const SystemTickEvent = z.object({ ...ev('system.tick'), now: EpochMs });
/** Live session capacity changed. */
export const SystemCapacityEvent = z.object({
  ...ev('system.capacity'),
  live: Count,
  max: Count.nullable(),
});
/** A retention sweep finished. */
export const RetentionCompletedEvent = z.object({
  ...ev('retention.completed'),
  at: EpochMs,
  pruned_rows: Count,
  result: z.enum(['ok', 'partial', 'failed']),
  severity: DegradationSeverity.optional(),
});

// notifications ----------------------------------------------------------------------------------
/** A notification was created for the operator. */
export const NotificationCreatedEvent = z.object({
  ...ev('notification.created'),
  notification: Notification,
});
/** A notification's read/dismissed state changed. */
export const NotificationUpdatedEvent = z.object({
  ...ev('notification.updated'),
  notification: Notification,
});

// channels ---------------------------------------------------------------------------------------
/** A notification channel was created, edited, paused, resumed or broken, or its stats moved. */
export const ChannelChangedEvent = z.object({ ...ev('channel.changed'), channel: ChannelView });
/** A notification channel was deleted. */
export const ChannelRemovedEvent = z.object({
  ...ev('channel.removed'),
  channel_id: z.string(),
});
/** A delivery job was enqueued or changed status (the live delivery log). */
export const DeliveryUpdatedEvent = z.object({ ...ev('delivery.updated'), delivery: DeliveryRow });
/** An act-button press was audited (the live Actions view, D-41). */
export const ActionRecordedEvent = z.object({ ...ev('action.recorded'), action: ActionRow });

// templates (spec 13 §11.3, PR T1b) --------------------------------------------------------------
/** A template was created or changed (edit, status, sites, versions, identity drift). */
export const TemplateChangedEvent = z.object({
  ...ev('template.changed'),
  template: TemplateSummary,
});
/** A template was deleted. */
export const TemplateRemovedEvent = z.object({
  ...ev('template.removed'),
  template_id: z.string(),
});
/** A template's browser changed state, pages or memory. */
export const TemplateHostEvent = z.object({
  ...ev('template.host'),
  template_id: z.string(),
  host: HostView,
});
/** A site of a template changed (health, enabled, write policy). */
export const TemplateHealthEvent = z.object({
  ...ev('template.health'),
  template_id: z.string(),
  site: TemplateSiteView,
});
/** A version was written, pinned or unpinned. */
export const TemplateVersionEvent = z.object({
  ...ev('template.version'),
  template_id: z.string(),
  version: TemplateVersionRow,
});
/** A restore or seed operation started or finished. */
export const TemplateOperationEvent = z.object({
  ...ev('template.operation'),
  operation_id: z.string(),
  kind: TemplateOperationKind,
  state: TemplateOperationState,
  template_id: z.string(),
  version: z.number().int().positive().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});

/** A template's re-login changed state (queued, window open, finished; spec 13 §8.4, PR T2). */
export const TemplateReloginEvent = z.object({
  ...ev('template.relogin'),
  template_id: z.string(),
  relogin: ReloginView,
});
/** A probe of a template site finished (spec 13 §8.1, PR T2). */
export const TemplateProbeEvent = z.object({
  ...ev('template.probe'),
  template_id: z.string(),
  probe: TemplateProbeRow,
});

// site packs (spec 13 §11.3, PR T3a) ------------------------------------------------------------
/** A pack's view changed (approval, pin, follow, enable, a local file, a reload). */
export const SitePackChangedEvent = z.object({ ...ev('site_pack.changed'), view: SitePackView });
/** A pack has a new pending version or local file waiting for approval. */
export const SitePackPendingEvent = z.object({
  ...ev('site_pack.pending'),
  pack_id: z.string(),
  to_version: z.number().int().nullable(),
  classification: SitePackClassification,
});
/** The registry's status changed (a reload, T4b: a check). */
export const SitePackStatusEvent = z.object({
  ...ev('site_pack.status'),
  status: SitePackRegistryStatus,
});

// logs -------------------------------------------------------------------------------------------
/** One log record from the ring buffer (droppable under backpressure). */
export const LogRecordEvent = z.object({ ...ev('log.record'), record: LogRecord });

/** Every feed event payload, discriminated on `type`. */
export const WsFeedEvent = z.discriminatedUnion('type', [
  SessionOpenedEvent,
  SessionUpdatedEvent,
  SessionClosedEvent,
  SessionRemovedEvent,
  SessionWarningEvent,
  ToolCalledEvent,
  PageVisitedEvent,
  ScreenshotCapturedEvent,
  VaultAccessEvent,
  BlocklistHitEvent,
  AttentionCreatedEvent,
  AttentionResolvedEvent,
  VaultConfirmCreatedEvent,
  VaultConfirmResolvedEvent,
  VaultBindingChangedEvent,
  VaultPolicyChangedEvent,
  VaultLockStateEvent,
  BlocklistReloadedEvent,
  AuthStateChangedEvent,
  SystemDegradedEvent,
  SystemRecoveredEvent,
  SystemTickEvent,
  SystemCapacityEvent,
  RetentionCompletedEvent,
  NotificationCreatedEvent,
  NotificationUpdatedEvent,
  ChannelChangedEvent,
  ChannelRemovedEvent,
  DeliveryUpdatedEvent,
  ActionRecordedEvent,
  TemplateChangedEvent,
  TemplateRemovedEvent,
  TemplateHostEvent,
  TemplateHealthEvent,
  TemplateVersionEvent,
  TemplateOperationEvent,
  TemplateReloginEvent,
  TemplateProbeEvent,
  SitePackChangedEvent,
  SitePackPendingEvent,
  SitePackStatusEvent,
  LogRecordEvent,
]);
/** Every feed event payload. */
export type WsFeedEvent = z.infer<typeof WsFeedEvent>;
/** Feed event name. */
export type WsFeedEventType = WsFeedEvent['type'];

/** Event types published on each static topic (`session:<id>` carries every session-scoped type). */
export const WS_TOPIC_EVENTS: { readonly [T in WsStaticTopic]: readonly WsFeedEventType[] } = {
  sessions: ['session.opened', 'session.updated', 'session.closed', 'session.removed'],
  attention: ['attention.created', 'attention.resolved'],
  'vault.confirm': ['vault.confirm.created', 'vault.confirm.resolved'],
  'vault.config': ['vault.binding.changed', 'vault.policy.changed', 'vault.lock_state'],
  'vault.access': ['vault.access'],
  pages: ['page.visited'],
  blocklist: ['blocklist.hit', 'blocklist.reloaded'],
  system: [
    'system.degraded',
    'system.recovered',
    'system.tick',
    'system.capacity',
    'retention.completed',
  ],
  logs: ['log.record'],
  notifications: ['notification.created', 'notification.updated'],
  channels: ['channel.changed', 'channel.removed', 'delivery.updated', 'action.recorded'],
  templates: [
    'template.changed',
    'template.removed',
    'template.host',
    'template.health',
    'template.version',
    'template.operation',
    'template.relogin',
    'template.probe',
  ],
  'site-packs': ['site_pack.changed', 'site_pack.pending', 'site_pack.status'],
  'auth-states': ['auth_state.changed'],
};

/** Event types published on `session:<id>` topics. */
export const WS_SESSION_TOPIC_EVENTS: readonly WsFeedEventType[] = [
  'session.opened',
  'session.updated',
  'session.closed',
  'session.removed',
  'session.warning',
  'tool.called',
  'page.visited',
  'screenshot.captured',
  'vault.access',
  'blocklist.hit',
  'attention.created',
  'attention.resolved',
  'vault.confirm.created',
  'vault.confirm.resolved',
];
