import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock/items.ts";
import { addLocation, changeLocation } from "#test/blackbox/stock/locations.ts";
import {
  describeWithBrowser,
  withSignedInPage,
} from "#test-utils/browser-contract.ts";

describeWithBrowser("the warehouse QR scanner", { db: true }, (contract) => {
  it("retries a saved status change after the reply breaks", async () => {
    const room = await stockRoom();
    const item = await addItem(room.api, itemBody(room));
    await contract.withPage(async (page) => {
      const path = `**/api/admin/stock-items/${item.id}/transition`;
      await page.route(path, async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.fulfill({ body: "{", contentType: "application/json" });
      });
      await page.goto(`/admin/stock/scanner?q=${item.sku}`);
      const checkout = page.locator('[data-inspect-event="check_out"]');
      await checkout.click();
      const retry = page.getByRole("button", { name: "Try again" });
      await retry.waitFor();
      await page.unroute(path);
      expect(await checkout.isEnabled()).toBe(false);
      expect(await page.locator("#stock-scanner-status").innerText()).toContain(
        "The scanner could not read the reply.",
      );
      await retry.click();
      await page
        .getByText(`${item.sku} was already moved to Checked out.`)
        .waitFor();
      expect(await retry.count()).toBe(0);
      expect(
        (await room.api.get(`/api/admin/stock-items/${item.id}`)).body,
      ).toMatchObject({
        item: { revision: item.revision + 1, status: "checked_out" },
      });
    });
  });

  it("shows Reserved after maintenance while a hold is live", async () => {
    const room = await stockRoom();
    const item = await addItem(room.api, itemBody(room));
    await placeHold(room.api, item);
    await contract.withPage(async (page) => {
      await page.goto(`/admin/stock/scanner?q=${item.sku}`);
      await page.locator('[data-inspect-event="start_maintenance"]').click();
      await page.locator('[data-inspect-event="finish_maintenance"]').click();
      await page.locator('[data-inspect-event="start_maintenance"]').waitFor();
      expect(await page.locator("#stock-scanner-status").innerText()).toBe(
        `${item.sku} is now Reserved.`,
      );
    });
  });

  it("updates the full bin path and checks each item against its current location and status", async () => {
    const { api, bin } = await stockRoom();
    const zone = await addLocation(api, ["zone", "EAST"]);
    const target = await addLocation(api, ["bin", "BOX", zone.path]);
    const add = (sku: string) =>
      addItem(api, itemBody({ bin: target }, { sku }));
    const speaker = await add("SPK-1");
    await placeHold(api, speaker);
    const mic = await add("MIC-1");
    await add("CAB-1");
    await contract.withPage(async (page) => {
      await page.goto("/admin/stock/scanner");
      await page.locator('[data-scan-mode="audit"]').click();
      const scan = async (code: string) => {
        // single-assignment-ignore: types in a page box
        await page.locator("#stock-scanner-input").fill(code);
        await page.locator("#stock-scanner-submit").click();
      };
      const panel = page.locator("#stock-scanner-panel");
      await scan(target.path);
      await panel.getByText("Missing (3)").waitFor();
      const renamed = await changeLocation(api, zone.id, {
        code: "WEST",
        revision: zone.revision,
      });
      expect(renamed.status).toBe(200);
      await scan(speaker.sku);
      await panel.getByText("Matched (1)").waitFor();
      expect(
        await page.locator("#stock-scanner-audit-target").innerText(),
      ).toBe("WEST/BOX");
      expect(await panel.innerText()).not.toContain("EAST/BOX");
      expect(
        await panel.locator("li").filter({ hasText: "WEST/BOX" }).count(),
      ).toBe(3);

      const move = await api.post(`/api/admin/stock-items/${speaker.id}/move`, {
        location_id: bin.id,
        revision: speaker.revision,
      });
      expect(move.status).toBe(200);
      await scan(speaker.sku);
      const moveHere = panel.getByRole("button", { name: "Move here" });
      await moveHere.waitFor();
      expect(await panel.innerText()).toContain("B1, Reserved");
      const checkout = await api.post(
        `/api/admin/stock-items/${mic.id}/transition`,
        {
          event: "check_out",
          revision: mic.revision,
        },
      );
      expect(checkout.status).toBe(200);
      await scan(mic.sku);
      await panel.getByText("Unexpected (2)").waitFor();
      expect(await panel.innerText()).toContain("WEST/BOX, Checked out");
      expect(await moveHere.count()).toBe(1);
      await moveHere.click();
      await panel.getByText("Matched (1)").waitFor();
      expect(await panel.innerText()).toContain("Unexpected (1)");
      expect(await panel.innerText()).toContain("WEST/BOX, Reserved");
      await panel.getByRole("button", { name: "Report missing" }).click();
      await panel.getByText("Missing (0)").waitFor();
      expect(await panel.innerText()).not.toContain("CAB-1");
    });
  });

  it("inspects items, moves with overload confirmation, changes status, and audits a bin", async () => {
    const room = await stockRoom();
    const bin2Res = await room.api.post("/api/admin/stock-locations", {
      code: "B2",
      kind: "bin",
      max_weight_g: 250,
      name: "Bin Two",
    });
    const bin2Id = (bin2Res.body as { location: { id: number } }).location.id;
    await addItem(
      room.api,
      itemBody(room, { name: "Heavy Amp", sku: "AMP-1", weight_g: 300 }),
    );
    await addItem(
      room.api,
      itemBody(room, { location_id: bin2Id, name: "Cable", sku: "CAB-1" }),
    );

    await withSignedInPage(contract.browser, contract.baseUrl, async (page) => {
      const errors: string[] = [];
      page.on("pageerror", (err) => {
        // single-assignment-ignore: records page errors for test assertion
        errors.push(`pageerror: ${err}`);
      });
      page.on("console", (msg) => {
        if (msg.type() === "error" && !msg.text().includes("409 (Conflict)")) {
          // single-assignment-ignore: records console errors for test assertion
          errors.push(`console: ${msg.text()}`);
        }
      });
      await page.goto("/admin/stock/scanner");
      const input = page.locator("#stock-scanner-input");
      const submit = page.locator("#stock-scanner-submit");

      // Inspect mode shows item details.
      // single-assignment-ignore: types in a page box
      await input.fill("AMP-1");
      await submit.click();
      await page.locator("#stock-scanner-panel h2").waitFor();
      expect(errors).toEqual([]);
      expect(
        await page.locator("#stock-scanner-panel").textContent(),
      ).toContain("AMP-1 — Heavy Amp");

      // Put away mode locks bin B2, triggers overload confirm for AMP-1, confirms, and moves.
      await page.locator('[data-scan-mode="putaway"]').click();
      // single-assignment-ignore: types in a page box
      await input.fill("B2");
      await submit.click();
      await page
        .locator("#stock-scanner-putaway-target")
        .filter({ hasText: "B2" })
        .waitFor();
      // single-assignment-ignore: types in a page box
      await input.fill("AMP-1");
      await submit.click();
      await page.locator("#scanner-confirm-yes").waitFor({ state: "visible" });
      await page.locator("#scanner-confirm-yes").click();
      await page
        .locator("#stock-scanner-status")
        .filter({ hasText: "AMP-1" })
        .waitFor();

      // Audit mode locks B2, scans AMP-1, and shows CAB-1 still missing.
      await page.locator('[data-scan-mode="audit"]').click();
      // single-assignment-ignore: types in a page box
      await input.fill("B2");
      await submit.click();
      await page
        .locator("#stock-scanner-panel")
        .filter({ hasText: "CAB-1" })
        .waitFor();
      // single-assignment-ignore: types in a page box
      await input.fill("AMP-1");
      await submit.click();
      await page
        .locator("#stock-scanner-status")
        .filter({ hasText: "AMP-1" })
        .waitFor();
      expect(errors).toEqual([]);
    });
  });
});
