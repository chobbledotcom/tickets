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
import type {
  AdminRouteIntent,
  AdminSurfaceContext,
} from "#shared/admin-surface/definitions.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import {
  adminDestination,
  adminDestinationAllowed,
  adminRecordPath,
} from "#shared/admin-surface.ts";
import {
  type DangerTagged,
  type FlankingNav,
  resolveTabsOrNull,
  splitActions,
  tabPath,
} from "#shared/entity-pages/core.ts";
import { adminSurfaceContext } from "#shared/site-features.ts";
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
  surface: AdminSurfaceContext;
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
 * role or data: its `labelKey` and its server-side `visible` guard. */
export interface AdminGatedItem<E> {
  labelKey: string;
  visible?: (
    entity: E,
    session: AuthSession,
    surface: AdminSurfaceContext,
  ) => boolean;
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

/** A tab that reads its banner and body together. */
export type PanelLoader<E> = (
  entity: E,
  ctx: PageCtx,
) => Promise<{ banner: JSX.Element | null; panel: JSX.Element }>;

/** Share one authorised read between the two views. */
export const panelWithBanner =
  <E, Data>({
    load,
    banner,
    render,
  }: {
    load: (entity: E, ctx: PageCtx) => Promise<Data>;
    banner: (
      entity: E,
      ctx: PageCtx,
      data: Data,
    ) => JSX.Element | null | Promise<JSX.Element | null>;
    render: (entity: E, ctx: PageCtx, data: Data) => JSX.Element;
  }): PanelLoader<E> =>
  async (entity, ctx) => {
    const data = await load(entity, ctx);
    return {
      banner: await banner(entity, ctx, data),
      panel: render(entity, ctx, data),
    };
  };

interface TabBase<E> extends AdminGatedItem<E> {
  intent?: AdminRouteIntent;
  slug: string;
}

export interface SectionTab<E> extends TabBase<E> {
  sections: readonly Section<E>[];
}

/** A hidden tab has no link and returns 404 before its loader runs. */
export type TabDef<E> =
  | SectionTab<E>
  | (TabBase<E> & { loadPanel: PanelLoader<E> });

export const overviewTab = <E>(
  content: readonly Section<E>[] | PanelLoader<E>,
): TabDef<E> => ({
  labelKey: "entity.tab.overview",
  slug: "",
  ...(typeof content === "function"
    ? { loadPanel: content }
    : { sections: content }),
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
  /** The requested slug can narrow record fields. Only the resolved tab
   * can load a panel. */
  load: (
    id: Id,
    session: AuthSession,
    requestedTab: string,
  ) => Promise<E | null>;
  /** The route that the nav marks. It defaults to the page's own route, which
   * puts a single-item page within its section: the top link lights, and the
   * "Add" sub-nav stays shut. A page under a route that the nav links, such
   * as a Site content editor, names that route to keep the sub-nav open. */
  navRoute?: AdminDestinationId;
  /** Extra content rendered inside the prose block beside the page `<h1>`
   *  (for example, the attendee page's "Add a note" link). */
  proseExtra?: SlotLoader<E>;
  tabs: readonly TabDef<E>[];
  /** Flanking controls around the `<h1>`, for example a built-site pager whose
   * arrows keep the viewer on the same tab. */
  titleNav?: (entity: E, ctx: PageCtx) => Promise<FlankingNav | null>;
  titleOf: (entity: E) => string;
}

/** The per-record view arguments the page parts share: the entity the part
 *  renders against, the page context, and the record id the page serves. */
type RecordView<E> = {
  ctx: PageCtx;
  entity: E;
  recordId: EntityId;
};

const resolveActions = <E>(
  actions: readonly ActionDef<E>[],
  { ctx, entity, recordId }: RecordView<E>,
): ResolvedAction[] =>
  actions
    .filter(
      (action) =>
        adminDestinationAllowed(action.destination, ctx.surface) &&
        action.visible?.(entity, ctx.session, ctx.surface) !== false,
    )
    .map((action) => ({
      descriptionKey: action.descriptionKey,
      href: action.href
        ? action.href(entity, ctx)
        : adminRecordPath(action.destination, recordId),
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
        surface: ctx.surface,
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

/** A submitted panel replaces the tab but keeps the record banner. */
const loadTab = async <E>(
  active: TabDef<E>,
  view: RecordView<E>,
  banner: SlotLoader<E> | undefined,
  replacement: SlotLoader<E> | undefined,
) => {
  const { entity, ctx } = view;
  const content = replacement
    ? { sections: [customSection(replacement)] }
    : active;
  if ("loadPanel" in content) {
    const loaded = await content.loadPanel(entity, ctx);
    const sections: LoadedSection[] = [{ html: loaded.panel, kind: "custom" }];
    return { banner: loaded.banner, sections };
  }
  const [sections, heading] = await Promise.all([
    Promise.all(content.sections.map((section) => loadSection(section, view))),
    resolveSlot(banner, entity, ctx),
  ]);
  return { banner: heading, sections };
};

export const defineEntityPage = <E, Id extends EntityId = number>(
  def: EntityPageDef<E, Id>,
): EntityPage<E, Id> => {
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
    const entity = await def.load(id, session, requestedTab);
    if (!entity) return notFoundResponse();
    const base = basePath(id);
    const surface = adminSurfaceContext(session.adminLevel);
    const tab = resolveTabsOrNull(
      def.tabs,
      (tab) =>
        !(surface.isReadOnly && tab.intent === "write-form") &&
        tab.visible?.(entity, session, surface) !== false,
      requestedTab,
      base,
    );
    if (!tab) return notFoundResponse();
    const ctx: PageCtx = {
      activeTabSlug: tab.active.slug,
      baseUrl: opts.baseUrl ?? "",
      query: opts.query ?? new URLSearchParams(),
      returnUrl: tabPath(base, tab.active.slug),
      session,
      surface,
      tabHref: (slug) => tabPath(base, slug),
    };
    const [{ sections, banner }, proseExtra, titleNav] = await Promise.all([
      loadTab(
        tab.active,
        { ctx, entity, recordId: id },
        def.banner,
        opts.panel,
      ),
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
        surface,
        tabs: tab.links,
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

/** Visibility predicate gated by an admin destination plus an optional rule. */
export const destinationTabVisible =
  <E>(
    destination: AdminDestinationId,
    extraVisible?: TabDef<E>["visible"],
  ): NonNullable<TabDef<E>["visible"]> =>
  (entity, session, surface) =>
    adminDestinationAllowed(destination, surface) &&
    extraVisible?.(entity, session, surface) !== false;

/** The standard write-only Actions tab for an entity whose only action is a
 * type-the-name delete confirmation. Hidden whenever the delete destination
 * itself is not allowed for the viewer's surface. */
export const deleteActionTab = <E>(
  labelKey: string,
  destination: AdminDestinationId,
  extraVisible?: TabDef<E>["visible"],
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
          labelKey,
        },
      ],
      kind: "actions",
      titleKey: "entity.tab.actions",
    },
  ],
  slug: "actions",
  visible: destinationTabVisible(destination, extraVisible),
});
