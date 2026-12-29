import * as v from "valibot";
import { requiredMapValue } from "#fp";
import { PREVIEW_ATTENDEES } from "#scripts/preview/fixtures.ts";
import { ensureRecords } from "#scripts/preview/records.ts";
import { namedStep } from "#scripts/preview/steps.ts";
import {
  PREVIEW_CHECKOUT,
  PREVIEW_RESERVATION,
} from "#scripts/preview/stock-fixtures.ts";
import {
  AdminApiError,
  type AdminApiTransport,
  adminApiCustomRoute,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import {
  ADMIN_API_RESOURCES,
  AttendeeRowSchema,
} from "#shared/admin-api-resources.ts";

const { attendees, listings, warehouse } = ADMIN_API_RESOURCES;
const { customer } = PREVIEW_RESERVATION;
const rosterSchema = v.object({ attendees: v.array(AttendeeRowSchema) });

const reserve = async (
  transport: AdminApiTransport,
  attendee_id: number,
  listingId: number,
  itemIds: ReadonlyMap<string, number>,
) => {
  const { bookings, reservations } = v.parse(
    warehouse.custom.reservations.responseSchema,
    await adminApiCustomRoute(transport, warehouse, "reservations", undefined, {
      attendee_id: String(attendee_id),
    }),
  );
  // Even a cancelled reservation is an operator decision. Keep edited orders too.
  const [line] = bookings;
  if (
    reservations.length > 0 ||
    line?.listing_id !== listingId ||
    bookings.length !== 1 ||
    line.quantity !== 1
  ) {
    return;
  }
  for (const { sku, quantity, checkout } of [
    { ...PREVIEW_RESERVATION, checkout: false },
    { ...PREVIEW_CHECKOUT, checkout: true },
  ]) {
    const request = {
      attendee_id,
      checkout,
      include_kit: false,
      listing_attendee_id: line.listing_attendee_id,
      quantity,
      stock_item_id: requiredMapValue(itemIds, sku),
    } satisfies v.InferOutput<
      typeof warehouse.custom.reviewReservation.bodySchema
    >;
    const { review_key } = v.parse(
      warehouse.custom.reviewReservation.responseSchema,
      await adminApiCustomRoute(
        transport,
        warehouse,
        "reviewReservation",
        undefined,
        {},
        request,
      ),
    );
    await adminApiCustomRoute(
      transport,
      warehouse,
      "reserve",
      undefined,
      {},
      {
        ...request,
        review_key,
      },
    );
  }
};

/** Seed each booking once. A change to the customer name keeps the same order. */
export const ensureAttendees = async (
  transport: AdminApiTransport,
  listingId: number,
  itemIds: ReadonlyMap<string, number>,
) => {
  const roster = v.parse(
    rosterSchema,
    await adminApiCustomRoute(transport, listings, "attendees", listingId),
  ).attendees;
  const customers = await ensureRecords(
    "name",
    () => Promise.resolve(roster),
    PREVIEW_ATTENDEES.map((person) => ({
      create: async () =>
        (
          await adminApiWrite(transport, attendees, "create", undefined, {
            ...person,
            lines: [{ listingId, quantity: 1 }],
          })
        ).attendee,
      key:
        roster.find((row) => row.email === person.email)?.name ?? person.name,
      lines: {
        created: `Customer ${person.name} created.`,
        kept: `Customer ${person.name} kept.`,
      },
    })),
  );
  const lines = customers.map(({ line }) => line);
  const order = customers.find(
    ({ row }) => row.name === customer.name && row.email === customer.email,
  );
  if (!order) return lines;
  return namedStep(`Stock for ${customer.name}`, async () => {
    try {
      await reserve(transport, order.id, listingId, itemIds);
    } catch (error) {
      if (
        error instanceof AdminApiError &&
        error.status === 409 &&
        v.is(warehouse.custom.reserve.conflictSchema, error.data)
      ) {
        return [
          ...lines,
          `Warning: Cannot assign stock to ${customer.name}. Check availability in the warehouse.`,
        ];
      }
      throw error;
    }
    return lines;
  });
};
