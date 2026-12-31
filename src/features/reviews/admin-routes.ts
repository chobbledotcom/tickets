/** Admin reviews routes: list, add, edit, and delete one review. The shared
 *  record pages own the writes. This module binds them to the Site routes. */

import { settingsRead } from "#db/settings/read.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { entityPageById } from "#features/http/entity.ts";
import { htmlResponse } from "#features/http/response.ts";
import { adminPattern } from "#shared/admin-surface/index.ts";
import { getFlash } from "#shared/flash/context.ts";
import { parseItemLinkTargets } from "#shared/item-links/form.ts";
import { readItemLinkChoices } from "#shared/item-links/options.ts";
import {
  isReviewItemLinkType,
  ReviewItemLinkTypeSchema,
} from "#shared/item-links/target.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import type { AdminSession } from "#types";
import {
  adminReviewEditPage,
  adminReviewNewPage,
  getReviewPages,
  reviewDeletePage,
  reviewListIntro,
} from "./admin-templates.tsx";
import { reviewTargetsPart } from "./db.ts";
import { REVIEW_FIELDS } from "./fields.ts";
import { getReviewForm } from "./form.ts";
import { reviewRecord } from "./record.ts";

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
  parseExtraForm: (form) => parseItemLinkTargets(form, "reviewItems"),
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
  toInput: (values, _form, targets) => ({
    ...reviewInput(values),
    items: targets.filter((target) => isReviewItemLinkType(target.kind)),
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
