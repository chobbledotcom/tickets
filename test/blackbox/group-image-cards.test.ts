/** Public group cards show the first picture and only offer live booking links. */

import { expect } from "@std/expect";
import { afterEach, it } from "@std/testing/bdd";
import * as v from "valibot";
import { PREVIEW_IMAGES } from "#scripts/preview/fixtures.ts";
import type { Api } from "#test/blackbox/api.ts";
import { openShop } from "#test/blackbox/categories-support.ts";
import type { Page } from "#test/blackbox/driver.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createDomInstaller } from "#test-utils/happy-dom.ts";

const addGroupWithSeat = async (
  api: Api,
  name: string,
  isPackage: boolean,
  memberFields: Record<string, unknown> = {},
) => {
  const made = await api.post("/api/admin/groups", {
    is_package: isPackage,
    name,
  });
  expect(made.status).toBe(201);
  const { group } = v.parse(
    v.object({ group: v.object({ id: v.number(), slug: v.string() }) }),
    made.body,
  );
  await addListing(api, {
    group_ids: [group.id],
    max_attendees: 10,
    name: `${name} Seat`,
    ...memberFields,
  });
  return group;
};

const upload = async (api: Api, { body }: (typeof PREVIEW_IMAGES)[number]) => {
  const made = await api.post("/api/admin/images", body);
  expect(made.status).toBe(201);
  const { image } = v.parse(
    v.object({ image: v.object({ id: v.number(), thumb_url: v.string() }) }),
    made.body,
  );
  return { id: String(image.id), picture: [image.thumb_url, body.alt_text] };
};

describeWithEnv("group image cards", { db: true, storage: "local" }, () => {
  const dom = createDomInstaller();
  afterEach(() => dom.cleanup());

  const cardsOn = (page: Page) => {
    expect(page.status).toBe(200);
    const { document } = dom.installDom(page.html);
    return new Map(
      Array.from(document.querySelectorAll(".card-grid > .card"), (card) => {
        const images = Array.from(card.querySelectorAll("img"), (img) => [
          img.getAttribute("src"),
          img.getAttribute("alt"),
        ]);
        expect(card.querySelector("a[href]")).toBeNull();
        return [
          card.querySelector(".card-name")?.textContent,
          {
            href: card.matches("a") ? card.getAttribute("href") : null,
            images,
            status: card.querySelector("p")?.textContent ?? null,
          },
        ] as const;
      }),
    );
  };

  it("shows each group's first picture and replaces closed booking links with their status", async () => {
    const { api, app } = await openShop();
    const group = await addGroupWithSeat(api, "Evening Slots", false);
    const combo = await addGroupWithSeat(api, "Dinner Combo", true);
    await addGroupWithSeat(api, "Monday Bundle", true, {
      bookable_days: ["Monday"],
      listing_type: "daily",
      maximum_days_after: 365,
      minimum_days_before: 0,
    });

    const poster = await upload(api, PREVIEW_IMAGES[0]);
    const photo = await upload(api, PREVIEW_IMAGES[1]);
    // The regular group's first picture is the newer upload.
    await app.submit(`/admin/groups/${group.id}/images`, {
      imageIds: [photo.id, poster.id],
    });
    await app.submit(`/admin/groups/${combo.id}/images`, {
      imageIds: [poster.id],
    });
    await app.submit("/admin/site/listings", { listingMode: "image" });

    const datedPath = "/listings?date=2027-01-05";
    const datedPage = await app.get(datedPath);
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const closedPage = await app.get(datedPath);
    const cards = cardsOn(datedPage);
    expect(cards.get("Evening Slots")).toEqual({
      href: `/ticket/${group.slug}`,
      images: [photo.picture],
      status: null,
    });
    expect(cards.get("Dinner Combo")).toEqual({
      href: `/ticket/${combo.slug}`,
      images: [poster.picture],
      status: null,
    });
    const soldOut = { href: null, images: [], status: "Sold Out" };
    expect(cards.get("Monday Bundle")).toEqual(soldOut);

    const closed = cardsOn(closedPage);
    expect(closed.get("Evening Slots")).toEqual({
      href: null,
      images: [photo.picture],
      status: "Closed",
    });
    expect(closed.get("Monday Bundle")).toEqual(soldOut);
  });
});
