import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { t } from "#i18n";
import {
  addDailyRig,
  editLineIndexFor,
  qtyOf,
} from "#test/blackbox/bookings/edit-lines.ts";
import { selectedValue } from "#test/blackbox/record-pages.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import { boxText, openBareApiShop } from "#test/blackbox/settings.ts";
import { SAT, SUN } from "#test/blackbox/stock/allocations/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const FRI = "2026-12-18";

const mixedOrder = async () => {
  const { api, app } = await openBareApiShop();
  const first = await addDailyRig(api, "Saturday stage");
  const second = await addDailyRig(api, "Sunday stage");
  const created = await api.post("/api/admin/attendees", {
    email: "lee@example.test",
    lines: [
      { date: SAT, durationDays: 1, listingId: first.id, quantity: 1 },
      { date: SUN, durationDays: 1, listingId: second.id, quantity: 1 },
    ],
    name: "Lee",
  });
  expect(created.status).toBe(201);
  const { attendee } = v.parse(
    v.object({ attendee: v.object({ id: v.number() }) }),
    created.body,
  );
  const path = `/admin/attendees/${attendee.id}`;
  const read = async () => (await app.get(`${path}/edit`)).html;
  const html = await read();
  const key = (id: number) =>
    boxText(html, `lineKey${editLineIndexFor(html, id)}`);
  const post = (changes: Record<string, string>) =>
    app.postRaw(path, {
      csrfToken: boxText(html, "csrfToken"),
      dayCount: "1",
      lineKey0: key(first.id),
      lineKey1: key(second.id),
      lineListing0: String(first.id),
      lineListing1: String(second.id),
      name: "Lee",
      qty0: "2",
      qty1: "1",
      startDate: SAT,
      ...changes,
    });
  return { api, app, first, html, key, path, post, read, second };
};

describeWithEnv("direct edits without review fields", { db: true }, () => {
  it("keeps both dates when only the quantity changes", async () => {
    const { first, second, key, post, read } = await mixedOrder();
    expect((await post({})).status).toBe(302);
    const saved = await read();
    expect(qtyOf(saved, first.id)).toBe("2");
    for (const { id } of [first, second]) {
      expect(boxText(saved, `lineKey${editLineIndexFor(saved, id)}`)).toBe(
        key(id),
      );
    }
  });

  it("rejects a missing or swapped booking slot without a partial update", async () => {
    const { app, first, html, key, path, post, read, second } =
      await mixedOrder();
    for (const lineKey1 of [key(second.id).replace(SUN, SAT), key(first.id)]) {
      const conflict = await post({ dayCount: "3", lineKey1, startDate: FRI });
      expect(conflict.status).toBe(409);
      expect(conflict.html).toContain(t("error.booking_changed"));
      expect(qtyOf(conflict.html, first.id)).toBe("2");
      // Direct POST has no review baseline, so 409 refreshes to live dates.
      expect(boxText(conflict.html, "startDate")).toBe(SAT);
      expect(selectedValue(conflict, "dayCount")).toBe("1");
      const saved = await read();
      expect(qtyOf(saved, first.id)).toBe("1");
      expect(qtyOf(saved, second.id)).toBe("1");
    }

    // Swapped key without a preceding valid line never copies qty onto the other listing.
    const swapped = await app.postRaw(path, {
      csrfToken: boxText(html, "csrfToken"),
      dayCount: "1",
      lineKey0: key(first.id),
      lineListing0: String(second.id),
      name: "Lee",
      qty0: "9",
      startDate: SAT,
    });
    expect(swapped.status).toBe(409);
    expect(qtyOf(swapped.html, first.id)).toBe("1");
  });

  it("reports fixed-date copy when a direct POST sends a dated key for a standard line", async () => {
    const { api, app } = await openBareApiShop();
    const std = await addListing(api, {
      max_attendees: 10,
      max_quantity: 5,
      name: "Standard Bench",
    });
    const attendeeId = await addBooking(api, std, { name: "Pat", quantity: 1 });
    const path = `/admin/attendees/${attendeeId}`;
    const html = (await app.get(`${path}/edit`)).html;
    const conflict = await app.postRaw(path, {
      csrfToken: boxText(html, "csrfToken"),
      lineKey0: `${std.id}|${SAT}T00:00:00Z|0|0`,
      lineListing0: String(std.id),
      name: "Pat",
      qty0: "2",
    });
    expect(conflict.status).toBe(409);
    expect(conflict.html).toContain(
      t("attendee_form.line_changed_dates", {
        current: 1,
        dates: t("attendee_form.fixed_date"),
      }),
    );
  });
});
