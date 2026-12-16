import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { listRows } from "#test/blackbox/record-pages.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import { followed } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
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
    expect((await followed(app, edit)).html).toContain(refused);
    const create = await app.submitPage(fresh, SERVICING_NEW_PATH, move);
    expect((await followed(app, create)).html).toContain(refused);
    expect(await listRows(app, SERVICING_PATH)).toEqual(before);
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
      expect((await followed(app, sent)).html).toContain(
        "Enter a whole number of 0 or more for each quantity.",
      );
    }
    const rows = await listRows(app, SERVICING_PATH);
    expect(rows[0]?.slice(2)).toEqual(["Gallery", "3"]);
  });
});
