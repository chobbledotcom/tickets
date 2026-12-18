import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { PREVIEW_LISTINGS } from "#scripts/preview/fixtures.ts";
import { ensureServicing } from "#scripts/preview/servicing.ts";
import {
  createSiteClient,
  transportFor,
} from "#scripts/preview/site-client.ts";
import { serviceExamples } from "#shared/admin-api-example/service-fixtures.ts";
import { itemAt } from "#shared/required-value.ts";
import { type FakeSeedOptions, fakeSeedSite } from "./fake-seed-site.ts";

const listingId = 17;
const [linked, unlinked] = serviceExamples(listingId);
const listingIdByName = new Map([[PREVIEW_LISTINGS[1].name, listingId]]);

const preview = (options: FakeSeedOptions) => {
  const site = fakeSeedSite(options);
  const client = createSiteClient("https://site.example", site.send);
  const transport = transportFor(client, "owner-token");
  return {
    run: () => ensureServicing({ listingIdByName, transport }),
    site,
  };
};

describe("preview service events", () => {
  it("uses the listing id, minor units and the original key for each event", async () => {
    const { run, site } = preview({});
    await run();
    expect(site.servicingEvents).toMatchObject([linked.event, unlinked.event]);
    const first = itemAt(site.servicingEvents, 0, linked.event.name);
    const second = itemAt(site.servicingEvents, 1, unlinked.event.name);
    expect(site.servicingCosts).toMatchObject([
      {
        amount: 4500,
        event_id: first.id,
        idempotency_key: `preview:servicing:stage-rig-check:cables:${first.id}`,
        listing_id: listingId,
        memo: "Speaker cable replacement",
      },
      {
        amount: 12000,
        event_id: second.id,
        idempotency_key: `preview:servicing:venue-insurance:renewal:${second.id}`,
        listing_id: null,
        memo: "Public liability renewal",
      },
    ]);
    expect(site.calls).toEqual([
      "GET /api/admin/service-events",
      "POST /api/admin/service-events",
      "POST /api/admin/service-costs",
      "POST /api/admin/service-events",
      "POST /api/admin/service-costs",
    ]);
  });

  it("stops on a refused list, event or invalid cost receipt", async () => {
    await expect(preview({ refuseList: "event" }).run()).rejects.toThrow(
      "event list refused (status 500)",
    );
    await expect(preview({ refuseCreate: "event" }).run()).rejects.toThrow(
      `${linked.event.name}: event refused (status 500)`,
    );
    await expect(preview({ costFailure: "empty" }).run()).rejects.toThrow(
      "Speaker cable replacement: admin api service-costs response failed validation",
    );
    await expect(preview({ costFailure: "edit" }).run()).rejects.toThrow(
      "Speaker cable replacement: The site returned a cost edit instead of a receipt.",
    );
  });

  for (const lost of [false, true]) {
    const failure = lost ? "lost answer" : "refusal";
    it(`resumes after a cost ${failure} without a second charge`, async () => {
      const options = { costFailure: failure } as const;
      const { run, site } = preview(options);
      await expect(run()).rejects.toThrow(
        `Speaker cable replacement: cost ${failure} (status 500)`,
      );
      expect(site.servicingEvents).toMatchObject([linked.event]);
      const original = itemAt(site.servicingEvents, 0, linked.event.name);
      expect(site.servicingCosts).toHaveLength(lost ? 1 : 0);
      Object.assign(options, { costFailure: undefined });
      expect(await run()).toEqual([
        `Service event ${linked.event.name} kept.`,
        `Service cost Speaker cable replacement ${lost ? "kept" : "recorded"}.`,
        `Service event ${unlinked.event.name} created.`,
        "Service cost Public liability renewal recorded.",
      ]);
      const other = itemAt(site.servicingEvents, 1, unlinked.event.name);
      expect(site.servicingEvents.map(({ name }) => name)).toEqual([
        linked.event.name,
        unlinked.event.name,
      ]);
      expect(site.servicingCosts).toMatchObject([
        ...linked.costs(original.id),
        ...unlinked.costs(other.id),
      ]);
    });
  }
});
