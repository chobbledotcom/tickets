import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";
import { testCookie } from "#test-utils/session.ts";

const CREATED = v.object({ attendee: v.object({ id: v.number() }) });

describeWithBrowser("the contact history panel", { db: true }, (contract) => {
  it("sizes to its content instead of reserving single-column grid height", async () => {
    const api = await openApi(createApp(inProcess, await testCookie()));
    const listing = await addListing(api, {
      max_attendees: 10,
      name: "Autumn Workshop",
    });
    const created = await api.post("/api/admin/attendees", {
      email: "buyer@example.com",
      lines: [{ listingId: listing.id, quantity: 1 }],
      name: "Contact History Buyer",
      phone: "+44 7700 900018",
    });
    const attendeeId = v.parse(CREATED, created.body).attendee.id;

    await contract.withPage(async (page) => {
      await page.setViewportSize({ height: 900, width: 1280 });
      await page.goto(`/admin/attendees/${attendeeId}`);

      const metrics = await page.evaluate(() => {
        const panel = document.querySelector(".panel.contact-history");
        const header = panel?.querySelector(".panel-header");
        const body = panel?.querySelector(".panel-body");
        if (!panel || !header || !body) {
          throw new Error("Contact history panel markup is missing");
        }
        const bodyStyle = getComputedStyle(body);
        const bodyGap = Number.parseFloat(bodyStyle.rowGap) || 0;
        const bodyPad =
          Number.parseFloat(bodyStyle.paddingTop) +
          Number.parseFloat(bodyStyle.paddingBottom);
        const bodyChildren = Array.from(body.children);
        const expectedBodyHeight =
          bodyPad +
          bodyChildren.reduce(
            (sum, child) => sum + child.getBoundingClientRect().height,
            0,
          ) +
          bodyGap * Math.max(0, bodyChildren.length - 1);

        const statsBoxes = Array.from(
          panel.querySelectorAll(".contact-summary-stats"),
        ).map((box) => {
          const list = box.querySelector(".kv-list");
          return {
            boxHeight: box.getBoundingClientRect().height,
            listHeight: list?.getBoundingClientRect().height ?? 0,
          };
        });

        return {
          bodyHeight: body.getBoundingClientRect().height,
          expectedBodyHeight,
          headerHeight: header.getBoundingClientRect().height,
          panelHeight: panel.getBoundingClientRect().height,
          statsBoxes,
        };
      });

      expect(metrics.statsBoxes.length).toBe(2);
      for (const box of metrics.statsBoxes) {
        expect(Math.abs(box.boxHeight - box.listHeight)).toBeLessThanOrEqual(2);
      }
      expect(
        Math.abs(metrics.bodyHeight - metrics.expectedBodyHeight),
      ).toBeLessThanOrEqual(2);
      expect(
        Math.abs(
          metrics.panelHeight - (metrics.headerHeight + metrics.bodyHeight),
        ),
      ).toBeLessThanOrEqual(4);
    });
  });
});
