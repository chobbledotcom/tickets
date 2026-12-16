import * as v from "valibot";
import { mapSequential, requiredMapValue } from "#fp";
import { assignTourVan, ensureTourVan } from "#scripts/preview/deliveries.ts";
import { PREVIEW_ATTENDEES } from "#scripts/preview/fixtures.ts";
import { PREVIEW_HIRES } from "#scripts/preview/hires.ts";
import {
  ensureRecords,
  pairEnsured,
  recordLines,
} from "#scripts/preview/records.ts";
import {
  formEntries,
  readPage,
  type SiteClient,
} from "#scripts/preview/site-client.ts";
import { namedStep } from "#scripts/preview/steps.ts";
import {
  type AdminApiTransport,
  adminApiCustomRoute,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import {
  ADMIN_API_RESOURCES,
  AttendeeRowSchema,
} from "#shared/admin-api-resources.ts";
import { addDays } from "#shared/dates.ts";
import { firstOf } from "#shared/required-value.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";

const { attendees, listings, warehouse } = ADMIN_API_RESOURCES;
const allocations = ADMIN_API_RESOURCES["stock-allocations"];
const rosterSchema = v.object({ attendees: v.array(AttendeeRowSchema) });
const roster = async (transport: AdminApiTransport, id: number) =>
  v.parse(
    rosterSchema,
    await adminApiCustomRoute(transport, listings, "attendees", id),
  ).attendees;

const customer = (
  transport: AdminApiTransport,
  contact: { name: string; email: string; address?: string },
  line: {
    listingId: number;
    quantity: number;
    date?: string;
    durationDays?: number;
  },
) => ({
  create: async () =>
    (
      await adminApiWrite(transport, attendees, "create", undefined, {
        ...contact,
        lines: [line],
        notifications: false,
      })
    ).attendee,
  key: contact.name,
  lines: recordLines("Customer", contact.name),
});

export const ensureAttendees = (
  transport: AdminApiTransport,
  listingId: number,
) =>
  ensureRecords(
    "name",
    () => roster(transport, listingId),
    PREVIEW_ATTENDEES.map((person) =>
      customer(transport, person, { listingId, quantity: 1 }),
    ),
  );

type Hire = (typeof PREVIEW_HIRES)[number];
const emailFor = (hire: Hire) =>
  `${hire.name.toLowerCase().replaceAll(" ", ".")}@example.test`;

/** The first delivery fixes the calendar if a deploy stops overnight. */
const firstDay = async (
  transport: AdminApiTransport,
  bookings: Awaited<ReturnType<typeof roster>>,
) => {
  const anchor = bookings.find(
    (row) => row.email === emailFor(PREVIEW_HIRES[0]),
  );
  const date = anchor
    ? v.parse(v.string(), anchor.date)
    : v.parse(
        v.pick(warehouse.custom.forecast.responseSchema, ["from"]),
        await adminApiCustomRoute(transport, warehouse, "forecast", undefined),
      ).from;
  return parseDateStringOrThrow(date, "Tour Van delivery date");
};

/** The roster names the customer. The Stock tab names the booking line. */
const stockLine = async (client: SiteClient, id: number) => {
  const path = `/admin/attendees/${id}/stock`;
  const html = await readPage(client, path);
  const value = new Map(formEntries(html, `${path}/allocate`)).get(
    "listingAttendeeId",
  );
  return v.parse(PositiveIntSchema, value);
};

const reserveHires = async (
  transport: AdminApiTransport,
  ids: ReadonlyMap<string, number>,
) => {
  const existing = await adminApiList(transport, allocations);
  const byLine = Map.groupBy(
    existing["stock-allocations"],
    (row) => row.listing_attendee_id,
  );
  return (line: number, { status, stock }: Hire) =>
    mapSequential(({ sku, kit = false, quantity = 1 }: Hire["stock"][number]) =>
      namedStep(sku, async () => {
        const itemId = requiredMapValue(ids, sku);
        const saved = byLine
          .get(line)
          ?.find((row) => row.stock_item_id === itemId);
        const row =
          saved ??
          (
            await adminApiWrite(transport, allocations, "create", undefined, {
              idempotency_key: `preview-${line}-${itemId}`,
              include_kit: kit,
              listing_attendee_id: line,
              quantity,
              status: status === "returned" ? "checked_out" : status,
              stock_item_id: itemId,
            })
          ).allocation;
        if (status === "returned" && row.status === "checked_out") {
          await adminApiCustomRoute(
            transport,
            allocations,
            "transition",
            row.id,
            {},
            {
              event: "return",
              revision: row.revision,
            },
          );
        }
      }),
    )(stock);
};

export const ensureHires = async (
  client: SiteClient,
  username: string,
  transport: AdminApiTransport,
  listingIds: ReadonlyMap<string, number>,
  itemIds: ReadonlyMap<string, number>,
) => {
  const van = await ensureTourVan(client, username);
  const reserve = await reserveHires(transport, itemIds);
  const groups = Map.groupBy(PREVIEW_HIRES, (hire) => hire.listingName);
  const rosters = await mapSequential(
    async ([name, hires]: readonly [string, Hire[]]) => {
      const listingId = requiredMapValue(listingIds, name);
      return { hires, listingId, rows: await roster(transport, listingId) };
    },
  )([...groups]);
  const day = await firstDay(
    transport,
    firstOf(rosters, "Missing hire roster")[0].rows,
  );
  const lines = await mapSequential(
    async ({ hires, listingId, rows }: (typeof rosters)[number]) => {
      const customers = await ensureRecords(
        "name",
        () => Promise.resolve(rows),
        hires.map((hire) =>
          customer(
            transport,
            {
              address: hire.address,
              email: emailFor(hire),
              name: hire.name,
            },
            {
              date: addDays(day, hire.day),
              durationDays: hire.durationDays,
              listingId,
              quantity: hire.quantity,
            },
          ),
        ),
      );
      const paired = pairEnsured(hires, customers);
      return mapSequential(
        ({ ensured: { line, row }, spec: hire }: (typeof paired)[number]) =>
          namedStep(row.name, async () => {
            await assignTourVan(client, van, row.id, ...hire.times);
            if (hire.stock.length)
              await reserve(await stockLine(client, row.id), hire);
            return line;
          }),
      )(paired);
    },
  )(rosters);
  return lines.flat();
};
