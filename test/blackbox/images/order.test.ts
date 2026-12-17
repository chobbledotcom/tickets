/**
 * Browser drag-and-drop on a listing's sortable image grid: drops reorder cards
 * locally inside the Images form without posting, and emit `SORTABLE_MOVED`.
 * Server-side move routes for all six image-backed record kinds are covered by
 * `contracts/ordered-lists.test.ts`.
 */

import { expect } from "@std/expect";
import { afterEach, it } from "@std/testing/bdd";
import { SORTABLE_MOVED } from "#src/ui/client/admin/sortable.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { addImage, addListing, openApi } from "#test/blackbox/seed.ts";
import { openSortablePage } from "#test/blackbox/sortable-page.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

/** The image ids in the order a page shows them, read off the handles. */
const shownIds = (html: string): number[] =>
  [...html.matchAll(/data-sortable-path="[^"]*\/images\/(\d+)"/g)].map(
    (match) => Number(match[1]),
  );

/** A listing with three images, A, B and C in that order, and its Images tab path. */
const listingWithImages = async (): Promise<{
  app: App;
  images: number[];
  tab: string;
}> => {
  const app = createApp(inProcess);
  await app.logIn();
  const api = await openApi(app);
  const { id } = await addListing(api, { max_attendees: 10, name: "Pottery" });
  const item = { item_id: id, item_type: "listing" as const };
  const images = [
    await addImage(api, "A", item),
    await addImage(api, "B", item),
    await addImage(api, "C", item),
  ];
  return { app, images, tab: `/admin/listing/${id}/images` };
};

describeWithEnv("image order", { db: true, storage: "local" }, () => {
  const dom = createDomInstaller();
  afterEach(() => dom.cleanup());

  const openListingImageGrid = async () => {
    const record = await listingWithImages();
    const page = openSortablePage(
      dom,
      (await record.app.get(record.tab)).html,
      { across: true, selector: '[data-sortable="grid"]' },
    );
    return { images: record.images, page };
  };

  it("a drop on the left half of a card puts the image before it in the form, and posts nothing", async () => {
    const {
      images: [a, b, c],
      page,
    } = await openListingImageGrid();
    const list = requireElement<HTMLElement>(
      page.document,
      '[data-sortable="grid"]',
    );
    let moves = 0;
    list.addEventListener(SORTABLE_MOVED, () => {
      moves += 1;
    });

    page.drag({ item: 2, steps: [["pointermove", 5], ["pointerup"]] });

    expect({
      moves,
      sent: page.sent,
      shown: shownIds(page.document.body.innerHTML),
    }).toEqual({ moves: 1, sent: [], shown: [c, a, b] });
  });

  it("a drop on the right half of a card puts the image after it", async () => {
    const {
      images: [a, b, c],
      page,
    } = await openListingImageGrid();

    page.drag({ item: 0, steps: [["pointermove", 55], ["pointerup"]] });

    expect(shownIds(page.document.body.innerHTML)).toEqual([b, c, a]);
  });

  it("the listing's cards are a sortable grid inside the Images form", async () => {
    const record = await listingWithImages();

    const html = (await record.app.get(record.tab)).html;

    expect(html).toMatch(
      /<form[^>]*action="\/admin\/listing\/\d+\/images"[\s\S]*data-sortable="grid" data-sortable-drop="local"[\s\S]*formaction="[^"]*\/move-before"[\s\S]*<\/form>/,
    );
  });
});
