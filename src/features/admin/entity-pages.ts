/**
 * The impure shell of the tabbed admin "edit X" framework. Tab resolution and
 * strip building are pure, in `#shared/entity-pages/core.ts`.
 *
 * A GET runs only the active tab's section loaders. That is where the
 * cold-start win comes from.
 *
 * A failed POST re-renders at 400 with the submitted values. It never redirects
 * and never depends on the best-effort form stash to reach the next GET.
 */

import type { ActivityLogEntry } from "#db/activity-log.ts";
import { type AuthSession, recordPageGuardFor } from "#routes/auth.ts";
import { applyFlash } from "#routes/csrf.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { getBaseUrl } from "#routes/url.ts";
import type { AdminRouteIntent } from "#shared/admin-surface/definitions.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import {
  adminDestination,
  adminDestinationAllowed,
  adminRecordPath,
} from "#shared/admin-surface.ts";
import {
  type DangerTagged,
  type FlankingNav,
  resolveTabSlug,
  splitActions,
  type TabState,
  tabLinks,
  tabPath,
} from "#shared/entity-pages/core.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { requireValue } from "#shared/required-value.ts";
import type { AdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  entityPageView,
  type LoadedSection,
  type ResolvedAction,
  type SummaryRow,
} from "#templates/admin/entity-pages.tsx";
import type { IconName } from "#templates/components/actions.tsx";
import { type AdminLevel, isOwnerRole } from "#types";

/** Entity row key: numeric ids for ordinary tables, strings for blind-index
 * keyed pages like /admin/history/:hmac. */
export type EntityId = number | string;

export interface PageCtx {
  /** The slug of the tab this request lands on — what sibling-page links
   * (for example, a pager's prev/next arrows) carry so following one keeps the tab. */
  activeTabSlug: string;
  /** The request's origin (for absolute links, for example the customer pay link).
   * Empty on POST failure re-renders, which never build absolute links. */
  baseUrl: string;
  /** The request's query string (for example a `return_url` a caller threaded in). */
  query: URLSearchParams;
  /** The canonical URL of the active tab — what sub-actions return to. */
  returnUrl: string;
  session: AuthSession;
  /** Mint a sibling tab's URL (for example, an Overview preview linking to the full
   * Activity tab). The only sanctioned way to build a tab URL. */
  tabHref: (slug: string) => string;
}

/** Add Actions-tab fields only owners need to load. */
export const prepareOwnerFields =
  <E>(
    load: (entity: E) => Promise<Partial<E>>,
  ): ((entity: E, ctx: PageCtx) => Promise<E>) =>
  async (entity, ctx) =>
    isOwnerRole(ctx.session.adminLevel)
      ? { ...entity, ...(await load(entity)) }
      : entity;

/** A loader for one of a page's optional element slots (banner, guide footer,
 * prose extra) or a custom section. It turns the entity into markup, or null
 * to render nothing. */
export type SlotLoader<E> = (
  entity: E,
  ctx: PageCtx,
) => Promise<JSX.Element | null>;

/** Fields shared by any admin item that shows a label and can be hidden by
 * role: its `intent`, its `labelKey`, and its server-side `visible` guard. */
export interface AdminGatedItem<E> {
  intent?: AdminRouteIntent;
  labelKey: string;
  visible?: (entity: E, session: AuthSession) => boolean;
}

/** An operator action. Its destination's declaration gives the action its
 * audience and its address. A route that narrows also hides its link, and a
 * dead or forbidden link cannot render. `visible` keeps only the
 * data-dependent gates the declaration cannot express. */
export interface ActionDef<E> extends AdminGatedItem<E>, DangerTagged {
  descriptionKey?: string;
  /** The route this action leads to. Its audience hides the link from a
   * viewer it refuses, and its path over the entity is the address. */
  destination: AdminDestinationId;
  /** Address override for a link the declaration cannot name: a query string
   * or an anchor (an SMS compose link, a page section). The audience still
   * comes from `destination`. */
  href?: (entity: E, ctx: PageCtx) => string;
  icon?: IconName;
}

/**
 * The closed union of section kinds. The loader below dispatches on `kind`
 * exhaustively — a new kind is a compile error there and in the renderer's
 * `SECTION_RENDERERS` until both arms exist.
 */
export type Section<E> =
  | {
      kind: "summary";
      rows: (entity: E, ctx: PageCtx) => Promise<SummaryRow[]>;
    }
  | {
      kind: "activity";
      load: (entity: E) => Promise<ActivityLogEntry[]>;
      /** Link "view all" into this tab (an Overview preview sets it). */
      viewAllTab?: string;
    }
  | {
      kind: "actions";
      titleKey: string;
      actions: readonly ActionDef<E>[];
      /** Optional per-tab augmentation run only when this (Actions) tab renders.
       * It lets an action's `visible` predicate gate on data too expensive to
       * gather in the page-wide `load` — for example, a decrypt that only the
       * Actions surface needs. Returns the entity the action predicates see. */
      prepare?: (entity: E, ctx: PageCtx) => Promise<E>;
    }
  | {
      kind: "custom";
      load: SlotLoader<E>;
    };

/** One tab: a URL segment, a strip label, and its ordered sections.
 * `visible` is evaluated server-side and IS authorization: a hidden tab is
 * absent from the strip and 404s when named directly. */
export interface TabDef<E> extends AdminGatedItem<E> {
  sections: readonly Section<E>[];
  slug: string;
}

/** The Overview tab: the strip label and slug every entity page shares, over
 *  the page's own sections. */
export const overviewTab = <E>(sections: readonly Section<E>[]): TabDef<E> => ({
  labelKey: "entity.tab.overview",
  sections,
  slug: "",
});

/** One summary section: the entity's own rows in the table view. */
export const summarySection = <E>(
  rows: (entity: E, ctx: PageCtx) => Promise<SummaryRow[]>,
): Section<E> => ({ kind: "summary", rows });

/** One entity's whole page, as data. */
export interface EntityPageDef<E, Id extends EntityId = number> {
  /** The roles this page's tabs serve when the folded floor beneath the record path
   * is wider than the tabs — see `recordPageGuardFor` (the scanner doors are routes). */
  audience?: readonly AdminLevel[];
  /** Always-visible region above the tab strip (alerts, notes, status). */
  banner?: SlotLoader<E>;
  /** The route this page serves. Its declaration gives the page both its URLs
   * and its GET auth floor — the weakest role that can see any tab. Neither
   * is written here a second time. */
  destination: AdminDestinationId;
  /** The guide link under the body. */
  guide?: AdminPageSpec["guide"];
  load: (id: Id, session: AuthSession) => Promise<E | null>;
  /** The route that the nav marks. It defaults to the page's own route, which
   * puts a single-item page within its section: the top link lights, and the
   * "Add" sub-nav stays shut. A page under a route that the nav links, such
   * as a Site content editor, names that route to keep the sub-nav open. */
  navRoute?: AdminDestinationId;
  /** Extra content rendered inside the prose block beside the page `<h1>`
   *  (for example, the attendee page's "Add a note" link). */
  proseExtra?: SlotLoader<E>;
  /** The record's id, for deriving an action's address from its destination.
   * Required only when a tab carries actions. */
  recordId?: RecordIdOf<E>;
  tabs: readonly TabDef<E>[];
  /** Flanking controls around the `<h1>`, for example a built-site pager whose
   * arrows keep the viewer on the same tab. */
  titleNav?: (entity: E, ctx: PageCtx) => Promise<FlankingNav | null>;
  titleOf: (entity: E) => string;
}

/** The record's id, for deriving an action's address from its destination. */
type RecordIdOf<E> = (entity: E) => string | number;

/** The record id, absent on a page with no Actions tab. */
type MaybeRecordIdOf<E> = RecordIdOf<E> | undefined;

/** The per-record view arguments the page parts share: the entity the part
 *  renders against, the page context, and the record id the page serves. */
type RecordView<E> = {
  ctx: PageCtx;
  entity: E;
  recordId: MaybeRecordIdOf<E>;
};

const resolveActions = <E>(
  actions: readonly ActionDef<E>[],
  { ctx, entity, recordId }: RecordView<E>,
): ResolvedAction[] =>
  actions
    .filter(
      (action) =>
        adminDestinationAllowed(
          action.destination,
          ctx.session.adminLevel,
          isReadOnly(),
        ) && action.visible?.(entity, ctx.session) !== false,
    )
    .map((action) => ({
      descriptionKey: action.descriptionKey,
      // `recordId` is set whenever a page carries actions: `defineEntityPage`
      // refuses an Actions tab without one, so this call always lands.
      href: action.href
        ? action.href(entity, ctx)
        : adminRecordPath(
            action.destination,
            requireValue(
              recordId,
              "Entity page Actions tab requires recordId",
            )(entity),
          ),
      icon: action.icon,
      labelKey: action.labelKey,
    }));

/** Run one section's IO, producing the renderer's plain view model. The
 * switch is exhaustive: without a `default`, a new kind fails to compile
 * until it returns here. */
const loadSection = async <E>(
  section: Section<E>,
  { ctx, entity, recordId }: RecordView<E>,
): Promise<LoadedSection> => {
  switch (section.kind) {
    case "summary":
      return { kind: "summary", rows: await section.rows(entity, ctx) };
    case "activity":
      return {
        entries: await section.load(entity),
        kind: "activity",
        viewAllHref:
          section.viewAllTab === undefined
            ? null
            : ctx.tabHref(section.viewAllTab),
      };
    case "actions": {
      const prepared = section.prepare
        ? await section.prepare(entity, ctx)
        : entity;
      const view = { ctx, entity: prepared, recordId };
      const { plain, danger } = splitActions(section.actions);
      return {
        danger: resolveActions(danger, view),
        kind: "actions",
        plain: resolveActions(plain, view),
        titleKey: section.titleKey,
      };
    }
    case "custom":
      return { html: await section.load(entity, ctx), kind: "custom" };
  }
};

/** Options for {@link EntityPage.renderPage}: an HTTP status (400 for
 * failure re-renders). It also takes an optional replacement panel for the
 * active tab (the failing form, submitted values and errors intact). */
export interface RenderPageOpts<E> {
  baseUrl?: string;
  panel?: SlotLoader<E>;
  query?: URLSearchParams;
  status?: number;
}

/** The bound page: `renderTab` for the two GET routes, `renderPage` for
 * POST failure re-renders, `path` for minting tab URLs everywhere else. */
export interface EntityPage<E, Id extends EntityId = number> {
  path: (id: Id, slug?: string) => string;
  renderPage: (
    session: AuthSession,
    id: Id,
    requestedTab: string,
    opts?: RenderPageOpts<E>,
  ) => Promise<Response>;
  renderTab: (
    request: Request,
    id: Id,
    requestedTab: string,
  ) => Promise<Response>;
}

const resolveSlot = <E>(
  loader: SlotLoader<E> | undefined,
  entity: E,
  ctx: PageCtx,
): Promise<JSX.Element | null> =>
  loader ? loader(entity, ctx) : Promise.resolve(null);

type ResolvedPageTab<E> = {
  active: TabDef<E>;
  activeSlug: string;
  states: TabState[];
};

const resolvePageTab = <E>(
  tabs: readonly TabDef<E>[],
  entity: E,
  session: AuthSession,
  requestedTab: string,
): ResolvedPageTab<E> | null => {
  const states: TabState[] = tabs.map((tab) => ({
    labelKey: tab.labelKey,
    slug: tab.slug,
    visible:
      !(isReadOnly() && tab.intent === "write-form") &&
      tab.visible?.(entity, session) !== false,
  }));
  const activeSlug = resolveTabSlug(states, requestedTab);
  if (activeSlug === null) return null;
  return {
    active: requireValue(
      tabs.find((tab) => tab.slug === activeSlug),
      `Missing tab definition for slug "${activeSlug}"`,
    ),
    activeSlug,
    states,
  };
};

const loadPageSections = async <E>(
  active: TabDef<E>,
  entity: E,
  ctx: PageCtx,
  panel: SlotLoader<E> | undefined,
  recordId: MaybeRecordIdOf<E>,
): Promise<LoadedSection[]> => {
  if (panel) return [{ html: await panel(entity, ctx), kind: "custom" }];
  return Promise.all(
    active.sections.map((section) =>
      loadSection(section, { ctx, entity, recordId }),
    ),
  );
};

export const defineEntityPage = <E, Id extends EntityId = number>(
  def: EntityPageDef<E, Id>,
): EntityPage<E, Id> => {
  // An action's address derives from the record id, so a page with an Actions
  // tab must name how to read it. A page without one never needs it.
  const hasActionTab = def.tabs.some((tab) =>
    tab.sections.some((section) => section.kind === "actions"),
  );
  if (hasActionTab && def.recordId === undefined) {
    throw new Error(
      `Entity page "${def.destination}" has an Actions tab but no recordId`,
    );
  }
  const basePath = (id: Id): string => adminRecordPath(def.destination, id);
  const route = adminDestination(def.destination);
  const guard = recordPageGuardFor(route, def.audience);
  const path = (id: Id, slug = ""): string => tabPath(basePath(id), slug);

  const renderPage = async (
    session: AuthSession,
    id: Id,
    requestedTab: string,
    opts: RenderPageOpts<E> = {},
  ): Promise<Response> => {
    const entity = await def.load(id, session);
    if (!entity) return notFoundResponse();
    const tab = resolvePageTab(def.tabs, entity, session, requestedTab);
    if (!tab) return notFoundResponse();
    const ctx: PageCtx = {
      activeTabSlug: tab.activeSlug,
      baseUrl: opts.baseUrl ?? "",
      query: opts.query ?? new URLSearchParams(),
      returnUrl: path(id, tab.activeSlug),
      session,
      tabHref: (slug) => path(id, slug),
    };
    const [sections, banner, proseExtra, titleNav] = await Promise.all([
      loadPageSections(tab.active, entity, ctx, opts.panel, def.recordId),
      resolveSlot(def.banner, entity, ctx),
      resolveSlot(def.proseExtra, entity, ctx),
      def.titleNav?.(entity, ctx) ?? null,
    ]);
    return htmlResponse(
      entityPageView({
        banner,
        guide: def.guide,
        proseExtra,
        route: def.navRoute ?? def.destination,
        sections,
        session,
        tabs: tabLinks(tab.states, basePath(id), tab.activeSlug),
        title: def.titleOf(entity),
        titleNav,
      }),
      opts.status ?? 200,
    );
  };

  const renderTab = (
    request: Request,
    id: Id,
    requestedTab: string,
  ): Promise<Response> =>
    guard(request, (session) => {
      applyFlash(request);
      return renderPage(session, id, requestedTab, {
        baseUrl: getBaseUrl(request),
        query: new URL(request.url).searchParams,
      });
    });

  return { path, renderPage, renderTab };
};

/** A tab section that renders custom markup from a loader — the common shape
 * every panel section shares. */
export const customSection = <E>(load: SlotLoader<E>): Section<E> => ({
  kind: "custom",
  load,
});

/** The standard write-only Actions tab for an entity whose only action is a
 * type-the-name delete confirmation. */
export const deleteActionTab = <E>(
  labelKey: string,
  destination: AdminDestinationId,
): TabDef<E> => ({
  intent: "write-form",
  labelKey: "entity.tab.actions",
  sections: [
    {
      actions: [
        {
          danger: true,
          destination,
          icon: "trash-2",
          intent: "write-form",
          labelKey,
        },
      ],
      kind: "actions",
      titleKey: "entity.tab.actions",
    },
  ],
  slug: "actions",
});
