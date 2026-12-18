/**
 * Active listings and groups offered by the markdown editor's booking picker.
 */

import { readRows } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { contentResponsePage } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import type {
  BookingOption,
  BookingOptionKind,
} from "#shared/booking-embed.ts";

const toBookingOptions = (
  kind: BookingOptionKind,
  rows: readonly { name: string; slug: string }[],
): BookingOption[] =>
  rows
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .map(({ name, slug }) => ({ kind, name, slug }));

const handleBookingOptionsGet: TypedRouteHandler<"GET /admin/bookings/options"> =
  contentResponsePage(async () => {
    const [listings, groups] = await Promise.all([
      readRows(from(tables.listings).where({ active: 1 }).pick("name", "slug")),
      readRows(from(tables.groups).pick("name", "slug")),
    ]);
    return jsonResponse({
      bookings: [
        ...toBookingOptions("listing", listings),
        ...toBookingOptions("group", groups),
      ],
    });
  });

export const adminHandlers = defineAdminRoutes({
  "GET /admin/bookings/options": handleBookingOptionsGet,
});
