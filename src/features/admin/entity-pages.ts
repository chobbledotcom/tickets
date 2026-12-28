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

import { type AuthSession, recordPageGuardFor } from "#features/auth.ts";
import { applyFlash } from "#features/csrf.ts";
import { htmlResponse, notFoundResponse } from "#features/response.ts";
import { getBaseUrl } from "#features/url.ts";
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
  splitActions,
  tabPath,
} from "#shared/entity-pages/core.ts";
import { isReadOnly, siteMode } from "#shared/read-only-mode.ts";
import type { AdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  entityPageView,
  type LoadedSection,
  type ResolvedAction,
  type SummaryRow,
} from "#templates/admin/entity-pages.tsx";
import type { IconName } from "#templates/components/actions.tsx";
import type { AdminLevel } from "#types";
import {
  type EntityBannerPart,
  type EntityTitleNavPart,
  loadEntityPage,
  type PartFactory,
  type TabGates,
  type TabPart,
  type TabSource,
  toSections,
} from "./entity-page-load.ts";

export {
  type EntityBannerPart,
  type EntityTitleNavPart,
  panelPart,
  type TabGates,
  type TabPart,
  type TabRenderer,
} from "./entity-page-load.ts";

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

/** A loader for one of a page's optional element slots (banner, guide footer,
 * prose extra) or a custom section. It turns the entity into markup, or null
 * to render nothing. */
export type SlotLoader<E> = (
  entity: E,
  ctx: PageCtx,
) => Promise<JSX.Element | null>;

/** Fields shared by any admin item that shows a label and can be hidden by
 * role: `intent`, `labelKey`, session-only `visibleWhen` (runs before SQL),
 * and data-dependent `visible`. */
export interface AdminGatedItem<E> extends TabGates<E> {
  intent?: AdminRouteIntent;
  labelKey: string;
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
      kind: "actions";
      titleKey: string;
      actions: readonly ActionDef<E>[];
    }
  | {
      kind: "custom";
      load: SlotLoader<E>;
    };

/** A tab can supply one custom panel or several standard sections. */
export type PanelBody = JSX.Element | null | LoadedSection[];

/** A tab that reads its banner and body together. Removed once every page
 * uses `entityPart` + `bannerPart`. */
export type PanelLoader<E> = (
  entity: E,
  ctx: PageCtx,
) => Promise<{ banner: JSX.Element | null; sections: LoadedSection[] }>;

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
    render: (entity: E, ctx: PageCtx, data: Data) => PanelBody;
  }): PanelLoader<E> =>
  async (entity, ctx) => {
    const data = await load(entity, ctx);
    const heading = await banner(entity, ctx, data);
    const body = render(entity, ctx, data);
    return {
      banner: heading,
      sections: toSections(body),
    };
  };

export type BannerPanel<E> = { loadPanel: PanelLoader<E> };

/** A hidden tab has no link and returns 404 before its loader runs. */
export type TabDef<E, Id extends EntityId = number> = AdminGatedItem<E> & {
  slug: string;
} & TabSource<E, Id>;

export const OVERVIEW_TAB = { labelKey: "entity.tab.overview", slug: "" };

export const overviewTab = <E, Id extends EntityId = number>(
  content: readonly Section<E>[] | TabPart<E, Id> | PanelLoader<E>,
): TabDef<E, Id> =>
  Array.isArray(content)
    ? { ...OVERVIEW_TAB, sections: content }
    : typeof content === "function"
      ? { ...OVERVIEW_TAB, loadPanel: content }
      : { ...OVERVIEW_TAB, ...(content as TabPart<E, Id>) };

/** One summary section: the entity's own rows in the table view. */
export const summarySection = <E>(
  rows: (entity: E, ctx: PageCtx) => Promise<SummaryRow[]>,
): Section<E> => ({ kind: "summary", rows });

type EntitySource<E, Id extends EntityId> =
  | {
      entityPart: PartFactory<Id, E | null>;
      load?: undefined;
    }
  | {
      entityPart?: undefined;
      /** Only a visible tab can share the record read. A replacement panel owns
       * its data after a refused save. */
      load: (
        id: Id,
        session: AuthSession,
        requestedTab: string,
        opts: RenderPageOpts<E, Id>,
      ) => Promise<E | null>;
    };

/** One entity's whole page, as data. */
export type EntityPageDef<E, Id extends EntityId = number> = EntitySource<
  E,
  Id
> & {
  /** The roles this page's tabs serve when the folded floor beneath the record path
   * is wider than the tabs — see `recordPageGuardFor` (the scanner doors are routes). */
  audience?: readonly AdminLevel[];
  /** Always-visible region above the tab strip (alerts, notes, status). */
  banner?: SlotLoader<E>;
  /** Stage 1 id-keyed banner part batched with the entity read. */
  bannerPart?: EntityBannerPart<E, Id>;
  /** The route this page serves. Its declaration gives the page both its URLs
   * and its GET auth floor — the weakest role that can see any tab. Neither
   * is written here a second time. */
  destination: AdminDestinationId;
  /** The guide link under the body. */
  guide?: AdminPageSpec["guide"];
  /** The route that the nav marks. It defaults to the page's own route, which
   * puts a single-item page within its section: the top link lights, and the
   * "Add" sub-nav stays shut. A page under a route that the nav links, such
   * as a Site content editor, names that route to keep the sub-nav open. */
  navRoute?: AdminDestinationId;
  /** Extra content rendered inside the prose block beside the page `<h1>`
   *  (for example, the attendee page's "Add a note" link). */
  proseExtra?: SlotLoader<E>;
  tabs: readonly TabDef<E, Id>[];
  /** Flanking controls around the `<h1>`, for example a built-site pager whose
   * arrows keep the viewer on the same tab. */
  titleNav?: (entity: E, ctx: PageCtx) => Promise<FlankingNav | null>;
  /** Stage 1 id-keyed flanking controls batched with the entity read. */
  titleNavPart?: EntityTitleNavPart<E, Id>;
  titleOf: (entity: E) => string;
};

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
        adminDestinationAllowed(
          action.destination,
          ctx.session.adminLevel,
          siteMode(),
        ) && action.visible?.(entity, ctx.session) !== false,
    )
    .map((action) => ({
      descriptionKey: action.descriptionKey,
      href: action.href
        ? action.href(entity, ctx)
        : adminRecordPath(action.destination, recordId),
      icon: action.icon,
      labelKey: action.labelKey,
    }));

/** A panel that already has its action data uses the same link checks. */
export const actionSection = <E>(
  actions: readonly ActionDef<E>[],
  titleKey: string,
  view: RecordView<E>,
): LoadedSection => {
  const { plain, danger } = splitActions(actions);
  return {
    danger: resolveActions(danger, view),
    kind: "actions",
    plain: resolveActions(plain, view),
    titleKey,
  };
};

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
    case "actions":
      return actionSection(section.actions, section.titleKey, {
        ctx,
        entity,
        recordId,
      });
    case "custom":
      return { html: await section.load(entity, ctx), kind: "custom" };
  }
};

/** A single panel can keep the page banner or supply a batched part. */
export type PanelContent<E, Id extends EntityId = number> =
  | SlotLoader<E>
  | TabPart<E, Id>
  | BannerPanel<E>;

export const panelSections = <E, Id extends EntityId = number>(
  panel: PanelContent<E, Id>,
) =>
  typeof panel === "function" ? { sections: [customSection(panel)] } : panel;

/** Options for {@link EntityPage.renderPage}: an HTTP status (400 for
 * failure re-renders). It also takes an optional replacement panel for the
 * active tab (the failing form, submitted values and errors intact). */
export interface RenderPageOpts<E, Id extends EntityId = number> {
  baseUrl?: string;
  panel?: PanelContent<E, Id>;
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
    opts?: RenderPageOpts<E, Id>,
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

/** Session-only and read-only checks evaluated before collecting any SQL. */
export const visibleBeforeEntity = <E>(session: AuthSession) => {
  const readOnly = isReadOnly();
  return (tab: AdminGatedItem<E>): boolean =>
    !(readOnly && tab.intent === "write-form") &&
    tab.visibleWhen?.(session) !== false;
};

/** A tab that can join the record read must pass the same gate as its link. */
export const visibleTab = <E>(entity: E, session: AuthSession) => {
  const preVisible = visibleBeforeEntity<E>(session);
  return (tab: AdminGatedItem<E>): boolean =>
    preVisible(tab) && tab.visible?.(entity, session) !== false;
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
    opts: RenderPageOpts<E, Id> = {},
  ): Promise<Response> => {
    const loaded = await loadEntityPage(
      def,
      { id, opts, requestedTab, session },
      {
        basePath,
        loadSection,
        panelSections,
        resolveSlot,
        visibleBeforeEntity,
        visibleTab,
      },
    );
    if (loaded === null) return notFoundResponse();
    return htmlResponse(
      entityPageView({
        banner: loaded.banner,
        guide: def.guide,
        proseExtra: loaded.proseExtra,
        route: def.navRoute ?? def.destination,
        sections: loaded.sections,
        session,
        tabs: loaded.links,
        title: def.titleOf(loaded.entity),
        titleNav: loaded.titleNav,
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
export const deleteActionTab = <E, Id extends EntityId = number>(
  labelKey: string,
  destination: AdminDestinationId,
): TabDef<E, Id> => ({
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
