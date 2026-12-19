import type * as v from "valibot";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import {
  ADMIN_API_RESOURCES,
  adminApiIdParam,
} from "#shared/admin-api-resources.ts";
import { customRouteDoc, type EndpointDoc } from "./endpoint-doc.ts";
import { serviceExamples } from "./service-fixtures.ts";

const serviceDocs = <
  Create extends v.GenericSchema,
  Update extends v.GenericSchema,
  Response extends v.GenericSchema,
>(entry: {
  createBodySchema: Create;
  label: string;
  path: string;
  singleSchema: Response;
  updateBodySchema: Update;
}) => {
  const single = {
    responseSchema: entry.singleSchema,
    subpath: `:${adminApiIdParam(entry.label)}`,
  };
  return {
    create: {
      bodySchema: entry.createBodySchema,
      method: "POST" as const,
      responseSchema: entry.singleSchema,
      subpath: "",
    },
    doc: customRouteDoc(entry.path),
    get: { ...single, method: "GET" as const },
    update: {
      ...single,
      bodySchema: entry.updateBodySchema,
      method: "PUT" as const,
    },
  };
};

const events = ADMIN_API_RESOURCES["service-events"];
const eventDocs = serviceDocs(events);
const costDocs = serviceDocs(ADMIN_API_RESOURCES["service-costs"]);
const [linked] = serviceExamples(2);
const { date, days, holds, name } = linked.event;
const summary = { date, holds, id: 7, name };
const [request] = linked.costs(summary.id);
const cost = {
  amount: request.amount,
  date: "2026-11-24T09:00:00.000Z",
  id: 15,
  listing_id: request.listing_id,
  memo: request.memo,
  revision: 15,
};
const bookings = holds.map(({ listing_id, quantity }) => ({
  date: null,
  listingId: listing_id,
  quantity,
}));
const exampleRevision = (eventName: string): string =>
  servicingStateRevision({
    bookings,
    date,
    listingTypes: new Map(
      holds.map(({ listing_id }) => [listing_id, "standard" as const]),
    ),
    name: eventName,
  });
const revision = exampleRevision(name);
const event = {
  ...summary,
  costs: [cost],
  days,
  holds: holds.map((hold) => ({ ...hold, date: null, days })),
  revision,
};
const newName = "Stage rig repair";
const update = { amount: 4200, event_id: summary.id, revision: cost.revision };

export const SERVICING_ENDPOINTS: EndpointDoc[] = [
  eventDocs.doc(
    { method: "GET", responseSchema: events.listSchema, subpath: "" },
    "List service events and the places they hold.",
    { [events.path]: [summary] },
  ),
  eventDocs.doc(
    eventDocs.get,
    "Get one service event, its holds and its costs. A reversed cost has an amount of zero.",
    { event },
  ),
  eventDocs.doc(
    eventDocs.create,
    "Create a service event. Use YYYY-MM-DD for date. Daily holds need a date. Use an empty list for no holds.",
    { event: { ...event, costs: [] } },
    linked.event,
  ),
  eventDocs.doc(
    eventDocs.update,
    "Send the current event revision and each hold. Set quantity to zero to release a hold. A change to date or days sets the same dates on all daily holds.",
    {
      event: {
        ...event,
        name: newName,
        revision: exampleRevision(newName),
      },
    },
    { ...linked.event, name: newName, revision },
  ),
  costDocs.doc(
    costDocs.create,
    "Record a cost in minor units. Use a held listing ID or null for Other business cost. Use a new key for each cost. A retry with the same key and details returns the current cost with kind replayed.",
    { cost, kind: "recorded" },
    request,
  ),
  costDocs.doc(
    costDocs.update,
    "Send the current cost revision and the new amount in minor units. Zero reverses the cost. You cannot undo a reversal.",
    { cost: { ...cost, amount: update.amount, revision: 16 }, kind: "saved" },
    update,
  ),
];
