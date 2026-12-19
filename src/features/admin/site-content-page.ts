/**
 * The shared tabbed entity page for Site content editors (Pages, News). Both
 * are Site-gated (owner + editor) and share the same Edit / Images / Actions
 * shape. A caller supplies its record and its edit panel, plus any extra tabs
 * slotted between Edit and Images. Keeps the two editors from drifting.
 */

import type { TabDef } from "#routes/admin/entity-pages.ts";
import { adminRecordPath } from "#shared/admin-surface.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import type { ItemLinkType } from "#shared/item-links/target.ts";
import {
  type AdminRecord,
  type FullRowOf,
  type RecordShape,
  recordPageIds,
} from "#shared/rest/record.ts";
import { type EditEntityPage, imagesTab } from "./entity-write-tab.ts";
import { loadItemImagesPanel } from "./item-images.ts";
import { recordPanelPage } from "./record-edit-page.ts";

type NamedShape = RecordShape & { row: { name: string } };

/** One Site content editor's page definition. `extraTabs` slot between Edit
 *  and Images (Pages uses this for its Items manager). */
export interface SiteContentPageDef<E extends { id: number; name: string }> {
  /** The Edit tab's fields form. */
  editPanel: (entity: E, submitted?: SubmittedValueProps) => JSX.Element;
  extraTabs?: readonly TabDef<E>[];
  /** The image-use type for this entity's Images tab. */
  itemType: ItemLinkType;
}

export const defineSiteContentPage = <Shape extends NamedShape>(
  record: AdminRecord<Shape>,
  def: SiteContentPageDef<FullRowOf<Shape>>,
): EditEntityPage<FullRowOf<Shape>> => {
  const { destination } = recordPageIds(record);
  const images = imagesTab<FullRowOf<Shape>>((entity, { surface }) =>
    loadItemImagesPanel(
      def.itemType,
      entity.id,
      adminRecordPath(destination, entity.id),
      surface,
    ),
  );
  return recordPanelPage(record, def.editPanel, {
    extraTabs: [...(def.extraTabs ?? []), images],
    guide: true,
  });
};
