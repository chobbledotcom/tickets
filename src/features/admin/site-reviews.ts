/** Admin reviews routes: list, add, edit, and delete one review. The shared
 *  record pages own the writes. This module binds them to the Site routes. */

import { reviewTargetsPart } from "#db/reviews.ts";
import { settingsRead } from "#db/settings/read.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { entityPageById } from "#features/entity.ts";
import { htmlResponse } from "#features/response.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { getFlash } from "#shared/flash-context.ts";
import { parseItemLinkTargets } from "#shared/item-links/form.ts";
import { readItemLinkChoices } from "#shared/item-links/options.ts";
import {
  isReviewItemLinkType,
  ReviewItemLinkTypeSchema,
} from "#shared/item-links/target.ts";
import { REVIEW_FIELDS } from "#shared/records/review-fields.ts";
import { reviewRecord } from "#shared/records/reviews.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import {
  adminReviewEditPage,
  adminReviewNewPage,
  getReviewPages,
  reviewDeletePage,
  reviewListIntro,
} from "#templates/admin/reviews.tsx";
import { getReviewForm } from "#templates/fields/reviews.ts";
import type { AdminSession } from "#types";

/** The linked records a review form offers, and the ones it already holds. */
const linkContent = (session: AdminSession, reviewId?: number) =>
  readItemLinkChoices(
    session.adminLevel,
    reviewId === undefined ? [] : reviewTargetsPart(reviewId),
    ReviewItemLinkTypeSchema.options,
  );

const reviewInput = formInput(REVIEW_FIELDS);

const pages = recordPages(reviewRecord, {
  form: getReviewForm(),
  renderDelete: reviewDeletePage,
  renderList: (rows, session, success) =>
    getReviewPages(
      reviewListIntro({
        enabled: settingsRead.reviewsEnabled,
        introText: settingsRead.reviewsIntroText,
      }),
    ).listPage(rows, session, success),
  renderNew: async (session, error) =>
    adminReviewNewPage(session, await linkContent(session), error),
  toInput: (values, form) => ({
    ...reviewInput(values),
    items: parseItemLinkTargets(form, "reviewItems").filter((target) =>
      isReviewItemLinkType(target.kind),
    ),
  }),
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

export const adminHandlers = defineAdminRoutes({
  ...pages,
  "GET /admin/site/reviews/:id/edit": handleReviewEditGet,
});
