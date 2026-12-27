/**
 * Active listings and groups offered by the markdown editor's booking picker.
 */

import { pageRows, readPage } from "#db/fill-together.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { contentResponsePage } from "#features/auth.ts";
import { jsonResponse } from "#features/response.ts";
import type { TypedRouteHandler } from "#features/router.ts";
import {
  BOOKING_OPTION_KINDS,
  type BookingOption,
  type BookingOptionKind,
} from "#shared/booking-embed.ts";

const groups = from(tables.groups).pick("name", "slug");
const activeListings = from(tables.listings)
  .where({ active: 1 })
  .pick("name", "slug");

const toBookingOptions = (
  kind: BookingOptionKind,
  rows: readonly { name: string; slug: string }[],
): BookingOption[] =>
  rows
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .map(({ name, slug }) => ({ kind, name, slug }));

const handleBookingOptionsGet: TypedRouteHandler<"GET /admin/bookings/options"> =
  contentResponsePage(async () => {
    const options = await readPage({
      group: pageRows(groups),
      listing: pageRows(activeListings),
    });
    return jsonResponse({
      bookings: BOOKING_OPTION_KINDS.flatMap((kind) =>
        toBookingOptions(kind, options[kind]),
      ),
    });
  });

export const adminHandlers = defineAdminRoutes({
  "GET /admin/bookings/options": handleBookingOptionsGet,
});
