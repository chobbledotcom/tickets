/**
 * The rules both surfaces of the image library share: the order the library
 * lists its images in, and which links restrict which admin roles.
 */
import type { TxScope } from "#db/client.ts";
import { getImageUsesForImage, getImageUsesForImageOn } from "#db/images.ts";
import {
  isSiteContentItemLinkType,
  isWarehouseItemLinkType,
} from "#shared/item-links/target.ts";
import { compareByName } from "#shared/name-order.ts";
import { type AdminLevel, type Image, isSiteRole, isStaffRole } from "#types";

/** The image library's order: name ascending, then upload order. A row id
 * grows as records are created, so the lower id is the older upload. */
export const byNameThenUpload = (first: Image, second: Image): number =>
  compareByName(first, second) || first.id - second.id;

export type ImageAccessBlock = "site_content" | "warehouse";

/** Whether `adminLevel` is blocked from managing `imageId` on a restricted
 *  surface. Public Site content blocks managers. Warehouse stock blocks
 *  content-only editors. */
export const imageAccessBlock = async (
  adminLevel: AdminLevel,
  imageId: number,
  tx?: TxScope,
): Promise<ImageAccessBlock | null> => {
  const checkSite = !isSiteRole(adminLevel);
  const checkWarehouse = !isStaffRole(adminLevel);
  if (!checkSite && !checkWarehouse) return null;
  const uses = await (tx === undefined
    ? getImageUsesForImage(imageId)
    : getImageUsesForImageOn(tx, imageId));
  if (
    checkSite &&
    uses.some((use) => isSiteContentItemLinkType(use.itemType))
  ) {
    return "site_content";
  }
  if (
    checkWarehouse &&
    uses.some((use) => isWarehouseItemLinkType(use.itemType))
  ) {
    return "warehouse";
  }
  return null;
};
