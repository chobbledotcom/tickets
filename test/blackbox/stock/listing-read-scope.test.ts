import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { addBooking, addListing, createdId } from "#test/blackbox/seed.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  addRetiredItem,
  itemBody,
  LIST,
  PATH,
  stockRoomWithListing,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { addPool, linkPoolListing } from "#test/blackbox/stock/pools.ts";
import { reserve } from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { recordQueries } from "#test-utils/record-queries.ts";

const expectUnopened = (
  opened: readonly (string | undefined)[],
  secrets: string[],
) => {
  expect(secrets.filter((secret) => opened.includes(secret))).toEqual([]);
};

describeWithEnv("blackbox > stock page reads", { db: true }, () => {
  it("reads pool members only for an open work list and never opens hold names", async () => {
    const room = await stockRoomWithListing("Other show");
    const { api, app, listing } = room;
    const pool = await addPool(api, "Stage lights");
    const unused = await addPool(api, "Curtains");
    await linkPoolListing(api, pool.id, listing.id);
    await linkPoolListing(api, unused.id, room.secondListing.id);
    const main = await addItem(
      api,
      itemBody(room, { description: "Private tent note" }),
    );
    const part = await addBulkItem(room, { description: "Private cable note" });
    const spare = await addBulkItem(room, {
      name: "Spare",
      pool_id: pool.id,
      sku: "SPARE",
    });
    const optional = await addBulkItem(room, { name: "Case", sku: "CASE" });
    const other = await addBulkItem(room, { name: "Other kit", sku: "OTHER" });
    for (const [item, target] of [
      [main, listing],
      [other, room.secondListing],
    ] as const) {
      const linked = await api.post(`${PATH}/${item.id}/listings`, {
        listing_id: target.id,
      });
      expect(linked.status).toBe(201);
    }
    for (const accessory of [part, spare, optional]) {
      const linked = await api.post(`${PATH}/${main.id}/accessories`, {
        accessory_item_id: accessory.id,
        required_in_kit: accessory === part,
      });
      expect(linked.status).toBe(201);
    }
    await placeHold(api, part, "Private recipient");
    const order = await addBooking(api, listing, { name: "Robin" });
    const extra = await addListing(api, { max_attendees: 5, name: "Hall" });
    const multiple = await createdId(api, "/api/admin/attendees", "attendee", {
      lines: [listing, extra].map(({ id }) => ({ listingId: id, quantity: 1 })),
      name: "Lee",
    });
    const path = `/admin/attendees/${order}`;
    const stockReads = async (url: string, batches: number) => {
      using decoded = spy(TextDecoder.prototype, "decode");
      const queries: string[] = [];
      const restore = recordQueries(queries);
      try {
        const page = await app.get(url);
        expect(page.status).toBe(200);
        const reads = queries.filter((sql) => /stock_(item|pool)/.test(sql));
        expect(reads).toHaveLength(batches);
        return decoded.calls.map((call) => call.returned);
      } finally {
        restore();
      }
    };
    const overview = await stockReads(path, 1);
    for (const item of [main, part, spare, optional, other]) {
      expect(overview).not.toContain(item.sku);
      expect(overview).not.toContain(item.name);
    }
    await reserve(app, order, main.sku);
    for (const tab of [path, `${path}/logistics`]) {
      const opened = await stockReads(tab, 1);
      expect(opened).toContain(main.sku);
      expect(opened).toContain(main.name);
      expectUnopened(opened, [
        main.description,
        room.bin.path,
        part.sku,
        part.name,
        part.description,
        pool.name,
        spare.sku,
        optional.sku,
        other.name,
        "Private recipient",
      ]);
    }
    const chooser = await stockReads(`/admin/attendees/${multiple}/stock`, 1);
    const workList = await stockReads(`${path}/stock`, 2);
    expect(chooser).not.toContain(spare.sku);
    expect(workList).toContain(spare.sku);
    for (const opened of [chooser, workList]) {
      expect(opened).toContain(main.sku);
      expect(opened).toContain(part.sku);
      expect(opened).toContain(pool.name);
      expectUnopened(opened, [
        unused.name,
        optional.sku,
        other.name,
        part.description,
        "Private recipient",
      ]);
    }
  });

  it("opens location paths for the filter bar without opening location notes", async () => {
    const room = await stockRoomWithListing("Weekend hire");
    const unused = await addLocation(room.api, ["bin", "EMPTY"], {
      notes: "Secret bin note",
    });
    const item = await addBulkItem(room);
    using decoded = spy(TextDecoder.prototype, "decode");
    const page = await room.app.get(LIST);
    expect(page.status).toBe(200);
    expect(page.html).toContain(item.sku);
    expect(page.html).toContain(room.bin.path);
    expect(page.html).toContain(unused.path);
    const opened = decoded.calls.map((call) => call.returned);
    expect(opened).toContain(room.bin.path);
    expect(opened).not.toContain("Secret bin note");
  });

  it("opens the choice labels, but not retired items, descriptions, or unlinked locations", async () => {
    const room = await stockRoomWithListing("Weekend hire");
    const retired = await addRetiredItem(room.api, itemBody(room));
    const choice = await addBulkItem(room, { description: "Keep cables dry" });
    const link = await room.api.post(`${PATH}/${choice.id}/listings`, {
      listing_id: room.secondListing.id,
    });
    expect(link.status).toBe(201);

    // Observe the text that the request opens, not just the text on the page.
    using decoded = spy(TextDecoder.prototype, "decode");
    const page = await room.app.get(`/admin/listing/${room.listing.id}/stock`);
    expect(page.status).toBe(200);
    expect(page.html).toContain(`${choice.sku} — ${choice.name}`);
    const opened = decoded.calls.map((call) => call.returned);
    expect(opened).toContain(choice.sku);
    for (const unused of [
      retired.sku,
      retired.name,
      choice.description,
      room.bin.path,
    ]) {
      expect(opened).not.toContain(unused);
    }
  });

  it("opens location choices only on Edit and skips link choices on a read-only Overview", async () => {
    const unusedListing = "Unused hire";
    const room = await stockRoomWithListing(unusedListing);
    const item = await addItem(room.api, itemBody(room));
    const spare = await addLocation(room.api, ["bin", "SPARE"]);
    const cable = await addBulkItem(room, { location_id: spare.id });
    const path = `${LIST}/${item.id}`;
    const openedBy = async (url: string) => {
      using decoded = spy(TextDecoder.prototype, "decode");
      expect((await room.app.get(url)).status).toBe(200);
      return decoded.calls.map((call) => call.returned);
    };
    const edit = await openedBy(`${path}/edit`);
    expect(edit).toContain(spare.path);
    expect(edit).not.toContain(unusedListing);
    expect(edit).not.toContain(cable.sku);
    using _readOnly = withEnv({ READ_ONLY_FROM: "2020-01-01" });
    const overview = await openedBy(path);
    expect(overview).toContain(room.bin.path);
    expect(overview).not.toContain(spare.path);
    expect(overview).not.toContain(unusedListing);
    expect(overview).not.toContain(cable.sku);
  });
});
