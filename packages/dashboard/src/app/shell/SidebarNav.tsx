/** @module app/shell/SidebarNav — nav items from the route table: expanded rows or 40px rail buttons with tooltips, badges (dot in the rail), "Not enabled" group only once `/system` is known; an item stays active on the pages that name it as `parent`, and only the most specific item is active (`/vault/log` lights Vault log, not Vault) */
import { Link, useRouterState } from '@tanstack/react-router';
import { Hint } from '@/components/ui/tooltip.tsx';
import { ICONS } from '@/lib/icons.ts';
import { cn } from '@/lib/utils.ts';
import { groupNavItems, useNavSignals } from './nav-signals.ts';
import { hasNestedNavItem, isUnder, type NavItem, useNavItems } from './use-route-table.ts';

export {
  groupNavItems,
  type NavCapabilities,
  sitesNeedingSignIn,
  useNavSignals,
} from './nav-signals.ts';

/** Props. */
export interface SidebarNavProps {
  readonly collapsed: boolean;
  readonly onNavigate?: () => void;
}

/** A nav badge: the count and what it counts, for screen readers and the rail tooltip. */
interface Badge {
  readonly count: number;
  readonly noun: string;
}

/** Sidebar nav. */
export function SidebarNav({ collapsed, onNavigate }: SidebarNavProps) {
  const items = useNavItems();
  const { capabilities, attentionOpen, confirmsOpen, signInsNeeded, packsToReview } =
    useNavSignals();
  const { enabled, disabled } = groupNavItems(items, capabilities);
  const badgeFor = (item: NavItem): Badge => {
    if (item.to === '/attention') return { count: attentionOpen, noun: 'open' };
    if (item.to === '/vault') return { count: confirmsOpen, noun: 'open' };
    if (item.to === '/templates') return { count: signInsNeeded, noun: 'need a sign-in' };
    if (item.to === '/site-packs') return { count: packsToReview, noun: 'to review' };
    return { count: 0, noun: '' };
  };
  const nested = (item: NavItem, list: readonly NavItem[]) =>
    item.parent !== undefined && list.some((other) => other.to === item.parent);
  return (
    <nav
      aria-label="Primary"
      className={cn(
        'flex min-h-0 flex-1 flex-col gap-1 overflow-x-hidden overflow-y-auto py-3',
        collapsed ? 'items-center px-2' : 'px-3',
      )}
    >
      <ul className={cn('flex flex-col gap-0.5', collapsed && 'items-center')}>
        {enabled.map((item) => (
          <li key={item.id}>
            <NavLink
              item={item}
              badge={badgeFor(item)}
              collapsed={collapsed}
              child={nested(item, enabled)}
              exact={hasNestedNavItem(item, items)}
              {...(onNavigate !== undefined && { onNavigate })}
            />
          </li>
        ))}
      </ul>
      {disabled.length > 0 ? (
        <>
          {collapsed ? (
            <div aria-hidden="true" className="my-2 h-px w-6 bg-sidebar-border" />
          ) : (
            <p className="mt-5 mb-1 px-2.5 text-xs font-medium text-muted-foreground">
              Not enabled
            </p>
          )}
          <ul className={cn('flex flex-col gap-0.5', collapsed && 'items-center')}>
            {disabled.map((item) => (
              <li key={item.id}>
                <NavLink
                  item={item}
                  badge={{ count: 0, noun: '' }}
                  collapsed={collapsed}
                  child={nested(item, disabled)}
                  exact={hasNestedNavItem(item, items)}
                  {...(onNavigate !== undefined && { onNavigate })}
                  locked
                />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </nav>
  );
}

function NavLink({
  item,
  badge: { count: badge, noun },
  collapsed,
  child = false,
  exact = false,
  locked = false,
  onNavigate,
}: {
  readonly item: NavItem;
  readonly badge: Badge;
  readonly collapsed: boolean;
  /** Indented under its parent item (expanded sidebar only). */
  readonly child?: boolean;
  /** Active on its own path only, because another item lives below it (`hasNestedNavItem`). */
  readonly exact?: boolean;
  readonly locked?: boolean;
  readonly onNavigate?: () => void;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // The router marks the item's own path; pages filed under it (`parent`) are marked here.
  const childActive = item.children.some((path) => isUnder(pathname, path));
  const Icon = ICONS[item.icon];
  const Lock = ICONS.lock;
  const badgeText = badge > 99 ? '99+' : String(badge);
  const link = (
    <Link
      to={item.to}
      onClick={onNavigate}
      activeOptions={{ exact, includeSearch: false }}
      // One accessible name that carries the count, so the visible badge (aria-hidden) is never read
      // twice ("Site packs, 3 to review3", review S-N1).
      aria-label={
        locked
          ? `${item.label} (not enabled)`
          : badge > 0
            ? `${item.label}, ${badge} ${noun}`
            : collapsed
              ? item.label
              : undefined
      }
      className={cn(
        'group/nav relative flex items-center rounded-md text-sidebar-foreground transition-colors duration-(--duration-fast) hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground',
        collapsed ? 'size-10 justify-center' : 'h-9 gap-3 px-2.5 text-base',
        child && !collapsed && 'ml-5 h-8 pl-2.5 text-sm',
        // Locked items stay readable (≥ 4.5:1) and look like any active item once opened.
        locked && 'text-muted-foreground',
        childActive && 'active font-medium',
      )}
      {...(childActive && { 'aria-current': 'page' as const })}
      activeProps={{ 'aria-current': 'page', className: 'active font-medium' }}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          'shrink-0 text-muted-foreground transition-colors group-hover/nav:text-sidebar-accent-foreground group-[.active]/nav:text-sidebar-accent-foreground',
          collapsed ? 'size-5' : child ? 'size-4' : 'size-4.5',
          locked && 'opacity-70 group-[.active]/nav:opacity-100',
        )}
      />
      {!collapsed ? <span className="min-w-0 flex-1 truncate">{item.label}</span> : null}
      {!collapsed && locked ? (
        <Lock aria-hidden="true" className="size-3.5 shrink-0 text-subtle-foreground" />
      ) : null}
      {badge > 0 && !collapsed ? (
        <span
          aria-hidden="true"
          className="flex h-5 min-w-5 items-center justify-center rounded-full bg-warn-solid px-1.5 text-xs font-semibold text-warn-on-solid tabular-nums"
        >
          {badgeText}
        </span>
      ) : null}
      {badge > 0 && collapsed ? (
        <span
          aria-hidden="true"
          className="absolute top-1.5 right-1.5 size-2 rounded-full bg-warn-solid ring-2 ring-sidebar"
        />
      ) : null}
    </Link>
  );
  if (!collapsed) return link;
  return (
    <Hint
      side="right"
      label={
        locked
          ? `${item.label} · not enabled`
          : badge > 0
            ? `${item.label} · ${badgeText} ${noun}`
            : item.label
      }
    >
      {link}
    </Hint>
  );
}
