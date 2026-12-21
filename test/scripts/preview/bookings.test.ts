import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { ensureAttendees } from "#scripts/preview/bookings.ts";
import { PREVIEW_ATTENDEES } from "#scripts/preview/fixtures.ts";
import { PREVIEW_RESERVATION } from "#scripts/preview/stock-fixtures.ts";
import type {
  AdminApiResponse,
  AdminApiTransport,
} from "#shared/admin-api-client.ts";

const { customer, sku } = PREVIEW_RESERVATION;
const listingId = 17;
const line = {
  attendee_id: 2,
  date: "",
  end_at: null,
  listing_attendee_id: 26,
  listing_id: listingId,
  quantity: 1,
  start_at: null,
};
const roster = (edit: { email?: string; name?: string } = {}) =>
  PREVIEW_ATTENDEES.map((person, index) => ({
    ...person,
    ...(person === customer ? edit : {}),
    id: index + 1,
    listing_id: listingId,
    quantity: 1,
  }));

const preview = (
  attendees = roster(),
  bookings = [line],
  refuse?: AdminApiResponse,
) => {
  const transport: AdminApiTransport = ({ method, path }) => {
    if (method === "GET") {
      const data = path.endsWith("/attendees")
        ? { attendees }
        : { bookings, reservations: [] };
      return Promise.resolve({ data });
    }
    if (refuse && path.endsWith("/review")) return Promise.resolve(refuse);
    throw new Error(`Unexpected write to ${path}`);
  };
  return ensureAttendees(transport, listingId, new Map([[sku, 7]]));
};

describe("preview stock reservations", () => {
  const kept = PREVIEW_ATTENDEES.map(({ name }) => `Customer ${name} kept.`);
  it("does not book a changed or ambiguous order", async () => {
    for (const bookings of [
      [],
      [{ ...line, quantity: 2 }],
      [{ ...line, listing_id: listingId + 1 }],
      [line, { ...line, listing_attendee_id: 27 }],
    ]) {
      expect(await preview(undefined, bookings)).toEqual(kept);
    }
  });

  it("keeps a renamed customer and leaves a namesake alone", async () => {
    for (const edit of [{ name: "Other" }, { email: "other@example.com" }]) {
      expect(await preview(roster(edit))).toEqual(kept);
    }
  });

  it("warns on a stock conflict but reports other refusals", async () => {
    const run = (data: unknown, status = 409) =>
      preview(undefined, undefined, { data, status });
    const error = "Stock unavailable";
    expect(await run({ error, reservations: [] })).toEqual([
      ...kept,
      `Warning: Cannot reserve ${sku} for ${customer.name}. Check availability in the warehouse.`,
    ]);
    await expect(run({ error })).rejects.toThrow(`${error} (status 409)`);
    await expect(run({ error, reservations: [] }, 500)).rejects.toThrow(
      `${error} (status 500)`,
    );
    await expect(run({}, 200)).rejects.toThrow(
      "admin api warehouse response failed validation",
    );
  });
});
