/** Admin reviews routes: list, add, edit, and delete one review. The shared
 *  record pages own the writes. This module binds them to the Site routes. */

import { getItemTargetsForReview } from "#db/reviews.ts";
import { settings } from "#db/settings.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { entityPageById, type IdRouteHandler } from "#routes/entity.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { getFlash } from "#shared/flash-context.ts";
import { itemLinkOptions } from "#shared/item-links/options.ts";
import { itemLinkTargets } from "#shared/item-links/target.ts";
import { reviewRecord } from "#shared/records/reviews.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import {
  adminReviewEditPage,
  adminReviewNewPage,
  getReviewPages,
  reviewDeletePage,
  type ReviewLinkContent,
  reviewListIntro,
} from "#templates/admin/reviews.tsx";
import {
  getReviewForm,
  reviewInputFromForm,
} from "#templates/fields/reviews.ts";
import type { AdminSession } from "#types";

const views = getReviewPages();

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
  routes: { delete: "reviewDelete", edit: "reviewEdit" },
  savePath: () => "/admin/site/reviews",
  toInput: (values, form) => reviewInputFromForm(values, form),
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

/** Refuse a review page while the reviews flag is off. */
const whenReviews =
  (handler: RequestRoute): RequestRoute =>
  (request) =>
    settings.reviewsEnabled ? handler(request) : notFoundResponse();

/** Refuse a review page with an id while the reviews flag is off. */
const whenReviewsById =
  (handler: IdRouteHandler): IdRouteHandler =>
  (request, params) =>
    settings.reviewsEnabled ? handler(request, params) : notFoundResponse();

export const adminHandlers = defineAdminRoutes({
  "GET /admin/site/reviews": whenReviews(pages.listGet),
  "GET /admin/site/reviews/:id/delete": whenReviewsById(pages.deleteGet),
  "GET /admin/site/reviews/:id/edit": whenReviewsById(handleReviewEditGet),
  "GET /admin/site/reviews/new": whenReviews(pages.newGet),
  "POST /admin/site/reviews": whenReviews(pages.createPost),
  "POST /admin/site/reviews/:id/delete": whenReviewsById(pages.deletePost),
  "POST /admin/site/reviews/:id/edit": whenReviewsById(pages.editPost),
});
