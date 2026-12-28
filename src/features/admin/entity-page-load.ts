/**
 * Batched PagePart runner for tabbed admin entity pages.
 *
 * Stage 1 batches the entity read with id-keyed banner, title nav, and active
 * tab parts via `readWhenPresent`. A tab that fails `visibleWhen(session)` or
 * read-only gating skips all SQL.
 */

import {
  knownPart,
  type PagePart,
  projectPart,
  readWhenPresent,
} from "#db/fill-together.ts";
import type {
  BannerPanel,
  EntityId,
  EntityPageDef,
  PageCtx,
  PanelBody,
  PanelContent,
  RenderPageOpts,
  Section,
  SlotLoader,
  TabDef,
} from "#features/admin/entity-pages.ts";
import type { AuthSession } from "#features/auth.ts";
import {
  type FlankingNav,
  resolveTabsOrNull,
  type TabLink,
  tabPath,
} from "#shared/entity-pages/core.ts";
import { requireValue } from "#shared/required-value.ts";
import type { LoadedSection } from "#templates/admin/entity-pages.tsx";

export type TabGates<E> = {
  visible?: (entity: E, session: AuthSession) => boolean;
  visibleWhen?: (session: AuthSession) => boolean;
};

export type PartFactory<Id extends EntityId, Value> = (
  id: Id,
  ctx: PageCtx,
) => PagePart<Value> | Promise<PagePart<Value>>;

export type TabRenderer<E> = (
  entity: E,
  ctx: PageCtx,
) => PanelBody | Promise<PanelBody>;

export type TabPart<E, Id extends EntityId = number> = {
  readonly part: PartFactory<Id, TabRenderer<E>>;
};

export type EntityBannerPart<E, Id extends EntityId = number> = PartFactory<
  Id,
  (entity: E) => JSX.Element | null
>;

export type EntityTitleNavPart<E, Id extends EntityId = number> = PartFactory<
  Id,
  (entity: E, ctx: PageCtx) => FlankingNav | null
>;

export type TabSource<E, Id extends EntityId = number> =
  | { readonly sections: readonly Section<E>[] }
  | TabPart<E, Id>
  | BannerPanel<E>;

export const toSections = (body: PanelBody): LoadedSection[] =>
  Array.isArray(body) ? body : [{ html: body, kind: "custom" }];

export const panelPart = <E, Data, Id extends EntityId = number>(
  part: PartFactory<Id, Data>,
  render: (
    data: Data,
    entity: E,
    ctx: PageCtx,
  ) => PanelBody | Promise<PanelBody>,
): TabPart<E, Id> => ({
  part: async (id, ctx) =>
    projectPart(
      await part(id, ctx),
      (data) => (entity, renderCtx) => render(data, entity, renderCtx),
    ),
});

const makeCtx = <E, Id extends EntityId>(
  base: string,
  slug: string,
  req: PageLoadRequest<E, Id>,
): PageCtx => ({
  activeTabSlug: slug,
  baseUrl: req.opts.baseUrl ?? "",
  query: req.opts.query ?? new URLSearchParams(),
  returnUrl: tabPath(base, slug),
  session: req.session,
  tabHref: (target) => tabPath(base, target),
});

export type LoadedEntityView<E> = {
  readonly banner: JSX.Element | null;
  readonly entity: E;
  readonly links: TabLink[];
  readonly proseExtra: JSX.Element | null;
  readonly sections: LoadedSection[];
  readonly titleNav: FlankingNav | null;
};

export type PageLoadRequest<E, Id extends EntityId> = {
  readonly id: Id;
  readonly opts: RenderPageOpts<E, Id>;
  readonly requestedTab: string;
  readonly session: AuthSession;
};

type Helpers<E, Id extends EntityId> = {
  readonly basePath: (id: Id) => string;
  readonly loadSection: (
    section: Section<E>,
    view: { ctx: PageCtx; entity: E; recordId: EntityId },
  ) => Promise<LoadedSection>;
  readonly panelSections: (panel: PanelContent<E, Id>) => TabSource<E, Id>;
  readonly resolveSlot: (
    loader: SlotLoader<E> | undefined,
    entity: E,
    ctx: PageCtx,
  ) => Promise<JSX.Element | null>;
  readonly visibleBeforeEntity: (
    session: AuthSession,
  ) => (tab: TabDef<E, Id>) => boolean;
  readonly visibleTab: (
    entity: E,
    session: AuthSession,
  ) => (tab: TabDef<E, Id>) => boolean;
};

type EntityLoadArgs<E, Id extends EntityId> = {
  readonly def: EntityPageDef<E, Id>;
  readonly helpers: Helpers<E, Id>;
  readonly req: PageLoadRequest<E, Id>;
};

const resolveTabSections = <E, Id extends EntityId>(
  source: TabSource<E, Id>,
  loadedTab: TabRenderer<E> | null,
  view: { ctx: PageCtx; entity: E; recordId: EntityId },
  helpers: Helpers<E, Id>,
): Promise<LoadedSection[]> =>
  "sections" in source
    ? Promise.all(
        source.sections.map((section) => helpers.loadSection(section, view)),
      )
    : renderTabSections(
        requireValue(loadedTab, "Missing tab renderer"),
        view.entity,
        view.ctx,
      );

const optionalPart = <Id extends EntityId, Value>(
  factory: PartFactory<Id, Value> | undefined,
  id: Id,
  ctx: PageCtx,
) => (factory ? factory(id, ctx) : knownPart(null));

const activeSourceOf = <E, Id extends EntityId>(
  req: PageLoadRequest<E, Id>,
  tab: TabDef<E, Id>,
  helpers: Helpers<E, Id>,
): TabSource<E, Id> =>
  req.opts.panel ? helpers.panelSections(req.opts.panel) : tab;

const finishView = async <E, Id extends EntityId>(
  { def, helpers }: Pick<EntityLoadArgs<E, Id>, "def" | "helpers">,
  entity: E,
  ctx: PageCtx,
  links: TabLink[],
  slots: {
    readonly banner: Promise<JSX.Element | null> | JSX.Element | null;
    readonly sections: Promise<LoadedSection[]> | LoadedSection[];
    readonly titleNav: Promise<FlankingNav | null> | FlankingNav | null;
  },
): Promise<LoadedEntityView<E>> => {
  const [sections, banner, proseExtra, titleNav] = await Promise.all([
    slots.sections,
    slots.banner,
    helpers.resolveSlot(def.proseExtra, entity, ctx),
    slots.titleNav,
  ]);
  return { banner, entity, links, proseExtra, sections, titleNav };
};

const resolveVisibleTabs = <E, Id extends EntityId>(
  { def, helpers, req }: EntityLoadArgs<E, Id>,
  entity: E,
  base: string,
) =>
  resolveTabsOrNull(
    def.tabs,
    helpers.visibleTab(entity, req.session),
    req.requestedTab,
    base,
  );

const renderTabSections = async <E>(
  render: TabRenderer<E>,
  entity: E,
  ctx: PageCtx,
): Promise<LoadedSection[]> => toSections(await render(entity, ctx));

const loadBatchedEntityPage = async <E, Id extends EntityId>(
  args: EntityLoadArgs<E, Id> & {
    readonly def: EntityPageDef<E, Id> & {
      entityPart: PartFactory<Id, E | null>;
    };
  },
): Promise<LoadedEntityView<E> | null> => {
  const { def, helpers, req } = args;
  const base = helpers.basePath(req.id);
  const preVisible = helpers.visibleBeforeEntity(req.session);
  const preTab = def.tabs.find(
    (tab) =>
      preVisible(tab) && (!req.requestedTab || tab.slug === req.requestedTab),
  );
  if (preTab === undefined) return null;
  const ctx = makeCtx(base, preTab.slug, req);
  const source = activeSourceOf(req, preTab, helpers);
  const [primary, banner, tabPart, titleNav] = await Promise.all([
    def.entityPart(req.id, ctx),
    optionalPart(def.bannerPart, req.id, ctx),
    "part" in source ? source.part(req.id, ctx) : knownPart(null),
    optionalPart(def.titleNavPart, req.id, ctx),
  ]);
  const loaded = await readWhenPresent(primary, {
    banner,
    tab: tabPart,
    titleNav,
  });
  if (loaded === null) return null;
  const tab = resolveVisibleTabs(args, loaded.primary, base);
  if (!tab) return null;
  const entity = loaded.primary;
  return finishView(args, entity, ctx, tab.links, {
    banner: loaded.banner ? loaded.banner(entity) : null,
    sections: resolveTabSections(
      source,
      loaded.tab,
      { ctx, entity, recordId: req.id },
      helpers,
    ),
    titleNav: loaded.titleNav ? loaded.titleNav(entity, ctx) : null,
  });
};

export const loadEntityPage = async <E, Id extends EntityId>(
  def: EntityPageDef<E, Id>,
  req: PageLoadRequest<E, Id>,
  helpers: Helpers<E, Id>,
): Promise<LoadedEntityView<E> | null> => {
  if (def.entityPart !== undefined) {
    return loadBatchedEntityPage({ def, helpers, req });
  }
  const args: EntityLoadArgs<E, Id> = { def, helpers, req };
  const base = helpers.basePath(req.id);
  const entity = await def.load(
    req.id,
    req.session,
    req.requestedTab,
    req.opts,
  );
  if (!entity) return null;
  const tab = resolveVisibleTabs(args, entity, base);
  if (!tab) return null;
  const ctx = makeCtx(base, tab.active.slug, req);
  const content = activeSourceOf(req, tab.active, helpers);
  const panel =
    "loadPanel" in content
      ? await content.loadPanel(entity, ctx)
      : {
          banner: helpers.resolveSlot(def.banner, entity, ctx),
          sections: resolveTabSections(
            content,
            null,
            { ctx, entity, recordId: req.id },
            helpers,
          ),
        };
  return finishView(args, entity, ctx, tab.links, {
    banner: panel.banner,
    sections: panel.sections,
    titleNav: def.titleNav ? def.titleNav(entity, ctx) : null,
  });
};
