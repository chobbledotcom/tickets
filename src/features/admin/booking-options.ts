/**
 * Active listings and groups offered by the markdown editor's booking picker.
 */

import {
  BOOKING_OPTION_KINDS,
  type BookingOption,
  type BookingOptionKind,
} from "#booking/embed.ts";
import { pageRows, readPage } from "#db/fill-together.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { jsonResponse } from "#features/http/response.ts";
import { guardedDestinationRoutes } from "#features/http/route-gates.ts";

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

const loadBookingOptions = async () => {
  const options = await readPage({
    group: pageRows(groups),
    listing: pageRows(activeListings),
  });
  return jsonResponse({
    bookings: BOOKING_OPTION_KINDS.flatMap((kind) =>
      toBookingOptions(kind, options[kind]),
    ),
  });
};

export const adminHandlers = defineAdminRoutes({
  ...guardedDestinationRoutes({
    bookingOptions: {
      get: ({ responsePage }) => responsePage(loadBookingOptions),
    },
  }),
});
