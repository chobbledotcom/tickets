/** Shapes prepared for one stock item accessory link write. */

import type {
  KitLinkOptions,
  StockAccessoryFailure,
} from "#shared/stock/accessories.ts";
import type { CatalogImpactRefusal } from "#shared/stock/forecast/catalog-impact.ts";

type PackedEdgeLike = {
  readonly accessoryItemId: number;
  readonly packedInsideParent: unknown;
  readonly parentItemId: number;
};

export const packedParentIdIn = (
  edges: readonly PackedEdgeLike[],
  accessoryItemId: number,
): number | null =>
  edges.find(
    (edge) =>
      edge.accessoryItemId === accessoryItemId &&
      Boolean(edge.packedInsideParent),
  )?.parentItemId ?? null;

export type EncodedLinkOptions = {
  readonly packedInsideParent: number;
  readonly quantityRequired: number;
  readonly requiredInKit: number;
};

export const encodedOptions = (
  options: KitLinkOptions,
): EncodedLinkOptions => ({
  packedInsideParent: Number(options.packedInsideParent),
  quantityRequired: options.quantityRequired,
  requiredInKit: Number(options.requiredInKit),
});

export type PlannedKitLink =
  | { readonly refusal: StockAccessoryFailure | CatalogImpactRefusal }
  | {
      readonly accessoryName: string;
      readonly checkImpact: boolean;
      readonly options: KitLinkOptions;
      readonly parentName: string;
      readonly refusal: StockAccessoryFailure | null;
    };
