import { mapValues } from "@std/collections/map-values";
import type * as v from "valibot";
import { quantityFieldName } from "#booking/tree.ts";
import {
  getServicingCosts,
  type ServicingCostRecord,
} from "#db/attendees/service-cost-legs.ts";
import {
  createServicingEvent,
  editServiceCost,
  getAllServicingEvents,
  getServicingEvent,
  reverseServiceCost,
  type ServicingEvent,
  updateServicingEvent,
} from "#db/attendees/servicing.ts";
import { ServicingNotFoundError } from "#db/attendees/servicing-errors.ts";
import {
  SERVICING_NOT_FOUND,
  servicingStateRevision,
} from "#db/attendees/servicing-rules.ts";
import { getListingsWithCountsByIds } from "#db/listings/records.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { settingsRead } from "#db/settings/read.ts";
import { compact, fieldById } from "#fp";
import { serviceWriteFailure } from "#routes/admin/api-servicing-failure.ts";
import {
  costEditFeedback,
  holdQuantity,
  SERVICING_FIELDS,
  SERVICING_REVISION_FIELD,
  serviceTimings,
} from "#routes/admin/servicing/draft.ts";
import {
  parseServiceInput,
  recordEventCost,
} from "#routes/admin/servicing/input.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn, RouteParams } from "#routes/router.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
} from "#shared/admin-api-resources.ts";
import { FormParams } from "#shared/form-data.ts";
import { DAY_COUNT_FIELD, START_DATE_BOX } from "#shared/order-select.ts";
import {
  answerParsed,
  apiBodyRoute,
  apiEntityGate,
  parseApiBody,
} from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { gatedByFeature } from "#shared/rest/resource-feature.ts";
import type { Result } from "#shared/result.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";

const events = ADMIN_API_RESOURCES["service-events"];
const costs = ADMIN_API_RESOURCES["service-costs"];
const eventPolicy = recordJsonPolicy("servicing");
const costPolicy = recordJsonPolicy("servicingCost");
const eventGate = apiEntityGate(getServicingEvent, events.label, eventPolicy);

type EventAnswer = v.InferOutput<typeof events.singleSchema>;
type CostAnswer = v.InferOutput<typeof costs.singleSchema>;

const listEvents: RouteHandlerFn = (request) =>
  withAuth(request, eventPolicy, async () => {
    const all = await getAllServicingEvents(await requireRequestPrivateKey());
    return jsonResponse({
      [events.path]: all.map(({ bookings, date, id, name }) => ({
        date,
        holds: bookings.map(({ listingId, quantity }) => ({
          listing_id: listingId,
          quantity,
        })),
        id,
        name,
      })),
    } satisfies v.InferOutput<typeof events.listSchema>);
  });

const costRow = ({
  amount,
  date,
  id,
  listingId,
  memo,
  revision,
}: ServicingCostRecord): CostAnswer["cost"] => ({
  amount,
  date,
  id,
  listing_id: listingId,
  memo,
  revision,
});

const eventResponse = async (event: ServicingEvent, status: number) => {
  const [rows, listings] = await Promise.all([
    status === 201 ? [] : getServicingCosts(event.id),
    getListingsWithCountsByIds(event.bookings.map((hold) => hold.listingId)),
  ]);
  const types = fieldById("listingType")(compact(listings));
  const timing = serviceTimings(event, types);
  const answer: EventAnswer = {
    event: {
      costs: rows.map(costRow),
      date: timing.startDate || event.date,
      days: timing.dayCount,
      holds: event.bookings.map((booking) => {
        const range = timing.daily.get(booking.listingId);
        return {
          date: range?.startDate ?? null,
          days: range?.dayCount ?? 1,
          listing_id: booking.listingId,
          quantity: holdQuantity(booking),
        };
      }),
      id: event.id,
      name: event.name,
      revision: servicingStateRevision(event),
    },
  };
  return jsonResponse(answer, status);
};

const serviceRefusal = (error: unknown): Response =>
  apiFailureResponse(events.label, serviceWriteFailure(error));

const serviceWrite = <T>(
  parsed: Result<T>,
  write: (input: T) => Promise<Response>,
) => answerParsed(parsed, (input) => write(input).catch(serviceRefusal));

const writeRoute = <Schema extends v.GenericSchema>(
  policy: ReturnType<typeof recordJsonPolicy>,
  schema: Schema,
  write: (
    body: v.InferOutput<Schema>,
    params: RouteParams,
  ) => Promise<Response>,
): RouteHandlerFn =>
  apiBodyRoute(policy)((raw, params) =>
    serviceWrite(parseApiBody(schema, raw), (body) => write(body, params)),
  );

/** Preserve repeated listing ids so that the shared editor can refuse them. */
const eventForm = (
  body: v.InferOutput<typeof events.createBodySchema>,
  revision = "",
) =>
  new FormParams([
    [SERVICING_FIELDS.name, body.name],
    [SERVICING_REVISION_FIELD, revision],
    [START_DATE_BOX, body.date ?? ""],
    [DAY_COUNT_FIELD, String(body.days)],
    ...body.holds.map(({ listing_id, quantity }) => [
      quantityFieldName(listing_id),
      String(quantity),
    ]),
  ]);

const createEvent = writeRoute(
  eventPolicy,
  events.createBodySchema,
  async (body) => {
    const input = await parseServiceInput(eventForm(body));
    return eventResponse(await createServicingEvent(input), 201);
  },
);

const updateEvent: RouteHandlerFn = (request, { eventId }) =>
  eventGate(request, eventId as number, (event, raw) =>
    serviceWrite(parseApiBody(events.updateBodySchema, raw), async (body) => {
      const form = eventForm(body, body.revision);
      const input = await parseServiceInput(form, event);
      const saved = await updateServicingEvent(event.id, input, body.revision);
      return eventResponse(saved, 200);
    }),
  );

/** A concurrent delete can remove the event or its cost before the read. */
const requireEventRecord = <T>(row: T | null | undefined): T => {
  if (!row) throw new ServicingNotFoundError(SERVICING_NOT_FOUND);
  return row;
};

const costResponse = async (
  eventId: number,
  id: number,
  kind: CostAnswer["kind"],
) => {
  const [row] = await getServicingCosts(eventId, id);
  const answer: CostAnswer = { cost: costRow(requireEventRecord(row)), kind };
  return jsonResponse(answer, kind === "recorded" ? 201 : 200);
};

const recordCost = async (
  body: v.InferOutput<typeof costs.createBodySchema>,
) => {
  const event = requireEventRecord(await getServicingEvent(body.event_id));
  const receipt = await recordEventCost(event, {
    amount: body.amount,
    listingId: body.listing_id,
    memo: body.memo,
    reference: body.idempotency_key,
  });
  return costResponse(event.id, receipt.id, receipt.kind);
};

const adjustCost = async (
  costId: number,
  body: v.InferOutput<typeof costs.updateBodySchema>,
) => {
  const { amount, event_id, revision } = body;
  const result = await (amount === 0
    ? reverseServiceCost(costId, revision, event_id)
    : editServiceCost(costId, { amount, revision }, event_id));
  if (result.kind === "saved")
    return costResponse(event_id, costId, result.kind);
  const feedback = costEditFeedback(result, "", settingsRead.currency);
  return feedback === null
    ? apiFailureResponse(costs.label, { kind: "not-found" })
    : apiErrorResponse(feedback.message, 409);
};

/** The hold check must read the same revision as the write guard. */
const serviceRoutes = (
  resource: AdminApiResource,
  routes: Record<string, RouteHandlerFn>,
) => {
  const primary = mapValues(
    routes,
    (handler): RouteHandlerFn =>
      (request, params) =>
        runWithPrimaryReads(() => handler(request, params)),
  );
  return gatedByFeature(resource, primary);
};

const eventPath = `/api/admin/${events.path}`;
const costPath = `/api/admin/${costs.path}`;

export const servicingApiRoutes = {
  ...serviceRoutes(events, {
    [`GET ${eventPath}`]: listEvents,
    [`GET ${eventPath}/:eventId`]: (request, { eventId }) =>
      eventGate(request, eventId as number, (event) =>
        eventResponse(event, 200),
      ),
    [`POST ${eventPath}`]: createEvent,
    [`PUT ${eventPath}/:eventId`]: updateEvent,
  }),
  ...serviceRoutes(costs, {
    [`POST ${costPath}`]: writeRoute(
      costPolicy,
      costs.createBodySchema,
      recordCost,
    ),
    [`PUT ${costPath}/:costId`]: writeRoute(
      costPolicy,
      costs.updateBodySchema,
      (body, { costId }) => adjustCost(costId as number, body),
    ),
  }),
};
