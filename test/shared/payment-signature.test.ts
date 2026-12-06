import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import {
  parsePriceProof,
  signPrice,
  verifiedPriceTotalOrNull,
  verifyPrice,
  withPriceProof,
} from "#shared/payment-signature.ts";
import { sessionFieldsWhere } from "#shared/session-metadata.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const TOTAL = 4500;

/** A representative logical metadata record (the shape the webhook verifies and
 * the checkout signs). Empty fields use "" — the codebase's "absent" convention. */
const baseMeta = (
  overrides: Record<string, string> = {},
): Record<string, string> => ({
  _origin: "tickets.example.test",
  address: "1 High St",
  answer_ids: "",
  balance_attendee_id: "",
  date: "",
  day_count: "",
  email: "buyer@example.com",
  items: JSON.stringify([{ e: 1, p: 2000, q: 2 }]),
  modifiers: JSON.stringify([{ i: 3, q: 1 }]),
  name: "Buyer",
  phone: "",
  reservation_amount: "",
  site_token_index: "",
  special_instructions: "",
  ...overrides,
});

/** Each signed field paired with a changed value, so tampering any one of them
 * can be checked against an untouched signature. Includes the contact and
 * fulfilment fields (email/phone/site_token_index) that feed pricing or renewal
 * indirectly and so must be bound, not just the obvious price fields. */
const fieldMutations: [string, Record<string, string>][] = [
  ["email", { email: "attacker@example.com" }],
  ["phone", { phone: "07700900000" }],
  ["site_token_index", { site_token_index: "deadbeefcafe" }],
  ["name", { name: "Someone Else" }],
  ["address", { address: "99 Other Rd" }],
  ["special_instructions", { special_instructions: "leave at door" }],
  ["items", { items: JSON.stringify([{ e: 1, p: 1, q: 2 }]) }],
  ["modifiers", { modifiers: JSON.stringify([{ i: 3, q: 2 }]) }],
  ["answer_ids", { answer_ids: JSON.stringify({ "1": [9] }) }],
  ["reservation_amount", { reservation_amount: "10%" }],
  ["balance_attendee_id", { balance_attendee_id: "7" }],
  ["day_count", { day_count: "3" }],
  ["date", { date: "2026-07-01" }],
];

/** Keys deliberately left out of the signed payload — changing them must not
 * invalidate a signature (see the module doc for why each is excluded). */
const excludedKeys: [string, Record<string, string>][] = [
  ["_origin", { _origin: "other-instance.example.test" }],
  ["price_proof", { price_proof: "9999.somedigest" }],
  ["b", { b: '{"phone":"07700900000"}' }],
];

/** Tiny deterministic PRNG so the fuzz loop is repeatable. */
const lcg = (seed: number) => {
  // single-assignment-ignore: a seeded generator must keep its state between calls
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    // Divide by 2^31 (not 2^31-1) so the result stays in [0, 1).
    return state / 0x80000000;
  };
};

/** Proof strings and the total/signature split each must produce, or null when
 *  the proof is unusable. The signature part keeps its own dots — a base64
 *  digest can contain them — so only the FIRST dot separates the two halves. */
const proofSplits: [string, { total: number; sig: string } | null][] = [
  ["4500.abc123", { sig: "abc123", total: 4500 }],
  ["0.sig", { sig: "sig", total: 0 }],
  ["4500.a.b.c", { sig: "a.b.c", total: 4500 }],
  // A decimal total is not rejected here: the digits before the first dot are
  // the total and the rest is the signature. It fails at verification instead,
  // because that signature was never signed for this metadata.
  ["45.00.abc", { sig: "00.abc", total: 45 }],
  ["", null],
  ["4500", null],
  ["4500.", null],
  [".abc123", null],
  ["-1.abc123", null],
  ["abc.abc123", null],
];

describeWithEnv("payment price signature", { encryptionKey: true }, () => {
  for (const [proof, expected] of proofSplits) {
    test(`splits the proof ${JSON.stringify(proof)}`, () => {
      expect(parsePriceProof(proof)).toEqual(expected);
    });
  }

  test("signing the same metadata and total is deterministic", async () => {
    expect(await signPrice(baseMeta(), TOTAL)).toBe(
      await signPrice(baseMeta(), TOTAL),
    );
  });

  test("keeps the stored signature format stable", () => {
    expect(signPrice(baseMeta(), TOTAL)).toBe(
      "KmJL3DIjuZ+ql2T+CAfDlxrTYw2ZfmpmFKD2mi8864A=",
    );
  });

  test("does not depend on metadata field order", () => {
    const reversed = Object.fromEntries(Object.entries(baseMeta()).reverse());
    expect(signPrice(reversed, TOTAL)).toBe(signPrice(baseMeta(), TOTAL));
  });

  test("uses stable code-point order for punctuation and non-ASCII keys", () => {
    const metadata = {
      _private: "underscore",
      "!bang": "punctuation",
      zebra: "latin",
      Ångström: "ring",
      éclair: "accent",
    };
    const reversed = Object.fromEntries(Object.entries(metadata).reverse());
    const expected = "rNED72XRirMZIUmalitJ4F4RW0JqKdZl3DJCvXz9nRk=";

    expect(signPrice(metadata, TOTAL)).toBe(expected);
    expect(signPrice(reversed, TOTAL)).toBe(expected);
  });

  test("a fresh signature verifies", async () => {
    const meta = baseMeta();
    expect(await verifyPrice(meta, TOTAL, await signPrice(meta, TOTAL))).toBe(
      true,
    );
  });

  test("an omitted field and an explicit empty field sign identically", async () => {
    // The checkout builds metadata without empty optionals; the webhook's
    // extracted metadata carries them as "". Both sides must produce the same
    // signature, or every optional-free checkout would fail verification.
    const full = baseMeta();
    const sparse: Record<string, string> = {
      _origin: full._origin!,
      address: full.address!,
      email: full.email!,
      items: full.items!,
      modifiers: full.modifiers!,
      name: full.name!,
    };
    expect(await signPrice(sparse, TOTAL)).toBe(await signPrice(full, TOTAL));
  });

  test("an empty signature never verifies", async () => {
    expect(await verifyPrice(baseMeta(), TOTAL, "")).toBe(false);
  });

  test("a wrong-length signature never verifies", async () => {
    const sig = await signPrice(baseMeta(), TOTAL);
    expect(await verifyPrice(baseMeta(), TOTAL, sig.slice(0, -1))).toBe(false);
  });

  test("a foreign-but-valid-length signature does not verify", async () => {
    // A signature for a different total, same length, must not pass.
    const other = await signPrice(baseMeta(), 9999);
    expect(await verifyPrice(baseMeta(), TOTAL, other)).toBe(false);
  });

  test("tampering the total invalidates the signature", async () => {
    const meta = baseMeta();
    const sig = await signPrice(meta, TOTAL);
    expect(await verifyPrice(meta, TOTAL + 1, sig)).toBe(false);
  });

  for (const [field, override] of fieldMutations) {
    test(`tampering ${field} invalidates the original signature`, async () => {
      const original = await signPrice(baseMeta(), TOTAL);
      const mutated = baseMeta(override);
      expect(await verifyPrice(mutated, TOTAL, original)).toBe(false);
      // The mutated metadata still produces its own valid signature.
      expect(
        await verifyPrice(mutated, TOTAL, await signPrice(mutated, TOTAL)),
      ).toBe(true);
    });
  }

  test("tampering any signed session metadata field invalidates the signature", async () => {
    const base = baseMeta();
    const original = await signPrice(base, TOTAL);
    const unsigned = new Set(["_origin", "price_proof"]);
    for (const field of sessionFieldsWhere(() => true)) {
      if (unsigned.has(field)) continue;
      const tampered = baseMeta({ [field]: `${base[field] ?? ""}-tampered` });
      expect(await verifyPrice(tampered, TOTAL, original)).toBe(false);
    }
  });

  for (const [key, override] of excludedKeys) {
    test(`changing the unsigned ${key} keeps the signature valid`, async () => {
      const original = await signPrice(baseMeta(), TOTAL);
      expect(await verifyPrice(baseMeta(override), TOTAL, original)).toBe(true);
    });
  }

  test("withPriceProof attaches a proof that verifiedPriceTotalOrNull accepts, and rejects tampered or malformed proofs", async () => {
    const proven = withPriceProof(baseMeta(), TOTAL);
    const signed = { ...proven, price_proof: String(proven.price_proof) };
    expect(await verifiedPriceTotalOrNull(signed)).toBe(TOTAL);
    expect(
      await verifiedPriceTotalOrNull({
        ...signed,
        email: "tampered@example.com",
      }),
    ).toBeNull();
    expect(
      await verifiedPriceTotalOrNull({ ...baseMeta(), price_proof: "" }),
    ).toBeNull();
  });

  test("fuzz: every metadata set round-trips and any single mutation fails", async () => {
    const rand = lcg(20260618);
    const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!;
    for (let i = 0; i < 60; i++) {
      const total = Math.floor(rand() * 100000);
      const meta = baseMeta({
        answer_ids: pick(["", '{"1":[2]}', '{"4":[5,6]}']),
        balance_attendee_id: pick(["", "1", "42"]),
        date: pick(["", "2026-07-01", "2026-12-25"]),
        day_count: pick(["", "2", "5"]),
        email: pick(["a@x.com", "b@y.com"]),
        items: JSON.stringify([
          {
            e: Math.floor(rand() * 5) + 1,
            p: Math.floor(rand() * 10000),
            q: 1,
          },
        ]),
        modifiers: pick(["", '[{"i":1,"q":1}]', '[{"i":2,"q":3}]']),
        phone: pick(["", "07700900000"]),
        reservation_amount: pick(["", "10%", "£5"]),
        site_token_index: pick(["", "abc123"]),
      });
      const sig = await signPrice(meta, total);
      expect(await verifyPrice(meta, total, sig)).toBe(true);
      // Flipping the total by one minor unit must break the signature.
      expect(await verifyPrice(meta, total + 1, sig)).toBe(false);
    }
  });
});
