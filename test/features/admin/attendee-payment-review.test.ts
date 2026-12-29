/** Owner-facing payment-review route behavior. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { deleteListing } from "#db/listings/delete.ts";
import { resetI18nForTest } from "#i18n";
import { handleRequest } from "#routes";
import { nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import { getAttendeeActivityLog } from "#test-utils/activity-log.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { parseFlashCookie } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectHtmlResponse, expectRedirect } from "#test-utils/assertions.ts";
import { extractInputValue } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  CLAIM_MIRROR,
  protectedStateOf,
  putRowState,
  REVIEW_MIRROR,
  reviewCase,
  rowStateSlot,
  storedRecordOf,
} from "#test-utils/payment-claim.ts";
import { finalizeProcessedPayment } from "#test-utils/processed-payments.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import {
  createTestManagerSession,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";

const ACTION = "payment-review";
const NAME = "Review Person";
const SUCCESS = "Payment review acknowledged";
const NOTHING = "This payment no longer needs review.";
const CLAIMED =
  "A refund for this payment is still in progress. Finish or re-run it before marking the payment reviewed.";

type ReviewContext = {
  attendeeId: number;
  cookie: string;
  csrfToken: string;
  listingId: number;
  sessionId: string;
};

const reviewUrl = (attendeeId: number): string =>
  `/admin/attendees/${attendeeId}/${ACTION}`;

const actionsUrl = (attendeeId: number): string =>
  `/admin/attendees/${attendeeId}/actions`;

const paymentReviewActivity = async (attendeeId: number) =>
  (await getAttendeeActivityLog(attendeeId)).filter(
    ({ message }) => message === "Payment review acknowledged by owner",
  );

const setReview = async (
  sessionId: string,
  caseId = `route-case-${sessionId}`,
): Promise<void> => {
  await putRowState(
    sessionId,
    await rowStateSlot({
      review: reviewCase({ kind: "partially_returned_obligation" }, caseId),
    }),
    REVIEW_MIRROR,
  );
};

const setupReview = async (review = true): Promise<ReviewContext> => {
  const listing = await createTestListing({});
  const attendee = await createTestAttendee(
    listing.id,
    listing.slug,
    NAME,
    "review@example.com",
  );
  const sessionId = `sess-review-route-${attendee.id}`;
  await finalizeProcessedPayment(sessionId, attendee.id);
  if (review) await setReview(sessionId);
  return {
    attendeeId: attendee.id,
    cookie: await testCookie(),
    csrfToken: await testCsrfToken(),
    listingId: listing.id,
    sessionId,
  };
};

const reviewFormIdentity = async ({ attendeeId, cookie }: ReviewContext) => {
  const page = await awaitTestRequest(reviewUrl(attendeeId), { cookie });
  const html = await expectHtmlResponse(
    page,
    200,
    "Mark payment reviewed",
    NAME,
  );
  return requireValue(
    extractInputValue(html, "reviewIdentity"),
    "The payment review form has no review identity",
  );
};

const submitReview = async (
  context: ReviewContext,
  { reviewIdentity, ...values }: Record<string, string> = {},
  cookie = context.cookie,
): Promise<Response> =>
  handleRequest(
    mockFormRequest(
      reviewUrl(context.attendeeId),
      {
        confirmIdentifier: NAME,
        csrfToken: context.csrfToken,
        reviewIdentity: reviewIdentity ?? (await reviewFormIdentity(context)),
        ...values,
      },
      cookie,
    ),
  );

describeWithEnv("admin payment review action", { db: true }, () => {
  describe("GET confirmation", () => {
    it("asks the owner to type the attendee name and keeps the return URL", async () => {
      const context = await setupReview();
      const returnUrl = `${actionsUrl(context.attendeeId)}#payment`;
      const path = `${reviewUrl(context.attendeeId)}?return_url=${encodeURIComponent(returnUrl)}`;
      const visit = async () =>
        expectHtmlResponse(
          await awaitTestRequest(path, { cookie: context.cookie }),
          200,
          "Mark payment reviewed",
          NAME,
          "type their name",
          "The safety hold stays in place",
          "does not contact the provider or change money.",
          'name="reviewIdentity"',
          'name="returnUrl"',
          returnUrl,
        );
      const { calls } = await measureWarmRequest(visit, visit);
      expect(calls).toBeLessThanOrEqual(2);
    });

    it("renders an accurate error when no review work remains", async () => {
      const context = await setupReview(false);
      const response = await awaitTestRequest(reviewUrl(context.attendeeId), {
        cookie: context.cookie,
      });

      await expectHtmlResponse(response, 400, NOTHING);
    });

    it("translates guard errors inside the current request", async () => {
      const context = await setupReview(false);
      using _env = withEnv({ I18N_REPLACEMENTS: "review|inspection" });
      resetI18nForTest();
      try {
        const response = await awaitTestRequest(reviewUrl(context.attendeeId), {
          cookie: context.cookie,
        });

        await expectHtmlResponse(
          response,
          400,
          "This payment no longer needs inspection.",
        );
      } finally {
        resetI18nForTest();
      }
    });
  });

  describe("POST confirmation", () => {
    it("requires a valid CSRF token", async () => {
      const context = await setupReview();
      const before = await storedRecordOf(context.sessionId);

      expect(
        (await submitReview(context, { csrfToken: "not-valid" })).status,
      ).toBe(403);
      expect(await storedRecordOf(context.sessionId)).toBe(before);
    });

    it("requires the exact attendee name", async () => {
      const context = await setupReview();
      const before = await storedRecordOf(context.sessionId);

      await expectFlashRedirect(
        reviewUrl(context.attendeeId),
        "Customer name does not match. Please type the exact customer name to confirm payment review.",
        false,
      )(
        await submitReview(context, {
          confirmIdentifier: "Somebody Else",
        }),
      );
      expect(await storedRecordOf(context.sessionId)).toBe(before);
    });

    it("uses trusted attendee and listing context and honors return_url", async () => {
      const context = await setupReview();
      const returnUrl = `/admin/attendees/${context.attendeeId}/activity`;
      const reviewIdentity = await reviewFormIdentity(context);

      await expectFlashRedirect(
        returnUrl,
        SUCCESS,
      )(
        await submitReview(context, {
          attendeeId: "999999",
          listingId: "999999",
          returnUrl,
          reviewIdentity,
        }),
      );

      expect(await protectedStateOf(context.sessionId)).toBe(REVIEW_MIRROR);
      expect(await storedRecordOf(context.sessionId)).not.toBe("");
      expect(await reviewFormIdentity(context)).toBe(reviewIdentity);
      expect(await paymentReviewActivity(context.attendeeId)).toEqual([
        expect.objectContaining({
          attendeeId: context.attendeeId,
          listingId: context.listingId,
          message: "Payment review acknowledged by owner",
        }),
      ]);
    });

    it("shows and acknowledges a review for a customer without a booking", async () => {
      const context = await setupReview();
      await deleteListing(context.listingId);

      await expectFlashRedirect(
        actionsUrl(context.attendeeId),
        SUCCESS,
      )(await submitReview(context));
      expect(await paymentReviewActivity(context.attendeeId)).toEqual([
        expect.objectContaining({
          attendeeId: context.attendeeId,
          listingId: null,
        }),
      ]);
    });

    it("treats a concurrent replay as already current and logs nothing", async () => {
      const context = await setupReview(false);
      const response = await submitReview(context, {
        reviewIdentity: "old-form",
      });

      expectRedirect(response, actionsUrl(context.attendeeId));
      const flash = parseFlashCookie(response);
      expect(flash.info).toBe(NOTHING);
      expect(flash.formToken).toBe(undefined);
      expect(await paymentReviewActivity(context.attendeeId)).toEqual([]);
    });

    it("treats acknowledgement replay as current and logs only once", async () => {
      const context = await setupReview();
      await submitReview(context);
      const replay = await submitReview(context);

      expectRedirect(replay, actionsUrl(context.attendeeId));
      expect(parseFlashCookie(replay).info).toBe(
        "This payment review was already acknowledged.",
      );
      expect(await paymentReviewActivity(context.attendeeId)).toHaveLength(1);
      expect(await protectedStateOf(context.sessionId)).toBe(REVIEW_MIRROR);
    });

    it("rejects a stale form after a newer review case opens", async () => {
      const context = await setupReview();
      const reviewIdentity = await reviewFormIdentity(context);
      await setReview(context.sessionId, "new-route-case");

      await expectFlashRedirect(
        reviewUrl(context.attendeeId),
        "The payment review changed. Check the current details and confirm again.",
        false,
      )(await submitReview(context, { reviewIdentity }));
      expect(await paymentReviewActivity(context.attendeeId)).toEqual([]);
    });

    it("keeps an in-progress claim and review for a later retry", async () => {
      const context = await setupReview(false);
      await putRowState(
        context.sessionId,
        await rowStateSlot({
          claim: {
            attendeeIds: [context.attendeeId],
            commandId: "test-review-command",
            phase: "checking",
            scope: "attendee_set",
            writtenAt: nowIso(),
          },
          review: reviewCase({ kind: "partially_returned_obligation" }),
        }),
        CLAIM_MIRROR,
      );
      const returnUrl = actionsUrl(context.attendeeId);

      await expectHtmlResponse(
        await awaitTestRequest(reviewUrl(context.attendeeId), {
          cookie: context.cookie,
        }),
        400,
        CLAIMED,
      );

      await expectFlashRedirect(
        `${reviewUrl(context.attendeeId)}?return_url=${encodeURIComponent(
          returnUrl,
        )}`,
        CLAIMED,
        false,
      )(await submitReview(context, { returnUrl, reviewIdentity: "old-form" }));
      expect(await protectedStateOf(context.sessionId)).toBe(CLAIM_MIRROR);
      expect(await paymentReviewActivity(context.attendeeId)).toEqual([]);
    });

    it("managers receive 403 and cannot acknowledge the review", async () => {
      const context = await setupReview();
      const before = await storedRecordOf(context.sessionId);
      const manager = await createTestManagerSession(
        "payment-review-manager-post",
        "payment-review-manager-post",
      );

      expect((await submitReview(context, {}, manager)).status).toBe(403);
      expect(await storedRecordOf(context.sessionId)).toBe(before);
      expect(await paymentReviewActivity(context.attendeeId)).toEqual([]);
    });
  });
});
