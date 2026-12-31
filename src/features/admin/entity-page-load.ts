/**
 * Batched PagePart runner for tabbed admin entity pages.
 *
 * Stage 1 batches the entity read with id-keyed banner, title nav, and active
 * tab parts via `readWhenPresent`. Stage 2 runs one `readPage` for parts that
 * depend on the loaded entity. A tab that fails `visibleWhen(session)` or
 * read-only gating skips all SQL.
 */

import {
  knownPart,
  type PagePart,
  projectPart,
  readPage,
  readPart,
  readWhenPresent,
} from "#db/fill-together.ts";
import type {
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
import type { AuthSession } from "#features/auth/index.ts";
import {
  type FlankingNav,
  resolveTabsOrNull,
  type TabLink,
  tabPath,
} from "#shared/entity-pages/core.ts";
import { requireValue } from "#shared/required-value.ts";
import type { LoadedSection } from "#templates/admin/entity-pages.tsx";
import { navCtx } from "#templates/admin/nav.tsx";

export type TabGates<E> = {
  visible?: (entity: E, session: AuthSession) => boolean;
  visibleWhen?: (session: AuthSession) => boolean;
};

type PartLoader<Key, Value> = (
  key: Key,
  ctx: PageCtx,
) => PagePart<Value> | Promise<PagePart<Value>>;

export type PartFactory<Id extends EntityId, Value> = PartLoader<Id, Value>;

export type PostPartFactory<E, Value> = PartLoader<E, Value>;

export type TabRenderer<E> = (
  entity: E,
  ctx: PageCtx,
) => PanelBody | Promise<PanelBody>;

type Stage1Tab<E> =
  | {
      readonly kind: "after";
      readonly load: PostPartFactory<E, TabRenderer<E>>;
    }
  | { readonly kind: "ready"; readonly render: TabRenderer<E> };

export type TabPart<E, Id extends EntityId = number> = {
  readonly stage1: PartFactory<Id, Stage1Tab<E>>;
  readonly stage2?: undefined;
};

export type PostTabPart<E> = {
  readonly stage1?: undefined;
  readonly stage2: PostPartFactory<E, TabRenderer<E>>;
};

export type PanelTabPart<E, Id extends EntityId = number> =
  | TabPart<E, Id>
  | PostTabPart<E>;

export type EntityBannerPart<E, Id extends EntityId = number> = PartFactory<
  Id,
  (entity: E) => JSX.Element | null
>;

export type PostBannerPart<E> = PostPartFactory<E, JSX.Element | null>;

export type EntityTitleNavPart<E, Id extends EntityId = number> = PartFactory<
  Id,
  (entity: E, ctx: PageCtx) => FlankingNav | null
>;

export type TabSource<E, Id extends EntityId = number> =
  | { readonly sections: readonly Section<E>[] }
  | PanelTabPart<E, Id>;

export const toSections = (body: PanelBody): LoadedSection[] =>
  Array.isArray(body) ? body : [{ html: body, kind: "custom" }];

type PanelRender<E, Data> = (
  data: Data,
  entity: E,
  ctx: PageCtx,
) => PanelBody | Promise<PanelBody>;

const projectRenderer = <E, Data>(
  loaded: PagePart<Data>,
  render: PanelRender<E, Data>,
): PagePart<TabRenderer<E>> =>
  projectPart(
    loaded,
    (data) => (entity, renderCtx) => render(data, entity, renderCtx),
  );

const stage1Tab = <E, Input, Id extends EntityId>(
  part: PartFactory<Id, Input>,
  toTab: (value: Input) => Stage1Tab<E>,
): TabPart<E, Id> => ({
  stage1: async (id, ctx) => projectPart(await part(id, ctx), toTab),
});

export const panelPart = <E, Data, Id extends EntityId = number>(
  part: PartFactory<Id, Data>,
  render: PanelRender<E, Data>,
): TabPart<E, Id> =>
  stage1Tab(part, (data) => ({
    kind: "ready",
    render: (entity, renderCtx) => render(data, entity, renderCtx),
  }));

export const postPanelPart = <E, Data>(
  afterPart: PostPartFactory<E, Data>,
  render: PanelRender<E, Data>,
): PostTabPart<E> => ({
  stage2: async (entity, ctx) =>
    projectRenderer(await afterPart(entity, ctx), render),
});

export const twoStagePanelPart = <
  E,
  Stage1,
  Data,
  Id extends EntityId = number,
>(spec: {
  render: PanelRender<E, Data>;
  stage1: PartFactory<Id, Stage1>;
  stage2: (
    entity: E,
    ctx: PageCtx,
    first: Stage1,
  ) => PagePart<Data> | Promise<PagePart<Data>>;
}): TabPart<E, Id> =>
  stage1Tab(spec.stage1, (first) => ({
    kind: "after",
    load: postPanelPart(
      (entity: E, renderCtx: PageCtx) => spec.stage2(entity, renderCtx, first),
      spec.render,
    ).stage2,
  }));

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
  surface: navCtx(req.session.adminLevel),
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

const readStage1 = async <E, Id extends EntityId>(
  args: EntityLoadArgs<E, Id>,
  source: TabSource<E, Id>,
  ctx: PageCtx,
) => {
  const { def, req } = args;
  const [primary, banner, tab, titleNav] = await Promise.all([
    def.entityPart(req.id, ctx),
    optionalPart(def.bannerPart, req.id, ctx),
    "stage1" in source && source.stage1
      ? source.stage1(req.id, ctx)
      : knownPart(null),
    optionalPart(def.titleNavPart, req.id, ctx),
  ]);
  return readWhenPresent(primary, { banner, tab, titleNav });
};

const readStage2 = async <E>(
  postBanner: PostBannerPart<E> | undefined,
  afterFactory: PostPartFactory<E, TabRenderer<E>> | undefined,
  entity: E,
  ctx: PageCtx,
) => {
  if (postBanner === undefined && afterFactory === undefined) {
    return { banner: null, tab: null };
  }
  const [bannerPart, tabPart] = await Promise.all([
    postBanner ? postBanner(entity, ctx) : knownPart(null),
    afterFactory ? afterFactory(entity, ctx) : knownPart(null),
  ]);
  return readPage({ banner: bannerPart, tab: tabPart });
};

const resolveBanner = <E, Id extends EntityId>(
  def: EntityPageDef<E, Id>,
  loaded: { readonly banner: ((entity: E) => JSX.Element | null) | null },
  stage2: { readonly banner: JSX.Element | null },
  entity: E,
): JSX.Element | null =>
  def.postBannerPart !== undefined
    ? stage2.banner
    : loaded.banner
      ? loaded.banner(entity)
      : null;

const resolveActiveTab = async <E, Id extends EntityId>(
  tab: TabDef<E, Id>,
  preTab: TabDef<E, Id>,
  source: TabSource<E, Id>,
  loadedTab: Stage1Tab<E> | null,
  req: PageLoadRequest<E, Id>,
  base: string,
  ctx: PageCtx,
) => {
  if (req.opts.panel || tab === preTab) {
    return { activeCtx: ctx, activeSource: source, loadedTab };
  }
  const activeCtx = makeCtx(base, tab.slug, req);
  const nextTab =
    "stage1" in tab && tab.stage1
      ? await readPart(await tab.stage1(req.id, activeCtx))
      : null;
  return { activeCtx, activeSource: tab, loadedTab: nextTab };
};

export const loadEntityPage = async <E, Id extends EntityId>(
  def: EntityPageDef<E, Id>,
  req: PageLoadRequest<E, Id>,
  helpers: Helpers<E, Id>,
): Promise<LoadedEntityView<E> | null> => {
  const args: EntityLoadArgs<E, Id> = { def, helpers, req };
  const base = helpers.basePath(req.id);
  const preVisible = helpers.visibleBeforeEntity(req.session);
  const preTab = def.tabs.find(
    (tab) =>
      preVisible(tab) && (!req.requestedTab || tab.slug === req.requestedTab),
  );
  if (preTab === undefined) return null;
  const ctx = makeCtx(base, preTab.slug, req);
  const source = activeSourceOf(req, preTab, helpers);
  const loaded = await readStage1(args, source, ctx);
  if (loaded === null) return null;
  const entity = loaded.primary;
  const tab = resolveVisibleTabs(args, entity, base);
  if (!tab) return null;
  const { activeCtx, activeSource, loadedTab } = await resolveActiveTab(
    tab.active,
    preTab,
    source,
    loaded.tab,
    req,
    base,
    ctx,
  );
  const afterFactory =
    loadedTab?.kind === "after"
      ? loadedTab.load
      : "stage2" in activeSource
        ? activeSource.stage2
        : undefined;
  const stage2 = await readStage2(
    def.postBannerPart,
    afterFactory,
    entity,
    activeCtx,
  );
  const view = { ctx: activeCtx, entity, recordId: req.id };
  const readyRenderer =
    stage2.tab ?? (loadedTab?.kind === "ready" ? loadedTab.render : undefined);
  const sections =
    "sections" in activeSource
      ? Promise.all(
          activeSource.sections.map((section) =>
            helpers.loadSection(section, view),
          ),
        )
      : renderTabSections(
          requireValue(readyRenderer, "Missing tab renderer"),
          entity,
          activeCtx,
        );
  return finishView(args, entity, activeCtx, tab.links, {
    banner: resolveBanner(def, loaded, stage2, entity),
    sections,
    titleNav: loaded.titleNav ? loaded.titleNav(entity, activeCtx) : null,
  });
};
