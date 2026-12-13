/**
 * Black-box tests for the label sheet as a person reads it: the words of a
 * refused request, the size links, the pages of a sheet, and a plain code
 * that names an item and a location.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock-items.ts";
import { addLocation } from "#test/blackbox/stock-locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const LABELS_HTML = "/admin/stock/labels";
const LABELS_API = "/api/admin/warehouse/labels";
const SCAN_API = "/api/admin/warehouse/scan";

type LabelPagePayload = {
  labels: { code: string }[];
  page: number;
  page_count: number;
  total: number;
};

type ScanPayload = { id: number; kind: string; scan_token: string };

describeWithEnv("blackbox > stock label sheet", { db: true }, () => {
  it("words a refused sheet for a person, and keeps the API words on the API", async () => {
    const room = await stockRoom();
    const item = await addItem(room.api, itemBody(room));
    const refused: readonly (readonly [string, string, string])[] = [
      [
        "location_id=abc",
        "Location has a value that is not in the list. Choose one from the list.",
        "location_id must be a positive whole number",
      ],
      [
        "preset=bad",
        "Label size has a value that is not in the list. Choose one from the list.",
        "preset must be one of: thermal_50x25, thermal_62x29, a4_3x8",
      ],
      [
        "source=item",
        "Record number must be a whole number above 0.",
        "id must be a positive whole number",
      ],
      [
        "source=locations&page=0",
        "Page must be a whole number above 0.",
        "page must be a positive whole number",
      ],
      [
        "page=1&page=2",
        "Page was sent more than once. Choose one value.",
        "page must appear once",
      ],
    ];
    for (const [query, pageWords, apiWords] of refused) {
      const page = await room.app.get(`${LABELS_HTML}?${query}`);
      expect([query, page.status]).toEqual([query, 400]);
      expectIncludesAll(page.html, [pageWords, "No labels to print."]);
      expect(page.html).not.toContain(item.sku);
      expect(page.html).not.toContain(apiWords);
      expect(page.html).not.toContain('aria-current="page"');
      expect(page.html).not.toContain("0 labels");
      const answer = await room.api.get(`${LABELS_API}?${query}`);
      expect([answer.status, answer.body]).toEqual([400, { error: apiWords }]);
    }
  });

  it("shows the label sizes as buttons, with the chosen size marked", async () => {
    const room = await stockRoom();
    const html = (
      await room.app.get(`${LABELS_HTML}?source=locations&preset=thermal_50x25`)
    ).html;
    const sizeLinks = [...html.matchAll(/<a [^>]*preset=[^>]*>/g)].map(
      ([tag]) => [
        /preset=([a-z0-9_]+)/.exec(tag)?.[1],
        /class="([^"]*)"/.exec(tag)?.[1],
        tag.includes('aria-current="page"'),
      ],
    );
    expect(sizeLinks).toEqual([
      ["thermal_50x25", "btn", true],
      ["thermal_62x29", "btn outline", false],
      ["a4_3x8", "btn outline", false],
    ]);
  });

  it("gives one page of a sheet, the count of all its labels, and the way to the other pages", async () => {
    const room = await stockRoom();
    await addLocation(room.api, ["bin", "B2"]);

    const first = await room.api.get(`${LABELS_API}?source=locations`);
    expect(first.status).toBe(200);
    const firstPage = first.body as LabelPagePayload;
    expect({
      codes: firstPage.labels.map((label) => label.code),
      page: firstPage.page,
      pageCount: firstPage.page_count,
      total: firstPage.total,
    }).toEqual({ codes: ["B1", "B2"], page: 1, pageCount: 1, total: 2 });

    const explicitFirst = await room.api.get(
      `${LABELS_API}?source=locations&page=1`,
    );
    expect([explicitFirst.status, explicitFirst.body]).toEqual([
      200,
      first.body,
    ]);

    const past = await room.api.get(`${LABELS_API}?source=locations&page=2`);
    expect(past.status).toBe(200);
    expect(past.body).toMatchObject({
      labels: [],
      page: 2,
      page_count: 1,
      total: 2,
    });

    const onePage = (await room.app.get(`${LABELS_HTML}?source=locations`))
      .html;
    expect(onePage).toContain("2 labels");
    for (const absent of ['class="pagination"', "Previous page", "Page 1"]) {
      expect(onePage).not.toContain(absent);
    }

    const pastPage = (
      await room.app.get(`${LABELS_HTML}?source=locations&preset=a4_3x8&page=2`)
    ).html;
    expectIncludesAll(pastPage, [
      "2 labels",
      'class="pagination"',
      "Previous page",
      "Page 2 of 1",
      'href="/admin/stock/labels?source=locations&amp;preset=a4_3x8&amp;page=1" rel="prev"',
      "A page holds up to 480 labels. Print each page on its own.",
      "No labels to print.",
    ]);
    expect(pastPage).not.toContain("Next page");
    // A change of size stays on the same page.
    expect(pastPage).toContain("page=2&amp;preset=thermal_50x25");
  });

  it("refuses to choose when a plain code names an item and a location, and gives both", async () => {
    const room = await stockRoom();
    const shelf = await addLocation(room.api, ["shelf", "K7"]);
    const item = await addItem(room.api, itemBody(room, { sku: "K7" }));

    const clash = await room.api.get(`${SCAN_API}?q=k7`);
    expect(clash.status).toBe(409);
    const body = clash.body as { error: string; matches: ScanPayload[] };
    expect(body.error).toBe(
      "q names a stock item and a stock location. Send the scan_url or compact token (whi:/whl:) of one of them.",
    );
    expect(body.matches.map((match) => [match.kind, match.id])).toEqual([
      ["stock_item", item.id],
      ["stock_location", shelf.id],
    ]);

    // Each scan token of the answer names one record.
    const [itemMatch, locationMatch] = body.matches;
    const byToken = async (code: string) => {
      const answer = await room.api.get(
        `${SCAN_API}?q=${encodeURIComponent(code)}`,
      );
      const found = answer.body as ScanPayload;
      return [answer.status, found.kind, found.id];
    };
    expect(await byToken(`whi:${itemMatch?.scan_token}`)).toEqual([
      200,
      "stock_item",
      item.id,
    ]);
    expect(await byToken(`whl:${locationMatch?.scan_token}`)).toEqual([
      200,
      "stock_location",
      shelf.id,
    ]);

    // A code that names one record still answers with it.
    const alone = await room.api.get(`${SCAN_API}?q=B1`);
    expect([alone.status, (alone.body as ScanPayload).kind]).toEqual([
      200,
      "stock_location",
    ]);
  });
});
