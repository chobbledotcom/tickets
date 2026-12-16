import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { t } from "#i18n";
import {
  addDailyRig,
  editLineIndexFor,
  qtyOf,
} from "#test/blackbox/bookings/edit-lines.ts";
import { boxText, openBareApiShop } from "#test/blackbox/settings.ts";
import { SAT, SUN } from "#test/blackbox/stock/allocations/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";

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
  return { first, key, post, read, second };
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
    const { first, second, key, post, read } = await mixedOrder();
    for (const lineKey1 of [key(second.id).replace(SUN, SAT), key(first.id)]) {
      const conflict = await post({ lineKey1 });
      expect(conflict.status).toBe(409);
      expect(conflict.html).toContain(t("error.booking_changed"));
      expect(qtyOf(conflict.html, first.id)).toBe("2");
      const saved = await read();
      expect(qtyOf(saved, first.id)).toBe("1");
      expect(qtyOf(saved, second.id)).toBe("1");
    }
  });
});
