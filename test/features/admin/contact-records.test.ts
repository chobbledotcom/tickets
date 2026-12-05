import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { base64ToBase64Url } from "#crypto/utils.ts";
import {
  hashEmail,
  hashPhone,
  saveContactRecord,
} from "#db/contact-preferences.ts";
import { loadContactRecords } from "#routes/admin/contact-records.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { testAttendee } from "#test-utils/factories.ts";
import { withTestSession } from "#test-utils/session.ts";

const SAVED_RECORD = {
  adminBookingCount: 2,
  adminNotes: "Needs a quiet room",
  contactCount: 3,
  lastContact: "2026-07-20T12:00:00Z",
  lastSubject: "Arrival details",
  publicBookingCount: 4,
  visits: 5,
};

describeWithEnv("attendee contact records", { db: true }, () => {
  test("returns the shared empty record when both contact channels are blank", async () => {
    const records = await loadContactRecords(
      testAttendee({ email: "  ", phone: "" }),
    );

    expect(records).toEqual({ email: null, phone: null });
  });

  test("loads the one saved channel without inventing the blank channel", async () => {
    const email = "history@example.com";
    const hash = await hashEmail(email);
    await saveContactRecord(hash, SAVED_RECORD);

    const records = await withTestSession(() =>
      loadContactRecords(testAttendee({ email, phone: "" })),
    );

    expect(records).toEqual({
      email: {
        hashParam: base64ToBase64Url(hash),
        record: SAVED_RECORD,
      },
      phone: null,
    });
  });

  test("ignores a whitespace email while loading a phone record", async () => {
    const phone = "+447700900123";
    const hash = await hashPhone(phone);

    const records = await withTestSession(() =>
      loadContactRecords(testAttendee({ email: " ", phone })),
    );

    expect(records.email).toBeNull();
    expect(records.phone?.hashParam).toBe(base64ToBase64Url(hash));
  });
});
