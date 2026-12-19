/**
 * The standard shape of an entity page's editing tabs: a write-form tab
 * holding one custom section whose loader builds the tab's form. Shared by
 * the attendee and listing entity pages so a tab definition is one mechanism,
 * not a per-page literal.
 */

import {
  customSection,
  defineEntityPage,
  deleteActionTab,
  destinationTabVisible,
  type EntityPage,
  type EntityPageDef,
  overviewTab,
  type PageCtx,
  type Section,
  type SectionTab,
  type SlotLoader,
  type TabDef,
} from "#routes/admin/entity-pages.ts";
import type { AuthSession } from "#routes/auth.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminDestination } from "#shared/admin-surface.ts";
import type { FormParams, SubmittedValueProps } from "#shared/form-data.ts";
import { isStaffRole } from "#types";

/** Tab visibility predicate for staff-only surfaces such as rosters and money. */
export const staffOnly = (_entity: unknown, session: AuthSession): boolean =>
  isStaffRole(session.adminLevel);

const makeTab = <Entity>(
  slug: string,
  labelKey: string,
  sections: readonly Section<Entity>[],
  visible?: TabDef<Entity>["visible"],
  intent?: TabDef<Entity>["intent"],
): SectionTab<Entity> => ({
  ...(intent ? { intent } : {}),
  labelKey,
  sections,
  slug,
  ...(visible ? { visible } : {}),
});

/** A link-only tab served outside the tab framework (for example scanner). */
export const linkTab = <Entity>(
  slug: string,
  labelKey: string,
  visible?: TabDef<Entity>["visible"],
): TabDef<Entity> => makeTab(slug, labelKey, [], visible);

export interface RejectedEdit {
  error: string;
  form: FormParams;
}

/** Props for a schema-rendered form's rejected submitted state. */
export const submittedValueProps = (
  rejected?: RejectedEdit,
): SubmittedValueProps =>
  rejected
    ? {
        error: rejected.error,
        values: rejected.form.toRenderValues(),
      }
    : {};

type EditPanelLoaderWith<
  Entity,
  RejectedArgs extends [rejected?: RejectedEdit],
> = (
  ...args: [entity: Entity, ctx: PageCtx, ...rejected: RejectedArgs]
) => ReturnType<SlotLoader<Entity>>;

export type EditPanelLoader<Entity> = EditPanelLoaderWith<
  Entity,
  [rejected?: RejectedEdit]
>;

type RejectedEditPanelLoader<Entity> = EditPanelLoaderWith<
  Entity,
  [rejected: RejectedEdit]
>;

export type EditErrorRenderer<Id = number> = (
  id: Id,
  session: AuthSession,
  form: FormParams,
  error: string,
) => Promise<Response>;

export interface EditEntityPage<Entity> extends EntityPage<Entity> {
  renderEditError: EditErrorRenderer;
}

/** Bind one page tab's submitted-error panel to its HTTP 400 renderer. */
export const editErrorRenderer =
  <Entity>(
    getEntityPage: () => EntityPage<Entity>,
    editSlug: string,
    edit: RejectedEditPanelLoader<Entity>,
  ): EditErrorRenderer =>
  (id, session, form, error) =>
    getEntityPage().renderPage(session, id, editSlug, {
      panel: (entity, ctx) => edit(entity, ctx, { error, form }),
      status: 400,
    });

export type PanelTab = <Entity>(
  slug: string,
  labelKey: string,
  load: SlotLoader<Entity>,
  visible?: TabDef<Entity>["visible"],
) => SectionTab<Entity>;

const panelTabWithIntent =
  (intent?: "view" | "write-form"): PanelTab =>
  (slug, labelKey, load, visible) =>
    makeTab(slug, labelKey, [customSection(load)], visible, intent);

/** A tab with one custom-rendered panel, optionally gated. */
export const panelTab: PanelTab = panelTabWithIntent();

/** A write-form tab with a single custom section, optionally gated. */
export const writeFormTab: PanelTab = panelTabWithIntent("write-form");

export const imagesTab = <Entity>(load: SlotLoader<Entity>): TabDef<Entity> =>
  writeFormTab(
    "images",
    "entity.tab.images",
    load,
    (_entity, _session, surface) => surface.features.storage,
  );

/** A write-form tab whose slug, audience, and required features come from
 *  the admin surface destination its form posts to. */
export const destinationWriteTab = <Entity>(
  destination: AdminDestinationId,
  labelKey: string,
  load: SlotLoader<Entity>,
  extraVisible?: TabDef<Entity>["visible"],
): TabDef<Entity> => {
  const { pattern } = adminDestination(destination);
  const slug = pattern.slice(pattern.lastIndexOf("/") + 1);
  return writeFormTab(
    slug,
    labelKey,
    load,
    destinationTabVisible(destination, extraVisible),
  );
};

/** A record can open on an Overview before its Edit and Actions tabs. */
export interface EditEntityPageDef<Entity extends { id: number; name: string }>
  extends Omit<EntityPageDef<Entity>, "tabs" | "titleOf"> {
  /** The write route the delete action leads to. */
  deleteDestination: AdminDestinationId;
  deleteLabelKey: string;
  deleteVisible?: (row: Entity, session: AuthSession) => boolean;
  edit: EditPanelLoader<Entity>;
  editSlug?: string;
  extraTabs?: readonly TabDef<Entity>[];
  overview?: SlotLoader<Entity>;
}

export const defineEditEntityPage = <
  Entity extends { id: number; name: string },
>(
  config: EditEntityPageDef<Entity>,
): EditEntityPage<Entity> => {
  const {
    deleteDestination,
    deleteLabelKey,
    deleteVisible,
    edit,
    editSlug = "edit",
    extraTabs: configuredExtraTabs,
    overview,
    ...page
  } = config;
  const extraTabs: readonly TabDef<Entity>[] = configuredExtraTabs ?? [];
  const entityPage = defineEntityPage({
    ...page,
    tabs: [
      ...(overview ? [overviewTab([customSection(overview)])] : []),
      writeFormTab(editSlug, "entity.tab.edit", edit),
      ...extraTabs,
      deleteActionTab<Entity>(deleteLabelKey, deleteDestination, deleteVisible),
    ],
    titleOf: (entity) => entity.name,
  });
  return {
    ...entityPage,
    renderEditError: editErrorRenderer(
      () => entityPage,
      editSlug,
      (entity, ctx, rejected) => edit(entity, ctx, rejected),
    ),
  };
};
