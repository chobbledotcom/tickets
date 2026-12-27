/** Admin JSON API routes for reviews. The shared record pages own the admin
 *  form. This module translates the wire body's item links into the record's
 *  input and hydrates the links on every answer. */

import { holderOfExternalIdOrNull } from "#db/external-sources/new-record-link.ts";
import { externalIdHeldRefusal } from "#db/external-sources/queries.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { getItemTargetsForReviews, getReviewById } from "#db/reviews.ts";
import { settingsRead } from "#db/settings/read.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import { type AuthSession, withAuth } from "#features/auth.ts";
import { jsonResponse } from "#features/response.ts";
import type { RouteHandlerFn } from "#features/router.ts";
import { externalLinkReference } from "#shared/admin-api-external-sources.ts";
import {
  itemTargetOf,
  type WireItem,
  wireItemTargets,
} from "#shared/admin-api-item-links.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  type CreateReviewBody,
  createReviewInput,
  reviewListExtras,
  updateReviewInput,
} from "#shared/admin-api-reviews.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import { reviewRecord } from "#shared/records/reviews.ts";
import { requireValue } from "#shared/required-value.ts";
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
import { answerParsed, parseApiBody } from "#shared/rest/crud-parsers.ts";
import { hydrateById } from "#shared/rest/hydrate.ts";
import {
  recordApi,
  recordJsonPolicy,
  recordWireRow,
} from "#shared/rest/record-api.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { featureOffMessage } from "#shared/rest/resource-feature.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { ReviewInput } from "#shared/reviews/rule.ts";
import type { Review } from "#shared/reviews/types.ts";
import type { AdminSession } from "#types";

const STRIP_KEYS = ["url_index"] as const;

const targetsOf = (items: readonly WireItem[] | undefined): ItemLinkTarget[] =>
  (items ?? []).map(itemTargetOf);

const reviewExtras = (rows: readonly Review[]): Promise<HydratedRows> =>
  hydrateById(rows, getItemTargetsForReviews, (_row, targets) => ({
    items: wireItemTargets(targets ?? []),
  }));

const respondWithReview = async (
  review: Review,
  status: number,
): Promise<Response> => {
  const extras = await runWithPrimaryReads(() => reviewExtras([review]));
  return jsonResponse(
    {
      review: {
        ...recordWireRow(review, STRIP_KEYS),
        ...extras.get(review.id),
      },
    },
    status,
  );
};

const existingExternalReviewResponse = (link: {
  readonly externalId: string;
  readonly sourceId: number;
}): Promise<Response | null> =>
  runWithPrimaryReads(async () => {
    const holder = await holderOfExternalIdOrNull(
      link.sourceId,
      link.externalId,
    );
    if (holder === null) return null;
    if (holder.linkType !== "review") {
      const refusal = externalIdHeldRefusal(holder.linkType, holder.linkId);
      return apiErrorResponse(refusal.message, refusal.status);
    }
    const existing = requireValue(
      await getReviewById(holder.linkId),
      `Review ${holder.linkId} is missing`,
    );
    return respondWithReview(existing, 200);
  });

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
  if (!settingsRead.features.externalSources) {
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
  const link = externalLinkReference({
    external_id: body.external_id,
    external_source_id: body.external_source_id,
  });
  if (!link.ok) return link;
  return link.value === undefined
    ? okResult(input)
    : withExternalLink(input, link.value, session);
};

const createOrReplayReview = async (
  input: ReviewInput,
  session: AuthSession,
): Promise<Response> => {
  const verdict = await reviewRecord.create(input, undefined, { session });
  if (verdict.kind === "written") return respondWithReview(verdict.row, 201);
  const recovered = input.externalLink
    ? await existingExternalReviewResponse(input.externalLink)
    : null;
  return recovered ?? apiFailureResponse(reviewRecord.api.label, verdict);
};

const handleCreateReview: RouteHandlerFn = (request) =>
  withAuth(request, recordJsonPolicy(reviewRecord.list), (session, rawBody) =>
    answerParsed(
      parseApiBody(ADMIN_API_RESOURCES.reviews.createBodySchema, rawBody),
      (body) =>
        answerParsed(inputForCreate(body, null, session), (input) =>
          createOrReplayReview(input, session),
        ),
    ),
  );

const standardReviewRoutes = recordApi(reviewRecord, {
  hydrate: reviewExtras,
  listExtras: ({ adminLevel }) =>
    reviewListExtras(
      adminLevel === "owner",
      settingsRead.features.externalSources,
    ),
  stripKeys: STRIP_KEYS,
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

export const reviewApiRoutes: Record<string, RouteHandlerFn> = {
  ...standardReviewRoutes,
  "POST /api/admin/reviews": handleCreateReview,
};
