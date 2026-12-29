import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { ServicingEventSummary } from "#features/servicing/db.ts";
import {
  ServicingEventEditLink,
  servicingEventDateLabel,
  upcomingServicingSection,
} from "#features/servicing/events-template.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const event = (over: Partial<ServicingEventSummary> = {}) =>
  ({
    bookings: [{ listingId: 1, quantity: 1 }],
    date: "2026-07-04",
    id: 12,
    name: "Summer service",
    totalQuantity: 3,
    ...over,
  }) as ServicingEventSummary;

describe("servicingEventDateLabel", () => {
  it("shows a booked date as a short label", () => {
    expect(servicingEventDateLabel("2026-07-04")).toBe("Saturday 4 July 2026");
  });

  it("shows nothing when no date is booked yet", () => {
    expect(servicingEventDateLabel(null)).toBe("");
  });
});

describe("ServicingEventEditLink", () => {
  it("links to the event's edit page, labelled with its name", () => {
    const html = String(
      ServicingEventEditLink({ event: { id: 12, name: "Summer service" } }),
    );
    expectIncludesAll(html, ['href="/admin/servicing/12"', "Summer service"]);
  });
});

describe("upcomingServicingSection", () => {
  it("opens with the upcoming-events heading", () => {
    const html = upcomingServicingSection([]);
    expectIncludesAll(html, [
      "<details open>",
      "<summary>Upcoming service events</summary>",
    ]);
  });

  it("shows one line per event, not one per booking line", () => {
    const html = upcomingServicingSection([
      event({
        bookings: [
          { listingId: 1, quantity: 1 },
          { listingId: 2, quantity: 2 },
        ],
      }),
    ]);
    expect(html.split("<li>").length - 1).toBe(1);
  });

  it("shows the date, the listing count and the total quantity", () => {
    const html = upcomingServicingSection([event()]);
    expectIncludesAll(html, ["Saturday 4 July 2026", "1 listing", "3"]);
  });

  it("leaves the date out of the details when none is booked", () => {
    const html = upcomingServicingSection([event({ date: null })]);
    assert(!html.includes("· 1 listing"));
    assertStringIncludes(html, "1 listing");
  });

  it("shows an empty list when there is nothing upcoming", () => {
    assertStringIncludes(upcomingServicingSection([]), "<ul></ul>");
  });
});
