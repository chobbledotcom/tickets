/**
 * Servicing §0 — pure unit tests for the PII blob shape produced for a
 * name-only servicing event.
 *
 * A servicing row stores its reason in the encrypted `pii_blob` `n` field
 * and leaves every contact field blank — it is a capacity hold, not a person.
 * The encode-side builder is pure (no AES key needed), so this is a [U] test.
 *
 * Implementation contract:
 *   - `#shared/db/attendees/pii.ts` already exports `buildPiiBlob`,
 *     `parsePiiBlob`, `PII_BLOB_VERSION`. No new code — this test reuses
 *     the existing builder with name-only input.
 */
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  audienceCountPart,
  buildPiiBlob,
  decryptAttendeeFields,
  decryptAttendeeOrNull,
  decryptAttendees,
  decryptPiiBlob,
  encryptAttendeeFields,
  encryptPiiBlob,
  listingAudiencePart,
  listingRecipientEmailPart,
  PII_BLOB_VERSION,
  parsePiiBlob,
} from "#db/attendees/pii.ts";
import { settings } from "#db/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  bookTestAttendee,
  createTestAttendeeDirect,
} from "#test-utils/db-helpers/attendees.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { testAttendee } from "#test-utils/factories.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { withTestSession } from "#test-utils/session.ts";
import type { Attendee } from "#types";

describe("servicing §0 — buildPiiBlob with name only produces an all-empty-but-name blob", () => {
  const input = {
    address: "",
    email: "",
    lat: "",
    lng: "",
    name: "Boiler Service",
    payment_id: "",
    phone: "",
    special_instructions: "",
    ticket_token: "kept-token",
  };

  it("the blob JSON has the name in `n` and empty strings for `e/p/a/s`", () => {
    const json = buildPiiBlob(input);
    const parsed = parsePiiBlob(json);
    expect(parsed.n).toBe("Boiler Service");
    expect(parsed.e).toBe("");
    expect(parsed.p).toBe("");
    expect(parsed.a).toBe("");
    expect(parsed.s).toBe("");
  });

  it("the kept ticket token round-trips through `t`", () => {
    const parsed = parsePiiBlob(buildPiiBlob(input));
    expect(parsed.t).toBe("kept-token");
    // payment_id is also empty — servicing holds are free, never a payment.
    expect(parsed.pi).toBe("");
  });

  it("the blob carries the current PII schema version", () => {
    const parsed = parsePiiBlob(buildPiiBlob(input));
    expect(parsed.v).toBe(PII_BLOB_VERSION);
  });

  it("name only is the smallest possible servicing blob — single source of truth (mutation: trimming any field would drop the round-trip)", () => {
    // Re-encoding with a non-empty contact field must NOT match the
    // name-only baseline — this pins the contract that servicing inputs
    // really do leave those fields blank.
    const baseline = parsePiiBlob(buildPiiBlob(input));
    const leaked = parsePiiBlob(
      buildPiiBlob({ ...input, email: "leaked@example.com" }),
    );
    expect(baseline.e).toBe("");
    expect(leaked.e).toBe("leaked@example.com");
    expect(leaked.e).not.toBe(baseline.e);
  });
});

const samplePii = {
  address: "5 Ledger Lane",
  email: "aggie@pii.test",
  lat: "",
  lng: "",
  name: "Aggie Attendee",
  payment_id: "pay_pii",
  phone: "07700900123",
  special_instructions: "leave at door",
  ticket_token: "tok_pii",
};

/** The contact-only encrypt input for encryptAttendeeFields. */
const encInput = {
  address: samplePii.address,
  email: samplePii.email,
  name: samplePii.name,
  paymentId: samplePii.payment_id,
  phone: samplePii.phone,
  pricePaid: 0,
  special_instructions: samplePii.special_instructions,
};

describe("PII blob encoding", () => {
  it("PII_BLOB_VERSION is 1", () => {
    expect(PII_BLOB_VERSION).toBe(1);
  });

  it("buildPiiBlob keeps a pinned lat/lng but omits an empty one", () => {
    const pinned = JSON.parse(
      buildPiiBlob({ ...samplePii, lat: "1.5", lng: "2.5" }),
    );
    expect(pinned.la).toBe("1.5");
    expect(pinned.lo).toBe("2.5");

    const unpinned = JSON.parse(buildPiiBlob(samplePii));
    expect("la" in unpinned).toBe(false);
    expect("lo" in unpinned).toBe(false);
  });

  it("parsePiiBlob defaults a missing version", () => {
    const blob = JSON.parse(buildPiiBlob(samplePii));
    delete blob.v;
    expect(parsePiiBlob(JSON.stringify(blob)).v).toBe(PII_BLOB_VERSION);
  });

  it("parsePiiBlob rejects an unknown version", () => {
    const blob = { ...JSON.parse(buildPiiBlob(samplePii)), v: 2 };
    expect(() => parsePiiBlob(JSON.stringify(blob))).toThrow(
      "Invalid stored JSON in attendees.pii_blob",
    );
  });
});

const encryptSample = (pii = samplePii) =>
  encryptPiiBlob(buildPiiBlob(pii), settings.publicKey);

const encryptedRow = async (
  overrides: Partial<Attendee> = {},
): Promise<Attendee> =>
  testAttendee({ pii_blob: await encryptSample(), ...overrides });

const roundTrip = async (pii: typeof samplePii, paidListing: boolean) => {
  const encrypted = await encryptSample(pii);
  return withTestSession(() => decryptPiiBlob(encrypted, { paidListing }));
};

describeWithEnv("PII crypto", { db: true }, () => {
  it("decryptPiiBlob round-trips fields and exposes payment id only when paid", async () => {
    const pinned = { ...samplePii, lat: "1.5", lng: "2.5" };

    const paid = await roundTrip(pinned, true);
    expect(paid.name).toBe("Aggie Attendee");
    expect(paid.lat).toBe("1.5");
    expect(paid.lng).toBe("2.5");
    expect(paid.payment_id).toBe("pay_pii");

    const unpaid = await roundTrip(pinned, false);
    expect(unpaid.name).toBe("Aggie Attendee");
    expect(unpaid.payment_id).toBe("");

    const encrypted = await encryptSample(pinned);
    const defaultUnpaid = await withTestSession(() =>
      decryptPiiBlob(encrypted),
    );
    expect(defaultUnpaid.name).toBe("Aggie Attendee");
    expect(defaultUnpaid.lat).toBe("1.5");
    expect(defaultUnpaid.lng).toBe("2.5");
    expect(defaultUnpaid.payment_id).toBe("");
  });

  it("decryptPiiBlob returns empty coordinates for an unpinned blob", async () => {
    const pii = await roundTrip(samplePii, true);
    expect(pii.lat).toBe("");
    expect(pii.lng).toBe("");
  });

  it("encryptAttendeeFields encrypts blank coordinates that decrypt back to empty", async () => {
    const result = await encryptAttendeeFields(encInput);
    const pii = await withTestSession(() =>
      decryptPiiBlob(result.encryptedPiiBlob, { paidListing: true }),
    );
    expect(pii.lat).toBe("");
    expect(pii.lng).toBe("");
    expect(pii.payment_id).toBe("pay_pii");
    expect(result.piiPaymentSessionId).toBeNull();
    expect(
      (await encryptAttendeeFields({ ...encInput, paymentId: "" }))
        .piiPaymentSessionId,
    ).toBe("");
  });

  it("decryptAttendeeFields defaults to paid, surfacing payment id and refunded", async () => {
    const row = await encryptedRow({ checked_in: 0, refunded: true });
    const decrypted = await withTestSession(() => decryptAttendeeFields(row));
    expect(decrypted.name).toBe("Aggie Attendee");
    expect(decrypted.payment_id).toBe("pay_pii");
    expect(decrypted.refunded).toBe(true);
  });

  it("decryptAttendeeFields normalizes a selected numeric price", async () => {
    const row = { ...(await encryptedRow()), price_paid: 2500 };
    const decrypted = await withTestSession(() => decryptAttendeeFields(row));
    expect(decrypted.price_paid).toBe("2500");
  });

  it("decryptAttendeeFields hides payment id and forces refunded false when unpaid", async () => {
    const row = await encryptedRow({ refunded: true });
    const decrypted = await withTestSession(() =>
      decryptAttendeeFields(row, false),
    );
    expect(decrypted.payment_id).toBe("");
    expect(decrypted.refunded).toBe(false);
  });

  it("decryptAttendees decrypts each row, defaulting to paid", async () => {
    const rows = [await encryptedRow({ refunded: true })];
    const [decrypted] = await withTestSession(() => decryptAttendees(rows));
    expect(decrypted!.name).toBe("Aggie Attendee");
    expect(decrypted!.payment_id).toBe("pay_pii");
    expect(decrypted!.refunded).toBe(true);
  });

  it("decryptAttendeeOrNull passes null through and decrypts a row", async () => {
    expect(await withTestSession(() => decryptAttendeeOrNull(null))).toBeNull();

    const row = await encryptedRow();
    const decrypted = await withTestSession(() => decryptAttendeeOrNull(row));
    expect(decrypted?.name).toBe("Aggie Attendee");
  });

  it("counts real attendees across all listings, specific listings, and one day", async () => {
    const listing = await createTestListing({ maxAttendees: 10, name: "Show" });
    const daily = await createDailyTestListing({ name: "Course" });
    await createTestAttendeeDirect(listing.id, "Alice", "alice@example.com");
    await createTestAttendeeDirect(listing.id, "Ghost", "ghost@example.com", 0);
    await bookTestAttendee(
      [{ date: "2026-03-02", listingId: daily.id, quantity: 1 }],
      "Rachel",
      "rachel@example.com",
    );

    const count = (ids: number[] | "all") =>
      readTestPart(audienceCountPart(ids));
    expect(await count("all")).toBe(2);
    expect(await count([])).toBe(0);
    expect(await count([listing.id])).toBe(1);
    expect(await count([listing.id, daily.id])).toBe(2);

    const audience = (startAt: string, endAt: string) =>
      withTestSession(() =>
        readTestPart(listingAudiencePart(daily.id, { endAt, startAt })),
      );
    const midnight = "2026-03-03T00:00:00.000Z";
    expect(await audience("2026-03-02T00:00:00.000Z", midnight)).toEqual({
      attendeeCount: 1,
      hasEmail: true,
    });
    expect(await audience(midnight, "2026-03-04T00:00:00.000Z")).toEqual({
      attendeeCount: 0,
      hasEmail: false,
    });
  });

  it("listingRecipientEmailPart ignores blank addresses", async () => {
    const listing = await createTestListing({ maxAttendees: 10, name: "Scan" });
    expect(
      await withTestSession(() =>
        readTestPart(listingRecipientEmailPart(listing.id)),
      ),
    ).toBe(false);

    await createTestAttendeeDirect(listing.id, "Blank One", "");
    await createTestAttendeeDirect(listing.id, "Blank Two", "   ");
    expect(
      await withTestSession(() =>
        readTestPart(listingRecipientEmailPart(listing.id)),
      ),
    ).toBe(false);

    await createTestAttendeeDirect(listing.id, "Found", "found@example.com");
    expect(
      await withTestSession(() =>
        readTestPart(listingRecipientEmailPart(listing.id)),
      ),
    ).toBe(true);
  });

  it("counts bookings without an address but needs an address to email that day", async () => {
    const daily = await createDailyTestListing({ name: "DayScan" });
    const day = {
      endAt: "2026-03-03T00:00:00.000Z",
      startAt: "2026-03-02T00:00:00.000Z",
    };
    await bookTestAttendee(
      [{ date: "2026-03-02", listingId: daily.id, quantity: 1 }],
      "Blank",
      "",
    );
    const reach = () =>
      withTestSession(() => readTestPart(listingAudiencePart(daily.id, day)));
    expect(await reach()).toEqual({ attendeeCount: 1, hasEmail: false });

    await bookTestAttendee(
      [{ date: "2026-03-02", listingId: daily.id, quantity: 1 }],
      "Rachel",
      "rachel@example.com",
    );
    expect(await reach()).toEqual({ attendeeCount: 2, hasEmail: true });
  });
});
