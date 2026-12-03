/** Admin JSON API routes for reviews. The shared record pages own the admin
 *  form. This module translates the wire body's item links into the record's
 *  input and hydrates the links on every answer. */

import {
  getItemTargetsForReviews,
  getItemTargetsForReviewsOnPrimary,
} from "#db/reviews.ts";
import { settings } from "#db/settings.ts";
import { wireItemTargets } from "#shared/admin-api-item-links.ts";
import type { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  type CreateReviewBody,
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
import { hydrateById } from "#shared/rest/hydrate.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { recordApi } from "#shared/rest/record-api.ts";
import { featureOffMessage } from "#shared/rest/resource-feature.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { ReviewInput } from "#shared/reviews/rule.ts";
import type { Review } from "#shared/reviews/types.ts";
import type { AdminSession } from "#types";
import { externalLinkReference } from "./api-external-sources.ts";

type WireItem = { readonly item_id: number; readonly item_type: ItemLinkType };

const targetsOf = (items: readonly WireItem[] | undefined): ItemLinkTarget[] =>
  (items ?? []).map((item) => itemLinkTargets.of(item.item_type)(item.item_id));

const reviewExtras = (
  rows: readonly Review[],
  load = getItemTargetsForReviews,
): Promise<HydratedRows> =>
  hydrateById(rows, load, (_row, targets) => ({
    items: wireItemTargets(targets ?? []),
  }));

const inputForCreate = (
  body: CreateReviewBody,
  _existing: null,
  session?: AdminSession,
): Result<ReviewInput> => {
  const input = createReviewInput(body, targetsOf(body.items));
  if (
    !input.ok ||
    (body.external_source_id === undefined && body.external_id === undefined)
  ) {
    return input;
  }
  if (session?.adminLevel !== "owner") {
    return errorResult(
      "Only the owner can link a review to an external source.",
    );
  }
  if (!settings.features.externalSources) {
    return errorResult(featureOffMessage("externalSources"));
  }
  const link = externalLinkReference(body);
  return link.ok
    ? okResult({ ...input.value, externalLink: link.value })
    : link;
};

export const reviewApiRoutes = recordApi<
  typeof ADMIN_API_RESOURCES.reviews,
  RecordShapeOf<Review, ReviewInput>
>(reviewRecord, {
  hydrate: reviewExtras,
  hydrateAfterWrite: (rows) =>
    reviewExtras(rows, getItemTargetsForReviewsOnPrimary),
  listExtras: ({ adminLevel }) =>
    adminLevel === "owner" && settings.features.externalSources
      ? { external_ids_enabled: true }
      : {},
  stripKeys: ["url_index"],
  toCreateInput: inputForCreate,
  toUpdateInput: (body, existing) =>
    updateReviewInput(
      body,
      existing,
      body.items === undefined ? null : targetsOf(body.items),
    ),
});
