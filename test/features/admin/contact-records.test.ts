import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { base64ToBase64Url } from "#crypto/utils.ts";
import { execute, queryAll } from "#db/client.ts";
import {
  type ContactPreferenceRow,
  contactPreferencesStatement,
  hashEmail,
  hashPhone,
  saveContactRecord,
} from "#db/contact-preferences.ts";
import { sql } from "#db/sql.ts";
import {
  contactHashesForAttendee,
  decodeContactRecordsFromRows,
  presentContactHashes,
} from "#routes/admin/contact-records.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { testAttendee } from "#test-utils/factories.ts";

const SAVED_RECORD = {
  adminBookingCount: 2,
  adminNotes: "Needs a quiet room",
  contactCount: 3,
  lastContact: "2026-07-20T12:00:00Z",
  lastSubject: "Arrival details",
  publicBookingCount: 4,
  visits: 5,
};

const readContactRecords = async (
  attendee: ReturnType<typeof testAttendee>,
) => {
  const hashes = await contactHashesForAttendee(attendee);
  const present = presentContactHashes(hashes);
  const rows =
    present.length === 0
      ? []
      : await queryAll<ContactPreferenceRow>(
          contactPreferencesStatement(present),
        );
  const rowsByHash = new Map(rows.map((row) => [row.contactHash, row]));
  return decodeContactRecordsFromRows(
    hashes,
    rowsByHash,
    await getTestPrivateKey(),
  );
};

describeWithEnv("attendee contact records", { db: true }, () => {
  test("returns the shared empty record when both contact channels are blank", async () => {
    const records = await readContactRecords(
      testAttendee({ email: "  ", phone: "" }),
    );

    expect(records).toEqual({ email: null, phone: null });
  });

  test("loads the one saved channel without inventing the blank channel", async () => {
    const email = "history@example.com";
    const hash = await hashEmail(email);
    await saveContactRecord(hash, SAVED_RECORD);

    const records = await readContactRecords(
      testAttendee({ email, phone: "" }),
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

    const records = await readContactRecords(
      testAttendee({ email: " ", phone }),
    );

    expect(records.email).toBeNull();
    expect(records.phone?.hashParam).toBe(base64ToBase64Url(hash));
  });

  test("labels a corrupt contact note as contact history in the error log", async () => {
    const email = "corrupt-history@example.com";
    const hash = await hashEmail(email);
    await execute(
      sql`INSERT INTO contact_preferences (contact_hash, visits, stats_blob) VALUES (${hash}, ${7}, ${"corrupt"})`,
    );
    const errorSpy = spy(console, "error");
    try {
      const records = await readContactRecords(
        testAttendee({ email, phone: "" }),
      );

      expect(records.email?.record.visits).toBe(7);
      assertStringIncludes(
        errorSpy.calls[0]?.args[0],
        `detail="contact history ${base64ToBase64Url(hash)}:`,
      );
    } finally {
      errorSpy.restore();
    }
  });
});
