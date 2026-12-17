import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { requireValue } from "#shared/required-value.ts";
import { listRows } from "#test/blackbox/record-pages.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import { followed } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import {
  createServiceEvent,
  SERVICING_NEW_PATH,
  SERVICING_PATH,
  submitFormByButton,
} from "./cost-forms.ts";

describeWithEnv("service event quantities", { db: true }, () => {
  it("refuses a move to a deleted listing and keeps the original hold", async () => {
    const { app, api } = await openShop();
    const room = await addListing(api, { max_attendees: 2, name: "Hall" });
    const target = await addListing(api, { max_attendees: 3, name: "Studio" });
    const held = `quantity${room.id}`;
    const { page } = await createServiceEvent(app, {
      name: "Repairs",
      [held]: "2",
    });
    const fresh = await app.get(SERVICING_NEW_PATH);
    const before = await listRows(app, SERVICING_PATH);
    expect(before[0]?.slice(2)).toEqual(["Hall", "2"]);
    await app.submit(`/admin/listing/${target.id}/delete`, {
      confirmIdentifier: "Studio",
    });
    const move = {
      name: "Move repairs",
      [held]: "0",
      [`quantity${target.id}`]: "1",
    };
    const refused =
      "A listing no longer exists. Reload the page and choose again.";
    const edit = await submitFormByButton(
      app,
      page,
      "Save service event",
      move,
    );
    expect(edit.status).toBe(422);
    expect(edit.html).toContain(refused);
    const create = await app.submitPage(fresh, SERVICING_NEW_PATH, move);
    expect(create.status).toBe(422);
    expect(create.html).toContain(refused);
    expect(await listRows(app, SERVICING_PATH)).toEqual(before);
  });

  it("shows the saved range and requires a choice before an old draft can replace it", async () => {
    const { app, api } = await openShop();
    const room = await addListing(api, {
      listing_type: "daily",
      max_attendees: 5,
      name: "Studio",
    });
    const { page } = await createServiceEvent(app, {
      dayCount: "1",
      name: "Cleaning",
      startDate: "2099-07-10",
      [`quantity${room.id}`]: "2",
    });
    const save = (form: typeof page, fields: Record<string, string>) =>
      submitFormByButton(app, form, "Save service event", fields);
    await followed(
      app,
      await save(page, { dayCount: "3", startDate: "2099-07-20" }),
    );
    const conflict = await save(page, { name: "Renamed" });
    expect(conflict.status).toBe(409);
    expect(conflict.html).toContain("20–22 July 2099");
    expect(conflict.html).toContain('value="2099-07-10"');
    const choice = requireValue(
      pageRoot(conflict).querySelector(
        'input[required][type="checkbox"][name="servicingRevision"]',
      ),
      "Missing choice to replace the saved hold",
    );
    expect(choice.hasAttribute("checked")).toBe(false);
    expect((await save(conflict, {})).status).toBe(409);
    const saved = await followed(
      app,
      await save(conflict, {
        dayCount: "3",
        servicingRevision: requireValue(
          choice.getAttribute("value"),
          "Missing revision",
        ),
        startDate: "2099-07-20",
      }),
    );
    expect(saved.html).toContain("Updated Renamed.");
    expect(saved.html).toContain('value="2099-07-20"');
  });

  it("keeps the date on an unlinked job unless the edit clears it", async () => {
    const { app } = await openShop();
    const startDate = "2099-05-01";
    const { page } = await createServiceEvent(app, { name: "Roof", startDate });
    const button = "Save service event";
    const saved = await followed(
      app,
      await submitFormByButton(app, page, button, {
        name: "Roof repairs",
        startDate: null,
      }),
    );
    const dateField = 'input[name="startDate"]';
    expect(
      pageRoot(saved).querySelector(dateField)?.getAttribute("value"),
    ).toBe(startDate);
    const cleared = await followed(
      app,
      await submitFormByButton(app, saved, button, {
        startDate: "",
      }),
    );
    expect(await listRows(app, SERVICING_PATH)).toEqual([
      ["Roof repairs", "", "No places held", "0"],
    ]);
    expect(cleared.status).toBe(200);
  });

  it("treats a hold added on a new listing as a conflict, not a missing quantity", async () => {
    const { app, api } = await openShop();
    const { id, page } = await createServiceEvent(app, { name: "Roof work" });
    const room = await addListing(api, { max_attendees: 3, name: "Loft" });
    const current = await app.get(`${SERVICING_PATH}/${id}`);
    const button = "Save service event";
    const save = await submitFormByButton(app, current, button, {
      [`quantity${room.id}`]: "2",
    });
    expect(save.status).toBe(302);
    const stale = await submitFormByButton(app, page, button, {
      name: "Repairs",
    });
    expect(stale.status).toBe(409);
    expect(stale.html).toContain("Saved holds right now: Loft (2).");
    expect(stale.html).toContain('value="Repairs"');
  });

  it("requires exactly one quantity to change or release a saved hold", async () => {
    const { app, api } = await openShop();
    const room = await addListing(api, { max_attendees: 5, name: "Studio" });
    const field = `quantity${room.id}`;
    const { page } = await createServiceEvent(app, {
      name: "Inspection",
      [field]: "3",
    });
    for (const submitted of [
      { [field]: null },
      { [field]: ["2", "0"] },
      { [field]: "0", [`quantity0${room.id}`]: "2" },
    ]) {
      const result = await submitFormByButton(app, page, "Save service event", {
        ...submitted,
        name: "Draft",
      });
      expect(result.status).toBe(422);
      expect(result.html).toContain(
        "Enter one quantity for each held listing.",
      );
      expect(result.html).toContain('value="Draft"');
      expect(
        pageRoot(result)
          .querySelector(`input[name="${field}"]`)
          ?.getAttribute("value"),
      ).toBe("3");
      expect(await listRows(app, SERVICING_PATH)).toEqual([
        ["Inspection", "", "Studio", "3"],
      ]);
    }
  });

  it("does not treat an invalid quantity as a release of the last hold", async () => {
    const { app, api } = await openShop();
    const room = await addListing(api, { max_attendees: 10, name: "Gallery" });
    const field = `quantity${room.id}`;
    const { page } = await createServiceEvent(app, {
      name: "Painting",
      [field]: "3",
    });
    for (const value of ["1e1", "2.0", "-1", "", "abc"]) {
      const sent = await submitFormByButton(app, page, "Save service event", {
        [field]: value,
      });
      expect(sent.status).toBe(422);
      expect(sent.html).toContain(
        "Enter a whole number of 0 or more for each quantity.",
      );
    }
    const rows = await listRows(app, SERVICING_PATH);
    expect(rows[0]?.slice(2)).toEqual(["Gallery", "3"]);
  });
});
