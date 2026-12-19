/**
 * Black-box tests for what the stock filters promise a person and an API
 * caller: a refused filter never shows a wider list, a count that links to a
 * list equals the rows of that list, and each attribute option leads to a row.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { recordFacts } from "#test/blackbox/record-pages.ts";
import {
  addItem,
  errorOf,
  itemBody,
  LIST,
  moveItem,
  PATH,
  type StockRoom,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation, inTurn } from "#test/blackbox/stock/locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const ON_HAND_QUERY = "quantity=on_hand";

/** The SKUs that a list page shows, read from its table cells. */
const skusOn = (html: string, skus: readonly string[]): string[] =>
  skus.filter((sku) => html.includes(`<td>${sku}</td>`));

/** Whether the status checkbox of the filter form is ticked. */
const statusTicked = (html: string, status: string): boolean => {
  const box = html.match(
    new RegExp(`<input[^>]*name="status"[^>]*value="${status}"[^>]*>`),
  );
  if (box === null) throw new Error(`No status checkbox for ${status}`);
  return / checked[\s=>/]/.test(box[0]);
};

/** Add an attribute for stock with these option texts, and return its id and
 *  the id of each option in the same order. */
const addStockAttribute = async (
  room: StockRoom,
  name: string,
  texts: readonly string[],
): Promise<{ attributeId: number; optionIds: number[] }> => {
  const created = await room.api.post("/api/admin/attributes", {
    name,
    scope: "stock",
  });
  const attributeId = (created.body as { attribute: { id: number } }).attribute
    .id;
  const optionIds = await inTurn(texts, async (text) => {
    const answer = await room.api.post(
      `/api/admin/attributes/${attributeId}/options`,
      { text },
    );
    const options = (
      answer.body as { attribute: { options: { id: number; text: string }[] } }
    ).attribute.options;
    const option = options.find((entry) => entry.text === text);
    if (option === undefined) throw new Error(`Option ${text} was not saved`);
    return option.id;
  });
  return { attributeId, optionIds };
};

describeWithEnv("blackbox > stock filter contract", { db: true }, () => {
  it("refuses a malformed or repeated filter on the API, and never answers with the full list", async () => {
    const room = await stockRoom();
    await room.app.submit("/admin/features/attributes", { enabled: "true" });
    await addItem(room.api, itemBody(room));

    const full = await room.api.get(PATH);
    expect(full.status).toBe(200);
    expect(
      (full.body as { "stock-items": unknown[] })["stock-items"],
    ).toHaveLength(1);

    expect(errorOf(await room.api.get(`${PATH}?attribute_abc=1`))).toEqual([
      400,
      "attribute_abc must name an attribute by its id",
    ]);
    expect(errorOf(await room.api.get(`${PATH}?attribute_-1=3`))).toEqual([
      400,
      "attribute_-1 must name an attribute by its id",
    ]);
    expect(
      errorOf(await room.api.get(`${PATH}?location_id=1&location_id=2`)),
    ).toEqual([400, "location_id must appear once"]);
    expect(
      errorOf(await room.api.get(`${PATH}?attribute_1=2&attribute_1=3`)),
    ).toEqual([400, "attribute_1 must appear once"]);
    expect(
      errorOf(await room.api.get(`${PATH}?include_sublocations=true`)),
    ).toEqual([400, "include_sublocations must be one of: 0, 1"]);
    expect(errorOf(await room.api.get(`${PATH}?quantity=some`))).toEqual([
      400,
      "quantity must be one of: on_hand",
    ]);
    expect(
      errorOf(await room.api.get(`${PATH}?${ON_HAND_QUERY}&quantity=`)),
    ).toEqual([400, "quantity must appear once"]);
    expect(
      (await room.app.get("/admin/stock/labels?quantity=some")).status,
    ).toBe(400);
  });

  it("shows no rows and no totals under a refused filter, with the message at its field and the typed value kept", async () => {
    const room = await stockRoom();
    await addItem(room.api, itemBody(room, { weight_g: 1000 }));

    const good = await room.app.get(`${LIST}?min_weight_g=0`);
    expect(good.status).toBe(200);
    expect(skusOn(good.html, ["TENT-01"])).toEqual(["TENT-01"]);
    expectIncludesAll(good.html, [
      '<dt>Items</dt><dd><div class="stat-value">1</div>',
      "<strong>Showing:</strong> at least 0 g",
    ]);
    expect(good.html).toMatch(
      /<details open[^>]*><summary>More filters<\/summary>[\s\S]*?<\/details>[\s\S]*?<strong>Showing:/,
    );
    const search = await room.app.get(`${LIST}?q=tent`);
    expect(search.html).toMatch(
      /name="q"[^>]*>[\s\S]*?<details><summary>More filters<\/summary>/,
    );

    const bad = await room.app.get(
      `${LIST}?q=tent&location_id=abc&kit_state=x&quantity=%3Cbad%3E&min_weight_g=500&max_weight_g=100`,
    );
    expect(bad.status).toBe(400);
    expect(skusOn(bad.html, ["TENT-01"])).toEqual([]);
    expect(bad.html).toMatch(
      /<details open[^>]*><summary>More filters<\/summary>/,
    );
    expectIncludesAll(bad.html, [
      "<strong>Selected filters:</strong> search “tent”",
      "Location has a value that is not in the list. Choose one from the list.",
      "Kit has a value that is not in the list. Choose one from the list.",
      "Quantity has a value that is not in the list. Choose one from the list. · &lt;bad&gt;",
      "Min weight cannot be more than max weight. Change one of them.",
      "Fix the filters to see your stock.",
      "Clear filters",
      'value="500"',
      'value="100"',
    ]);
    for (const absent of [
      "<dt>Items</dt>",
      'href="/admin/stock/labels?',
      "<strong>Showing:</strong>",
      "min_weight_g",
      "cannot be greater",
    ]) {
      expect(bad.html.replaceAll('name="min_weight_g"', "")).not.toContain(
        absent,
      );
    }

    const tooHeavy = await room.app.get(`${LIST}?max_weight_g=1000000001`);
    expect(tooHeavy.status).toBe(400);
    expectIncludesAll(tooHeavy.html, [
      "Max weight (g) must be a whole number from 0 to 1000000000.",
      'value="1000000001"',
    ]);

    const repeated = await room.app.get(`${LIST}?q=a&q=b`);
    expect(repeated.status).toBe(400);
    expect(repeated.html).toContain(
      "Search was sent more than once. Choose one value. · a · b",
    );

    const attributesOff = await room.app.get(`${LIST}?attribute_1=2`);
    expect(attributesOff.status).toBe(400);
    expect(attributesOff.html).toContain(
      "Attribute filters are turned off. Clear the filters to see your stock.",
    );
  });

  it("opens from each location count a list with that many rows, and keeps several statuses when the form is sent again", async () => {
    const room = await stockRoom();
    const here = await addItem(
      room.api,
      itemBody(room, { name: "Here", sku: "HERE-1", weight_g: 1000 }),
    );
    await addItem(
      room.api,
      itemBody(room, { name: "Not weighed", sku: "NOWT-1", weight_g: null }),
    );
    const out = await addItem(
      room.api,
      itemBody(room, { name: "Out", sku: "OUT-1", weight_g: null }),
    );
    expect(
      (await moveItem(room.api, out.id, "check_out", out.revision)).status,
    ).toBe(200);
    const skus = ["HERE-1", "NOWT-1", "OUT-1"];
    expect(recordFacts(await room.app.get(`${LIST}/${out.id}`))).toMatchObject({
      "On hand": "0",
      "Total stock": "1",
    });

    const locations = (await room.app.get("/admin/stock/locations")).html;
    const onHandHref = `${LIST}?location_id=${room.bin.id}&${ON_HAND_QUERY}`;
    const missingHref = `${onHandHref}&measured=missing_weight`;
    expectIncludesAll(locations, [
      `<a href="${onHandHref.replaceAll("&", "&amp;")}">2</a>`,
      `<a href="${missingHref.replaceAll("&", "&amp;")}">1 missing weight</a>`,
      "At least 1 kg · no limit",
    ]);

    const onHand = await room.app.get(onHandHref);
    expect(skusOn(onHand.html, skus)).toEqual(["HERE-1", "NOWT-1"]);
    expect(onHand.html).toContain(
      "<strong>Showing:</strong> B1 and inside · On hand",
    );
    expect(
      ["available", "reserved", "maintenance", "damaged", "checked_out"].map(
        (status) => statusTicked(onHand.html, status),
      ),
    ).toEqual([false, false, false, false, false]);

    const missing = await room.app.get(missingHref);
    expect(skusOn(missing.html, skus)).toEqual(["NOWT-1"]);
    const narrowed = `location_id=${room.bin.id}&status=available%2Cchecked_out&${ON_HAND_QUERY}&measured=missing_weight`;
    const labels = `/admin/stock/labels?${narrowed}`;
    const list = await room.app.get(`${LIST}?${narrowed}`);
    expect(skusOn(list.html, skus)).toEqual(["NOWT-1"]);
    expect(list.html).toContain(`href="${labels.replaceAll("&", "&amp;")}"`);
    const sheet = await room.app.get(labels);
    expect(skus.filter((sku) => sheet.html.includes(sku))).toEqual(["NOWT-1"]);
    expect((await room.api.get(`${PATH}?${narrowed}`)).body).toMatchObject({
      "stock-items": [{ sku: "NOWT-1" }],
      summary: { item_count: 1, total_quantity: 1 },
    });
    expect(
      skusOn(
        (await room.app.get(`${onHandHref}&status=checked_out`)).html,
        skus,
      ),
    ).toEqual([]);

    // The form sends one `status` for each ticked box.
    const resent = await room.app.get(
      `${LIST}?status=available&status=checked_out`,
    );
    expect(skusOn(resent.html, skus)).toEqual(skus);
    expect(statusTicked(resent.html, "checked_out")).toBe(true);
    expect(statusTicked(resent.html, "reserved")).toBe(false);
    expect(here.status).toBe("available");
  });

  it("offers each attribute option only when it leads to a row, and still lets a chosen option change", async () => {
    const room = await stockRoom();
    await room.app.submit("/admin/features/attributes", { enabled: "true" });
    const shelf = await addLocation(room.api, ["shelf", "S9"]);
    const power = await addStockAttribute(room, "Power", ["Mains", "Battery"]);
    const [mainsId, batteryId] = power.optionIds;
    await addItem(
      room.api,
      itemBody(room, {
        attribute_option_ids: [mainsId],
        name: "Amp",
        sku: "AMP-1",
      }),
    );
    await addItem(
      room.api,
      itemBody(room, {
        attribute_option_ids: [batteryId],
        location_id: shelf.id,
        name: "Torch",
        sku: "TORCH-1",
      }),
    );
    const param = `attribute_${power.attributeId}`;
    const optionLink = (optionId: number | undefined, more = ""): string =>
      `${LIST}?${more}${param}=${optionId}"`;

    const everywhere = (await room.app.get(LIST)).html;
    expectIncludesAll(everywhere, [optionLink(mainsId), optionLink(batteryId)]);

    const inBin = (await room.app.get(`${LIST}?location_id=${room.bin.id}`))
      .html;
    const binQuery = `location_id=${room.bin.id}&amp;`;
    expect(inBin).toContain(optionLink(mainsId, binQuery));
    expect(inBin).not.toContain(optionLink(batteryId, binQuery));

    const mainsChosen = (await room.app.get(`${LIST}?${param}=${mainsId}`))
      .html;
    expect(skusOn(mainsChosen, ["AMP-1", "TORCH-1"])).toEqual(["AMP-1"]);
    expectIncludesAll(mainsChosen, [
      optionLink(batteryId),
      "<strong>Showing:</strong> Power: Mains",
    ]);
  });

  it("names packed space apart, an unknown load against a limit, and each filter in words", async () => {
    const room = await stockRoom();
    await room.app.submit("/admin/features/attributes", { enabled: "true" });
    const shelf = await addLocation(room.api, ["shelf", "S7"], {
      max_weight_g: 5000,
    });
    const cube = { height_mm: 10, length_mm: 10, width_mm: 10 };
    const racks = await addItem(
      room.api,
      itemBody(room, {
        ...cube,
        location_id: shelf.id,
        name: "Rack",
        quantity: 2,
        sku: "RACK-1",
        tracking_mode: "bulk",
      }),
    );
    const foam = await addItem(
      room.api,
      itemBody(room, {
        ...cube,
        item_kind: "accessory",
        location_id: shelf.id,
        name: "Foam",
        quantity: 8,
        sku: "FOAM-1",
        tracking_mode: "bulk",
      }),
    );
    const attached = await room.api.post(`${PATH}/${racks.id}/accessories`, {
      accessory_item_id: foam.id,
      packed_inside_parent: true,
      quantity_required: 3,
    });
    expect(attached.status).toBe(201);

    // Each of the 2 racks holds 3 foam cubes: 6 packed, 2 loose.
    const answer = await room.api.get(`/api/admin/stock-locations/${shelf.id}`);
    const { capacity } = (
      answer.body as {
        location: { capacity: Record<string, Record<string, unknown>> };
      }
    ).location;
    expect(capacity.volume_cm3).toMatchObject({
      measured_items: 2,
      packed_inside: 6,
      unmeasured_items: 0,
      used: 4,
    });
    expect(capacity.weight_g).toMatchObject({
      measured_items: 0,
      unmeasured_items: 2,
      used: 0,
    });

    const page = (await room.app.get(`/admin/stock/locations/${shelf.id}`))
      .html;
    expectIncludesAll(page, [
      "Not known · limit 5 kg",
      "2 missing weight",
      "6 cm³ more packed inside other items",
    ]);
    expect(page).not.toContain("0 g of 5 kg");

    const byQuery = (await room.app.get(`${LIST}?q=rack`)).html;
    expect(skusOn(byQuery, ["RACK-1", "FOAM-1"])).toEqual(["RACK-1"]);
    expect(byQuery).toContain("<strong>Showing:</strong> search “rack”");

    const byListing = (
      await room.app.get(
        `${LIST}?listing_id=${room.listing.id}&max_weight_g=2000`,
      )
    ).html;
    expect(byListing).toContain("<strong>Showing:</strong> Tent · up to 2 kg");

    const gone = (
      await room.app.get(
        `${LIST}?location_id=999999&listing_id=999999&attribute_999999=5`,
      )
    ).html;
    expect(gone).toContain(
      "<strong>Showing:</strong> a location that no longer exists · a listing that no longer exists · Attribute filter",
    );
    expect(skusOn(gone, ["RACK-1", "FOAM-1"])).toEqual([]);
  });

  it("facets across multiple attributes, keeps active attributes named and clearable, shows measured zero load, and renders valid field errors", async () => {
    const room = await stockRoom();
    await room.app.submit("/admin/features/attributes", { enabled: "true" });
    const shelf = await addLocation(room.api, ["shelf", "S8"]);
    const power = await addStockAttribute(room, "Power", ["Mains", "Battery"]);
    const size = await addStockAttribute(room, "Size", ["Small", "Large"]);
    const [mainsId, batteryId] = power.optionIds;
    const [smallId, largeId] = size.optionIds;
    await addItem(
      room.api,
      itemBody(room, {
        attribute_option_ids: [mainsId, smallId],
        name: "Amp",
        sku: "AMP-1",
      }),
    );
    await addItem(
      room.api,
      itemBody(room, {
        attribute_option_ids: [batteryId, largeId],
        name: "Torch",
        sku: "TORCH-1",
      }),
    );
    await addItem(
      room.api,
      itemBody(room, {
        location_id: shelf.id,
        name: "Empty batch",
        quantity: 0,
        sku: "ZERO-1",
        tracking_mode: "bulk",
        weight_g: 500,
      }),
    );

    // Selecting Power: Mains hides dead-end Size: Large and keeps Size: Small & Power: Battery.
    const mains = (
      await room.app.get(`${LIST}?attribute_${power.attributeId}=${mainsId}`)
    ).html;
    expectIncludesAll(mains, [
      `attribute_${power.attributeId}=${batteryId}`,
      `attribute_${size.attributeId}=${smallId}`,
    ]);
    expect(mains).not.toContain(`attribute_${size.attributeId}=${largeId}`);

    // Switching to a location with no attributed items still names Power: Mains
    // and keeps a clearable Power: All link (no stranded hidden input).
    const stranded = (
      await room.app.get(
        `${LIST}?location_id=${shelf.id}&attribute_${power.attributeId}=${mainsId}`,
      )
    ).html;
    expectIncludesAll(stranded, [
      "<strong>Showing:</strong> S8 and inside · Power: Mains",
      `href="${LIST}?location_id=${shelf.id}"`,
    ]);

    // Measured zero load without a limit renders "0 g · no limit", not "—".
    const shelfPage = (await room.app.get(`/admin/stock/locations/${shelf.id}`))
      .html;
    expect(shelfPage).toContain("0 g · no limit");
    expect(
      (await room.api.get(`${PATH}?location_id=${shelf.id}&${ON_HAND_QUERY}`))
        .body,
    ).toMatchObject({
      "stock-items": [{ quantity: 0, sku: "ZERO-1" }],
      summary: { item_count: 1, total_quantity: 0, weight_g: { total: 0 } },
    });

    // Refused filters keep block error notes outside <label> elements.
    const bad = (await room.app.get(`${LIST}?min_weight_g=-5`)).html;
    expect(bad).not.toMatch(
      /<label[^>]*>(?:(?!<\/label>)[\s\S])*?<div class="error"/,
    );
  });
});
