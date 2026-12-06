import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { account } from "#shared/ledger/account.ts";
import {
  type LedgerError,
  minorUnits,
  type TransferInput,
} from "#shared/ledger/types.ts";
import {
  assertValidTransfer,
  validateTransfer,
} from "#shared/ledger/validate.ts";

const base: TransferInput = {
  amount: 1000,
  destination: account("revenue", 1),
  eventGroup: "evt",
  occurredAt: "2026-01-01T00:00:00.000Z",
  reference: "ref",
  source: account("attendee", 1),
};

const cases: [
  name: string,
  patch: Partial<TransferInput>,
  code: LedgerError["code"],
][] = [
  ["zero amount", { amount: 0 }, "non_positive_amount"],
  ["negative amount", { amount: -1 }, "non_positive_amount"],
  ["fractional amount", { amount: 10.5 }, "non_integer_amount"],
  ["unsafe (too large) amount", { amount: 2 ** 53 }, "unsafe_amount"],
  ["empty occurred-at", { occurredAt: "" }, "invalid_occurred_at"],
  ["non-ISO occurred-at", { occurredAt: "21/06/2026" }, "invalid_occurred_at"],
  [
    "impossible ISO occurred-at",
    { occurredAt: "2026-13-99T00:00:00Z" },
    "invalid_occurred_at",
  ],
  [
    "overflow ISO occurred-at (Feb 30 normalises away)",
    { occurredAt: "2026-02-30T00:00:00.000Z" },
    "invalid_occurred_at",
  ],
  [
    "out-of-range hour occurred-at",
    { occurredAt: "2026-01-01T24:00:00.000Z" },
    "invalid_occurred_at",
  ],
  [
    "sub-millisecond occurred-at (finer than stored resolution)",
    { occurredAt: "2026-01-01T00:00:00.123456Z" },
    "invalid_occurred_at",
  ],
  ["fractional reverses id", { reversesId: 1.5 }, "invalid_reverses_id"],
  ["non-positive reverses id", { reversesId: 0 }, "invalid_reverses_id"],
  ["self transfer", { destination: account("attendee", 1) }, "self_transfer"],
  ["empty source type", { source: { id: "1", type: "" } }, "empty_account"],
  [
    "empty destination id",
    { destination: { id: "", type: "revenue" } },
    "empty_account",
  ],
  [
    "reserved char in account",
    { source: account("attendee", "1\u00002") },
    "reserved_char_in_account",
  ],
  ["empty reference", { reference: "" }, "empty_reference"],
  ["empty event group", { eventGroup: "" }, "empty_event_group"],
];

describe("validateTransfer", () => {
  it("accepts a well-formed transfer and returns the value", () => {
    expect(validateTransfer(base)).toEqual({ ok: true, value: base });
  });

  it("accepts a valid positive-integer reverses id", () => {
    expect(validateTransfer({ ...base, reversesId: 5 }).ok).toBe(true);
    // The smallest real row id must pass: the rule rejects 0 and below, not 1.
    expect(validateTransfer({ ...base, reversesId: 1 }).ok).toBe(true);
  });

  it("accepts the smallest amount there can be", () => {
    // One minor unit is a real amount; only zero and below are rejected.
    expect(validateTransfer({ ...base, amount: 1 })).toEqual({
      ok: true,
      value: { ...base, amount: 1 },
    });
  });

  it("accepts a non-canonical instant (no milliseconds or an offset)", () => {
    // The host normalises any real instant to canonical epoch-millis on write,
    // so occurredAt need not arrive in the canonical .sssZ form.
    expect(
      validateTransfer({ ...base, occurredAt: "2026-01-01T00:00:00Z" }).ok,
    ).toBe(true);
    expect(
      validateTransfer({ ...base, occurredAt: "2026-01-01T01:00:00+01:00" }).ok,
    ).toBe(true);
  });

  for (const [name, patch, code] of cases) {
    it(`rejects ${name} with ${code}`, () => {
      const result = validateTransfer({ ...base, ...patch });
      if (result.ok) throw new Error("expected validation to fail");
      expect(result.error).toContainEqual({ code });
    });
  }

  it("reports every problem at once, not just the first", () => {
    const result = validateTransfer({
      ...base,
      amount: 0,
      destination: account("attendee", 1),
      reference: "",
    });
    if (result.ok) throw new Error("expected validation to fail");
    const codes = result.error.map((e) => e.code);
    assertArrayIncludes(codes, ["non_positive_amount"]);
    assertArrayIncludes(codes, ["self_transfer"]);
    assertArrayIncludes(codes, ["empty_reference"]);
  });
});

describe("assertValidTransfer", () => {
  it("passes a well-formed transfer through silently", () => {
    expect(() => assertValidTransfer(base, "test post")).not.toThrow();
  });

  it("throws naming the context and every error code", () => {
    expect(() =>
      assertValidTransfer({ ...base, amount: 0, reference: "" }, "test post"),
    ).toThrow("test post: non_positive_amount, empty_reference");
  });
});

describe("minorUnits", () => {
  it("accepts positive safe integers", () => {
    expect(minorUnits(1)).toBe(1);
    expect(minorUnits(5000)).toBe(5000);
  });

  it("refuses zero, negative, fractional, and unsafe numbers", () => {
    for (const bad of [
      0,
      -1,
      10.5,
      2 ** 53,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      expect(() => minorUnits(bad)).toThrow(
        `MinorUnits must be a positive safe integer: ${bad}`,
      );
    }
  });
});
