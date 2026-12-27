import type * as v from "valibot";
import { handOver } from "#db/stock/handover.ts";
import {
  changeReservation,
  currentReservations,
  listReservations,
  reviewReservation,
} from "#db/stock/reservation-command.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import { jsonResponse } from "#features/response.ts";
import { t } from "#i18n";
import { type CamelCased, camelCaseKeys } from "#shared/column-names.ts";
import { readApiParams, requiredSingle } from "#shared/param-faults.ts";
import {
  answerParsed,
  apiBodyRoute,
  parseApiBody,
} from "#shared/rest/crud-parsers.ts";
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
} = reservationApi;
const wireList = serializeWire(reservations.responseSchema);
const wireReview = serializeWire(review.responseSchema);
const wireChange = serializeWire(reserve.responseSchema);
const wireHandover = serializeWire(handover.responseSchema);
const wireConflict = serializeWire(reserve.conflictSchema);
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

const command = <Body extends Owner>(
  schema: v.GenericSchema<Body>,
  run: (attendeeId: number, request: RequestFor<Body>) => Promise<Response>,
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
  const error = t("stock.booking.conflict");
  return jsonResponse(wireConflict({ error, reservations: rows }), 409);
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

export const reservationHandlers = {
  cancelReservation: command(cancelReservation.bodySchema, change),
  handover: command(handover.bodySchema, async (attendee, request) => {
    const { action, bookingId, targets } = request;
    const result = await handOver(
      attendee,
      bookingId,
      action,
      targets.map(camelCaseKeys),
    );
    if (typeof result === "string")
      return conflict(attendee, bookingId, result);
    const { rows: reservations, warnings } = result;
    return jsonResponse(wireHandover({ reservations, warnings }));
  }),
  reserve: command(reserve.bodySchema, change),
  reviewReservation: command(review.bodySchema, async (attendee, request) => {
    const result = await reviewReservation(attendee, request);
    if (typeof result === "string")
      return conflict(attendee, request.bookingId, result);
    const { hold: _, ...response } = result;
    return jsonResponse(wireReview(response));
  }),
};
