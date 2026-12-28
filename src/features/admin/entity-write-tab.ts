/**
 * The standard shape of an entity page's editing tabs: a write-form tab
 * holding one custom section whose loader builds the tab's form. Shared by
 * the attendee and listing entity pages so a tab definition is one mechanism,
 * not a per-page literal.
 */

import {
  defineEntityPage,
  deleteActionTab,
  type EntityPage,
  type EntityPageDef,
  overviewTab,
  type PageCtx,
  type PanelContent,
  panelSections,
  type SlotLoader,
  type TabDef,
  type TabGates,
  type TabPart,
} from "#features/admin/entity-pages.ts";
import type { AuthSession } from "#features/auth.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import type { FormParams, SubmittedValueProps } from "#shared/form-data.ts";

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

type EditWithPart<Entity> = {
  part: (rejected?: RejectedEdit) => TabPart<Entity>;
};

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
    edit: RejectedEditPanelLoader<Entity> | EditWithPart<Entity>,
  ): EditErrorRenderer =>
  (id, session, form, error) => {
    const rejected = { error, form };
    return getEntityPage().renderPage(session, id, editSlug, {
      panel:
        typeof edit === "function"
          ? (entity, ctx) => edit(entity, ctx, rejected)
          : edit.part(rejected),
      status: 400,
    });
  };

type PanelTab = <Entity>(
  slug: string,
  labelKey: string,
  load: PanelContent<Entity>,
  gates?: TabGates<Entity>,
) => TabDef<Entity>;

const panelTabWithIntent =
  (intent?: "view" | "write-form"): PanelTab =>
  (slug, labelKey, load, gates) => ({
    ...(intent ? { intent } : {}),
    labelKey,
    ...panelSections(load),
    slug,
    ...(gates?.visible ? { visible: gates.visible } : {}),
    ...(gates?.visibleWhen ? { visibleWhen: gates.visibleWhen } : {}),
  });

/** A tab with one custom-rendered panel, optionally gated. */
export const panelTab: PanelTab = panelTabWithIntent();

/** A write-form tab can supply a batched part. */
export const writeFormTab: PanelTab = panelTabWithIntent("write-form");

/** A record can open on an Overview before its Edit and Actions tabs. */
export type EditEntityPageDef<Entity extends { id: number; name: string }> =
  Omit<EntityPageDef<Entity>, "tabs" | "titleOf"> & {
    /** The write route the delete action leads to. */
    deleteDestination: AdminDestinationId;
    deleteLabelKey: string;
    deleteVisible?: (row: Entity, session: AuthSession) => boolean;
    edit: EditPanelLoader<Entity> | EditWithPart<Entity>;
    editSlug?: string;
    extraTabs?: readonly TabDef<Entity>[];
    overview?: TabPart<Entity>;
  };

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
    entityPart: _entityPart,
    extraTabs: configuredExtraTabs,
    load: _load,
    overview,
    ...page
  } = config;
  const extraTabs: readonly TabDef<Entity>[] = configuredExtraTabs ?? [];
  const source =
    config.entityPart !== undefined
      ? { entityPart: config.entityPart }
      : { load: config.load };
  const entityPage = defineEntityPage({
    ...page,
    ...source,
    tabs: [
      ...(overview ? [overviewTab(overview)] : []),
      writeFormTab(
        editSlug,
        "entity.tab.edit",
        typeof edit === "function" ? edit : edit.part(),
      ),
      ...extraTabs,
      {
        ...deleteActionTab<Entity>(deleteLabelKey, deleteDestination),
        ...(deleteVisible === undefined ? {} : { visible: deleteVisible }),
      },
    ],
    titleOf: (entity) => entity.name,
  });
  return {
    ...entityPage,
    renderEditError: editErrorRenderer(() => entityPage, editSlug, edit),
  };
};
