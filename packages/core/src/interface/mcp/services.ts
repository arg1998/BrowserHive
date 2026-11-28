/** @module interface/mcp/services — the ToolServices record: narrow structural views of the app services and ports the tools depend on (composition builds it once). */

import type { AttentionOutcome } from '@browserhive/contracts/tools';
import type {
  AttentionCallContext,
  AttentionRequestInput,
} from '../../app/attention/attention-service.ts';
import type {
  SavedAuthEntry,
  SavedAuthResult,
  StorageStateSource,
} from '../../app/auth-states/store.ts';
import type { ToolCheckContext } from '../../app/blocklist/blocklist-service.ts';
import type { DomainEvents } from '../../app/events/catalog.ts';
import type { SessionService } from '../../app/sessions/session-service.ts';
import type { TemplateService } from '../../app/templates/template-service.ts';
import type { SessionPrincipal } from '../../domain/session/principal.ts';
import type { Session } from '../../domain/session/session.ts';
import type { CallerSubject } from '../../domain/vault/bindings.ts';
import type {
  ListAvailableOptions,
  ListAvailableResult,
  VaultFillContext,
  VaultFillRequest,
  VaultFillResult,
} from '../../domain/vault/types.ts';
import type { Clock } from '../../ports/clock.ts';
import type { EventBus } from '../../ports/event-bus.ts';
import type { IdGenerator } from '../../ports/id-generator.ts';
import type { PageActions } from '../../ports/page-actions.ts';
import type { Page } from '../../ports/page-types.ts';
import type { RuntimeFacts } from './runtime.ts';
import type { SiteHolds } from './site-hold.ts';

/** The attention surface the two attention tools use (`AttentionService` satisfies it). */
export interface AttentionLike {
  request(
    sessionId: string,
    input: AttentionRequestInput,
    ctx: AttentionCallContext,
  ): Promise<AttentionOutcome>;
  result(requestId: string, ctx: AttentionCallContext): Promise<AttentionOutcome>;
}

/** The vault surface the two vault tools use (`VaultService` satisfies it). */
export interface VaultLike {
  readonly configured: boolean;
  /** @throws `VAULT_NOT_CONFIGURED` */
  assertConfigured(): void;
  fill(request: VaultFillRequest, ctx: VaultFillContext): Promise<VaultFillResult>;
  listAvailable(
    caller: CallerSubject,
    opts?: ListAvailableOptions,
    signal?: AbortSignal,
  ): Promise<ListAvailableResult>;
}

/** The auth-state surface the four auth-state tools use (`AuthStateStore` satisfies it). */
export interface AuthStatesLike {
  saveStorageState(
    source: StorageStateSource,
    name: string,
    sourceSessionId: string,
    principal: SessionPrincipal,
    options?: { readonly sourceTemplateId?: string },
  ): Promise<SavedAuthResult>;
  saveFullProfile(
    userDataDir: string,
    name: string,
    sourceSessionId: string,
    principal: SessionPrincipal,
  ): Promise<SavedAuthResult>;
  saveIdentitySeed(name: string, seed: string, principal: SessionPrincipal): Promise<boolean>;
  list(principal: SessionPrincipal): Promise<SavedAuthEntry[]>;
  /** `false` when the caller has no snapshot of that name. */
  remove(name: string, principal: SessionPrincipal): Promise<boolean>;
}

/** The blocklist surface (`BlocklistService` satisfies it). */
export interface BlocklistLike {
  /** @throws `URL_BLOCKED` */
  assertAllowed(url: string, context: ToolCheckContext): void;
}

/** The filesystem slice the file/inspection tools need (production: {@link createNodeToolFs}). */
export interface ToolFs {
  /** Recursive mkdir with mode 0700. */
  mkdir(dir: string): Promise<void>;
  /** Byte size of a file. @throws when missing. */
  fileSize(path: string): Promise<number>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
}

/**
 * Output redaction for tool results (spec 02 §2.3): composition backs it with the vault redaction
 * windows plus the kernel redactor (registered literals and credential patterns).
 */
export interface ToolRedaction {
  /** Scrubs armed credentials (for `sessionId`, when given) and registered secrets from `text`. */
  scrubText(sessionId: string | null, text: string): string;
  /** Closes a session's redaction window once it navigates off the credential's origins. */
  onNavigation(sessionId: string, url: string): void;
}

/**
 * Site pack enforcement before a tool of an agent's template session (spec 13 §9.3, §9.5): a
 * stopped site, `GET` document guards, element guards (`SiteToolGate` satisfies it).
 */
export interface SiteGuardsLike {
  /**
   * The pack's stops and guards before a tool acts. A re-check of the same call after a strategy
   * wait passes the decisions the earlier run returned (`settled`) and acts only on new ones.
   *
   * @returns every guard decision acted on so far
   * @throws `SITE_OPERATOR_PENDING`, `URL_BLOCKED`, `SITE_ACTION_BLOCKED`
   */
  beforeTool(
    call: {
      readonly tool: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly session: Session;
    },
    settled?: ReadonlySet<string>,
  ): Promise<ReadonlySet<string>>;
}

/**
 * The before-action strategies of site packs on an agent's template session (spec 13 §9.4, §9.6):
 * `serialize-site`, `human-dwell`, `entry-warmup`, `humanize-input`, `single-focus`
 * (`SiteActionStrategies` satisfies it).
 */
export interface SiteActionsLike {
  /**
   * Runs a tool's handler inside the strategies; when the call waited for one, `recheck` (the
   * dispatcher's site gate) runs again after the wait and before the handler.
   *
   * @throws `TEMPLATE_BUSY` (`pace`), and what `recheck` throws
   */
  around<T>(
    call: {
      readonly tool: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly session: Session;
      readonly signal: AbortSignal;
    },
    run: () => Promise<T>,
    recheck?: () => Promise<void>,
  ): Promise<T>;
  /**
   * The warm-up before a navigation of `page` to `url`; resolves with the milliseconds it used.
   * After a warm-up, `recheck` runs before the agent's own navigation.
   */
  beforeGoto(call: {
    readonly tool: string;
    readonly session: Session;
    readonly page: Page;
    readonly url: string;
    readonly timeoutMs: number;
    readonly signal: AbortSignal;
    readonly recheck?: (() => Promise<void>) | null;
  }): Promise<number>;
  /** True when the site of `url` forces humanized input for the session. */
  forcesHumanize(session: Session, url: string): boolean;
}

/** The template surface `list_templates` and `launch_session.template` use (`TemplateService` satisfies it). */
export type TemplatesLike = Pick<TemplateService, 'enabled' | 'listForAgent' | 'launch'>;

/** Everything a tool handler may reach. Built once by the composition root; runtime objects never change. */
export interface ToolServices {
  readonly sessions: SessionService;
  /** `null` when no operator-request broker exists (stdio): both attention tools then refuse. */
  readonly attention: AttentionLike | null;
  readonly vault: VaultLike;
  readonly authStates: AuthStatesLike;
  readonly blocklist: BlocklistLike;
  /** Session templates (spec 13 §5). */
  readonly templates: TemplatesLike;
  /**
   * Agents wait while the operator signs in to a template's site (D-60): resolves at once when the
   * template is not paused, else when the window closes or the operator lets agents continue.
   * Absent when templates are off.
   *
   * @throws AppError `TEMPLATE_UNAVAILABLE` (`paused`) when the bounded wait runs out.
   */
  readonly templatePause?: {
    wait(templateId: string, name: string, signal?: AbortSignal): Promise<void>;
  };
  /** Site pack enforcement (spec 13 §9.3, §9.5); absent when templates or site packs are off. */
  readonly siteGuards?: SiteGuardsLike;
  /** Before-action strategies (spec 13 §9.4); absent when templates or site packs are off. */
  readonly siteActions?: SiteActionsLike;
  /**
   * The security intercepts holding template sessions (spec 13 §9.3, §9.5): a held session's tools
   * answer `SITE_OPERATOR_PENDING`. Absent when templates or site packs are off.
   */
  readonly siteHolds?: SiteHolds;
  readonly pageActions: PageActions;
  readonly fs: ToolFs;
  readonly redaction: ToolRedaction;
  readonly bus: EventBus<DomainEvents>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly runtime: RuntimeFacts;
}
