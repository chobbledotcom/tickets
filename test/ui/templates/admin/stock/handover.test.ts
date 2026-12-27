import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MAX_BLOCKER_LINKS } from "#shared/stock/handover.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { HandoverSummary } from "#templates/admin/stock/handover.tsx";

const d = (value: string) => parseDateStringOrThrow(value, "test date");

describe("HandoverSummary", () => {
  it("omits vanished attendees, caps links, and formats ended blockers", () => {
    const ids = Array.from({ length: MAX_BLOCKER_LINKS + 2 }, (_, i) => i + 2);
    const names = new Map(
      ids.slice(0, MAX_BLOCKER_LINKS).map((id) => [id, `Customer ${id}`]),
    );
    const html = String(
      HandoverSummary({
        blockerNames: names,
        currentAttendeeId: 1,
        handover: {
          blockers: [
            { day: d("2026-12-18"), reason: "ended", sku: "OLD-1" },
            { attendeeIds: ids, reason: "out", sku: "PA-1" },
            { attendeeIds: [99], reason: "out", sku: "GHOST-1" },
          ],
          reservations: [],
          status: "blocked",
          unassigned: false,
        },
      }),
    );
    expect(html).toContain("OLD-1 booking ended on");
    expect(html).toContain("18 Dec 26");
    expect(html).toContain("Customer 2");
    expect(html).toContain("+2 more");
    expect(html).not.toContain("Customer 7");
    expect(html).not.toContain("GHOST-1 is still checked out. ()");
  });

  it("shows overflow count cleanly when all visible names vanished", () => {
    const ids = Array.from({ length: MAX_BLOCKER_LINKS + 1 }, (_, i) => i + 2);
    const html = String(
      HandoverSummary({
        blockerNames: new Map(),
        currentAttendeeId: 1,
        handover: {
          blockers: [{ attendeeIds: ids, reason: "out", sku: "PA-2" }],
          reservations: [],
          status: "blocked",
          unassigned: false,
        },
      }),
    );
    expect(html).toContain("(+1 more)");
  });
});
