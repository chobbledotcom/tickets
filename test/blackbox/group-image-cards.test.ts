/**
 * Black-box tests for rendering groups and packages as image cards when card
 * display mode is enabled on /listings.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addTicket, openShop } from "#test/blackbox/categories-support.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

/** One minimal valid 1x1 PNG so local storage accepts the upload. */
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
  0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44,
  0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d,
  0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42,
  0x60, 0x82,
]);

describeWithEnv("group image cards", { db: true, storage: "local" }, () => {
  it("renders groups, packages, and sold-out daily packages as cards in card display mode", async () => {
    const { api, app } = await openShop();
    await addTicket(api, "Solo Show");

    const regularRes = await api.post("/api/admin/groups", {
      description: "Evening group.",
      name: "Evening Slots",
    });
    expect(regularRes.status).toBe(201);
    const regularGroup = (
      regularRes.body as { group: { id: number; slug: string } }
    ).group;
    expect(
      (
        await api.post("/api/admin/listings", {
          group_ids: [regularGroup.id],
          max_attendees: 10,
          name: "Evening Seat",
        })
      ).status,
    ).toBe(201);

    const packageRes = await api.post("/api/admin/groups", {
      description: "Combo bundle.",
      is_package: true,
      name: "Dinner Combo",
    });
    expect(packageRes.status).toBe(201);
    const packageGroup = (
      packageRes.body as { group: { id: number; slug: string } }
    ).group;
    expect(
      (
        await api.post("/api/admin/listings", {
          group_ids: [packageGroup.id],
          max_attendees: 10,
          name: "Combo Seat",
        })
      ).status,
    ).toBe(201);

    const dailyPkgRes = await api.post("/api/admin/groups", {
      description: "Monday bundle.",
      is_package: true,
      name: "Monday Bundle",
    });
    expect(dailyPkgRes.status).toBe(201);
    const dailyPkg = (
      dailyPkgRes.body as { group: { id: number; slug: string } }
    ).group;
    expect(
      (
        await api.post("/api/admin/listings", {
          bookable_days: ["Monday"],
          group_ids: [dailyPkg.id],
          listing_type: "daily",
          max_attendees: 5,
          maximum_days_after: 365,
          minimum_days_before: 0,
          name: "Monday Seat",
        })
      ).status,
    ).toBe(201);

    // Attach an image to the regular group and turn on card display mode.
    const upload = await api.post("/api/admin/images", {
      alt_text: "Stage lights",
      content_type: "image/png",
      file: btoa(String.fromCharCode(...TINY_PNG)),
      name: "Stage photo",
    });
    expect(upload.status).toBe(201);
    const image = (upload.body as { image: { id: number } }).image;
    expect(
      (
        await api.put(`/api/admin/images/${image.id}`, {
          items: [{ item_id: regularGroup.id, item_type: "group" }],
        })
      ).status,
    ).toBe(200);
    await app.submit("/admin/site/listings", { listingMode: "image" });

    const page = await app.get("/listings");
    expect(page.status).toBe(200);
    expect(page.html).toContain('class="card-grid"');
    expect(page.html).toContain(
      `<a class="card" href="/ticket/${regularGroup.slug}">`,
    );
    expect(page.html).toContain(
      `<a class="card" href="/ticket/${packageGroup.slug}">`,
    );
    expect(page.html).toContain('alt="Stage lights"');
    expect(page.html).toContain('class="card-image"');

    // A daily package unavailable on Tuesday renders a sold-out card without a booking link.
    const tuesday = await app.get("/listings?date=2027-01-05");
    expect(tuesday.status).toBe(200);
    expect(tuesday.html).toContain("Monday Bundle");
    expect(tuesday.html).toContain("Sold Out");
    expect(tuesday.html).not.toContain(
      `<a class="card" href="/ticket/${dailyPkg.slug}">`,
    );

    // In read-only mode, group image cards stay visible without a clickable booking link.
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const roPage = await app.get("/listings");
    expect(roPage.status).toBe(200);
    expect(roPage.html).not.toContain(
      `<a class="card" href="/ticket/${regularGroup.slug}">`,
    );
    expect(roPage.html).toContain("Evening Slots");
  });
});
