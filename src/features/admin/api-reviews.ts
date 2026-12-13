/** Admin JSON API routes for reviews. The shared record pages own the admin
 *  form. This module translates the wire body's item links into the record's
 *  input and hydrates the links on every answer. */

import {
  getItemTargetsForReviews,
  getItemTargetsForReviewsOnPrimary,
} from "#db/reviews.ts";
import { settingsRead } from "#db/settings/read.ts";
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
import { paramFault, type Refusal } from "#shared/param-faults.ts";
import { reviewRecord } from "#shared/records/reviews.ts";
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
import { hydrateById } from "#shared/rest/hydrate.ts";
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
): Result<ReviewInput, Refusal> => {
  if (session?.adminLevel !== "owner") {
    return errorResult(
      paramFault(
        "owner",
        "",
        "Only the owner can link a review to an external source.",
      ),
    );
  }
  if (!settingsRead.features.externalSources) {
    return errorResult(featureOffMessage("externalSources"));
  }
  return okResult({ ...input, externalLink: link });
};

const inputForCreate = (
  body: CreateReviewBody,
  _existing: null,
  session?: AdminSession,
): Result<ReviewInput, Refusal> => {
  const input = createReviewInput(body, targetsOf(body.items));
  const link = externalLinkReference({
    external_id: body.external_id,
    external_source_id: body.external_source_id,
  });
  if (!link.ok) return link;
  return link.value === undefined
    ? okResult(input)
    : withExternalLink(input, link.value, session);
};

export const reviewApiRoutes = recordApi(reviewRecord, {
  hydrate: reviewExtras,
  hydrateAfterWrite: (rows) =>
    reviewExtras(rows, getItemTargetsForReviewsOnPrimary),
  listExtras: ({ adminLevel }) =>
    adminLevel === "owner" && settingsRead.features.externalSources
      ? { external_ids_enabled: true }
      : {},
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
