/** Admin reviews routes: list, add, edit, and delete one review. The shared
 *  record pages own the writes. This module binds them to the Site routes. */

import { getItemTargetsForReview } from "#db/reviews.ts";
import { settings } from "#db/settings.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { entityPageById } from "#routes/entity.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { pageGuardAt } from "#routes/route-gates.ts";
import type { RouteParams } from "#routes/router.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { getFlash } from "#shared/flash-context.ts";
import { parseItemLinkTargets } from "#shared/item-links/form.ts";
import { itemLinkOptions } from "#shared/item-links/options.ts";
import { itemLinkTargets } from "#shared/item-links/target.ts";
import { REVIEW_FIELDS } from "#shared/records/review-fields.ts";
import { reviewRecord } from "#shared/records/reviews.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import {
  adminReviewEditPage,
  adminReviewNewPage,
  getReviewPages,
  type ReviewLinkContent,
  reviewDeletePage,
  reviewListIntro,
} from "#templates/admin/reviews.tsx";
import { getReviewForm } from "#templates/fields/reviews.ts";
import type { AdminSession } from "#types";

/** The linked records a review form offers, and the ones it already holds. */
const linkContent = async (
  session: AdminSession,
  reviewId?: number,
): Promise<ReviewLinkContent> => {
  const [options, targets] = await Promise.all([
    itemLinkOptions(session.adminLevel),
    reviewId === undefined
      ? Promise.resolve([])
      : getItemTargetsForReview(reviewId),
  ]);
  return {
    options,
    selected: new Set(targets.map(itemLinkTargets.key)),
  };
};

const reviewInput = formInput(REVIEW_FIELDS);

const pages = recordPages(reviewRecord, {
  form: getReviewForm(),
  renderDelete: reviewDeletePage,
  renderList: (rows, session, success) =>
    getReviewPages(
      reviewListIntro({
        introText: settings.reviewsIntroText,
      }),
    ).listPage(rows, session, success),
  renderNew: async (session, error) =>
    adminReviewNewPage(session, await linkContent(session), error),
  savePath: () => "/admin/site/reviews",
  toInput: (values, form) => ({
    ...reviewInput(values),
    items: parseItemLinkTargets(form, "reviewItems"),
  }),
  updateSavePath: () => "/admin/site/reviews",
});

const handleReviewEditGet = entityPageById(
  adminPattern("reviewEdit"),
  (id) => reviewRecord.load(id),
  async (review, session) =>
    htmlResponse(
      adminReviewEditPage(
        review,
        await linkContent(session, review.id),
        session,
        getFlash().error,
      ),
    ),
);

/** Refuse a review route while the reviews flag is off, after its role guard. */
type ReviewHandler = (
  request: Request,
  params: RouteParams,
) => Response | Promise<Response>;

const withReviews =
  (route: string, handler: ReviewHandler): ReviewHandler =>
  (request, params) =>
    pageGuardAt(route)(request, () =>
      settings.reviewsEnabled ? handler(request, params) : notFoundResponse(),
    );

const LIST_PATH = adminPattern("siteReviews");
const NEW_PATH = `${LIST_PATH}/new`;
const DELETE_PATH = adminPattern("reviewDelete");
const EDIT_PATH = adminPattern("reviewEdit");

/** The generated handler for one route. A missing route is a wiring bug. */
const served = (route: string): ReviewHandler => {
  const handler = pages[route];
  if (handler === undefined) {
    throw new Error(`The ${route} review route is not served`);
  }
  return handler;
};

const gated = (route: string): ReviewHandler =>
  withReviews(route.slice(route.indexOf(" ") + 1), served(route));

const editGet: ReviewHandler = (request, params) =>
  handleReviewEditGet(request, { id: params?.id as number });

export const adminHandlers = defineAdminRoutes({
  [`GET ${LIST_PATH}`]: gated(`GET ${LIST_PATH}`),
  [`GET ${NEW_PATH}`]: gated(`GET ${NEW_PATH}`),
  [`POST ${LIST_PATH}`]: gated(`POST ${LIST_PATH}`),
  [`GET ${DELETE_PATH}`]: gated(`GET ${DELETE_PATH}`),
  [`POST ${DELETE_PATH}`]: gated(`POST ${DELETE_PATH}`),
  [`POST ${EDIT_PATH}`]: gated(`POST ${EDIT_PATH}`),
  [`GET ${EDIT_PATH}`]: withReviews(EDIT_PATH, editGet),
});
