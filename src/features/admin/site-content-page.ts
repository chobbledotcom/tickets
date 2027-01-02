/**
 * The shared tabbed entity page for Site content editors (Pages, News). Both
 * are Site-gated (owner + editor) and share the same Edit / Images / Actions
 * shape. A caller supplies its entity's specifics and (for Pages) an extra
 * tab or two slotted between Edit and Images. Keeps the two editors from
 * drifting.
 */

import type { PagePart } from "#db/fill-together.ts";
import { panelPart, type TabDef } from "#features/admin/entity-pages.ts";
import { itemImagesPart } from "#features/images/item-routes.ts";
import { ItemImagesPanel } from "#features/images/templates.tsx";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminRecordPath } from "#shared/admin-surface/index.ts";
import type { SubmittedValueProps } from "#shared/forms/data.ts";
import type { ItemLinkType } from "#shared/item-links/target.ts";
import {
  type AdminRecord,
  type FullRowOf,
  type RecordShape,
  recordPageIds,
} from "#shared/rest/record.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { deleteLabelKeyOf } from "#templates/admin/delete-page.tsx";
import {
  defineEditEntityPage,
  type EditEntityPage,
  submittedValueProps,
  writeFormTab,
} from "./entity-write-tab.ts";

/** The Edit (and Items) tabs mutate the entity, so they hide in read-only
 * mode. Their POSTs bounce to /read-only there, so a bare-URL default must
 * not resolve onto an un-editable form. */
const imagesVisible = (): boolean => isStorageEnabled();

/** One Site content editor's page definition. `E` is the stored entity (it
 * carries its own numeric `id`). `extraTabs` slot in between Edit and Images
 * (Pages uses this for its Items manager). */
export interface SiteContentPageDef<E extends { id: number; name: string }> {
  /** The write route the delete action leads to. */
  deleteDestination: AdminDestinationId;
  /** The locale key for the delete action on the Actions tab. */
  deleteLabelKey: string;
  destination: AdminDestinationId;
  /** The Edit tab's fields form. */
  editPanel: (entity: E, submitted?: SubmittedValueProps) => JSX.Element;
  entityPart: (id: number) => PagePart<E | null>;
  extraTabs?: readonly TabDef<E>[];
  /** The image-use type for this entity's Images tab. */
  itemType: ItemLinkType;
  /** The list route that the nav marks. */
  navRoute: AdminDestinationId;
}

export const defineSiteContentPage = <E extends { id: number; name: string }>(
  def: SiteContentPageDef<E>,
): EditEntityPage<E> => {
  const imagesTab = writeFormTab<E>(
    "images",
    "entity.tab.images",
    panelPart(
      (id) =>
        itemImagesPart(def.itemType, id, adminRecordPath(def.destination, id)),
      ItemImagesPanel,
    ),
    { visibleWhen: imagesVisible },
  );
  return defineEditEntityPage<E>({
    deleteDestination: def.deleteDestination,
    deleteLabelKey: def.deleteLabelKey,
    destination: def.destination,
    edit: (entity, _ctx, rejected) =>
      Promise.resolve(def.editPanel(entity, submittedValueProps(rejected))),
    entityPart: def.entityPart,
    extraTabs: [...(def.extraTabs ?? []), imagesTab],
    guide: true,
    navRoute: def.navRoute,
  });
};

/** Bind a Site content page directly to its admin record's routes and delete
 * label so every editor shares one declaration shape. */
export const defineRecordContentPage = <
  Shape extends RecordShape & { row: { name: string } },
>(
  record: AdminRecord<Shape>,
  def: Omit<
    SiteContentPageDef<FullRowOf<Shape>>,
    "deleteDestination" | "deleteLabelKey" | "destination"
  >,
): EditEntityPage<FullRowOf<Shape>> =>
  defineSiteContentPage<FullRowOf<Shape>>({
    ...recordPageIds(record),
    deleteLabelKey: deleteLabelKeyOf(record),
    ...def,
  });
