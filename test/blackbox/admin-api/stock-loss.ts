import { expect } from "@std/expect";
import { t } from "#i18n";
import { firstOf } from "#shared/required-value.ts";
import { reservationApi } from "#shared/stock/reservation-wire.ts";
import {
  bookingRequest,
  path,
  reviewed,
  saved,
} from "#test/blackbox/admin-api/stock-reservations.ts";
import { type Answer, type Api, expectJson } from "#test/blackbox/api.ts";

export const handoverPath = `${path}/handover`;
export const lossPreviewPath = `${path}/loss-preview`;
export const markLostPath = `${path}/mark-lost`;

export const reserveClaim = async (
  api: Api,
  attendeeId: number,
  stockItemId: number,
  quantity = 1,
  checkout = false,
) => {
  const body = await bookingRequest(api, attendeeId, stockItemId, quantity);
  const rows = saved(
    await api.post(
      path,
      await reviewed(api, checkout ? { ...body, checkout } : body),
    ),
  );
  const [row] = firstOf(rows, "Missing saved reservation row");
  return {
    body,
    owner: {
      attendee_id: body.attendee_id,
      listing_attendee_id: body.listing_attendee_id,
    },
    row,
  };
};

export const previewLoss = async (
  api: Api,
  owner: { attendee_id: number; listing_attendee_id: number },
  reservation_id: number,
) =>
  expectJson(
    await api.post(lossPreviewPath, { ...owner, reservation_id }),
    200,
    reservationApi.reviewLoss.responseSchema,
  );

export const commitLoss = async (
  api: Api,
  owner: { attendee_id: number; listing_attendee_id: number },
  row: { id: number; revision: number },
  previewToken: string,
) =>
  expectJson(
    await api.post(markLostPath, {
      ...owner,
      preview_token: previewToken,
      reservation_id: row.id,
      revision: row.revision,
    }),
    200,
    reservationApi.markLost.responseSchema,
  );

export const expectReviewConflict = (
  answer: Answer,
  expectedReservations: readonly unknown[],
) => {
  const body = expectJson(
    answer,
    409,
    reservationApi.reviewLoss.conflictSchema,
  );
  expect(body.error).toBe(t("stock.booking.conflict"));
  expect(body.reservations).toEqual(expectedReservations);
  return body.reservations;
};

export const expectLossConflict = (
  answer: Answer,
  expectedCode: "loss_preview_changed" | "refused",
  expectedReservations?: readonly unknown[],
) => {
  const body = expectJson(answer, 409, reservationApi.markLost.conflictSchema);
  expect(body.code).toBe(expectedCode);
  expect(body.error).toBe(
    expectedCode === "loss_preview_changed"
      ? t("stock.loss.changed")
      : t("stock.booking.conflict"),
  );
  if (expectedReservations) {
    expect(body.reservations).toEqual(expectedReservations);
  }
  return body.reservations;
};
