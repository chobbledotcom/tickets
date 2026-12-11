import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import {
  addBulkItem,
  addRetiredItem,
  itemBody,
  LIST,
  PATH,
  stockRoomWithListing,
} from "#test/blackbox/stock-items.ts";
import { addLocation } from "#test/blackbox/stock-locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("blackbox > stock page reads", { db: true }, () => {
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
});
