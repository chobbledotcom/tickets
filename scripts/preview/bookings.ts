import * as v from "valibot";
import { mapSequential, once, requiredMapValue } from "#fp";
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
import type { SeededStock } from "#scripts/preview/warehouse.ts";
import { PREVIEW_HOLDS } from "#scripts/preview/warehouse-fixtures.ts";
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
import { addDays, utcWeekday } from "#shared/dates.ts";
import { firstOf } from "#shared/required-value.ts";
import { DatedWindowSchema } from "#shared/stock/allocations/wire.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";

const { attendees, listings, warehouse } = ADMIN_API_RESOURCES;
const allocations = ADMIN_API_RESOURCES["stock-allocations"];
const holds = ADMIN_API_RESOURCES["stock-holds"];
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

const siteDay = async (transport: AdminApiTransport) => {
  const { from } = v.parse(
    v.pick(warehouse.custom.forecast.responseSchema, ["from"]),
    await adminApiCustomRoute(transport, warehouse, "forecast", undefined),
  );
  return parseDateStringOrThrow(from, "Warehouse date");
};

const placeHold = (
  transport: AdminApiTransport,
  item: { id: number; revision: number },
  details: Omit<
    v.InferOutput<typeof holds.createBodySchema>,
    "revision" | "stock_item_id"
  >,
) =>
  adminApiWrite(transport, holds, "create", undefined, {
    ...details,
    revision: item.revision,
    stock_item_id: item.id,
  });

/** Do not replace a hold that staff released or that expired. */
const holdWeekendStock = async (
  transport: AdminApiTransport,
  items: SeededStock,
  today: () => Promise<DateString>,
) => {
  const saturday = once(async () => {
    const day = await today();
    return addDays(day, 6 - utcWeekday(day));
  });
  for (const { heldFor, quantity, sku, sunday } of PREVIEW_HOLDS) {
    const { created, row } = requiredMapValue(items, sku);
    if (!created) continue;
    const lastDay = addDays(await saturday(), Number(sunday));
    await namedStep(sku, () =>
      placeHold(transport, row, {
        held_for: heldFor,
        idempotency_key: `preview-weekend-${row.id}-${lastDay}`,
        last_day: lastDay,
        quantity,
      }),
    );
  }
};

type StockLine = {
  attendeeId: number;
  fields: ReadonlyMap<string, string>;
  line: number;
};

/** The roster names the customer. The Stock tab names the booking line. */
const stockLine = async (
  client: SiteClient,
  id: number,
): Promise<StockLine> => {
  const path = `/admin/attendees/${id}/stock`;
  const html = await readPage(client, path);
  const fields = new Map(formEntries(html, `${path}/allocate`));
  return {
    attendeeId: id,
    fields,
    line: v.parse(PositiveIntSchema, fields.get("listingAttendeeId")),
  };
};

const assignHire = async (
  transport: AdminApiTransport,
  item: { id: number; revision: number },
  { attendeeId, fields, line }: StockLine,
  { name, status }: Hire,
  { fromHold, kit = false, quantity = 1 }: Hire["stock"][number],
) => {
  const assignment = {
    idempotency_key: `preview-${line}-${item.id}`,
    include_kit: kit,
    listing_attendee_id: line,
    quantity,
    stock_item_id: item.id,
  };
  if (!fromHold) {
    return (
      await adminApiWrite(transport, allocations, "create", undefined, {
        ...assignment,
        status: status === "returned" ? "checked_out" : status,
      })
    ).allocation;
  }
  const route = allocations.custom.transferHold;
  v.parse(v.literal("1"), fields.get("expectedDated"));
  const dates = v.parse(DatedWindowSchema, {
    end_day: fields.get("expectedEndDay"),
    start_day: fields.get("expectedStartDay"),
  });
  const orderQuantity = v.parse(
    PositiveIntSchema,
    fields.get("expectedOrderQuantity"),
  );
  const { hold } = await placeHold(transport, item, {
    held_for: name,
    idempotency_key: `hold-${assignment.idempotency_key}`,
    last_day: dates.start_day,
    quantity,
  });
  const transfer = v.parse(route.bodySchema, {
    ...assignment,
    attendee_id: attendeeId,
    expected_dates: dates,
    expected_order_quantity: orderQuantity,
    hold_id: hold.id,
    hold_revision: hold.revision,
    kind: "transfer_hold",
    revision: item.revision,
  });
  const result = await adminApiCustomRoute(
    transport,
    allocations,
    "transferHold",
    undefined,
    {},
    transfer,
  );
  return v.parse(route.responseSchema, result).allocation;
};

const reserveHires = async (
  transport: AdminApiTransport,
  items: SeededStock,
) => {
  const existing = await adminApiList(transport, allocations);
  const byLine = Map.groupBy(
    existing["stock-allocations"],
    (row) => row.listing_attendee_id,
  );
  return (booking: StockLine, hire: Hire) =>
    mapSequential((spec: Hire["stock"][number]) =>
      namedStep(spec.sku, async () => {
        const item = requiredMapValue(items, spec.sku).row;
        const saved = byLine
          .get(booking.line)
          ?.find((row) => row.stock_item_id === item.id);
        const row =
          saved ?? (await assignHire(transport, item, booking, hire, spec));
        if (hire.status === "returned" && row.status === "checked_out") {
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
    )(hire.stock);
};

export const ensureHires = async (
  client: SiteClient,
  username: string,
  transport: AdminApiTransport,
  listingIds: ReadonlyMap<string, number>,
  items: SeededStock,
) => {
  const van = await ensureTourVan(client, username);
  const today = once(() => siteDay(transport));
  await holdWeekendStock(transport, items, today);
  const reserve = await reserveHires(transport, items);
  const groups = Map.groupBy(PREVIEW_HIRES, (hire) => hire.listingName);
  const rosters = await mapSequential(
    async ([name, hires]: readonly [string, Hire[]]) => {
      const listingId = requiredMapValue(listingIds, name);
      return { hires, listingId, rows: await roster(transport, listingId) };
    },
  )([...groups]);
  // The first delivery fixes the calendar if a deploy stops overnight.
  const [first] = firstOf(rosters, "Missing hire roster");
  const anchor = first.rows.find(
    (row) => row.email === emailFor(PREVIEW_HIRES[0]),
  );
  const day = anchor
    ? parseDateStringOrThrow(
        v.parse(v.string(), anchor.date),
        "Tour Van delivery date",
      )
    : await today();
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
