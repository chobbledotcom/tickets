import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { addDays } from "#shared/dates.ts";
import { firstOf } from "#shared/required-value.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import { openBareApiShop } from "#test/blackbox/settings.ts";
import {
  addPool,
  FORECAST_API,
  FORECAST_PAGE,
  hire,
  linkItemListing,
  linkPoolListing,
  today,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { addBulkItem } from "#test/blackbox/stock/items.ts";
import { addMovableShelf } from "#test/blackbox/stock/locations.ts";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";

describeWithBrowser("interrupted warehouse work", { db: true }, (contract) => {
  it("keeps the newer quantity after staff correct a name in an old tab", async () => {
    const { api } = await openBareApiShop();
    const title = "Stage hire";
    const listing = await addListing(api, {
      max_attendees: 10,
      max_quantity: 5,
      name: title,
    });
    const id = await addBooking(api, listing, { name: "Sam", quantity: 1 });
    const edit = `/admin/attendees/${id}/edit`;
    await contract.withPage(async (old) => {
      const other = await old.context().newPage();
      const quantity = t("attendee_form.qty_aria", { title });
      const save = { name: t("attendee_form.save") };
      await old.goto(edit);
      await other.goto(edit);
      // single-assignment-ignore: Playwright types in a form field.
      await other.getByLabel(quantity).fill("2");
      await other.getByRole("button", save).click();
      await other
        .getByText(t("attendee_form.saved_updated", { value: "Sam" }))
        .first()
        .waitFor();
      await other.goto(edit);
      expect(await other.getByLabel(quantity).inputValue()).toBe("2");
      const name = old.locator("input#name");
      // single-assignment-ignore: Playwright types in a form field.
      await name.fill("   ");
      await old.getByRole("button", save).click();
      await old.getByText(t("error.name_required")).first().waitFor();
      expect(await old.getByLabel(quantity).inputValue()).toBe("1");
      // single-assignment-ignore: Playwright types in a form field.
      await name.fill("Samantha");
      await old.getByRole("button", save).click();
      await old
        .getByText(t("attendee_form.saved_updated", { value: "Samantha" }))
        .first()
        .waitFor();
      await old.goto(edit);
      expect(await name.inputValue()).toBe("Samantha");
      expect(await old.getByLabel(quantity).inputValue()).toBe("2");
    });
  });

  it("requires a second Return click beside the new bin path", async () => {
    const room = await hire("Projection");
    const { bin, moveShelf } = await addMovableShelf(room.api);
    const unit = await room.unit("PROJECTOR", { location_id: bin.id });
    const order = await room.book("Drew", today());
    const checkedOut = await room.checkOut(order, unit);
    await contract.withPage(async (page) => {
      await page.goto(`${order.path}/stock`);
      const action = page.getByRole("button", {
        exact: true,
        name: t("stock.allocation.event.return"),
      });
      const label = (path: string) =>
        page.getByText(t("stock.allocation.return_to_bin", { path }), {
          exact: true,
        });
      await label(bin.path).waitFor();
      await moveShelf();
      await action.click();
      const path = "WEST/S/B2";
      await page
        .getByText(
          t("stock.allocation.error.return_destination_changed_detail", {
            path,
            sku: unit.sku,
          }),
        )
        .first()
        .waitFor();
      await label(path).waitFor();
      expect(await room.list()).toEqual([checkedOut]);
      await action.click();
      await page
        .getByText(t("stock.allocation.success.return"))
        .first()
        .waitFor();
      expect((await room.current(unit)).status).toBe("available");
    });
  });

  it("distinguishes available stock, a complete reservation and a partial handover", async () => {
    const room = await hire("Microphones");
    const day = today();
    const mic = await room.unit("MIC-STAGE");
    const stand = await room.unit("STAND");
    await linkItemListing(room.api, mic.id, room.daily.id);
    await room.requireAccessory(mic, stand);
    const order = await room.book("Uma", day);
    await contract.withPage(async (page) => {
      await page.goto(`${FORECAST_PAGE}?from=${day}&to=${day}`);
      await page
        .getByText(t("stock.forecast.enough"), { exact: true })
        .first()
        .waitFor();
      expect(await page.getByText(t("stock.handover.ready")).count()).toBe(0);
      const { allocation } = await room.create(order, mic, {
        include_kit: true,
        status: "reserved",
      });
      await page.goto(`${order.path}/stock`);
      await page
        .getByText(t("stock.handover.ready"), { exact: true })
        .waitFor();
      await page
        .getByRole("row")
        .filter({ hasText: mic.sku })
        .getByRole("button", {
          exact: true,
          name: t("stock.allocation.event.check_out"),
        })
        .click();
      await page
        .getByText(t("stock.handover.partial"), { exact: true })
        .waitFor();
      expect(await page.getByText(t("stock.handover.ready")).count()).toBe(0);
      expect(await room.list()).toContainEqual(
        expect.objectContaining({ id: allocation.id, status: "checked_out" }),
      );
      expect((await room.current(stand)).status).toBe("reserved");
    });
  });

  it("shows a cancelled reservation on a phone after a repeat approval", async () => {
    const room = await hire("Lighting");
    const pool = await addPool(room.api, "Lights");
    await addBulkItem(room, { pool_id: pool.id, quantity: 0 });
    await room.unit("LIGHT-1", { pool_id: pool.id });
    await linkPoolListing(room.api, pool.id, room.daily.id);
    const day = addDays(today(), 7);
    await room.order("Alice", day);
    await contract.withPage(async (page) => {
      await page.setViewportSize({ height: 844, width: 390 });
      await page.goto(`${FORECAST_PAGE}?from=${day}&to=${day}`);
      const group = page.locator(".plan-group");
      expect(await group.innerText()).toContain("LIGHT-1");
      const payload = await group.locator('[name="planPayload"]').inputValue();
      const approved = await room.api.post(
        `${FORECAST_API}/approve`,
        JSON.parse(payload),
      );
      expect(approved.status).toBe(201);
      const [row] = firstOf(await room.list(), "Expected a reservation");
      await room.move(row, "cancel");
      await group
        .getByRole("button", { name: t("stock.plan.approve_action") })
        .click();
      const replayMessage = t("stock.plan.replay", {
        counts: `${t("stock.allocation_status.cancelled")} (1)`,
      });
      await page.getByText(replayMessage).first().waitFor();
      expect(
        await page.getByText(t("stock.plan.success.approved")).count(),
      ).toBe(0);
      expect((await room.list()).map((item) => item.status)).toEqual([
        "cancelled",
      ]);
    });
  });
});
