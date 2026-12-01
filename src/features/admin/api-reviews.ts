/** Admin JSON API routes for reviews. The shared record pages own the admin
 *  form. This module translates the wire body's item links into the record's
 *  input and hydrates the links on every answer. */

import { getItemTargetsForReview } from "#db/reviews.ts";
import { wireItemRef } from "#shared/admin-api-item-links.ts";
import type { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  createReviewInput,
  updateReviewInput,
} from "#shared/admin-api-reviews.ts";
import {
  type ItemLinkTarget,
  type ItemLinkType,
  itemLinkTargets,
} from "#shared/item-links/target.ts";
import { reviewRecord } from "#shared/records/reviews.ts";
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { recordApi } from "#shared/rest/record-api.ts";
import type { ReviewInput } from "#shared/reviews/rule.ts";
import type { Review } from "#shared/reviews/types.ts";

type WireItem = { readonly item_id: number; readonly item_type: ItemLinkType };

const targetsOf = (items: readonly WireItem[] | undefined): ItemLinkTarget[] =>
  (items ?? []).map((item) => itemLinkTargets.of(item.item_type)(item.item_id));

const wireItems = (targets: readonly ItemLinkTarget[]) =>
  targets.map(({ id, kind }) => wireItemRef(id, kind));

const reviewExtras = async (rows: readonly Review[]): Promise<HydratedRows> =>
  new Map(
    await Promise.all(
      rows.map(
        async (row) =>
          [
            row.id,
            { items: wireItems(await getItemTargetsForReview(row.id)) },
          ] as const,
      ),
    ),
  );

export const reviewApiRoutes = recordApi<
  typeof ADMIN_API_RESOURCES.reviews,
  RecordShapeOf<Review, ReviewInput>
>(reviewRecord, {
  hydrate: reviewExtras,
  hydrateAfterWrite: reviewExtras,
  stripKeys: ["url_index"],
  toCreateInput: (body) => createReviewInput(body, targetsOf(body.items)),
  toUpdateInput: async (body, existing) =>
    updateReviewInput(
      body,
      existing,
      body.items === undefined
        ? await getItemTargetsForReview(existing.id)
        : targetsOf(body.items),
    ),
});
