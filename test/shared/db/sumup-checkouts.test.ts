/**
 * Tests for the encrypted SumUp checkout staging store.
 *
 * Beyond the store/retrieve round-trip, these tests assert the at-rest
 * security property that motivated the design: the stored row must contain
 * no plaintext PII and no plaintext checkout reference, so a database dump
 * alone cannot decrypt the staged metadata.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { encryptWithKey } from "#crypto/encryption.ts";
import { unwrapKeyWithToken } from "#crypto/keys.ts";
import type { WrappedKey } from "#crypto/sealed.ts";
import { getDb } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  getSealedSumupCheckout,
  openSumupCheckout,
  setSumupCheckoutId,
  storeSumupCheckout,
} from "#db/sumup-checkouts.ts";
import { SUMUP_FIRST_CHECK_MS } from "#shared/limits.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { rejectedError } from "#test-utils/errors.ts";

const REFERENCE = "9c1f7a52-1b3e-4f6d-8a2c-5e9d0b4c7a31";

const METADATA = {
  _origin: "example.com",
  address: "123 High Street, London",
  email: "alice@example.com",
  items: '[{"e":1,"q":2,"p":1000}]',
  name: "Alice Example",
  phone: "+44 7700 900000",
};

/** Fetch the single raw stored row (all columns) for at-rest inspection. */
const rawRow = async (): Promise<Record<string, unknown>> => {
  const { rows } = await getDb().execute(
    sql`SELECT reference_index, wrapped_key, metadata, sumup_id, created_at FROM sumup_checkouts`,
  );
  expect(rows.length).toBe(1);
  return rows[0] as Record<string, unknown>;
};

describeWithEnv("db > sumup-checkouts", { db: true }, () => {
  describe("round-trip", () => {
    test("returns the exact metadata that was stored", async () => {
      const referenceIndex = await storeSumupCheckout(REFERENCE, METADATA);
      const result = await getSealedSumupCheckout({ referenceIndex });
      expect((await openSumupCheckout(result!, REFERENCE))!.metadata).toEqual(
        METADATA,
      );
      expect(result!.sumupId).toBe("");
    });

    test("returns null for an unknown session id", async () => {
      await storeSumupCheckout(REFERENCE, METADATA);

      expect(
        await getSealedSumupCheckout({ referenceIndex: crypto.randomUUID() }),
      ).toBeNull();
    });

    test("rejects non-string metadata before storing it", async () => {
      await expect(
        storeSumupCheckout(REFERENCE, {
          quantity: 2,
        } as unknown as Record<string, string>),
      ).rejects.toThrow(
        "Invalid value for stored JSON in sumup_checkouts.metadata",
      );
    });

    test("identifies corrupt metadata without exposing its reference", async () => {
      const referenceIndex = await storeSumupCheckout(REFERENCE, METADATA);
      const row = await rawRow();
      const dataKey = await unwrapKeyWithToken(
        row.wrapped_key as WrappedKey,
        REFERENCE,
      );
      const malformed = await encryptWithKey('{"email":123}', dataKey);
      await getDb().execute(
        sql`UPDATE sumup_checkouts SET metadata = ${malformed} WHERE reference_index = ${row.reference_index as string}`,
      );

      const sealed = await getSealedSumupCheckout({ referenceIndex });
      const error = await rejectedError(openSumupCheckout(sealed!, REFERENCE));
      assertStringIncludes(error.message, row.reference_index as string);
      assert(!error.message.includes(REFERENCE));
    });

    test("keeps rows isolated per reference", async () => {
      const otherReference = crypto.randomUUID();
      const otherMetadata = { ...METADATA, name: "Bob Other" };
      const first = await storeSumupCheckout(REFERENCE, METADATA);
      const second = await storeSumupCheckout(otherReference, otherMetadata);
      const firstRow = await getSealedSumupCheckout({ referenceIndex: first });
      const secondRow = await getSealedSumupCheckout({
        referenceIndex: second,
      });

      expect((await openSumupCheckout(firstRow!, REFERENCE))!.metadata).toEqual(
        METADATA,
      );
      expect(
        (await openSumupCheckout(secondRow!, otherReference))!.metadata,
      ).toEqual(otherMetadata);
    });
  });

  describe("sumup id mapping", () => {
    test("setSumupCheckoutId records the id for later lookups", async () => {
      const referenceIndex = await storeSumupCheckout(REFERENCE, METADATA);
      await setSumupCheckoutId(referenceIndex, "co_abc123");

      const sealed = await getSealedSumupCheckout({ referenceIndex });
      expect(sealed!.sumupId).toBe("co_abc123");
      expect(await getSealedSumupCheckout({ sumupId: "co_abc123" })).toEqual(
        sealed,
      );
    });

    test("setSumupCheckoutId schedules the first check three hours out", async () => {
      // Joining the queue and waiting out the retry window are one act: the
      // first ask must not come before SumUp's own retries would have.
      const referenceIndex = await storeSumupCheckout(REFERENCE, METADATA);
      const before = Date.now();
      await setSumupCheckoutId(referenceIndex, "co_first_check");
      const after = Date.now();

      const { rows } = await getDb().execute(
        sql`SELECT next_check_at FROM sumup_checkouts WHERE sumup_id = 'co_first_check'`,
      );
      const scheduled = Date.parse(String(rows[0]!.next_check_at));
      expect(scheduled).toBeGreaterThanOrEqual(before + SUMUP_FIRST_CHECK_MS);
      expect(scheduled).toBeLessThanOrEqual(after + SUMUP_FIRST_CHECK_MS);
    });

    test("setSumupCheckoutId updates only the matching reference", async () => {
      const otherReference = crypto.randomUUID();
      const referenceIndex = await storeSumupCheckout(REFERENCE, METADATA);
      const otherIndex = await storeSumupCheckout(otherReference, METADATA);

      await setSumupCheckoutId(referenceIndex, "co_target");

      const target = await getSealedSumupCheckout({ referenceIndex });
      expect(target!.sumupId).toBe("co_target");
      expect((await openSumupCheckout(target!, REFERENCE))!.metadata).toEqual(
        METADATA,
      );
      const other = await getSealedSumupCheckout({
        referenceIndex: otherIndex,
      });
      expect(other!.sumupId).toBe("");
    });

    test("getSealedSumupCheckout rejects ids we never created", async () => {
      const referenceIndex = await storeSumupCheckout(REFERENCE, METADATA);
      await setSumupCheckoutId(referenceIndex, "co_abc123");

      expect(await getSealedSumupCheckout({ sumupId: "co_spam" })).toBeNull();
    });

    test("openSumupCheckout opens a sealed row with its own reference", async () => {
      const referenceIndex = await storeSumupCheckout(REFERENCE, METADATA);
      await setSumupCheckoutId(referenceIndex, "co_abc123");

      const sealed = await getSealedSumupCheckout({ sumupId: "co_abc123" });
      expect((await openSumupCheckout(sealed!, REFERENCE))!.metadata).toEqual(
        METADATA,
      );
    });

    test("openSumupCheckout refuses a reference that names another row", async () => {
      // The row's own index is the proof: a different booking's reference
      // must not decrypt this row's metadata.
      const referenceIndex = await storeSumupCheckout(REFERENCE, METADATA);
      await setSumupCheckoutId(referenceIndex, "co_abc123");

      const sealed = await getSealedSumupCheckout({ sumupId: "co_abc123" });
      expect(
        await openSumupCheckout(sealed!, "some-other-reference"),
      ).toBeNull();
    });

    test("setSumupCheckoutId throws when no staged row matches", async () => {
      // Creation must fail before the hosted URL is exposed: with no staged
      // id, every callback for this checkout would be refused as unknown.
      await expect(setSumupCheckoutId("missing", "co_lost")).rejects.toThrow(
        "expected exactly 1",
      );
    });
  });

  describe("at-rest properties", () => {
    test("stores no plaintext PII in any column", async () => {
      await storeSumupCheckout(REFERENCE, METADATA);

      const row = await rawRow();
      const atRest = JSON.stringify(row);

      assert(!atRest.includes(METADATA.email));
      assert(!atRest.includes(METADATA.name));
      assert(!atRest.includes(METADATA.phone));
      assert(!atRest.includes(METADATA.address));
    });

    test("stores no plaintext checkout reference in any column", async () => {
      const referenceIndex = await storeSumupCheckout(REFERENCE, METADATA);
      await setSumupCheckoutId(referenceIndex, "co_abc123");

      const row = await rawRow();

      assert(!JSON.stringify(row).includes(REFERENCE));
      expect(row.reference_index).toBe(referenceIndex);
      await expect(
        unwrapKeyWithToken(row.wrapped_key as WrappedKey, referenceIndex),
      ).rejects.toThrow();
    });

    test("encrypts the same metadata differently per row (fresh data keys)", async () => {
      await storeSumupCheckout(REFERENCE, METADATA);
      await storeSumupCheckout(crypto.randomUUID(), METADATA);

      const { rows } = await getDb().execute(
        sql`SELECT metadata, wrapped_key FROM sumup_checkouts`,
      );

      expect(rows.length).toBe(2);
      expect(rows[0]!.metadata).not.toBe(rows[1]!.metadata);
      expect(rows[0]!.wrapped_key).not.toBe(rows[1]!.wrapped_key);
    });
  });
});
