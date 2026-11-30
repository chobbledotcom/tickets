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
import { itemLinkOptions } from "#shared/item-links/options.ts";
import { itemLinkTargets } from "#shared/item-links/target.ts";
import { reviewRecord } from "#shared/records/reviews.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import {
  adminReviewEditPage,
  adminReviewNewPage,
  getReviewPages,
  type ReviewLinkContent,
  reviewDeletePage,
  reviewListIntro,
} from "#templates/admin/reviews.tsx";
import {
  getReviewForm,
  reviewInputFromForm,
} from "#templates/fields/reviews.ts";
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

/** Refuse a review route while the reviews flag is off, after its role guard. */
type ReviewHandler = (
  request: Request,
  params?: RouteParams,
) => Promise<Response>;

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

export const adminHandlers = defineAdminRoutes({
  "GET /admin/site/reviews": withReviews(LIST_PATH, pages.listGet),
  "GET /admin/site/reviews/:id/delete": withReviews(
    DELETE_PATH,
    pages.deleteGet as ReviewHandler,
  ),
  "GET /admin/site/reviews/:id/edit": withReviews(
    EDIT_PATH,
    handleReviewEditGet as ReviewHandler,
  ),
  "GET /admin/site/reviews/new": withReviews(NEW_PATH, pages.newGet),
  "POST /admin/site/reviews": withReviews(LIST_PATH, pages.createPost),
  "POST /admin/site/reviews/:id/delete": withReviews(
    DELETE_PATH,
    pages.deletePost as ReviewHandler,
  ),
  "POST /admin/site/reviews/:id/edit": withReviews(
    EDIT_PATH,
    pages.editPost as ReviewHandler,
  ),
});
