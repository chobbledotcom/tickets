import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { BUSINESS_COST } from "#accounting/accounts.ts";
import { ensureServicing } from "#scripts/preview/servicing.ts";
import {
  createdServicingIdOrNull,
  hasRecordedCost,
  PREVIEW_SERVICING_EVENTS,
  PreviewServicingEventSchema,
  servicingCostFields,
  servicingCreateFields,
  servicingEditPath,
  servicingIdsByName,
  servicingLine,
} from "#scripts/preview/servicing-plan.ts";
import { createSiteClient } from "#scripts/preview/site-client.ts";
import { fakeSeedSite } from "./fake-seed-site.ts";

describe("preview servicing plan", () => {
  it("validates every preview servicing fixture against its schema", () => {
    for (const event of PREVIEW_SERVICING_EVENTS) {
      expect(v.safeParse(PreviewServicingEventSchema, event).success).toBe(
        true,
      );
    }
    expect(
      v.safeParse(PreviewServicingEventSchema, {
        ...PREVIEW_SERVICING_EVENTS[0],
        startDate: "not-a-date",
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(PreviewServicingEventSchema, {
        ...PREVIEW_SERVICING_EVENTS[0],
        holds: [{ listingName: "Unknown Show", quantity: 1 }],
      }).success,
    ).toBe(false);
  });

  it("parses service event ids from /admin/servicing HTML and decodes entities", () => {
    const html =
      '<a href="/admin/servicing/new">New</a>' +
      '<a href="/admin/servicing/4">Stage &amp; rig</a>' +
      '<a href="/admin/servicing/12"> Venue insurance </a>';
    expect(servicingIdsByName(html)).toEqual(
      new Map([
        ["Stage & rig", 4],
        ["Venue insurance", 12],
      ]),
    );
  });

  it("extracts a created service event id only from a 302 redirect to /admin/servicing/:id", () => {
    expect(
      createdServicingIdOrNull({
        html: "",
        location: "/admin/servicing/9",
        status: 302,
      }),
    ).toBe(9);
    expect(
      createdServicingIdOrNull({
        html: "",
        location: "/admin/servicing/9?flash=1",
        status: 302,
      }),
    ).toBe(9);
    expect(
      createdServicingIdOrNull({
        html: "",
        location: "/admin/servicing/new",
        status: 302,
      }),
    ).toBeNull();
    expect(
      createdServicingIdOrNull({ html: "", location: null, status: 302 }),
    ).toBeNull();
    expect(
      createdServicingIdOrNull({
        html: "",
        location: "/admin/servicing/9",
        status: 200,
      }),
    ).toBeNull();
  });

  it("builds create and cost form payloads for linked and unlinked preview events", () => {
    const listingIds = new Map([["Acoustic Night", 2]]);
    const [linked, unlinked] = PREVIEW_SERVICING_EVENTS;
    expect(servicingCreateFields(linked, listingIds)).toEqual({
      name: linked.name,
      quantity2: "1",
    });
    expect(servicingCreateFields(unlinked, listingIds)).toEqual({
      name: unlinked.name,
    });
    expect(
      servicingCreateFields(
        { ...unlinked, startDate: "2026-12-20" },
        listingIds,
      ),
    ).toEqual({
      name: unlinked.name,
      startDate: "2026-12-20",
    });
    expect(servicingCostFields(4, linked.costs[0], listingIds)).toEqual({
      amount: linked.costs[0].amount,
      costIdempotencyKey: `${linked.costs[0].key}:4`,
      memo: linked.costs[0].memo,
      targetListingId: "2",
    });
    expect(servicingCostFields(9, unlinked.costs[0], listingIds)).toEqual({
      amount: unlinked.costs[0].amount,
      costIdempotencyKey: `${unlinked.costs[0].key}:9`,
      memo: unlinked.costs[0].memo,
      targetListingId: BUSINESS_COST,
    });
  });

  it("detects recorded costs only inside the servicing-costs section", () => {
    const outsideOnly = "<p>Public liability renewal</p>";
    const inside =
      '<section id="servicing-costs"><table><tr><td>Public &amp; general</td></tr></table></section>';
    expect(hasRecordedCost(outsideOnly, "Public liability renewal")).toBe(
      false,
    );
    expect(hasRecordedCost(inside, "Public & general")).toBe(true);
    expect(hasRecordedCost(inside, "Other memo")).toBe(false);
  });

  it("formats edit paths and report lines", () => {
    expect(servicingEditPath(7)).toBe("/admin/servicing/7");
    expect(servicingLine("event", "Venue insurance", true)).toBe(
      "Service event Venue insurance created.",
    );
    expect(servicingLine("event", "Venue insurance", false)).toBe(
      "Service event Venue insurance kept.",
    );
    expect(servicingLine("cost", "Renewal", true)).toBe(
      "Service cost Renewal recorded.",
    );
    expect(servicingLine("cost", "Renewal", false)).toBe(
      "Service cost Renewal kept.",
    );
  });
});

describe("ensureServicing", () => {
  const LISTING_IDS = new Map([["Acoustic Night", 2]]);
  const runEnsure = (options: Parameters<typeof fakeSeedSite>[0] = {}) => {
    const site = fakeSeedSite(options);
    const client = createSiteClient("https://site.example", site.send);
    return {
      run: () => ensureServicing({ client, listingIdByName: LISTING_IDS }),
      site,
    };
  };

  it("reports refused servicing list, create, read, and cost responses", async () => {
    await expect(
      runEnsure({ refuseServicingList: true }).run(),
    ).rejects.toThrow("Reading service events answered 500.");
    await expect(
      runEnsure({ refuseServicingCreate: true }).run(),
    ).rejects.toThrow(
      `Creating service event ${PREVIEW_SERVICING_EVENTS[0].name} answered 400.`,
    );
    await expect(
      runEnsure({ refuseServicingRead: true }).run(),
    ).rejects.toThrow("Reading service event 1 answered 500.");
    await expect(
      runEnsure({ refuseServicingCost: true }).run(),
    ).rejects.toThrow(
      `Recording service cost ${PREVIEW_SERVICING_EVENTS[0].costs[0].memo} answered 400.`,
    );
    await expect(runEnsure({ dropServicingCost: true }).run()).rejects.toThrow(
      `Recording service cost ${PREVIEW_SERVICING_EVENTS[0].costs[0].memo} was refused.`,
    );
  });

  it("records a missing cost on retry without duplicating the existing event", async () => {
    const options = { refuseServicingCost: true };
    const { run, site } = runEnsure(options);
    await expect(run()).rejects.toThrow("answered 400.");
    expect(site.servicingEvents).toHaveLength(1);
    expect(site.servicingCosts).toEqual([]);

    // single-assignment-ignore: test clears simulated cost refusal
    options.refuseServicingCost = false;
    const lines = await run();
    expect(lines).toEqual([
      servicingLine("event", PREVIEW_SERVICING_EVENTS[0].name, false),
      servicingLine("cost", PREVIEW_SERVICING_EVENTS[0].costs[0].memo, true),
      servicingLine("event", PREVIEW_SERVICING_EVENTS[1].name, true),
      servicingLine("cost", PREVIEW_SERVICING_EVENTS[1].costs[0].memo, true),
    ]);
    expect(site.servicingEvents).toHaveLength(PREVIEW_SERVICING_EVENTS.length);
    expect(site.servicingCosts).toHaveLength(2);
  });
});
