/** Admin JSON API routes for reviews. The shared record pages own the admin
 *  form. This module translates the wire body's item links into the record's
 *  input and hydrates the links on every answer. */

import { readPart } from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { settingsRead } from "#db/settings/read.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import { type AuthSession, withAuth } from "#features/auth/index.ts";
import { externalLinkReference } from "#features/external-sources/api-schema.ts";
import { externalIdHeldRefusal } from "#features/external-sources/db.ts";
import { holderOfExternalIdOrNull } from "#features/external-sources/new-record-link.ts";
import { jsonResponse } from "#features/http/response.ts";
import type { RouteHandlerFn } from "#features/http/router.ts";
import { mapById } from "#fp";
import {
  itemTargetOf,
  type WireItem,
  wireItemTargets,
} from "#shared/admin-api/item-links.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api/resources.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import type { Refusal } from "#shared/param-faults.ts";
import { requireValue } from "#shared/required-value.ts";
import type { RecordHydration } from "#shared/rest/crud-api-types.ts";
import { answerParsed, parseApiBody } from "#shared/rest/crud-parsers.ts";
import {
  recordApi,
  recordJsonPolicy,
  recordWireRow,
} from "#shared/rest/record-api.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { featureOffMessage } from "#shared/rest/resource-feature.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { AdminSession } from "#types";
import {
  type CreateReviewBody,
  createReviewInput,
  reviewListExtras,
  updateReviewInput,
} from "./api-schema.ts";
import { getReviewById, reviewItemTargetsPart } from "./db.ts";
import { reviewRecord } from "./record.ts";
import type { ReviewInput } from "./rule.ts";
import type { Review } from "./types.ts";

const STRIP_KEYS = ["url_index"] as const;

const targetsOf = (items: readonly WireItem[] | undefined): ItemLinkTarget[] =>
  (items ?? []).map(itemTargetOf);

const reviewHydration: RecordHydration<
  Review,
  ReadonlyMap<number, readonly ItemLinkTarget[]>
> = {
  extras: (rows, targetsByReview) =>
    mapById((row: Review) => ({
      items: wireItemTargets(targetsByReview.get(row.id) ?? []),
    }))(rows),
  part: reviewItemTargetsPart,
};

const respondWithReview = async (
  review: Review,
  status: number,
): Promise<Response> => {
  const extras = await runWithPrimaryReads(async () =>
    reviewHydration.extras(
      [review],
      await readPart(reviewHydration.part([review.id])),
    ),
  );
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
  hydrate: reviewHydration,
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

export const apiHandlers: Record<string, RouteHandlerFn> = {
  ...standardReviewRoutes,
  "POST /api/admin/reviews": handleCreateReview,
};
