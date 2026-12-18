/** Admin JSON API routes for reviews. The shared record pages own the admin
 *  form. This module translates the wire body's item links into the record's
 *  input and hydrates the links on every answer. */

import {
  getItemTargetsForReviews,
  getItemTargetsForReviewsOnPrimary,
} from "#db/reviews.ts";
import { settingsRead } from "#db/settings/read.ts";
import { externalLinkReference } from "#shared/admin-api-external-sources.ts";
import {
  itemTargetOf,
  type WireItem,
  wireItemTargets,
} from "#shared/admin-api-item-links.ts";
import {
  type CreateReviewBody,
  createReviewInput,
  updateReviewInput,
} from "#shared/admin-api-reviews.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import { reviewRecord } from "#shared/records/reviews.ts";
import type { ApiResult, HydratedRows } from "#shared/rest/crud-api-types.ts";
import { hydrateById } from "#shared/rest/hydrate.ts";
import { recordApi } from "#shared/rest/record-api.ts";
import { okResult } from "#shared/result.ts";
import type { ReviewInput } from "#shared/reviews/rule.ts";
import type { Review } from "#shared/reviews/types.ts";
import { authorizeExternalLink } from "./api-external-sources.ts";

const targetsOf = (items: readonly WireItem[] | undefined): ItemLinkTarget[] =>
  (items ?? []).map(itemTargetOf);

const reviewExtras = (
  rows: readonly Review[],
  load = getItemTargetsForReviews,
): Promise<HydratedRows> =>
  hydrateById(rows, load, (_row, targets) => ({
    items: wireItemTargets(targets ?? []),
  }));

const inputForCreate = (body: CreateReviewBody): ApiResult<ReviewInput> => {
  const link = externalLinkReference(body);
  if (!link.ok) return link;
  const input = createReviewInput(body, targetsOf(body.items));
  return okResult(
    link.value === undefined ? input : { ...input, externalLink: link.value },
  );
};

export const reviewApiRoutes = recordApi(reviewRecord, {
  authorizeCreate: authorizeExternalLink("review"),
  hydrate: reviewExtras,
  hydrateAfterWrite: (rows) =>
    reviewExtras(rows, getItemTargetsForReviewsOnPrimary),
  response: ({ adminLevel }) => ({
    listExtras: () =>
      adminLevel === "owner" && settingsRead.features.externalSources
        ? { external_ids_enabled: true }
        : {},
  }),
  stripKeys: ["url_index"],
  toCreateInput: inputForCreate,
  toUpdateInput: (body, existing) =>
    okResult(
      updateReviewInput(
        body,
        existing,
        body.items === undefined ? null : targetsOf(body.items),
      ),
    ),
});
