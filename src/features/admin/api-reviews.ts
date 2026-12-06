/** Admin JSON API routes for reviews. The shared record pages own the admin
 *  form. This module translates the wire body's item links into the record's
 *  input and hydrates the links on every answer. */

import {
  getItemTargetsForReviews,
  getItemTargetsForReviewsOnPrimary,
} from "#db/reviews.ts";
import { settingsRead as settings } from "#db/settings/read.ts";
import {
  itemTargetOf,
  type WireItem,
  wireItemTargets,
} from "#shared/admin-api-item-links.ts";
import type { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  type CreateReviewBody,
  createReviewInput,
  updateReviewInput,
} from "#shared/admin-api-reviews.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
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

const targetsOf = (items: readonly WireItem[] | undefined): ItemLinkTarget[] =>
  (items ?? []).map(itemTargetOf);

const reviewExtras = (
  rows: readonly Review[],
  load = getItemTargetsForReviews,
): Promise<HydratedRows> =>
  hydrateById(rows, load, (_row, targets) => ({
    items: wireItemTargets(targets ?? []),
  }));

const withExternalLink = (
  input: ReviewInput,
  link: { readonly externalId: string; readonly sourceId: number },
  session?: AdminSession,
): Result<ReviewInput> => {
  if (session?.adminLevel !== "owner") {
    return errorResult(
      "Only the owner can link a review to an external source.",
    );
  }
  if (!settings.features.externalSources) {
    return errorResult(featureOffMessage("externalSources"));
  }
  return okResult({ ...input, externalLink: link });
};

const inputForCreate = (
  body: CreateReviewBody,
  _existing: null,
  session?: AdminSession,
): Result<ReviewInput> => {
  const input = createReviewInput(body, targetsOf(body.items));
  if (!input.ok) return input;
  const link = externalLinkReference({
    external_id: body.external_id,
    external_source_id: body.external_source_id,
  });
  if (!link.ok) return link;
  return link.value === undefined
    ? input
    : withExternalLink(input.value, link.value, session);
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
