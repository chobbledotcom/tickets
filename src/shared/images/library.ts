/**
 * The rules both surfaces of the image library share: the order the library
 * lists its images in, and which links restrict which admin roles.
 */
import type { TxScope } from "#db/client.ts";
import { getImageUsesForImage, getImageUsesForImageOn } from "#db/images.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { EnabledFeatures } from "#shared/admin/features.ts";
import { currentAdminSurface } from "#shared/admin-surface/context.ts";
import { ownNameOf } from "#shared/fp/records.ts";
import {
  type ItemLinkFeature,
  type ItemLinkTarget,
  type ItemLinkType,
  itemLinkFeature,
} from "#shared/item-links/target.ts";
import { compareByName } from "#shared/name-order.ts";
import { type AdminLevel, type Image, isSiteRole, isStaffRole } from "#types";

/** The image library's order: name ascending, then upload order. A row id
 * grows as records are created, so the lower id is the older upload. */
export const byNameThenUpload = (first: Image, second: Image): number =>
  compareByName(first, second) || first.id - second.id;

export type ImageAccessBlock = "site_content" | "warehouse";

export type ImageAccessRefusal = "images.news_gated" | "images.warehouse_gated";

/** Refusal locale key for each surface that blocks an admin role. */
export const IMAGE_ACCESS_KEYS: Record<ImageAccessBlock, ImageAccessRefusal> = {
  site_content: "images.news_gated",
  warehouse: "images.warehouse_gated",
};

const LINK_ACCESS = {
  site: { allows: isSiteRole, denial: "images.news_target_gated" },
  warehouse: { allows: isStaffRole, denial: "images.warehouse_target_gated" },
} as const satisfies Record<
  ItemLinkFeature,
  { allows: (level: AdminLevel) => boolean; denial: string }
>;

type ImageTargetRefusal =
  | (typeof LINK_ACCESS)[ItemLinkFeature]["denial"]
  | ItemLinkFeature;

export const isLinkFeature = ownNameOf(LINK_ACCESS);

/** Only a role that can link the target can see why its feature is off. */
export const itemLinkKindRefusal = (
  features: EnabledFeatures,
  kind: ItemLinkType,
): ImageTargetRefusal | null => {
  const feature = itemLinkFeature[kind];
  if (feature === null) return null;
  const access = LINK_ACCESS[feature];
  if (!access.allows(currentAdminSurface().adminLevel)) return access.denial;
  return features[feature] ? null : feature;
};

/** A role denial takes priority over a disabled feature on an earlier link. */
export const itemLinkTargetsRefusal = (
  items: readonly ItemLinkTarget[] | null | undefined,
): ImageTargetRefusal | null => {
  if (!items?.length) return null;
  const features = settingsRead.features;
  return items.reduce<ImageTargetRefusal | null>((first, { kind }) => {
    if (first !== null && !isLinkFeature(first)) return first;
    const refusal = itemLinkKindRefusal(features, kind);
    return refusal !== null && !isLinkFeature(refusal)
      ? refusal
      : (first ?? refusal);
  }, null);
};

/** Whether the current admin role is blocked from managing `imageId` on a
 *  restricted surface. Public Site content blocks managers. Warehouse stock
 *  blocks content-only editors. */
export const imageAccessBlock = async (
  imageId: number,
  tx?: TxScope,
): Promise<ImageAccessBlock | null> => {
  const adminLevel = currentAdminSurface().adminLevel;
  const checkSite = !LINK_ACCESS.site.allows(adminLevel);
  const checkWarehouse = !LINK_ACCESS.warehouse.allows(adminLevel);
  if (!checkSite && !checkWarehouse) return null;
  const uses = await (tx === undefined
    ? getImageUsesForImage(imageId)
    : getImageUsesForImageOn(tx, imageId));
  if (
    checkSite &&
    uses.some((use) => itemLinkFeature[use.itemType] === "site")
  ) {
    return "site_content";
  }
  if (
    checkWarehouse &&
    uses.some((use) => itemLinkFeature[use.itemType] === "warehouse")
  ) {
    return "warehouse";
  }
  return null;
};
