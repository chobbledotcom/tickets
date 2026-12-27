import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  checkoutBlockers,
  type HandoverClaim,
  type HandoverReservation,
  handoverFor,
  type LineHandover,
} from "#shared/stock/handover.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

const d = (value: string) => parseDateStringOrThrow(value, "test date");
const TODAY = d("2026-12-19");

const reservation = (
  overrides: Partial<HandoverReservation> = {},
): HandoverReservation => ({
  active: [],
  holds: [],
  id: 1,
  item: { quantity: 1, status: "available", trackingMode: "unit" },
  lastDay: d("2026-12-21"),
  quantity: 1,
  sku: "PA-1",
  stockItemId: 10,
  today: TODAY,
  ...overrides,
});

const claim = (overrides: Partial<HandoverClaim> = {}): HandoverClaim => ({
  attendeeId: 2,
  firstDay: TODAY,
  id: 2,
  lastDay: d("2026-12-20"),
  quantity: 1,
  status: "reserved",
  ...overrides,
});

const line = (overrides: Partial<LineHandover> = {}): LineHandover => ({
  blockers: [],
  broken: false,
  checkedOut: false,
  reservations: [],
  unassigned: false,
  ...overrides,
});

describe("stock handover readiness", () => {
  it("reports no blockers when stock is free and handles an empty set", () => {
    expect(checkoutBlockers([])).toEqual([]);
    expect(checkoutBlockers([reservation()])).toEqual([]);
    expect(handoverFor([line()])).toEqual({
      blockers: [],
      reservations: [],
      status: null,
      unassigned: false,
    });
  });

  it("reports ended reservations alongside live conflicts on the same SKU", () => {
    const ended = reservation({
      id: 1,
      item: { quantity: 1, status: "maintenance", trackingMode: "unit" },
      lastDay: d("2026-12-18"),
    });
    expect(checkoutBlockers([ended])).toEqual([
      { day: d("2026-12-18"), reason: "ended", sku: "PA-1" },
    ]);

    const earlierEnded = reservation({ id: 2, lastDay: d("2026-12-17") });
    const liveConflict = reservation({
      active: [claim({ attendeeId: 9, id: 5, status: "checked_out" })],
      id: 3,
      item: { quantity: 1, status: "checked_out", trackingMode: "unit" },
      lastDay: d("2026-12-21"),
    });
    expect(checkoutBlockers([ended, earlierEnded, liveConflict])).toEqual([
      { day: d("2026-12-17"), reason: "ended", sku: "PA-1" },
      { attendeeIds: [9], reason: "out", sku: "PA-1" },
    ]);
  });

  it("reports checked-out units with or without a linked borrower", () => {
    const unit = {
      quantity: 1,
      status: "checked_out" as const,
      trackingMode: "unit" as const,
    };
    expect(checkoutBlockers([reservation({ item: unit })])).toEqual([
      { attendeeIds: [], reason: "out", sku: "PA-1" },
    ]);
    expect(
      checkoutBlockers([
        reservation({
          active: [claim({ attendeeId: 7, id: 9, status: "checked_out" })],
          item: unit,
        }),
      ]),
    ).toEqual([{ attendeeIds: [7], reason: "out", sku: "PA-1" }]);
  });

  it("keeps out, unavailable, and same-order double-claim classes distinct", () => {
    expect(
      checkoutBlockers([
        reservation({
          item: { quantity: 1, status: "maintenance", trackingMode: "unit" },
        }),
      ]),
    ).toEqual([{ reason: "unavailable", sku: "PA-1" }]);

    // A single reservation exceeding reduced bulk stock with zero loans out is unavailable, not out.
    expect(
      checkoutBlockers([
        reservation({
          item: { quantity: 1, status: "available", trackingMode: "bulk" },
          quantity: 2,
          sku: "CBL",
        }),
      ]),
    ).toEqual([{ reason: "unavailable", sku: "CBL" }]);

    // Two reservations on the same order sharing an available unit report claimed, not out.
    expect(
      checkoutBlockers([
        reservation({ id: 1, sku: "PA-1" }),
        reservation({ id: 2, sku: "PA-1" }),
      ]),
    ).toEqual([
      { attendeeIds: [], day: TODAY, reason: "claimed", sku: "PA-1" },
    ]);

    const bulk = {
      quantity: 3,
      status: "available" as const,
      trackingMode: "bulk" as const,
    };
    expect(
      checkoutBlockers([
        reservation({
          active: [
            claim({ attendeeId: 4, id: 2, quantity: 2, status: "checked_out" }),
          ],
          item: bulk,
          quantity: 2,
          sku: "CBL",
        }),
      ]),
    ).toEqual([{ attendeeIds: [4], reason: "out", sku: "CBL" }]);
  });

  it("handles holds, overdue loans, exact today boundaries, and future-day filtering", () => {
    const bulk = {
      quantity: 2,
      status: "available" as const,
      trackingMode: "bulk" as const,
    };
    expect(
      checkoutBlockers([
        reservation({
          active: [
            claim({
              attendeeId: 5,
              firstDay: d("2026-12-10"),
              id: 3,
              lastDay: d("2026-12-15"),
              quantity: 2,
              status: "reserved",
            }),
            claim({
              attendeeId: 6,
              firstDay: d("2026-12-10"),
              id: 4,
              lastDay: d("2026-12-18"),
              quantity: 1,
              status: "checked_out",
            }),
            claim({
              attendeeId: 8,
              firstDay: d("2026-12-18"),
              id: 5,
              lastDay: TODAY,
              quantity: 1,
              status: "reserved",
            }),
          ],
          holds: [
            {
              firstDay: d("2026-12-10"),
              lastDay: d("2026-12-18"),
              quantity: 2,
            },
          ],
          item: bulk,
          lastDay: TODAY,
          quantity: 1,
          sku: "CBL",
        }),
      ]),
    ).toEqual([
      { attendeeIds: [6, 8], day: TODAY, reason: "claimed", sku: "CBL" },
    ]);

    // An on-time loan ending on 20 Dec leaves 21 Dec free for a competing claim.
    expect(
      checkoutBlockers([
        reservation({
          active: [
            claim({
              attendeeId: 3,
              firstDay: TODAY,
              id: 7,
              lastDay: d("2026-12-20"),
              quantity: 1,
              status: "checked_out",
            }),
            claim({
              attendeeId: 4,
              firstDay: d("2026-12-21"),
              id: 8,
              lastDay: d("2026-12-21"),
              quantity: 1,
              status: "reserved",
            }),
          ],
          item: bulk,
          lastDay: d("2026-12-22"),
          quantity: 1,
          sku: "CBL",
        }),
      ]),
    ).toEqual([]);

    // A future-day conflict lists only claims that cover that future day.
    expect(
      checkoutBlockers([
        reservation({
          active: [
            claim({
              attendeeId: 11,
              firstDay: TODAY,
              id: 11,
              lastDay: TODAY,
              quantity: 1,
              status: "checked_out",
            }),
            claim({
              attendeeId: 12,
              firstDay: d("2026-12-22"),
              id: 12,
              lastDay: d("2026-12-23"),
              quantity: 2,
              status: "reserved",
            }),
          ],
          item: bulk,
          lastDay: d("2026-12-23"),
          quantity: 1,
          sku: "CBL",
        }),
      ]),
    ).toEqual([
      {
        attendeeIds: [12],
        day: d("2026-12-22"),
        reason: "claimed",
        sku: "CBL",
      },
    ]);

    // Two future reservations on one bulk item fit alone but conflict together with a hold.
    const r1 = reservation({
      holds: [{ firstDay: d("2026-12-18"), lastDay: TODAY, quantity: 1 }],
      id: 1,
      item: bulk,
      lastDay: d("2026-12-21"),
      quantity: 1,
      sku: "CBL",
      stockItemId: 20,
    });
    const r2 = { ...r1, id: 2 };
    expect(checkoutBlockers([r1])).toEqual([]);
    expect(checkoutBlockers([r1, r2])).toEqual([
      { attendeeIds: [], day: TODAY, reason: "claimed", sku: "CBL" },
    ]);

    // Undated claim still blocks an undated proposal.
    expect(
      checkoutBlockers([
        reservation({
          active: [
            claim({
              attendeeId: 9,
              firstDay: null,
              id: 6,
              lastDay: null,
              quantity: 1,
            }),
          ],
          item: bulk,
          lastDay: null,
          quantity: 2,
          sku: "CBL",
        }),
      ]),
    ).toEqual([
      { attendeeIds: [9], day: TODAY, reason: "claimed", sku: "CBL" },
    ]);
  });

  it("summarizes single and multi-line handover states", () => {
    const res = reservation();
    const single = line({ reservations: [res] });
    expect(handoverFor([single]).status).toBe("ready");
    expect(handoverFor([line({ unassigned: true })]).status).toBe("blocked");
    expect(handoverFor([line({ broken: true })]).status).toBe("blocked");
    expect(handoverFor([line({ checkedOut: true })]).status).toBe("out");
    expect(
      handoverFor([line({ checkedOut: true, reservations: [res] })]).status,
    ).toBe("partial");
    expect(
      handoverFor([line({ checkedOut: true, unassigned: true })]).status,
    ).toBe("partial");
    expect(
      handoverFor([
        line({ reservations: [{ ...res, id: 1, sku: "CBL" }] }),
        line({ reservations: [{ ...res, id: 2, sku: "CBL" }] }),
      ]),
    ).toMatchObject({
      blockers: [
        { attendeeIds: [], day: TODAY, reason: "claimed", sku: "CBL" },
      ],
      status: "blocked",
    });
  });
});
