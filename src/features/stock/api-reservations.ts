import type * as v from "valibot";
import { handOver } from "#db/stock/handover.ts";
import * as loss from "#db/stock/loss.ts";
import {
  changeReservation,
  currentReservations,
  listReservations,
  reviewReservation,
} from "#db/stock/reservation-command.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import { jsonResponse } from "#features/http/response.ts";
import { t } from "#i18n";
import { type CamelCased, camelCaseKeys } from "#shared/column-names.ts";
import { readApiParams, requiredSingle } from "#shared/param-faults.ts";
import { parseApiBody } from "#shared/rest/api-body-fields.ts";
import { answerParsed, apiBodyRoute } from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";
import { featureOffResponse } from "#shared/rest/resource-feature.ts";
import { reservationApi } from "#shared/stock/reservation-wire.ts";
import { serializeWire } from "#shared/stock/wire.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";

const {
  reservations,
  reviewReservation: review,
  reserve,
  cancelReservation,
  handover,
  reviewLoss,
  markLost,
} = reservationApi;
/* jscpd:ignore-start -- static data, not code */
const wireList = serializeWire(reservations.responseSchema);
const wireReview = serializeWire(review.responseSchema);
const wireChange = serializeWire(reserve.responseSchema);
const wireHandover = serializeWire(handover.responseSchema);
const wireLossPreview = serializeWire(reviewLoss.responseSchema);
const wireLossResult = serializeWire(markLost.responseSchema);
const wireLossConflict = serializeWire(markLost.conflictSchema);
const wireConflict = serializeWire(reserve.conflictSchema);
/* jscpd:ignore-end */
const parseReservationQuery = readApiParams({
  attendee_id: requiredSingle(
    PositiveIntSchema,
    "must be a positive whole number",
  ),
});

export const listBookingReservations = (request: Request) => {
  const params = new URL(request.url).searchParams;
  return answerParsed(
    parseReservationQuery(params),
    async ({ attendee_id }) => {
      if (params.size !== 1) {
        return apiErrorResponse("Only attendee_id is allowed");
      }
      return jsonResponse(wireList(await listReservations(attendee_id)));
    },
  );
};

const post = apiBodyRoute(recordJsonPolicy("attendeeStock"));
type Owner = { attendee_id: number; listing_attendee_id: number };
type RequestFor<Body> = CamelCased<Omit<Body, keyof Owner>> & {
  bookingId: number;
};

type CommandRunner<Body, Out> = (
  attendeeId: number,
  request: RequestFor<Body>,
) => Promise<Out>;

const command = <Body extends Owner>(
  schema: v.GenericSchema<Body>,
  run: CommandRunner<Body, Response>,
) =>
  post((body) =>
    answerParsed(parseApiBody(schema, body), (parsed) => {
      const { attendee_id, listing_attendee_id, ...fields } = parsed;
      return run(attendee_id, {
        ...camelCaseKeys(fields),
        bookingId: listing_attendee_id,
      });
    }),
  );

const conflict = async (
  attendeeId: number,
  bookingId: number,
  reason: "refused" | "warehouse_disabled",
) => {
  if (reason === "warehouse_disabled") return featureOffResponse("warehouse");
  const rows = await currentReservations(attendeeId, bookingId);
  return jsonResponse(
    wireConflict({ error: t("stock.booking.conflict"), reservations: rows }),
    409,
  );
};

const change = async (
  attendeeId: number,
  request:
    | RequestFor<v.InferOutput<typeof reserve.bodySchema>>
    | RequestFor<v.InferOutput<typeof cancelReservation.bodySchema>>,
) => {
  const create = "reviewKey" in request;
  const result = await changeReservation(
    attendeeId,
    create
      ? { ...request, action: "reserve" }
      : { ...request, action: "cancel" },
  );
  if (typeof result === "string")
    return conflict(attendeeId, request.bookingId, result);
  const status = create ? 201 : 200;
  return jsonResponse(wireChange({ reservations: result.rows }), status);
};

const replyCommand = <Body extends Owner, T extends object>(
  schema: v.GenericSchema<Body>,
  run: CommandRunner<Body, T | "refused" | "warehouse_disabled">,
  ok: (value: T) => Response,
) =>
  command(schema, async (attendee, request) => {
    const result = await run(attendee, request);
    return typeof result === "string"
      ? conflict(attendee, request.bookingId, result)
      : ok(result);
  });

export const reservationHandlers = {
  cancelReservation: command(cancelReservation.bodySchema, change),
  handover: replyCommand(
    handover.bodySchema,
    (attendee, { action, bookingId, targets }) =>
      handOver(attendee, bookingId, action, targets.map(camelCaseKeys)),
    ({ rows: reservations, warnings }) =>
      jsonResponse(wireHandover({ reservations, warnings })),
  ),
  markLost: command(markLost.bodySchema, async (attendee, request) => {
    const result = await loss.markLost(
      attendee,
      request.bookingId,
      request.reservationId,
      request.revision,
      request.previewToken,
    );
    if (result === "warehouse_disabled") return featureOffResponse("warehouse");
    if (typeof result === "string") {
      const reservations = await currentReservations(
        attendee,
        request.bookingId,
      );
      const error =
        result === "loss_preview_changed"
          ? t("stock.loss.changed")
          : t("stock.booking.conflict");
      return jsonResponse(
        wireLossConflict({ code: result, error, reservations }),
        409,
      );
    }
    return jsonResponse(
      wireLossResult({
        reservations: result.rows,
        warnings: result.warnings,
      }),
    );
  }),
  reserve: command(reserve.bodySchema, change),
  reviewLoss: replyCommand(
    reviewLoss.bodySchema,
    (attendee, request) =>
      loss.reviewLoss(attendee, request.bookingId, request.reservationId),
    (result) => jsonResponse(wireLossPreview(result)),
  ),
  reviewReservation: replyCommand(
    review.bodySchema,
    (attendee, request) => reviewReservation(attendee, request),
    ({ hold: _, ...response }) => jsonResponse(wireReview(response)),
  ),
};
